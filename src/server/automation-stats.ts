import { and, desc, eq, gte, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { withIds } from "../lib/automation-steps";
import { clickedAt, openedAt } from "./automation-opens";
import type { Automation } from "./automations";
import { chunk, db, schema } from "./db";
import type { AutomationStep, VisitOutcome } from "./db/schema";
import { logRetentionDays } from "./env";
import { notFound, validation } from "./errors";
import type { Money } from "./revenue";
import { dayOf, dayRange } from "./time";

/**
 * An automation in numbers, step by step: who reached it, who is there now, who went on (down each
 * side of a branch) and who left and why; for its emails what became of them and what they earned.
 * People come from automation_step_days (a row a day, however many runs), emails from an index of
 * their own. In a range of days, each step counts who reached it in those days and what they did
 * since, so a step's numbers add up; who's there now is always everyone.
 */

const v = schema.automationVisits;
const d = schema.automationStepDays;
const r = schema.automationRuns;
const e = schema.emails;
const c = schema.contacts;

/** Why someone left before the end. */
export const LEFT = ["goal", "unsubscribed", "failed", "exited", "canceled", "deleted"] as const;
export type Left = Record<(typeof LEFT)[number], number>;

export interface EmailNumbers {
	sent: number;
	delivered: number;
	opened: number;
	clicked: number;
	bounced: number;
	unsubscribed: number;
	/** Purchases credited to it (src/server/revenue.ts), each currency apart. */
	revenue: Money[];
}

export interface StepNumbers {
	id: string;
	type: AutomationStep["type"];
	/** Its index path; null: it's not in the automation any more. */
	path: number[] | null;
	entered: number;
	/** There now, whatever the days asked for. */
	waiting: number;
	/** To the next step (a branching step's "yes" side). */
	went_on: number;
	/** Down its "no" side, whether there are steps there or the run ended. */
	went_no: number | null;
	left: Left & { total: number };
	/** Of those who went on, who got no email (quiet mode, or they paused email). */
	skipped: number;
	email: EmailNumbers | null;
}

export interface Range {
	/** Days (YYYY-MM-DD, in TIMEZONE), both included. */
	from?: string | null;
	to?: string | null;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const day = (x: string | null | undefined, field: string) => {
	if (!x) return null;
	const m = DAY.exec(x);
	if (!m) throw validation(`${field}: a day, YYYY-MM-DD`);
	const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const check = new Date(Date.UTC(y, mo - 1, da));
	if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== x)
		throw validation(`${field}: a day, YYYY-MM-DD`);
	return x;
};

function rangeOf(o: Range) {
	const from = day(o.from, "from");
	const to = day(o.to, "to");
	if (from && to && from > to) throw validation("from: a day before `to`");
	return {
		from,
		to,
		/** The same as instants: [since, until). */
		since: from ? dayRange(from)[0] : null,
		until: to ? dayRange(to)[1] : null,
	};
}

/** The instants of a range, on a column with ISO times. */
const during = (column: AnySQLiteColumn, x: ReturnType<typeof rangeOf>) => [
	x.since ? gte(column, x.since) : undefined,
	x.until ? lt(column, x.until) : undefined,
];

const isBranch = (t: AutomationStep["type"]) =>
	t === "condition" || t === "wait_event" || t === "split";
const isEmail = (t: AutomationStep["type"]) => t === "send" || t === "email";

type Placed = { id: string; type: AutomationStep["type"]; path: number[] };

/** Its steps with their ids, those being edited too: both are on the canvas. */
function placed(steps: AutomationStep[], at: number[] = []): Placed[] {
	return withIds(steps, at).flatMap((s, i) => {
		const path = [...at, i];
		return [{ id: s.id, type: s.type, path }, ...("no" in s && s.no ? placed(s.no, path) : [])];
	});
}

/** The counts of each step: over the days asked for, and who's there now. */
export const countsQuery = (automation: string, x: { from: string | null; to: string | null }) => {
	const inRange = sql`(${d.day} >= ${x.from ?? ""} AND ${d.day} <= ${x.to ?? "9999"})`;
	const over = (column: AnySQLiteColumn) =>
		sql<number>`SUM(CASE WHEN ${inRange} THEN ${column} ELSE 0 END)`;
	return db
		.select({
			step_id: d.step_id,
			entered: over(d.entered),
			went_on: over(d.went_on),
			went_no: over(d.went_no),
			skipped: over(d.skipped),
			goal: over(d.goal),
			unsubscribed: over(d.unsubscribed),
			failed: over(d.failed),
			exited: over(d.exited),
			canceled: over(d.canceled),
			deleted: over(d.deleted),
			waiting: sql<number>`SUM(${d.entered} - ${d.went_on} - ${d.went_no} - ${d.goal} - ${d.unsubscribed} - ${d.failed} - ${d.exited} - ${d.canceled} - ${d.deleted})`,
		})
		.from(d)
		.where(eq(d.automation_id, automation))
		.groupBy(d.step_id);
};

const has = (column: AnySQLiteColumn | SQL<string | null>) =>
	sql<number>`SUM(CASE WHEN ${column} IS NOT NULL THEN 1 ELSE 0 END)`;

/** What became of each step's emails, read from emails_automation_idx alone. */
export const emailsQuery = (automation: string, steps: string[], x: ReturnType<typeof rangeOf>) =>
	db
		.select({
			step_id: e.automation_step,
			sent: has(e.sent_at),
			delivered: has(e.delivered_at),
			opened: has(openedAt),
			clicked: has(clickedAt),
			bounced: sql<number>`SUM(CASE WHEN ${e.status} = 'bounced' THEN 1 ELSE 0 END)`,
		})
		.from(e)
		.where(
			and(
				eq(e.automation_id, automation),
				inArray(e.automation_step, steps),
				...during(e.created_at, x),
			),
		)
		.groupBy(e.automation_step);

/** Who unsubscribed from each step's emails: from the brand's unsubscribes to the visit they're of. */
export const unsubscribesQuery = (x: Automation, range: ReturnType<typeof rangeOf>) => {
	const u = schema.unsubscribes;
	return db
		.select({ step_id: v.step_id, n: sql<number>`COUNT(*)` })
		.from(u)
		.crossJoin(v)
		.where(
			and(
				eq(u.organization_id, x.organization_id),
				// Nobody leaves from an email before it's sent.
				gte(
					u.created_at,
					range.since && range.since > x.created_at ? range.since : x.created_at,
				),
				eq(v.email_id, u.email_id),
				eq(v.automation_id, x.id),
				...during(v.entered_at, range),
			),
		)
		.groupBy(v.step_id);
};

/** What each step's emails earned: the purchases credited to them (contact_events.credit_*). */
export const revenueQuery = (automation: string, range: ReturnType<typeof rangeOf>) => {
	const p = schema.contactEvents;
	return db
		.select({
			step_id: v.step_id,
			currency: p.currency,
			total: sql<number>`SUM(${p.value})`,
			purchases: sql<number>`COUNT(*)`,
		})
		.from(p)
		.crossJoin(v)
		.where(
			and(
				eq(p.credit_type, "automation"),
				eq(p.credit_id, automation),
				eq(v.email_id, p.credit_email_id),
				...during(v.entered_at, range),
			),
		)
		.groupBy(v.step_id, p.currency);
};

const goalsQuery = (automation: string, range: ReturnType<typeof rangeOf>) =>
	db
		.select({ n: sql<number>`COUNT(*)` })
		.from(r)
		.where(
			and(
				eq(r.automation_id, automation),
				sql`${r.converted_at} IS NOT NULL`,
				...during(r.created_at, range),
			),
		);

export async function automationStats(x: Automation, o: Range = {}) {
	const range = rangeOf(o);
	const steps = placed(x.steps);
	const emailSteps = steps.filter((s) => isEmail(s.type)).map((s) => s.id);
	const [counts, emails, unsubscribes, revenue, goals] = await Promise.all([
		countsQuery(x.id, range),
		Promise.all(chunk(emailSteps).map((part) => emailsQuery(x.id, part, range))),
		emailSteps.length ? unsubscribesQuery(x, range) : [],
		emailSteps.length ? revenueQuery(x.id, range) : [],
		goalsQuery(x.id, range).get(),
	]);
	const by = new Map(counts.map((y) => [y.step_id, y]));
	const sent = new Map(emails.flat().map((y) => [y.step_id, y]));
	const gone = new Map(unsubscribes.map((y) => [y.step_id, Number(y.n)]));
	const num = (y: number | undefined) => Number(y ?? 0);
	const leftOf = (y: (typeof counts)[number] | undefined, isBranching: boolean) => {
		const left = Object.fromEntries(LEFT.map((k) => [k, num(y?.[k])])) as Left;
		// Where a branch's "no" side has no steps, they took that side and their run ended there.
		if (isBranching) left.exited = 0;
		return { ...left, total: LEFT.reduce((n, k) => n + left[k], 0) };
	};
	const run = by.get("");
	return {
		object: "automation_stats" as const,
		id: x.id,
		from: range.from,
		to: range.to,
		/** Its steps are counted since then (it ran before they were); null: always. */
		counted_since: x.counted_since,
		/** Emails, with their opens and clicks, are deleted after so many days. */
		emails_kept_days: logRetentionDays(),
		runs: {
			started: num(run?.entered),
			active: Math.max(0, num(run?.waiting)),
			finished: num(run?.went_on),
			left: leftOf(run, false),
			/** Reached the goal, under way or up to 30 days after starting. */
			goal: num(goals?.n),
		},
		steps: steps.map((s): StepNumbers => {
			const y = by.get(s.id);
			const mail = sent.get(s.id);
			const branch = isBranch(s.type);
			return {
				...s,
				entered: num(y?.entered),
				waiting: Math.max(0, num(y?.waiting)),
				went_on: num(y?.went_on),
				went_no: branch ? num(y?.went_no) + num(y?.exited) : null,
				left: leftOf(y, branch),
				skipped: num(y?.skipped),
				email: isEmail(s.type)
					? {
							sent: num(mail?.sent),
							delivered: num(mail?.delivered),
							opened: num(mail?.opened),
							clicked: num(mail?.clicked),
							bounced: num(mail?.bounced),
							unsubscribed: gone.get(s.id) ?? 0,
							revenue: revenue
								.filter((m) => m.step_id === s.id)
								.map((m) => ({
									currency: m.currency,
									total: Math.round(Number(m.total) * 100) / 100,
									purchases: Number(m.purchases),
								}))
								.sort((p, q) => q.total - p.total),
						}
					: null,
			};
		}),
	};
}
export type AutomationStats = Awaited<ReturnType<typeof automationStats>>;

/** How many runs of each automation are under way, finished or left (the list's numbers). */
export async function runCounts(automations: string[]) {
	const out = new Map<string, { active: number; done: number; exited: number }>();
	for (const part of chunk(automations)) {
		const rows = await db
			.select({
				id: d.automation_id,
				entered: sql<number>`SUM(${d.entered})`,
				done: sql<number>`SUM(${d.went_on} + ${d.goal})`,
				exited: sql<number>`SUM(${d.unsubscribed} + ${d.exited} + ${d.deleted})`,
				other: sql<number>`SUM(${d.failed} + ${d.canceled})`,
			})
			.from(d)
			.where(and(inArray(d.automation_id, part), eq(d.step_id, "")))
			.groupBy(d.automation_id);
		for (const x of rows) {
			const [entered, done, exited, other] = [x.entered, x.done, x.exited, x.other].map(
				Number,
			) as [number, number, number, number];
			out.set(x.id, { active: Math.max(0, entered - done - exited - other), done, exited });
		}
	}
	return out;
}

// ── The people behind a number ──────────────────────────────────────────────

/** Whose names a number stands for. With no step, the automation's own (started, finished…). */
export const PEOPLE = [
	"entered",
	"waiting",
	"went_on",
	"went_no",
	"left",
	"dropped",
	"skipped",
	...LEFT,
	"sent",
	"delivered",
	"opened",
	"clicked",
	"bounced",
	"opted_out",
	"bought",
] as const;
export type PeopleOf = (typeof PEOPLE)[number];

const PER_PAGE = 50;

const OUTCOMES: Partial<Record<PeopleOf, VisitOutcome[]>> = {
	went_on: ["on"],
	went_no: ["no", "exited"],
	left: [...LEFT],
	/** Left without reaching the goal. */
	dropped: LEFT.filter((k) => k !== "goal"),
	...Object.fromEntries(LEFT.map((k) => [k, [k]])),
};

/** "time|run", where the last page stopped. */
const cursorOf = (at: string, run: string) => `${at}|${run}`;
function readCursor(x: string | null | undefined) {
	if (!x) return null;
	const [at, run] = x.split("|");
	if (!at || !run) throw validation("before: the `next` of the page before");
	return { at, run };
}

const person = {
	run_id: r.id,
	contact_id: r.contact_id,
	email: c.email,
	first_name: c.first_name,
	last_name: c.last_name,
	status: r.status,
	error: r.error,
};
const theContact = and(eq(c.id, r.contact_id), eq(c.organization_id, r.organization_id));

/** A page of the visits to a step, latest first, along automation_visits_step_idx. */
export const visitsQuery = (
	automation: string,
	step: string,
	range: ReturnType<typeof rangeOf>,
	more: (SQL | undefined)[],
	before: { at: string; run: string } | null,
	/** Few of them, named by their emails: found by those (the + keeps SQLite off the step's index). */
	byEmail = false,
) =>
	db
		.select({ run_id: v.run_id, at: v.entered_at, left_at: v.left_at, outcome: v.outcome })
		.from(v)
		.where(
			and(
				byEmail
					? sql`+${v.automation_id} = ${automation}`
					: eq(v.automation_id, automation),
				eq(v.step_id, step),
				...during(v.entered_at, range),
				before ? lte(v.entered_at, before.at) : undefined,
				before
					? sql`(${v.entered_at}, ${v.run_id}) < (${before.at}, ${before.run})`
					: undefined,
				...more,
			),
		)
		.orderBy(desc(v.entered_at), desc(v.run_id))
		.limit(PER_PAGE + 1);

/** A page of a step's emails, latest first, along emails_automation_idx; then whose they are. */
export const emailPeopleQuery = (
	automation: string,
	step: string,
	range: ReturnType<typeof rangeOf>,
	what: SQL,
	before: { at: string; run: string } | null,
) =>
	db
		.select({ email_id: e.id, at: e.created_at })
		.from(e)
		.where(
			and(
				eq(e.automation_id, automation),
				eq(e.automation_step, step),
				...during(e.created_at, range),
				before ? lte(e.created_at, before.at) : undefined,
				before
					? sql`(${e.created_at}, ${e.id}) < (${before.at}, ${before.run})`
					: undefined,
				what,
			),
		)
		.orderBy(desc(e.created_at), desc(e.id))
		.limit(PER_PAGE + 1);

const EMAILED: Partial<Record<PeopleOf, SQL>> = {
	sent: sql`${e.sent_at} IS NOT NULL`,
	delivered: sql`${e.delivered_at} IS NOT NULL`,
	opened: sql`${openedAt} IS NOT NULL`,
	clicked: sql`${clickedAt} IS NOT NULL`,
	bounced: sql`${e.status} = 'bounced'`,
};

/** The people behind one of its numbers, latest first, a page at a time. */
export async function automationPeople(
	x: Automation,
	o: Range & { step?: string | null; of: PeopleOf; before?: string | null },
) {
	const range = rangeOf(o);
	const before = readCursor(o.before);
	const who = o.step ? await stepPeople(x, o.step, o.of, range, before) : null;
	const page = who ?? (await runPeople(x, o.of, range, before));
	const rows = page.slice(0, PER_PAGE);
	const people = new Map<string, Awaited<ReturnType<typeof peopleOf>>[number]>();
	for (const part of chunk(rows.map((y) => y.run_id).filter(Boolean)))
		for (const p of await peopleOf(x.id, part)) people.set(p.run_id, p);
	const last = rows.at(-1);
	return {
		object: "list" as const,
		data: rows.flatMap((y) => {
			const p = people.get(y.run_id);
			if (!p) return [];
			return [{ ...p, at: y.at, left_at: y.left_at ?? null, outcome: y.outcome ?? null }];
		}),
		/** Pass it as `before` for the page after; null: that's all. */
		next: page.length > PER_PAGE && last ? cursorOf(last.at, last.key ?? last.run_id) : null,
	};
}

type Row = {
	run_id: string;
	at: string;
	left_at?: string | null;
	outcome?: VisitOutcome | null;
	/** What the next page goes on from, when it isn't the run. */
	key?: string;
};

const peopleOf = (automation: string, runs: string[]) =>
	db
		.select(person)
		.from(r)
		.leftJoin(c, theContact)
		.where(and(eq(r.automation_id, automation), inArray(r.id, runs)));

async function stepPeople(
	x: Automation,
	step: string,
	of: PeopleOf,
	range: ReturnType<typeof rangeOf>,
	before: ReturnType<typeof readCursor>,
): Promise<Row[]> {
	const emailed = EMAILED[of];
	if (emailed) {
		const page = await emailPeopleQuery(x.id, step, range, emailed, before);
		const runs = await visitsOf(
			x.id,
			page.map((y) => y.email_id),
		);
		// One whose run was moved on by someone else as it went out has no visit: left out later,
		// so the pages still go on.
		return page.map((y) => ({
			...(runs.get(y.email_id) ?? { run_id: "" }),
			at: y.at,
			key: y.email_id,
		}));
	}
	if (of === "opted_out" || of === "bought") {
		const u = schema.unsubscribes;
		const p = schema.contactEvents;
		const theirs =
			of === "bought"
				? db
						.select({ id: p.credit_email_id })
						.from(p)
						.where(and(eq(p.credit_type, "automation"), eq(p.credit_id, x.id)))
				: db
						.select({ id: u.email_id })
						.from(u)
						.where(
							and(
								eq(u.organization_id, x.organization_id),
								gte(u.created_at, x.created_at),
							),
						);
		return visitsQuery(x.id, step, range, [inArray(v.email_id, theirs)], before, true);
	}
	if (of === "waiting")
		// Everyone there now, whatever the days asked for.
		return visitsQuery(x.id, step, rangeOf({}), [sql`${v.outcome} IS NULL`], before);
	if (of === "skipped")
		return visitsQuery(
			x.id,
			step,
			range,
			[eq(v.outcome, "on"), sql`${v.email_id} IS NULL`],
			before,
		);
	if (of === "entered") return visitsQuery(x.id, step, range, [], before);
	const kind = placed(x.steps).find((s) => s.id === step)?.type;
	let outcomes = OUTCOMES[of] ?? [];
	// As it's counted: a branch's "no" side without steps isn't someone who left.
	if ((of === "left" || of === "dropped") && kind && isBranch(kind))
		outcomes = outcomes.filter((y) => y !== "exited");
	return visitsQuery(x.id, step, range, [inArray(v.outcome, outcomes)], before);
}

/** The visits these emails were sent from. */
async function visitsOf(automation: string, emails: string[]) {
	const out = new Map<string, Row>();
	for (const part of chunk(emails))
		for (const y of await db
			.select({
				email_id: v.email_id,
				run_id: v.run_id,
				at: v.entered_at,
				left_at: v.left_at,
				outcome: v.outcome,
			})
			.from(v)
			.where(and(eq(v.automation_id, automation), inArray(v.email_id, part))))
			out.set(y.email_id as string, y);
	return out;
}

const UNSUBSCRIBED = "The contact unsubscribed";
const DELETED = "The contact was deleted";
const ENDED: Partial<Record<PeopleOf, SQL>> = {
	waiting: sql`${r.status} = 'active'`,
	went_on: sql`${r.status} = 'done' AND (${r.converted_at} IS NULL OR ${r.converted_at} <> ${r.updated_at})`,
	left: sql`(${r.status} IN ('exited', 'failed', 'canceled') OR (${r.status} = 'done' AND ${r.converted_at} = ${r.updated_at}))`,
	dropped: sql`${r.status} IN ('exited', 'failed', 'canceled')`,
	goal: sql`${r.converted_at} IS NOT NULL`,
	unsubscribed: sql`${r.status} = 'exited' AND ${r.error} = ${UNSUBSCRIBED}`,
	deleted: sql`${r.status} = 'exited' AND ${r.error} = ${DELETED}`,
	exited: sql`${r.status} = 'exited' AND coalesce(${r.error}, '') NOT IN (${UNSUBSCRIBED}, ${DELETED})`,
	failed: sql`${r.status} = 'failed'`,
	canceled: sql`${r.status} = 'canceled'`,
};

/** The runs behind the automation's own numbers: who started, and how it ended for them. */
async function runPeople(
	x: Automation,
	of: PeopleOf,
	range: ReturnType<typeof rangeOf>,
	before: ReturnType<typeof readCursor>,
): Promise<Row[]> {
	const what = ENDED[of];
	if (!what && of !== "entered") throw validation(`of: ${of} is a step's: give the step too`);
	return db
		.select({ run_id: r.id, at: r.created_at })
		.from(r)
		.where(
			and(
				eq(r.automation_id, x.id),
				...during(r.created_at, of === "waiting" ? rangeOf({}) : range),
				before ? lte(r.created_at, before.at) : undefined,
				before
					? sql`(${r.created_at}, ${r.id}) < (${before.at}, ${before.run})`
					: undefined,
				what,
			),
		)
		.orderBy(desc(r.created_at), desc(r.id))
		.limit(PER_PAGE + 1);
}

// ── One person's path ───────────────────────────────────────────────────────

/** A run step by step: when they reached each, when they left it and how, and what they did with its email. */
export async function runPath(x: Automation, runId: string) {
	const run = await db
		.select({
			...person,
			next_at: r.next_at,
			data: r.data,
			converted_at: r.converted_at,
			created_at: r.created_at,
			updated_at: r.updated_at,
		})
		.from(r)
		.leftJoin(c, theContact)
		.where(and(eq(r.id, runId), eq(r.automation_id, x.id)))
		.get();
	if (!run) throw notFound("Run");
	const visits = await db
		.select({
			seq: v.seq,
			step_id: v.step_id,
			type: v.step_type,
			entered_at: v.entered_at,
			left_at: v.left_at,
			outcome: v.outcome,
			email_id: v.email_id,
			subject: e.subject,
			email_status: e.status,
			sent_at: e.sent_at,
			opened_at: openedAt,
			clicked_at: clickedAt,
		})
		.from(v)
		.leftJoin(e, eq(e.id, v.email_id))
		.where(eq(v.run_id, runId))
		.orderBy(v.seq);
	const where = new Map(placed(x.steps).map((s) => [s.id, s.path]));
	const { run_id, contact_id, email, first_name, last_name, ...rest } = run;
	return {
		object: "automation_run" as const,
		id: run_id,
		automation_id: x.id,
		contact: { id: contact_id, email, first_name, last_name },
		...rest,
		/** Its first steps came before Mailroom kept them. */
		partial: !!x.counted_since && run.created_at < x.counted_since,
		steps: visits.map(
			({
				subject,
				email_status,
				sent_at,
				opened_at,
				clicked_at,
				email_id,
				seq: _seq,
				...y
			}) => ({
				...y,
				path: where.get(y.step_id) ?? null,
				email: email_id
					? {
							id: email_id,
							/** Null once the email itself was deleted (LOG_RETENTION_DAYS). */
							subject,
							status: email_status,
							sent_at,
							opened_at,
							clicked_at,
						}
					: null,
			}),
		),
	};
}
export type RunPath = Awaited<ReturnType<typeof runPath>>;

/** Today in TIMEZONE, for ranges like "the last 30 days". */
export const today = (now = Date.now()) => dayOf(now);
