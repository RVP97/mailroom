import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { checkAutomation } from "@/server/automation-check";
import {
	createAutomation,
	discardDraft,
	duplicateAutomation,
	recordEvent,
	runAutomations,
	saveDraft,
	setAutomationStatus,
	updateAutomation,
} from "@/server/automations";
import { createSegment, deleteSegment } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { buildServer } from "@/server/mcp/server";
import { type McpContext, memberships } from "@/server/mcp/tools";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

/** Changing an automation that's on without touching it, and what stops one from being turned on. */

const trigger = { type: "event" as const, event: "in" };

async function setUp() {
	fakeOutside();
	const org = await seedOrg();
	const mail = (subject: string) => ({
		type: "email" as const,
		from: `Hotel <hola@${org.domain}>`,
		subject,
		body: "Hi",
	});
	return { ...org, mail };
}

const form = (steps: unknown[], o: Record<string, unknown> = {}) => ({
	name: "Welcome",
	trigger,
	steps,
	reentry: false,
	goal_event: null,
	...o,
});

const subjects = async (brand: string) =>
	(
		await db
			.select({ subject: schema.emails.subject })
			.from(schema.emails)
			.where(eq(schema.emails.organization_id, brand))
	).map((e) => e.subject);

describe("changes to an automation that's on", () => {
	it("wait apart: contacts get what's running until someone publishes them", async () => {
		const org = await setUp();
		const made = await createAutomation(org.id, {
			...form([org.mail("Old words")]),
			status: "active",
		});
		const kept = await saveDraft(
			org.id,
			made.id,
			form([{ ...org.mail("New words"), id: made.steps[0]?.id }]),
			made.updated_at,
		);
		expect(kept.status).toBe("active");
		expect(kept.steps).toEqual(made.steps);
		expect(kept.draft?.steps[0]).toMatchObject({ subject: "New words" });

		await recordEvent(org.id, { event: "in", email: "ana@guest.test" });
		await runAutomations();
		expect(await subjects(org.id)).toEqual(["Old words"]);

		const live = await updateAutomation(
			org.id,
			made.id,
			{ steps: kept.draft?.steps, if_updated_at: kept.updated_at },
			Date.now(),
			{ publish: true },
		);
		expect(live).toMatchObject({ draft: null, draft_at: null, status: "active" });
		expect(live.steps[0]).toMatchObject({ subject: "New words", id: made.steps[0]?.id });
		await recordEvent(org.id, { event: "in", email: "bea@guest.test" });
		await runAutomations();
		expect((await subjects(org.id)).sort()).toEqual(["New words", "Old words"]);
	});

	it("are kept half written, and dropped when they end up the same or are discarded", async () => {
		const org = await setUp();
		const made = await createAutomation(org.id, {
			...form([org.mail("Hi")]),
			status: "active",
		});
		const half = await saveDraft(
			org.id,
			made.id,
			form([made.steps[0], { type: "send", template_id: "" }], { name: "" }),
		);
		expect(half.draft).toMatchObject({ name: "", steps: [{}, { type: "send" }] });
		expect(half).toMatchObject({ name: "Welcome", steps: made.steps });
		// Not something that could be turned on.
		const check = await checkAutomation(half);
		expect(check.ok).toBe(false);
		expect(check.problems.map((p) => p.code)).toEqual(
			expect.arrayContaining(["no_name", "unfinished"]),
		);
		// Back to what's running: no changes left.
		expect((await saveDraft(org.id, made.id, form(made.steps))).draft).toBeNull();
		await saveDraft(org.id, made.id, form([org.mail("Other")]));
		const back = await discardDraft(org.id, made.id);
		expect(back).toMatchObject({ draft: null, draft_at: null, steps: made.steps });
	});

	it("never land on one paused with people waiting in it either", async () => {
		const org = await setUp();
		const made = await createAutomation(org.id, {
			...form([org.mail("One"), { type: "wait", days: 1 }]),
			status: "active",
		});
		await recordEvent(org.id, { event: "in", email: "ana@guest.test" });
		await runAutomations();
		await setAutomationStatus(org.id, made.id, "paused");
		const kept = await saveDraft(org.id, made.id, form([org.mail("Other")]));
		expect(kept.steps).toEqual(made.steps);
		const check = await checkAutomation(kept);
		expect(check.problems[0]).toMatchObject({ code: "runs_under_way", level: "error" });
		await expect(
			updateAutomation(org.id, made.id, { ...kept.draft }, Date.now(), { publish: true }),
		).rejects.toMatchObject({ status: 409 });
		// Put back to draft with someone still in it: its steps stay too.
		await updateAutomation(org.id, made.id, { status: "draft" });
		expect((await saveDraft(org.id, made.id, form([org.mail("Other")]))).steps).toEqual(
			made.steps,
		);
	});

	it("save straight to one that was never on, once they're whole", async () => {
		const org = await setUp();
		const made = await createAutomation(org.id, form([org.mail("One")]));
		const saved = await saveDraft(org.id, made.id, form([org.mail("Two")], { name: "Named" }));
		expect(saved).toMatchObject({ name: "Named", draft: null, status: "draft" });
		expect(saved.steps[0]).toMatchObject({ subject: "Two" });
		const half = await saveDraft(org.id, made.id, form([{ ...org.mail(""), subject: "" }]));
		expect(half.steps).toEqual(saved.steps);
		expect(half.draft?.steps).toHaveLength(1);
		const copy = await duplicateAutomation(org.id, made.id);
		expect(copy).toMatchObject({ status: "draft", name: "Named (copy)" });
		expect(copy.draft?.steps).toHaveLength(1);
	});

	it("refuse a save on an older version, unless it says the same", async () => {
		const org = await setUp();
		const made = await createAutomation(org.id, {
			...form([org.mail("One")]),
			status: "active",
		});
		const mine = form([org.mail("Mine")]);
		const theirs = await saveDraft(org.id, made.id, mine, made.updated_at);
		expect(theirs.updated_at > made.updated_at).toBe(true);
		await expect(
			saveDraft(org.id, made.id, form([org.mail("Late")]), made.updated_at),
		).rejects.toMatchObject({ status: 409, code: "edit_conflict" });
		// The same save again (its answer was lost): fine.
		const again = await saveDraft(org.id, made.id, mine, made.updated_at);
		expect(again.updated_at).toBe(theirs.updated_at);
		await expect(
			updateAutomation(org.id, made.id, { name: "x", if_updated_at: made.updated_at }),
		).rejects.toMatchObject({ code: "edit_conflict" });
	});
});

describe("the check before turning one on", () => {
	const codes = async (brand: string, steps: unknown[], o: Record<string, unknown> = {}) => {
		const made = await createAutomation(brand, form([]));
		const x = await saveDraft(brand, made.id, form(steps, o));
		return (await checkAutomation(x)).problems.map((p) => [
			p.level,
			p.code,
			p.path?.join(".") ?? null,
		]);
	};

	it("finds what's missing, gone or can't be sent, and where", async () => {
		const org = await setUp();
		const seg = await createSegment(org.id, { name: "VIP" });
		expect(await codes(org.id, [])).toEqual([["error", "no_steps", null]]);
		expect(await codes(org.id, [org.mail("Hi")])).toEqual([]);
		expect(
			await codes(org.id, [
				{ ...org.mail("Hi"), subject: "" },
				{ ...org.mail("Hi"), from: "" },
				{ ...org.mail("Hi"), from: "Me <me@elsewhere.test>" },
				{ type: "wait", days: 0 },
				{ type: "send", template_id: "tpl_deleted" },
				{
					type: "condition",
					segment_id: seg.id,
					no: [{ type: "segment", action: "add", segment_id: "seg_deleted" }],
				},
				org.mail("Last"),
			]),
		).toEqual([
			["error", "unfinished", "0"],
			["error", "unfinished", "1"],
			["error", "from_domain", "2"],
			["error", "no_wait", "3"],
			["error", "template_gone", "4"],
			["error", "segment_gone", "5.0"],
		]);
		// One that worked until its segment was deleted.
		const made = await createAutomation(org.id, {
			...form([{ type: "condition", segment_id: seg.id }, org.mail("VIPs")]),
			status: "active",
		});
		expect((await checkAutomation(made)).ok).toBe(true);
		await deleteSegment(org.id, seg.id);
		expect((await checkAutomation(made)).problems).toMatchObject([
			{ code: "segment_gone", step_id: made.steps[0]?.id, path: [0] },
		]);
		await expect(setAutomationStatus(org.id, made.id, "active")).rejects.toMatchObject({
			status: 422,
		});
	});

	it("warns of a path nobody can take", async () => {
		const org = await setUp();
		const opened = { type: "condition", engaged: "opened", no: [org.mail("Nudge")] };
		expect(await codes(org.id, [opened, org.mail("Hi")])).toEqual([
			["warning", "unreachable", "0"],
		]);
		expect(await codes(org.id, [org.mail("Hi"), opened, org.mail("Yes")])).toEqual([
			["warning", "unreachable", "1"],
		]);
		const wait = { type: "wait", days: 1 };
		expect(await codes(org.id, [org.mail("Hi"), wait, opened, org.mail("Yes")])).toEqual([]);
		expect(
			await codes(org.id, [org.mail("Hi"), wait, opened, opened, org.mail("Yes")]),
		).toEqual([["warning", "unreachable", "3"]]);
		expect(await codes(org.id, [org.mail("Hi"), wait])).toEqual([
			["warning", "nothing_after", "1"],
		]);
		expect(
			await codes(
				org.id,
				[{ type: "wait_event", event: "paid", days: 3 }, org.mail("Thanks")],
				{ goal_event: "paid" },
			),
		).toEqual([["warning", "unreachable", "0"]]);
		// Warnings don't stop it.
		const made = await createAutomation(org.id, form([opened, org.mail("Hi")]));
		expect((await setAutomationStatus(org.id, made.id, "active")).status).toBe("active");
	});
});

async function connect(organizationId: string, role: string) {
	const userId = `user_${uid()}`;
	const email = `${userId}@cliente.test`;
	await db.insert(schema.user).values({ id: userId, name: "Person", email });
	await db
		.insert(schema.member)
		.values({ id: `mem_${uid()}`, organizationId, userId, role, createdAt: new Date() });
	const ctx: McpContext = {
		userId,
		email,
		isAdmin: false,
		organizations: await memberships(userId),
	};
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "test", version: "1.0.0" });
	await Promise.all([buildServer(ctx).connect(a), client.connect(b)]);
	return async (name: string, args: Record<string, unknown>) => {
		const r = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
			content: { text: string }[];
		};
		const text = r.content[0]?.text ?? "";
		return r.isError ? { failed: text } : JSON.parse(text);
	};
}

describe("the same from an assistant", () => {
	it("checks, reads the numbers and the people, and keeps changes apart until published", async () => {
		const org = await setUp();
		const call = await connect(org.id, "owner");
		const made = await call("save_automation", {
			...form([org.mail("Hi"), { type: "wait", days: 1 }, org.mail("Again")]),
			goal_event: undefined,
			status: "active",
		});
		expect(made.failed).toBeUndefined();
		const automation = made.id as string;
		await recordEvent(org.id, { event: "in", email: "ana@guest.test" });
		await runAutomations();

		const stats = await call("get_automation_stats", { automation });
		expect(stats.runs).toMatchObject({ started: 1, active: 1 });
		const wait = stats.steps[1];
		expect(wait).toMatchObject({ type: "wait", waiting: 1, path: [1] });
		const people = await call("list_automation_people", {
			automation,
			step: wait.id,
			of: "waiting",
		});
		expect(people.data).toMatchObject([{ email: "ana@guest.test", outcome: null }]);
		const path = await call("get_automation_run", { automation, run: people.data[0].run_id });
		expect(path.steps.map((s: { type: string }) => s.type)).toEqual(["email", "wait"]);
		expect(await call("check_automation", { automation })).toMatchObject({ ok: true });

		const steps = [...made.steps, { type: "wait", hours: 3 }];
		const kept = await call("save_automation", { automation, steps, as_draft: true });
		expect(kept.steps).toHaveLength(3);
		expect(kept.draft.steps).toHaveLength(4);
		expect((await call("check_automation", { automation })).problems).toMatchObject([
			{ level: "warning", code: "nothing_after" },
		]);
		const refused = await call("save_automation", {
			automation,
			name: "Late",
			if_updated_at: made.updated_at,
		});
		expect(refused.failed).toContain("changed it at");
		const live = await call("save_automation", { automation, draft: "publish" });
		expect(live).toMatchObject({ draft: null, status: "active" });
		expect(live.steps).toHaveLength(4);
		const actions = await db
			.select({ action: schema.activity.action })
			.from(schema.activity)
			.where(
				and(
					eq(schema.activity.organization_id, org.id),
					eq(schema.activity.subject_id, automation),
				),
			);
		expect(actions.map((x) => x.action)).toEqual(
			expect.arrayContaining(["automation.edited", "automation.published"]),
		);
	});

	it("lets someone who can only read look, and nothing more", async () => {
		const org = await setUp();
		const made = await createAutomation(org.id, form([org.mail("Hi")]));
		const call = await connect(org.id, "member");
		const stats = await call("get_automation_stats", { automation: made.id });
		expect(stats.object).toBe("automation_stats");
		const other = await setUp();
		const theirs = await createAutomation(other.id, form([other.mail("Hi")]));
		for (const name of ["get_automation_stats", "check_automation"])
			expect((await call(name, { automation: theirs.id })).failed).toContain("not found");
	});
});
