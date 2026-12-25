import { and, eq, inArray, isNull } from "drizzle-orm";
import { chunk, db, raw, schema } from "./db";
import { retrying } from "./db/retry";
import type { AutomationStep, VisitOutcome } from "./db/schema";
import { dayOf } from "./time";

/**
 * Where each contact goes in an automation: a row per step they reach (automation_visits), and
 * the same counted per step and day (automation_step_days). Both are written in the batch that
 * moves the run on, and only if that run is still the writer's, so they always agree with it: the
 * numbers on the canvas are read from the counts, and the people behind them from the rows.
 */

export type Visit = typeof schema.automationVisits.$inferSelect;
const v = schema.automationVisits;

/** What automation_step_days counts, one column each. */
const COLUMNS = [
	"entered",
	"went_on",
	"went_no",
	"skipped",
	"goal",
	"unsubscribed",
	"failed",
	"exited",
	"canceled",
	"deleted",
] as const;
type Column = (typeof COLUMNS)[number];

const COLUMN_OF: Record<VisitOutcome, Column> = {
	on: "went_on",
	no: "went_no",
	goal: "goal",
	unsubscribed: "unsubscribed",
	failed: "failed",
	exited: "exited",
	canceled: "canceled",
	deleted: "deleted",
};

const INTO_DAYS = `INSERT INTO automation_step_days (automation_id, step_id, day, ${COLUMNS.join(", ")})`;
const ADD_UP = `ON CONFLICT (automation_id, step_id, day) DO UPDATE SET ${COLUMNS.map((c) => `${c} = ${c} + excluded.${c}`).join(", ")}`;

type Run = { id: string; automation_id: string; created_at: string };

/** A run being moved on: the steps it goes through, as they happen. */
export class Trail {
	private open: Visit | null;
	/** The visit that was open when the run was read, once it's left. */
	private closed: Visit | null = null;
	private readonly added: Visit[] = [];
	private seq: number;

	constructor(
		private readonly run: Run,
		open: Visit | null,
		private readonly now: string,
		/** The next number when no visit is open (a run from before they were kept). */
		next = 0,
	) {
		this.open = open;
		this.seq = open ? open.seq + 1 : next;
	}

	/** The run is at this step. Any other it was at (a wait whose time came) it went on from. */
	at(s: AutomationStep & { id: string }) {
		if (this.open?.step_id === s.id) return;
		this.leave("on");
		this.open = {
			run_id: this.run.id,
			seq: this.seq++,
			automation_id: this.run.automation_id,
			step_id: s.id,
			step_type: s.type,
			day: dayOf(this.now),
			entered_at: this.now,
			left_at: null,
			outcome: null,
			email_id: null,
		};
		this.added.push(this.open);
	}

	/** It left the step it's at. */
	leave(outcome: VisitOutcome, emailId: string | null = null) {
		const x = this.open;
		if (!x) return;
		x.left_at = this.now;
		x.outcome = outcome;
		x.email_id = emailId;
		if (!this.added.includes(x)) this.closed = x;
		this.open = null;
	}

	get waiting() {
		return !!this.open;
	}

	/**
	 * The statements that keep it, to go before the run's own update in one batch. They do nothing
	 * once the run isn't this claim's any more (canceled, or taken over), as that update does.
	 */
	statements(lock: string | null, end: VisitOutcome | null) {
		const mine =
			"EXISTS (SELECT 1 FROM automation_runs WHERE id = ? AND status = 'active' AND locked_until IS ?)";
		const by = [this.run.id, lock];
		const out: D1PreparedStatement[] = [];
		const days = new Map<string, { s: string; d: string } & Partial<Record<Column, number>>>();
		const count = (step: string, day: string, column: Column) => {
			const key = `${step} ${day}`;
			const row = days.get(key) ?? { s: step, d: day };
			row[column] = (row[column] ?? 0) + 1;
			days.set(key, row);
		};
		for (const x of this.added) count(x.step_id, x.day, "entered");
		for (const x of [...(this.closed ? [this.closed] : []), ...this.added]) {
			if (!x.outcome) continue;
			count(x.step_id, x.day, COLUMN_OF[x.outcome]);
			if (x.outcome === "on" && isEmail(x.step_type) && !x.email_id)
				count(x.step_id, x.day, "skipped");
		}
		if (end) count("", dayOf(this.run.created_at), COLUMN_OF[end]);
		// Everything travels as one JSON parameter, however many steps it went through.
		if (days.size)
			out.push(
				raw(
					`${INTO_DAYS} SELECT ?, json_extract(value, '$.s'), json_extract(value, '$.d'), ${COLUMNS.map((c) => `coalesce(json_extract(value, '$.${c}'), 0)`).join(", ")} FROM json_each(?) WHERE ${mine} ${ADD_UP}`,
					this.run.automation_id,
					JSON.stringify([...days.values()]),
					...by,
				),
			);
		if (this.closed)
			out.push(
				raw(
					`UPDATE automation_visits SET left_at = ?, outcome = ?, email_id = ? WHERE run_id = ? AND seq = ? AND left_at IS NULL AND ${mine}`,
					this.closed.left_at,
					this.closed.outcome,
					this.closed.email_id,
					this.run.id,
					this.closed.seq,
					...by,
				),
			);
		if (this.added.length)
			out.push(
				raw(
					`INSERT INTO automation_visits (run_id, seq, automation_id, step_id, step_type, day, entered_at, left_at, outcome, email_id)
					SELECT ?, json_extract(value, '$.seq'), ?, json_extract(value, '$.step_id'), json_extract(value, '$.step_type'), json_extract(value, '$.day'), json_extract(value, '$.entered_at'), json_extract(value, '$.left_at'), json_extract(value, '$.outcome'), json_extract(value, '$.email_id')
					FROM json_each(?) WHERE ${mine}`,
					this.run.id,
					this.run.automation_id,
					JSON.stringify(this.added),
					...by,
				),
			);
		return out;
	}
}

const isEmail = (type: AutomationStep["type"]) => type === "send" || type === "email";

/** The open visits of these runs (where each is now), and the number their next one gets. */
export async function openVisits(runs: string[]) {
	const out = new Map<string, Visit>();
	for (const part of chunk(runs))
		for (const x of await db
			.select()
			.from(v)
			.where(and(inArray(v.run_id, part), isNull(v.left_at))))
			out.set(x.run_id, x);
	return out;
}

/** After a run is started (in the same batch): it's at the first step, and it's counted. */
export function startStatements(run: Run, first: (AutomationStep & { id: string }) | undefined) {
	// Nothing when the run wasn't made (the contact had been through it).
	const made = "EXISTS (SELECT 1 FROM automation_runs WHERE id = ?)";
	const day = dayOf(run.created_at);
	const zeros = COLUMNS.slice(1).map(() => "0");
	return [
		...(first
			? [
					raw(
						`INSERT INTO automation_visits (run_id, seq, automation_id, step_id, step_type, day, entered_at) SELECT ?, 0, ?, ?, ?, ?, ? WHERE ${made}`,
						run.id,
						run.automation_id,
						first.id,
						first.type,
						day,
						run.created_at,
						run.id,
					),
				]
			: []),
		raw(
			`${INTO_DAYS} SELECT ?, value, ?, 1, ${zeros.join(", ")} FROM json_each(?) WHERE ${made} ${ADD_UP}`,
			run.automation_id,
			day,
			JSON.stringify(first ? ["", first.id] : [""]),
			run.id,
		),
	];
}

/**
 * Before a run under way is ended from outside (its goal came, someone stopped it), in the same
 * batch: it leaves the step it's at. What it's at is read by the statements themselves, so a run
 * the cron moved a moment ago is counted at the right step.
 */
export function endStatements(run: Run, outcome: "goal" | "canceled", now: string) {
	const column = COLUMN_OF[outcome];
	const values = COLUMNS.map((c) => (c === column ? "1" : "0")).join(", ");
	const active = "EXISTS (SELECT 1 FROM automation_runs WHERE id = ? AND status = 'active')";
	return [
		raw(
			`${INTO_DAYS} SELECT automation_id, step_id, day, ${values} FROM automation_visits WHERE run_id = ? AND left_at IS NULL AND ${active} ${ADD_UP}`,
			run.id,
			run.id,
		),
		raw(
			`${INTO_DAYS} SELECT ?, '', ?, ${values} WHERE ${active} ${ADD_UP}`,
			run.automation_id,
			dayOf(run.created_at),
			run.id,
		),
		raw(
			`UPDATE automation_visits SET left_at = ?, outcome = ? WHERE run_id = ? AND left_at IS NULL AND ${active}`,
			now,
			outcome,
			run.id,
			run.id,
		),
	];
}

/** Rows deleted at a time: one statement over a big automation's would go past D1's limits. */
const PER_DELETE = 5000;

/** Forgets an automation's visits and runs, a part at a time (its counts go with it). */
export async function deleteRuns(automation: string) {
	for (const table of [
		`DELETE FROM automation_visits WHERE (run_id, seq) IN (SELECT run_id, seq FROM automation_visits WHERE automation_id = ? LIMIT ${PER_DELETE})`,
		`DELETE FROM automation_runs WHERE id IN (SELECT id FROM automation_runs WHERE automation_id = ? LIMIT ${PER_DELETE})`,
	])
		for (;;) {
			const res = await retrying(() => raw(table, automation).run());
			if ((res.meta?.changes ?? 0) < PER_DELETE) break;
		}
}

/** The visit numbers go on from here for a run without an open one. */
export async function nextSeq(run: string) {
	const rows = await db.select({ seq: v.seq }).from(v).where(eq(v.run_id, run));
	return rows.reduce((n, r) => Math.max(n, r.seq + 1), 0);
}
