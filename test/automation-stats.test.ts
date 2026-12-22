import { env } from "cloudflare:workers";
import { eq, isNotNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { openedAt } from "@/server/automation-opens";
import {
	automationPeople,
	automationStats,
	countsQuery,
	emailPeopleQuery,
	emailsQuery,
	type PeopleOf,
	revenueQuery,
	runCounts,
	runPath,
	unsubscribesQuery,
	visitsQuery,
} from "@/server/automation-stats";
import {
	cancelRun,
	createAutomation,
	deleteAutomation,
	getAutomation,
	recordEvent,
	runAutomations,
	updateAutomation,
} from "@/server/automations";
import { upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { iso } from "@/server/time";
import migration from "../drizzle/0076_automation_steps.sql?raw";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

/** An automation's numbers per step, the people behind each, and one person's path. */

const DB = (env as unknown as { DB: D1Database }).DB;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function setUp() {
	fakeOutside();
	const org = await seedOrg();
	const mail = (subject: string) => ({
		type: "email",
		from: `Hotel <hola@${org.domain}>`,
		subject,
		body: "Hi {{{contact.first_name|there}}}",
	});
	const start = (email: string, event: string, at: number) =>
		recordEvent(org.id, { event, email }, at);
	return { ...org, mail, start };
}

/** The organization's emails, all sent (the dispatcher works on its own time). */
async function sentTo(brand: string, address: string, at: number) {
	const rows = await db
		.update(schema.emails)
		.set({ sent_at: iso(at) })
		.where(eq(schema.emails.organization_id, brand))
		.returning();
	return rows.filter((e) => e.to.includes(address));
}

const runOf = async (automation: string, email: string) => {
	const rows = await db
		.select({ run: schema.automationRuns, email: schema.contacts.email })
		.from(schema.automationRuns)
		.innerJoin(schema.contacts, eq(schema.contacts.id, schema.automationRuns.contact_id))
		.where(eq(schema.automationRuns.automation_id, automation));
	return rows.find((r) => r.email === email)?.run as typeof schema.automationRuns.$inferSelect;
};

const whose = async (id: string, brand: string, of: PeopleOf, step?: string) =>
	(await automationPeople(await getAutomation(brand, id), { step, of })).data
		.map((p) => p.email?.split("@")[0])
		.sort();

describe("the numbers of each step", () => {
	it("count who came, waits, went on down each side, and left and why", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Trial",
			trigger: { type: "event", event: "trial.started" },
			steps: [
				org.mail("Welcome"),
				{ type: "wait", days: 1 },
				{ type: "condition", engaged: "opened", no: [org.mail("Did you see this?")] },
				org.mail("You're in"),
			],
			goal_event: "upgraded",
			status: "active",
		});
		const x = await getAutomation(org.id, made.id);
		const [welcome, wait, opened, last] = x.steps.map((s) => s.id as string);
		const nudge = (x.steps[2] as { no: { id: string }[] }).no[0]?.id as string;
		expect(new Set([welcome, wait, opened, last, nudge]).size).toBe(5);

		for (const who of ["ana", "bea", "carla", "dani", "eva"])
			await org.start(`${who}@guest.test`, "trial.started", now);
		expect(await runAutomations(now)).toBe(5);

		let stats = await automationStats(x);
		const step = (id: string | undefined) => {
			const s = stats.steps.find((y) => y.id === id);
			if (!s) throw new Error(`no step ${id}`);
			return s;
		};
		expect(stats.counted_since).toBeNull();
		expect(stats.runs).toMatchObject({ started: 5, active: 5, finished: 0 });
		expect(step(welcome)).toMatchObject({ entered: 5, went_on: 5, waiting: 0, went_no: null });
		expect(step(wait)).toMatchObject({ entered: 5, waiting: 5, went_on: 0 });
		expect(step(opened)).toMatchObject({ entered: 0, waiting: 0 });

		// Ana opens. Bea unsubscribes, Carla pays (the goal), Dani is taken out by hand.
		const later = now + HOUR;
		const [first] = await sentTo(org.id, "ana@guest.test", now);
		await db
			.update(schema.emails)
			.set({ delivered_at: iso(now), opened_at: iso(later) })
			.where(eq(schema.emails.id, first?.id as string));
		await db
			.update(schema.contacts)
			.set({ unsubscribed: true })
			.where(eq(schema.contacts.email, "bea@guest.test"));
		await org.start("carla@guest.test", "upgraded", later);
		await cancelRun(org.id, (await runOf(x.id, "dani@guest.test")).id, later);
		await runAutomations(now + DAY + HOUR);

		stats = await automationStats(x);
		expect(stats.runs).toMatchObject({
			started: 5,
			active: 0,
			goal: 1,
			// Ana to the end, Eva down the "no" side to its end.
			finished: 2,
			left: { goal: 1, canceled: 1, unsubscribed: 1, total: 3 },
		});
		expect(step(wait)).toMatchObject({
			entered: 5,
			waiting: 0,
			left: { goal: 1, canceled: 1 },
		});
		expect(step(opened)).toMatchObject({ went_on: 1 });
		expect(step(welcome).email).toMatchObject({ sent: 5, delivered: 1, opened: 1, clicked: 0 });
		// Every step adds up: whoever came is there, went on, or left.
		for (const s of stats.steps)
			expect(s.waiting + s.went_on + (s.went_no ?? 0) + s.left.total, s.type).toBe(s.entered);
		// The list's numbers agree.
		expect((await runCounts([x.id])).get(x.id)).toMatchObject({ active: 0, done: 3 });

		// The people behind them.
		expect(await whose(x.id, org.id, "went_on", opened)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "opened", welcome)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "goal", wait)).toEqual(["carla"]);
		expect(await whose(x.id, org.id, "canceled", wait)).toEqual(["dani"]);
		expect(await whose(x.id, org.id, "entered", last)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "unsubscribed")).toEqual(["bea"]);
		expect(await whose(x.id, org.id, "entered")).toHaveLength(5);
		// Each number has as many people behind it as it says.
		for (const s of stats.steps)
			for (const [of, n] of [
				["entered", s.entered],
				["waiting", s.waiting],
				["went_on", s.went_on],
				["left", s.left.total],
				...(s.went_no === null ? [] : [["went_no", s.went_no]]),
			] as [PeopleOf, number][])
				expect(await whose(x.id, org.id, of, s.id), `${s.type} ${of}`).toHaveLength(n);
	});

	it("counts a person's opens and clicks, not a mail app's or a scanner's", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Machines",
			trigger: { type: "event", event: "machines" },
			steps: [
				org.mail("Welcome"),
				{ type: "wait", days: 1 },
				{ type: "condition", engaged: "opened", no: [org.mail("Did you see this?")] },
				org.mail("You're in"),
			],
			status: "active",
		});
		const x = await getAutomation(org.id, made.id);
		for (const who of ["ana", "bea"]) await org.start(`${who}@guest.test`, "machines", now);
		await runAutomations(now);
		const seen = iso(now + HOUR);
		const byMachine = {
			delivered_at: iso(now),
			opened_at: seen,
			clicked_at: seen,
			auto_open_count: 1,
			auto_click_count: 1,
		};
		for (const [who, set] of [
			["ana", { ...byMachine, human_opened_at: seen }],
			["bea", byMachine],
		] as const) {
			const [mail] = await sentTo(org.id, `${who}@guest.test`, now);
			await db
				.update(schema.emails)
				.set(set)
				.where(eq(schema.emails.id, mail?.id as string));
		}
		await runAutomations(now + DAY + HOUR);

		const welcome = x.steps[0]?.id as string;
		const opened = x.steps[2]?.id as string;
		const { steps } = await automationStats(x);
		expect(steps.find((s) => s.id === welcome)?.email).toMatchObject({
			delivered: 2,
			opened: 1,
			clicked: 0,
		});
		expect(await whose(x.id, org.id, "opened", welcome)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "went_on", opened)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "went_no", opened)).toEqual(["bea"]);
	});

	it("puts a branch whose no side is empty down that side, not among who left", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Quiet end",
			trigger: { type: "event", event: "in" },
			steps: [
				org.mail("One"),
				{ type: "wait", hours: 1 },
				{ type: "condition", engaged: "clicked" },
				org.mail("Two"),
			],
			status: "active",
		});
		await org.start("ana@guest.test", "in", now);
		await runAutomations(now);
		await runAutomations(now + 2 * HOUR);
		const x = await getAutomation(org.id, made.id);
		const stats = await automationStats(x);
		expect(stats.steps[2]).toMatchObject({
			entered: 1,
			went_on: 0,
			went_no: 1,
			left: { total: 0 },
		});
		expect(await whose(x.id, org.id, "went_no", stats.steps[2]?.id)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "left", stats.steps[2]?.id)).toEqual([]);
	});

	it("say what each email earned, who unsubscribed from it, and who they are", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Cart",
			trigger: { type: "event", event: "cart.left" },
			steps: [org.mail("Your cart"), { type: "wait", days: 1 }, org.mail("Still there")],
			status: "active",
		});
		const [first, , second] = made.steps.map((s) => s.id as string);
		for (const who of ["ana", "bea"]) await org.start(`${who}@guest.test`, "cart.left", now);
		await runAutomations(now);
		const [mail] = await sentTo(org.id, "ana@guest.test", now);
		await db
			.update(schema.emails)
			.set({ opened_at: iso(now + HOUR), clicked_at: iso(now + HOUR) })
			.where(eq(schema.emails.id, mail?.id as string));
		await recordEvent(
			org.id,
			{ event: "order.paid", email: "ana@guest.test", value: 120.5, currency: "usd" },
			now + 2 * HOUR,
		);
		const [other] = await sentTo(org.id, "bea@guest.test", now);
		await db.insert(schema.unsubscribes).values({
			organization_id: org.id,
			group: "broadcasts",
			address: "bea@guest.test",
			email_id: other?.id as string,
			created_at: iso(now + HOUR),
		});

		const x = await getAutomation(org.id, made.id);
		const stats = await automationStats(x);
		const by = (id: string | undefined) => stats.steps.find((s) => s.id === id)?.email;
		expect(by(first)).toMatchObject({
			unsubscribed: 1,
			revenue: [{ currency: "USD", total: 120.5, purchases: 1 }],
		});
		expect(by(first)).toMatchObject({ sent: 2, opened: 1, clicked: 1 });
		expect(by(second)).toMatchObject({ sent: 0, unsubscribed: 0, revenue: [] });
		expect(await whose(x.id, org.id, "bought", first)).toEqual(["ana"]);
		expect(await whose(x.id, org.id, "opted_out", first)).toEqual(["bea"]);
		expect(await whose(x.id, org.id, "bought", second)).toEqual([]);
	});

	it("count only who reached each step in the days asked for, and everyone there now", async () => {
		const org = await setUp();
		const start = Date.parse("2026-03-10T12:00:00Z");
		const made = await createAutomation(
			org.id,
			{
				name: "Slow",
				trigger: { type: "event", event: "in" },
				steps: [org.mail("One"), { type: "wait", days: 20 }],
				status: "active",
			},
			start,
		);
		await org.start("ana@guest.test", "in", start);
		await runAutomations(start);
		await org.start("bea@guest.test", "in", start + 5 * DAY);
		await runAutomations(start + 5 * DAY);
		const x = await getAutomation(org.id, made.id);
		const of = async (from?: string, to?: string) => {
			const s = await automationStats(x, { from, to });
			return [s.runs.started, s.steps[0]?.entered, s.steps[1]?.entered, s.steps[1]?.waiting];
		};
		expect(await of()).toEqual([2, 2, 2, 2]);
		expect(await of("2026-03-14")).toEqual([1, 1, 1, 2]);
		expect(await of("2026-03-10", "2026-03-10")).toEqual([1, 1, 1, 2]);
		expect(await of("2026-04-01")).toEqual([0, 0, 0, 2]);
		await expect(automationStats(x, { from: "last week" })).rejects.toThrow("YYYY-MM-DD");
		await expect(automationStats(x, { from: "2026-03-14", to: "2026-03-01" })).rejects.toThrow(
			"before",
		);
	});

	it("stay with their step when one is added after it, renamed or changed", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Grows",
			trigger: { type: "event", event: "in" },
			steps: [org.mail("One")],
			status: "active",
		});
		await org.start("ana@guest.test", "in", now);
		await runAutomations(now);
		const id = made.steps[0]?.id;
		// No id sent (an older client): the step in the same place keeps its own.
		const changed = await updateAutomation(org.id, made.id, {
			steps: [org.mail("One, better"), org.mail("Two")],
		});
		expect(changed.steps[0]?.id).toBe(id);
		expect(changed.steps[1]?.id).not.toBe(id);
		// With nobody under way, put before it: its numbers move with it.
		const moved = await updateAutomation(org.id, made.id, {
			steps: [{ type: "wait", days: 1 }, ...changed.steps],
		});
		const stats = await automationStats(moved);
		expect(stats.steps.map((s) => s.entered)).toEqual([0, 1, 0]);
		expect(stats.steps[1]).toMatchObject({ id, path: [1] });
	});
});

describe("one person's path", () => {
	it("lists each step with when they got there, when they left and how", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Path",
			trigger: { type: "event", event: "in" },
			steps: [
				org.mail("One"),
				{ type: "wait", days: 1 },
				{ type: "condition", engaged: "opened", no: [org.mail("Nudge")] },
			],
			status: "active",
		});
		await org.start("ana@guest.test", "in", now);
		await runAutomations(now);
		const run = await runOf(made.id, "ana@guest.test");
		const x = await getAutomation(org.id, made.id);
		let path = await runPath(x, run.id);
		expect(path).toMatchObject({
			status: "active",
			partial: false,
			contact: { email: "ana@guest.test" },
		});
		expect(path.steps.map((s) => [s.type, s.outcome])).toEqual([
			["email", "on"],
			["wait", null],
		]);
		expect(path.steps[0]?.email?.subject).toBe("One");

		const then = now + DAY + HOUR;
		await runAutomations(then);
		path = await runPath(x, run.id);
		expect(path.status).toBe("done");
		expect(path.steps.map((s) => [s.type, s.outcome, s.path])).toEqual([
			["email", "on", [0]],
			["wait", "on", [1]],
			["condition", "no", [2]],
			["email", "on", [2, 0]],
		]);
		expect(path.steps[1]).toMatchObject({ entered_at: iso(now), left_at: iso(then) });
		const other = await setUp();
		const theirs = await createAutomation(other.id, {
			name: "Other",
			trigger: { type: "event", event: "in" },
			steps: [other.mail("One")],
		});
		await expect(runPath(theirs, run.id)).rejects.toThrow("not found");
	});

	it("goes with the automation and its counts when it's deleted", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Gone",
			trigger: { type: "event", event: "in" },
			steps: [org.mail("One"), { type: "wait", days: 1 }],
			status: "active",
		});
		await org.start("ana@guest.test", "in", now);
		await runAutomations(now);
		await deleteAutomation(org.id, made.id);
		for (const table of ["automation_visits", "automation_step_days", "automation_runs"]) {
			const row = await DB.prepare(
				`SELECT COUNT(*) AS n FROM ${table} WHERE automation_id = ?`,
			)
				.bind(made.id)
				.first<{ n: number }>();
			expect(row?.n, table).toBe(0);
		}
	});
});

describe("with a lot of runs", () => {
	it("pages through more people than one query takes parameters", async () => {
		const org = await setUp();
		const now = Date.now();
		const made = await createAutomation(org.id, {
			name: "Busy",
			trigger: { type: "event", event: "in" },
			steps: [org.mail("One"), { type: "wait", days: 1 }],
			status: "active",
		});
		// Written as the run's own statements would: 230 people waiting, some at the same instant.
		const wait = made.steps[1]?.id as string;
		const many = JSON.stringify(
			Array.from({ length: 230 }, (_, i) => ({
				i,
				at: iso(now - Math.floor(i / 7) * 1000),
			})),
		);
		await DB.batch([
			DB.prepare(
				`INSERT INTO contacts (id, organization_id, email, created_at, updated_at)
				SELECT ?1 || '-c' || json_extract(value, '$.i'), ?1, 'p' || json_extract(value, '$.i') || '@guest.test', json_extract(value, '$.at'), json_extract(value, '$.at') FROM json_each(?2)`,
			).bind(org.id, many),
			DB.prepare(
				`INSERT INTO automation_runs (id, automation_id, organization_id, contact_id, step, status, next_at, created_at, updated_at)
				SELECT ?1 || '-r' || json_extract(value, '$.i'), ?3, ?1, ?1 || '-c' || json_extract(value, '$.i'), 2, 'active', '2999-01-01T00:00:00.000Z', json_extract(value, '$.at'), json_extract(value, '$.at') FROM json_each(?2)`,
			).bind(org.id, many, made.id),
			DB.prepare(
				`INSERT INTO automation_visits (run_id, seq, automation_id, step_id, step_type, day, entered_at)
				SELECT ?1 || '-r' || json_extract(value, '$.i'), 0, ?3, ?4, 'wait', '2026-01-01', json_extract(value, '$.at') FROM json_each(?2)`,
			).bind(org.id, many, made.id, wait),
		]);
		const x = await getAutomation(org.id, made.id);
		for (const step of [wait, undefined]) {
			const seen: string[] = [];
			let before: string | null = null;
			let pages = 0;
			do {
				const page: Awaited<ReturnType<typeof automationPeople>> = await automationPeople(
					x,
					{
						step,
						of: "waiting",
						before,
					},
				);
				seen.push(...page.data.map((p) => p.run_id));
				before = page.next;
				pages++;
			} while (before);
			expect(pages).toBe(5);
			expect(seen).toHaveLength(230);
			expect(new Set(seen).size).toBe(230);
		}
	});

	it("reads its numbers and people from indexes, never from every run or email", async () => {
		const org = await setUp();
		const x = await createAutomation(org.id, {
			name: "Plan",
			trigger: { type: "event", event: "in" },
			steps: [org.mail("One")],
		});
		const plan = async (query: { toSQL(): { sql: string; params: unknown[] } }) => {
			const { sql, params } = query.toSQL();
			const { results } = await DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
				.bind(...params)
				.all<{ detail: string }>();
			return results.map((r) => r.detail).join("\n");
		};
		const range = {
			from: "2026-01-01",
			to: "2026-01-31",
			since: "2026-01-01T00:00:00.000Z",
			until: "2026-02-01T00:00:00.000Z",
		};
		const all = { from: null, to: null, since: null, until: null };
		const before = { at: "2026-01-20T00:00:00.000Z", run: "r" };
		for (const r of [range, all]) {
			const counts = await plan(countsQuery(x.id, r));
			expect(counts).toContain(
				"SEARCH automation_step_days USING PRIMARY KEY (automation_id=?)",
			);
			expect(counts).not.toContain("TEMP B-TREE");
			// The index has everything it reads: not one email row is opened.
			expect(await plan(emailsQuery(x.id, ["a", "b"], r))).toContain(
				"USING COVERING INDEX emails_automation_idx",
			);
			for (const query of [unsubscribesQuery(x, r), revenueQuery(x.id, r)]) {
				const p = await plan(query);
				expect(p).not.toContain("SCAN");
				expect(p).toContain(
					"SEARCH automation_visits USING INDEX automation_visits_email_idx",
				);
			}
			const visits = await plan(visitsQuery(x.id, "a", r, [], before));
			expect(visits).toContain("automation_visits_step_idx (automation_id=? AND step_id=?");
			expect(visits).not.toContain("TEMP B-TREE");
			const emails = await plan(emailPeopleQuery(x.id, "a", r, isNotNull(openedAt), before));
			expect(emails).toContain(
				"emails_automation_idx (automation_id=? AND automation_step=?",
			);
			expect(emails).not.toContain("SCAN");
		}
	});
});

describe("automations that ran before their steps were counted", () => {
	it("start with who's under way, where they are, and how every run so far ended", async () => {
		const org = await setUp();
		const { contact } = await upsertContact(org.id, { email: "ana@guest.test" });
		const id = crypto.randomUUID();
		const at = iso(Date.now() - DAY);
		await db.insert(schema.automations).values({
			id,
			organization_id: org.id,
			name: "Old",
			status: "active",
			trigger: { type: "event", event: "in" },
			// As they were saved before: no ids.
			steps: [
				{ type: "email", from: "a@b.test", subject: "s", html: "h" },
				{ type: "wait", days: 1 },
				{ type: "condition", engaged: "opened", no: [{ type: "wait", days: 2 }] },
				{ type: "wait_event", event: "paid", days: 3 },
			] as never,
			created_at: at,
			updated_at: at,
		});
		const soon = iso(Date.now() + DAY);
		const run = (o: Record<string, unknown>) =>
			db.insert(schema.automationRuns).values({
				id: uid(),
				automation_id: id,
				organization_id: org.id,
				contact_id: contact.id,
				step: 0,
				status: "active",
				created_at: at,
				updated_at: at,
				...o,
			} as typeof schema.automationRuns.$inferInsert);
		// Waiting, a run points at what comes after its wait.
		await run({ step: 2, path: [2], next_at: soon });
		await run({ step: 2, path: [2, 1], next_at: soon });
		// Before there were paths; and one at a step that waits itself.
		await run({ step: 2, path: null, next_at: soon });
		await run({ step: 3, path: [3], next_at: soon });
		// About to run its first step.
		await run({ step: 0, path: [0], next_at: at });
		await run({ status: "done" });
		await run({ status: "done", converted_at: at });
		await run({ status: "done", converted_at: iso(Date.now() - 2 * DAY) });
		await run({ status: "exited", error: "The contact unsubscribed" });
		await run({ status: "exited" });
		await run({ status: "failed", error: "boom" });
		await run({ status: "canceled" });

		await DB.batch([
			DB.prepare("DELETE FROM automation_visits"),
			DB.prepare("DELETE FROM automation_step_days"),
		]);
		const backfill = migration
			.split("--> statement-breakpoint")
			.filter((s) => /^\s*(--.*\s*)*(UPDATE|INSERT)/.test(s));
		expect(backfill).toHaveLength(4);
		await DB.batch(backfill.map((s) => DB.prepare(s)));

		const x = await getAutomation(org.id, id);
		expect(x.counted_since).toBeTruthy();
		const stats = await automationStats(x);
		expect(stats.steps.map((s) => [s.id, s.waiting])).toEqual([
			["p0", 1],
			["p1", 2],
			["p2", 0],
			["p2-0", 1],
			["p3", 1],
		]);
		expect(stats.runs).toMatchObject({
			started: 12,
			active: 5,
			finished: 2,
			left: { goal: 1, unsubscribed: 1, exited: 1, failed: 1, canceled: 1, deleted: 0 },
		});
		expect(await whose(id, org.id, "waiting", "p1")).toHaveLength(2);
	});
});
