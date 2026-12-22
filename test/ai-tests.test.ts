import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { saveAiSettings } from "@/server/ai";
import { addKnowledgeSource, saveAiAction } from "@/server/ai-knowledge";
import { agentGaps, conversationRuns } from "@/server/ai-runs";
import {
	continueTest,
	estimateTest,
	listTests,
	markRun,
	startTest,
	stopTest,
	testView,
} from "@/server/ai-tests";
import { db, schema } from "@/server/db";
import { createInbox, type InboxActor } from "@/server/inboxes";
import { buildServer } from "@/server/mcp/server";
import { memberships } from "@/server/mcp/tools";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid, useTopic } from "./helpers";

/** Testing the agent on past conversations: nothing leaves, and it never costs more than allowed. */

// biome-ignore lint/suspicious/noExplicitAny: request bodies, read loosely in tests
type Json = any;

beforeAll(async () => {
	await useTopic();
});
afterEach(() => vi.restoreAllMocks());

const NOW = Date.now();
const at = (minutes: number) => iso(NOW - 86_400_000 + minutes * 60_000);

const ANSWER = JSON.stringify({ confident: true, reply: "At 7.", sources: ["A1"], reason: "" });
const UNSURE = JSON.stringify({
	confident: false,
	cause: "no_answer",
	reply: "",
	reason: "Nothing about it",
	question: "Are dogs allowed?",
});

function model(answer: (prompt: string) => string | Response | object[] = () => ANSWER) {
	const asked: Json[] = [];
	const shop: string[] = [];
	const fake = fakeOutside({
		extra: async (url, init) => {
			if (url.host === "shop.example.com") {
				shop.push(`${init?.method ?? "GET"} ${url.pathname}`);
				return Response.json({ ok: true });
			}
			if (url.host !== "api.anthropic.com") return undefined;
			const body = JSON.parse(String(init?.body));
			asked.push(body);
			const said = answer(
				body.messages.length > 1 ? "after a call" : (body.messages[0].content as string),
			);
			if (said instanceof Response) return said;
			return Response.json({
				content: typeof said === "string" ? [{ type: "text", text: said }] : said,
				stop_reason: typeof said === "string" ? "end_turn" : "tool_use",
				usage: { input_tokens: 5000, output_tokens: 1000 },
			});
		},
	});
	return { ...fake, asked, shop };
}

async function setUp() {
	const org = await seedOrg();
	await db
		.update(schema.domains)
		.set({ receiving: true, receiving_status: "active", receiving_host: org.domain })
		.where(eq(schema.domains.id, org.domainId));
	const inbox = await createInbox(org.id, {
		name: "Support",
		local_part: "support",
		domain: org.domain,
	});
	// Off: a test is what someone runs before turning it on.
	await saveAiSettings(org.id, { provider: "anthropic", api_key: "sk-test-1234" }, "u");
	await addKnowledgeSource(org.id, {
		kind: "markdown",
		title: "Guide",
		content: "The garage opens at 7 am.",
	});
	const actor: InboxActor = {
		organizationId: org.id,
		brands: [org.id],
		inboxIds: null,
		permissions: new Set(["read", "attachments", "triage", "notes", "draft", "send"]),
		sendScope: "anyone",
		type: "person",
		id: "user_pat",
		name: "Pat",
		reader: "user:user_pat",
	};
	return { org, inbox, actor };
}
type Setup = Awaited<ReturnType<typeof setUp>>;

/** A resolved chat: lines by the customer and, with `by`, the team. */
async function past(
	s: Setup,
	lines: { by?: string; ai?: boolean; text: string; min: number }[],
	o: { status?: string; inbox?: string; email?: string } = {},
) {
	const id = `cv_${uid()}`;
	const inbox = o.inbox ?? s.inbox.id;
	const last = at(lines.at(-1)?.min ?? 0);
	await db.insert(schema.conversations).values({
		id,
		organization_id: s.org.id,
		inbox_id: inbox,
		subject: "Chat 5550001234",
		contact: "Visitor",
		channel: "chat",
		status: o.status ?? "resolved",
		messages: lines.length,
		last_message_at: last,
		last_inbound_at: last,
		last_reply_at: last,
		visitor_user_id: o.email ? "u1" : null,
		visitor_email: o.email ?? null,
		visitor_email_verified: !!o.email,
		created_at: at(0),
		updated_at: last,
	});
	for (const l of lines)
		await db.insert(schema.chatMessages).values({
			id: `ln_${uid()}`,
			organization_id: s.org.id,
			conversation_id: id,
			inbox_id: inbox,
			author: l.by ? "person" : l.ai ? "agent" : "visitor",
			author_id: l.ai ? "ai-assistant" : (l.by ?? null),
			text: l.text,
			via: l.by ? "dashboard" : "widget",
			created_at: at(l.min),
		});
	return id;
}
const garage = (s: Setup, n = 0) =>
	past(s, [
		{ text: "When does the garage open?", min: n },
		{ by: "pat", text: `At seven (${n}).`, min: n + 1 },
		{ text: "And on SUNDAYS-LATER?", min: n + 2 },
	]);

async function finish(s: Setup, id: string) {
	for (let i = 0; i < 40; i++) {
		const v = await continueTest(s.actor, id);
		if (v.status !== "running") return v;
	}
	throw new Error("It never finished");
}

/** Everything a customer or the team could notice. */
const traces = async (s: Setup) => {
	const org = s.org.id;
	const [lines, notes, replies, conversations] = await Promise.all([
		db.select().from(schema.chatMessages).where(eq(schema.chatMessages.organization_id, org)),
		db
			.select()
			.from(schema.conversationNotes)
			.where(eq(schema.conversationNotes.organization_id, org)),
		db
			.select()
			.from(schema.conversationReplies)
			.where(eq(schema.conversationReplies.organization_id, org)),
		db.select().from(schema.conversations).where(eq(schema.conversations.organization_id, org)),
	]);
	return JSON.stringify([lines, notes, replies, conversations]);
};

describe("a test on past conversations", () => {
	it("puts its answer next to the person's, with nothing sent, saved or read ahead", async () => {
		const s = await setUp();
		const id = await garage(s);
		await past(s, [
			{ text: "Are dogs allowed?", min: 5 },
			{ by: "pat", text: "Yes, on a lead.", min: 6 },
		]);
		// Neither open nor answered by a person: not part of it.
		await past(s, [{ text: "Open one", min: 1 }], { status: "open" });
		await past(s, [
			{ text: "Only the AI", min: 1 },
			{ ai: true, text: "Hi", min: 2 },
		]);
		const before = await traces(s);
		const world = model((p) => (p.includes("dogs") ? UNSURE : ANSWER));

		const estimate = await estimateTest(s.actor, {});
		expect(estimate).toMatchObject({ conversations: 2, model: "claude-sonnet-5-6" });
		expect(estimate.estimate_usd).toBeGreaterThan(0);
		expect(world.asked).toHaveLength(0);

		const test = await startTest(s.actor, { limit_usd: 1 }, "u");
		expect(world.asked).toHaveLength(0);
		const v = await finish(s, test.id);
		expect(v).toMatchObject({
			status: "done",
			summary: { conversations: 2, done: 2, answered: 1, handed_over: 1, marked_bad: 0 },
		});
		// 5,000 in at $2 and 1,000 out at $10 a million, twice.
		expect(v.summary.spent_usd).toBeCloseTo(0.04);
		expect(v.runs.find((r) => r.conversation_id === id)).toMatchObject({
			outcome: "answered",
			question: "When does the garage open?",
			person_answer: "At seven (0).",
			reply: "At 7.",
		});
		// It read up to the question: not the person's answer or what came after.
		expect(JSON.stringify(world.asked)).not.toMatch(/At seven|SUNDAYS-LATER|on a lead/);
		expect(await traces(s)).toBe(before);
		expect(world.sends).toHaveLength(0);
		// It isn't something the agent did in the conversation.
		expect(await conversationRuns(s.actor, id)).toEqual([]);
		// What it couldn't answer is worth an article.
		expect((await agentGaps(s.actor)).map((g) => g.question)).toEqual(["Are dogs allowed?"]);
	});

	it("runs no action that changes something, even one allowed to run alone", async () => {
		const s = await setUp();
		await saveAiAction(s.org.id, {
			name: "cancel",
			description: "Cancels the order",
			method: "POST",
			url: "https://shop.example.com/cancel",
			body_template: '{"email":"{{email}}"}',
			run_alone: true,
		});
		await past(
			s,
			[
				{ text: "Cancel my order", min: 0 },
				{ by: "pat", text: "Done", min: 1 },
			],
			{ email: "ana@customer.test" },
		);
		const world = model((p) =>
			p === "after a call"
				? JSON.stringify({ confident: true, reply: "It's cancelled.", sources: ["R1"] })
				: [{ type: "tool_use", id: "t1", name: "action_cancel", input: {} }],
		);
		const test = await startTest(s.actor, { limit_usd: 1 }, "u");
		const v = await finish(s, test.id);
		expect(world.shop).toEqual([]);
		expect(v.runs[0]).toMatchObject({
			outcome: "answered",
			steps: [{ tool: "action_cancel", result: "Not run: this is a test." }],
		});
	});

	it("stops before its limit, and says so", async () => {
		const s = await setUp();
		for (let i = 0; i < 6; i++) await garage(s, i * 10);
		const world = model();
		// Each costs $0.02 here, and two fit.
		const test = await startTest(s.actor, { limit_usd: 0.065 }, "u");
		const v = await finish(s, test.id);
		expect(v).toMatchObject({ status: "stopped", stopped_why: "It reached its limit." });
		expect(v.summary.spent_usd).toBeLessThanOrEqual(0.065);
		expect(v.summary.done).toBe(world.asked.length);
		expect(v.summary.done).toBeGreaterThan(0);
		expect(v.summary.done).toBeLessThan(6);
	});

	it("takes each conversation once when two people keep it going", async () => {
		const s = await setUp();
		for (let i = 0; i < 5; i++) await garage(s, i * 10);
		const world = model();
		const test = await startTest(s.actor, { limit_usd: 5 }, "u");
		await Promise.all([1, 2, 3].map(() => continueTest(s.actor, test.id)));
		const v = await finish(s, test.id);
		expect(v.summary.done).toBe(5);
		expect(world.asked).toHaveLength(5);
	});

	it("stops on a wrong key with the provider's words", async () => {
		const s = await setUp();
		for (let i = 0; i < 5; i++) await garage(s, i * 10);
		const world = model(() =>
			Response.json({ error: { message: "invalid x-api-key" } }, { status: 401 }),
		);
		const test = await startTest(s.actor, { limit_usd: 5 }, "u");
		const v = await finish(s, test.id);
		expect(v).toMatchObject({ status: "stopped", summary: { done: 0 } });
		expect(v.stopped_why).toContain("invalid x-api-key");
		expect(world.asked.length).toBeLessThanOrEqual(3);
		expect((await stopTest(s.actor, test.id)).stopped_why).toContain("invalid x-api-key");
	});

	it("runs the same questions again, next to what was marked before", async () => {
		const s = await setUp();
		await garage(s);
		await garage(s, 10);
		model();
		const first = await startTest(s.actor, { limit_usd: 1 }, "u");
		const v = await finish(s, first.id);
		await markRun(s.actor, v.runs[0]?.id as string, { mark: "bad", note: "It's at 8" }, "u");
		await markRun(s.actor, v.runs[1]?.id as string, { mark: "good" }, "u");
		await garage(s, 20);
		const again = await startTest(s.actor, { rerun_of: first.id, limit_usd: 1 }, "u");
		const w = await finish(s, again.id);
		expect(w.runs.map((r) => r.conversation_id)).toEqual(v.runs.map((r) => r.conversation_id));
		expect(w.runs.map((r) => r.before?.mark)).toEqual(["bad", "good"]);
		expect(w.before).toMatchObject({ marked_good: 1, marked_bad: 1 });
		expect(w.summary).toMatchObject({ marked_good: 0, marked_bad: 0 });
		expect((await listTests(s.actor)).map((x) => x.id)).toEqual(
			expect.arrayContaining([again.id, first.id]),
		);
	});

	it("asks for the price of a model it doesn't know", async () => {
		const s = await setUp();
		await garage(s);
		await saveAiSettings(s.org.id, { model: "claude-next" }, "u");
		expect((await estimateTest(s.actor, {})).estimate_usd).toBeNull();
		await expect(startTest(s.actor, { limit_usd: 1 }, "u")).rejects.toThrow(
			"what claude-next costs",
		);
		await saveAiSettings(s.org.id, { price_input: 0, price_output: 0 }, "u");
		expect((await estimateTest(s.actor, {})).estimate_usd).toBe(0);
		model();
		const test = await startTest(s.actor, { limit_usd: 1 }, "u");
		expect((await finish(s, test.id)).summary.done).toBe(1);
	});

	it("shows people only their inboxes' conversations, digits dotted for who can't see them", async () => {
		const s = await setUp();
		const vip = await createInbox(s.org.id, {
			name: "VIP",
			local_part: "vip",
			domain: s.org.domain,
		});
		await garage(s);
		await past(
			s,
			[
				{ text: "My card 4111111111111111 failed", min: 0 },
				{ by: "pat", text: "Call 5550001234", min: 1 },
			],
			{ inbox: vip.id },
		);
		model();
		const test = await startTest(s.actor, { limit_usd: 1 }, "u");
		await finish(s, test.id);
		const support = { ...s.actor, inboxIds: [s.inbox.id] };
		const seen = await testView(support, test.id);
		expect(seen.runs).toHaveLength(1);
		const masked = await testView({ ...s.actor, masked: true }, test.id);
		expect(JSON.stringify(masked.runs)).not.toMatch(/4111111111111111|5550001234/);
		const hidden = (await testView(s.actor, test.id)).runs.find((r) =>
			r.question?.includes("card"),
		);
		await expect(markRun(support, hidden?.id as string, { mark: "bad" }, "u")).rejects.toThrow(
			"not found",
		);
		const other = await setUp();
		await expect(testView(other.actor, test.id)).rejects.toThrow("not found");
		await expect(continueTest(other.actor, test.id)).rejects.toThrow("not found");
	});
});

describe("the same by MCP", () => {
	/** A client for someone new in the organization, whose tools answer JSON or refuse. */
	async function as(s: Setup, role: "owner" | "member") {
		const userId = `user_${uid()}`;
		const email = `${userId}@acme.test`;
		await db.insert(schema.user).values({ id: userId, name: "Person", email });
		await db.insert(schema.member).values({
			id: `mem_${uid()}`,
			organizationId: s.org.id,
			userId,
			role,
			createdAt: new Date(NOW),
		});
		const organizations = await memberships(userId);
		const [a, b] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "test", version: "1.0.0" });
		await Promise.all([
			buildServer({ userId, email, isAdmin: false, organizations }).connect(a),
			client.connect(b),
		]);
		return async (name: string, args: Record<string, unknown> = {}): Promise<Json> => {
			const r = (await client.callTool({ name, arguments: args })) as Json;
			return r.isError ? { refused: r.content[0].text } : JSON.parse(r.content[0].text);
		};
	}

	it("runs a test from the estimate to the marks and the gaps", async () => {
		const s = await setUp();
		await past(s, [
			{ text: "Are dogs allowed?", min: 5 },
			{ by: "pat", text: "Yes, on a lead.", min: 6 },
		]);
		model(() => UNSURE);
		const owner = await as(s, "owner");
		expect(await owner("estimate_ai_test")).toMatchObject({ conversations: 1 });
		const { id } = await owner("start_ai_test", { limit_usd: 1 });
		expect(await owner("continue_ai_test", { id })).toMatchObject({ status: "done" });
		const { runs } = await owner("get_ai_test", { id });
		await owner("mark_ai_answer", { id: runs[0].id, mark: "bad", note: "They are" });
		expect((await owner("list_ai_tests"))[0].summary).toMatchObject({ marked_bad: 1 });
		const [gap] = await owner("list_ai_gaps");
		expect(gap.question).toBe("Are dogs allowed?");
		await owner("dismiss_ai_gap", { id: gap.id });
		expect(await owner("list_ai_gaps")).toEqual([]);
	});

	it("asks for the dashboard's permissions, and keeps to the organization", async () => {
		const s = await setUp();
		await garage(s);
		const world = model();
		const { id } = await startTest(s.actor, { limit_usd: 1 }, "u");
		const member = await as(s, "member");
		for (const [name, args] of [
			["estimate_ai_test", {}],
			["start_ai_test", { limit_usd: 1 }],
			["continue_ai_test", { id }],
			["stop_ai_test", { id }],
			["save_ai_settings", { auto_mode: "reply" }],
		] as const)
			expect(await member(name, args)).toEqual({
				refused: expect.stringMatching(/don't have permission/),
			});
		const stranger = await as(await setUp(), "owner");
		for (const name of ["get_ai_test", "continue_ai_test", "stop_ai_test"])
			expect(await stranger(name, { id })).toEqual({
				refused: expect.stringMatching(/not found/),
			});
		expect(world.asked).toHaveLength(0);
	});
});
