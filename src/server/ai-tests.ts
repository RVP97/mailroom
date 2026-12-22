import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { costOf, type ModelPrice, priceOf } from "../lib/ai-models";
import { maskDigits } from "../lib/permissions";
import { getAiSettings } from "./ai";
import { agentActor, runSupportAgent } from "./ai-agent";
import { type AiRunRow, readableRuns, runFields, runView } from "./ai-runs";
import { batch, db, schema } from "./db";
import { ApiError, notFound, validation } from "./errors";
import type { InboxActor } from "./inboxes";
import { organizationOf } from "./org-aws";
import { reportError } from "./sentry";
import { iso } from "./time";

/**
 * The AI agent on past conversations, before it's turned on: it reads each one up to what the
 * customer asked, and its answer goes next to the one a person gave. Nothing is sent, no note or
 * draft is left, and no action that changes something runs (ai-agent.ts, mode "test").
 *
 * A test moves on only while someone asks it to (`continueTest`, a few conversations a call), so it
 * stops when they close the page, and it never starts more than its spending limit covers.
 */

const t = schema.aiTests;
const r = schema.aiRuns;
const c = schema.conversations;

export const TEST_LIMITS = {
	conversations: 50,
	/** At the same time. */
	together: 3,
	/** A run nobody finished in this long lost its Worker: another call takes it. */
	staleMs: 3 * 60_000,
	totalMs: 60_000,
	modelMs: 45_000,
};

/** What a conversation takes until this organization has runs to go by: two turns, usually. */
const USUAL = { input: 9_000, output: 1_200 };

const testInput = z.object({
	/** How many of the latest resolved conversations. */
	conversations: z.number().int().min(1).max(TEST_LIMITS.conversations).default(20),
	inbox: z.string().optional(),
	/** The same conversations as another test. */
	rerun_of: z.string().optional(),
});
const startInput = testInput.extend({
	/** US dollars: it stops before going over. */
	limit_usd: z.number().positive().max(100),
});

type Picked = {
	brand: string;
	conversation: string;
	message: string;
	question: string;
	answer: string;
};

const inParts = <T>(list: T[], size = 80) =>
	Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
		list.slice(i * size, (i + 1) * size),
	);

/** The latest resolved conversations a person answered, each up to its first such answer. */
async function pastConversations(actor: InboxActor, count: number, inbox?: string) {
	if (!actor.brands.length || actor.inboxIds?.length === 0) return [];
	if (inbox && actor.inboxIds && !actor.inboxIds.includes(inbox)) throw notFound("Inbox");
	const rp = schema.conversationReplies;
	const cm = schema.chatMessages;
	const re = schema.receivedEmails;
	const latest = await db
		.select({ id: c.id, brand: c.organization_id })
		.from(c)
		.where(
			and(
				inArray(c.organization_id, actor.brands.slice(0, 40)),
				inbox
					? eq(c.inbox_id, inbox)
					: actor.inboxIds
						? inArray(c.inbox_id, actor.inboxIds.slice(0, 40))
						: undefined,
				eq(c.status, "resolved"),
				isNull(c.held_at),
				isNotNull(c.last_reply_at),
			),
		)
		.orderBy(desc(c.last_message_at))
		.limit(count * 4);
	const out: Picked[] = [];
	for (const part of inParts(latest, 40)) {
		if (out.length >= count) break;
		const ids = part.map((x) => x.id);
		const [replies, answers, emails, lines] = await Promise.all([
			db
				.select({
					conversation: rp.conversation_id,
					at: sql<string>`min(coalesce(${rp.sent_at}, ${rp.updated_at}))`,
					text: rp.text,
				})
				.from(rp)
				.where(
					and(
						inArray(rp.conversation_id, ids),
						eq(rp.status, "sent"),
						or(eq(rp.author_type, "person"), isNotNull(rp.sent_by)),
					),
				)
				.groupBy(rp.conversation_id),
			db
				.select({
					conversation: cm.conversation_id,
					at: sql<string>`min(${cm.created_at})`,
					text: cm.text,
				})
				.from(cm)
				.where(
					and(
						inArray(cm.conversation_id, ids),
						or(eq(cm.author, "person"), isNotNull(cm.sent_by)),
						sql`trim(${cm.text}) <> ''`,
					),
				)
				.groupBy(cm.conversation_id),
			db
				.select({ id: re.id, conversation: re.conversation_id, at: re.created_at })
				.from(re)
				.where(inArray(re.conversation_id, ids))
				.orderBy(desc(re.created_at)),
			db
				.select({ id: cm.id, conversation: cm.conversation_id, at: cm.created_at })
				.from(cm)
				.where(and(inArray(cm.conversation_id, ids), eq(cm.author, "visitor")))
				.orderBy(desc(cm.created_at)),
		]);
		for (const x of part) {
			const answer = [...replies, ...answers]
				.filter((a) => a.conversation === x.id)
				.sort((a, b) => a.at.localeCompare(b.at))[0];
			if (!answer) continue;
			const asked = [...emails, ...lines]
				.filter((m) => m.conversation === x.id && m.at < answer.at)
				.sort((a, b) => b.at.localeCompare(a.at))[0];
			if (!asked) continue;
			out.push({
				brand: x.brand,
				conversation: x.id,
				message: asked.id,
				question: "",
				answer: answer.text.trim().slice(0, 4000),
			});
			if (out.length >= count) break;
		}
	}
	return out;
}

/** The conversations of another test, for the same questions again. */
async function sameAs(actor: InboxActor, test: string): Promise<Picked[]> {
	await testFor(actor, test);
	const rows = await db
		.select()
		.from(r)
		.where(and(eq(r.test_id, test), readableRuns(actor)))
		.orderBy(asc(r.position));
	return rows.flatMap((x) =>
		x.message_id
			? [
					{
						brand: x.organization_id,
						conversation: x.conversation_id,
						message: x.message_id,
						question: x.question ?? "",
						answer: x.person_answer ?? "",
					},
				]
			: [],
	);
}

async function plan(actor: InboxActor, raw: unknown) {
	const v = testInput.parse(raw ?? {});
	const cfg = await getAiSettings(actor.organizationId);
	if (!cfg?.api_key_encrypted)
		throw new ApiError(422, "ai_not_configured", "Add an AI API key in Settings → AI first");
	const picked = v.rerun_of
		? await sameAs(actor, v.rerun_of)
		: await pastConversations(actor, v.conversations, v.inbox);
	const price = priceOf(cfg);
	const each = await usualTokens(actor, cfg.model);
	return { v, cfg, picked, price, each };
}

/** Tokens a message has taken with this model lately, from five runs on. */
async function usualTokens(actor: InboxActor, model: string) {
	const row = await db
		.select({
			n: sql<number>`count(*)`,
			input: sql<number>`avg(${r.input_tokens})`,
			output: sql<number>`avg(${r.output_tokens})`,
		})
		.from(r)
		.where(
			and(
				readableRuns(actor),
				eq(r.model, model),
				eq(r.status, "done"),
				sql`${r.input_tokens} > 0`,
				gte(r.created_at, iso(Date.now() - 90 * 86_400_000)),
			),
		)
		.get();
	return row && row.n >= 5
		? { input: Math.ceil(row.input), output: Math.ceil(row.output) }
		: USUAL;
}

/** What a test would cost, before anything is asked. */
export async function estimateTest(actor: InboxActor, raw: unknown) {
	const { cfg, picked, price, each } = await plan(actor, raw);
	const one = price ? costOf(price, each) : null;
	return {
		conversations: picked.length,
		provider: cfg.provider,
		model: cfg.model,
		/** null: Mailroom doesn't know what this model costs; set the price in Settings → AI. */
		price,
		tokens_each: each,
		estimate_usd: one == null ? null : one * picked.length,
	};
}

export async function startTest(
	actor: InboxActor,
	raw: unknown,
	userId: string | null,
	now = Date.now(),
) {
	const { limit_usd } = startInput.parse(raw ?? {});
	const { v, cfg, picked, price, each } = await plan(actor, raw);
	if (!price)
		throw validation(
			`Mailroom doesn't know what ${cfg.model} costs: write its price in Settings → AI first`,
		);
	if (!picked.length)
		throw validation("There are no resolved conversations that a person answered yet");
	const id = `ait_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
	const at = iso(now);
	await batch([
		db.insert(t).values({
			id,
			organization_id: cfg.organization_id,
			rerun_of: v.rerun_of ?? null,
			status: "running",
			provider: cfg.provider,
			model: cfg.model,
			price_input: price.input,
			price_output: price.output,
			limit_usd,
			estimate_usd: costOf(price, each) * picked.length,
			created_by: userId,
			created_at: at,
			updated_at: at,
		}),
		...picked.map((p, position) =>
			db.insert(r).values({
				id: `run_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
				organization_id: p.brand,
				conversation_id: p.conversation,
				message_id: p.message,
				test_id: id,
				position,
				status: "queued",
				question: p.question || null,
				person_answer: p.answer,
				created_at: at,
				updated_at: at,
			}),
		),
	]);
	return testView(actor, id);
}

async function testFor(actor: Pick<InboxActor, "organizationId">, id: string) {
	const row = await db
		.select()
		.from(t)
		.where(and(eq(t.id, id), eq(t.organization_id, await organizationOf(actor.organizationId))))
		.get();
	if (!row) throw notFound("Test");
	return row;
}

/** When the customer wrote it (a received email's id or a chat line's). */
async function askedAt(conversation: string, message: string) {
	const [email, line] = await Promise.all([
		db
			.select({ at: schema.receivedEmails.created_at })
			.from(schema.receivedEmails)
			.where(
				and(
					eq(schema.receivedEmails.id, message),
					eq(schema.receivedEmails.conversation_id, conversation),
				),
			)
			.get(),
		db
			.select({ at: schema.chatMessages.created_at })
			.from(schema.chatMessages)
			.where(
				and(
					eq(schema.chatMessages.id, message),
					eq(schema.chatMessages.conversation_id, conversation),
				),
			)
			.get(),
	]);
	return email?.at ?? line?.at ?? null;
}

const setTest = (id: string, set: Partial<typeof t.$inferInsert>, now: number) =>
	db
		.update(t)
		.set({ ...set, updated_at: iso(now) })
		.where(and(eq(t.id, id), eq(t.status, "running")));

/**
 * Tries a few more of the test's conversations and answers how it's going. Safe to call twice at
 * once: a conversation is taken by one call only.
 */
export async function continueTest(actor: InboxActor, id: string, now = Date.now()) {
	const test = await testFor(actor, id);
	if (test.status !== "running") return testView(actor, id);
	const cfg = await getAiSettings(test.organization_id);
	if (!cfg?.api_key_encrypted) {
		await setTest(id, { status: "stopped", stopped_why: "There's no AI key." }, now);
		return testView(actor, id);
	}
	if (cfg.model !== test.model || cfg.provider !== test.provider) {
		await setTest(
			id,
			{ status: "stopped", stopped_why: "The model changed: start another test." },
			now,
		);
		return testView(actor, id);
	}
	await db
		.update(r)
		.set({ status: "queued", claimed_at: null })
		.where(
			and(
				eq(r.test_id, id),
				eq(r.status, "running"),
				lt(r.claimed_at, iso(now - TEST_LIMITS.staleMs)),
			),
		);
	const rows = await db
		.select({ id: r.id, status: r.status, cost: r.cost_usd })
		.from(r)
		.where(eq(r.test_id, id))
		.orderBy(asc(r.position));
	const queued = rows.filter((x) => x.status === "queued");
	const running = rows.filter((x) => x.status === "running").length;
	const finished = rows.filter((x) => x.status === "done");
	if (!queued.length) {
		if (!running) await setTest(id, { status: "done" }, now);
		return testView(actor, id);
	}
	// Each one is counted at what they cost here so far, or at the estimate when that's more.
	const spent = finished.reduce((n, x) => n + (x.cost ?? 0), 0);
	const each = Math.max(
		test.estimate_usd / rows.length,
		finished.length ? spent / finished.length : 0,
	);
	const affordable =
		each > 0 ? Math.floor((test.limit_usd - spent) / each + 1e-9) - running : queued.length;
	const free = Math.min(TEST_LIMITS.together - running, affordable, queued.length);
	if (free <= 0) {
		if (!running)
			await setTest(id, { status: "stopped", stopped_why: "It reached its limit." }, now);
		return testView(actor, id);
	}
	const at = iso(now);
	const mine = await db
		.update(r)
		.set({ status: "running", claimed_at: at, updated_at: at })
		.where(
			and(
				inArray(
					r.id,
					queued.slice(0, free).map((x) => x.id),
				),
				eq(r.status, "queued"),
			),
		)
		.returning();
	const price: ModelPrice = { input: test.price_input, output: test.price_output };
	const errors = await Promise.all(mine.map((run) => tryOne(run, cfg, price, at)));
	const failed = errors.find((e) => e);
	if (failed) await setTest(id, { status: "stopped", stopped_why: failed.message }, now);
	else if (queued.length === mine.length && !running) await setTest(id, { status: "done" }, now);
	return testView(actor, id);
}

/** One conversation. Answers the provider's error when the rest would fail the same way. */
async function tryOne(
	run: AiRunRow,
	cfg: NonNullable<Awaited<ReturnType<typeof getAiSettings>>>,
	price: ModelPrice,
	claimed: string,
): Promise<ApiError | null> {
	const mine = and(eq(r.id, run.id), eq(r.status, "running"), eq(r.claimed_at, claimed));
	const finish = (set: Partial<typeof r.$inferInsert>) =>
		db
			.update(r)
			.set({ ...set, updated_at: iso() })
			.where(mine);
	try {
		const row = await db
			.select({ inbox: c.inbox_id })
			.from(c)
			.where(eq(c.id, run.conversation_id))
			.get();
		const until = run.message_id ? await askedAt(run.conversation_id, run.message_id) : null;
		if (!row || !until || !run.message_id) {
			await finish({ status: "done", outcome: "nothing", reason: "The message is gone." });
			return null;
		}
		const answer = await runSupportAgent({
			cfg,
			actor: agentActor(cfg.organization_id, run.organization_id, row.inbox),
			brandId: run.organization_id,
			conversationId: run.conversation_id,
			messageId: run.message_id,
			mode: "test",
			until,
			totalMs: TEST_LIMITS.totalMs,
			modelMs: TEST_LIMITS.modelMs,
		});
		// A slow answer is this conversation's; a wrong key or no credit is everyone's.
		if (answer.error && answer.error.code !== "ai_timeout") {
			await finish({ status: "queued", claimed_at: null });
			return answer.error;
		}
		await finish({
			...runFields(answer),
			outcome: answer.outcome,
			cost_usd: costOf(price, answer.tokens),
		});
		return null;
	} catch (error) {
		await reportError(error);
		await finish({
			status: "done",
			outcome: "handed_over",
			cause: "failed",
			reason: "something failed on our side",
		});
		return null;
	}
}

export async function stopTest(actor: InboxActor, id: string, now = Date.now()) {
	await testFor(actor, id);
	await setTest(id, { status: "stopped", stopped_why: "You stopped it." }, now);
	return testView(actor, id);
}

const totals = (rows: Pick<AiRunRow, "status" | "outcome" | "mark" | "cost_usd">[]) => {
	const done = rows.filter((x) => x.status === "done");
	return {
		conversations: rows.length,
		done: done.length,
		/** Would have answered on its own. */
		answered: done.filter((x) => x.outcome === "answered").length,
		handed_over: done.filter((x) => x.outcome === "handed_over").length,
		/** Nothing to answer ("thanks!", only files). */
		nothing: done.filter((x) => x.outcome === "nothing").length,
		marked_good: done.filter((x) => x.mark === "good").length,
		marked_bad: done.filter((x) => x.mark === "bad").length,
		spent_usd: done.reduce((n, x) => n + (x.cost_usd ?? 0), 0),
	};
};

type TestRow = typeof t.$inferSelect;
const headOf = (x: TestRow) => ({
	id: x.id,
	status: x.status as "running" | "done" | "stopped",
	stopped_why: x.stopped_why,
	rerun_of: x.rerun_of,
	model: x.model,
	limit_usd: x.limit_usd,
	estimate_usd: x.estimate_usd,
	created_at: x.created_at,
});

/** A test with each conversation: what the agent would have said and what the person said. */
export async function testView(actor: InboxActor, id: string) {
	const test = await testFor(actor, id);
	const [rows, before] = await Promise.all([
		db
			.select({ run: r, subject: c.subject })
			.from(r)
			.innerJoin(c, eq(c.id, r.conversation_id))
			.where(and(eq(r.test_id, id), readableRuns(actor)))
			.orderBy(asc(r.position)),
		test.rerun_of
			? db
					.select()
					.from(r)
					.where(and(eq(r.test_id, test.rerun_of), readableRuns(actor)))
			: [],
	]);
	return {
		...headOf(test),
		summary: totals(rows.map((x) => x.run)),
		/** The test it repeats. */
		before: test.rerun_of && before.length ? totals(before) : null,
		runs: rows.map(({ run, subject }) => {
			const old = before.find((b) => b.message_id === run.message_id);
			return {
				...runView(run, actor.masked),
				subject: actor.masked ? maskDigits(subject) : subject,
				before: old
					? { outcome: old.outcome, mark: old.mark as "good" | "bad" | null }
					: null,
			};
		}),
	};
}

export async function listTests(actor: InboxActor, limit = 10) {
	const org = await organizationOf(actor.organizationId);
	const tests = await db
		.select()
		.from(t)
		.where(eq(t.organization_id, org))
		.orderBy(desc(t.created_at))
		.limit(Math.min(limit, 50));
	if (!tests.length) return [];
	const runs = await db
		.select({
			test: r.test_id,
			status: r.status,
			outcome: r.outcome,
			mark: r.mark,
			cost_usd: r.cost_usd,
		})
		.from(r)
		.where(
			and(
				inArray(
					r.test_id,
					tests.map((x) => x.id),
				),
				readableRuns(actor),
			),
		);
	return tests.map((x) => ({
		...headOf(x),
		summary: totals(runs.filter((y) => y.test === x.id)),
	}));
}

const markInput = z.object({
	mark: z.enum(["good", "bad"]).nullable(),
	note: z.string().trim().max(500).nullable().optional(),
});

/** Someone on the team says whether an answer (a test's or a live one) was right. */
export async function markRun(
	actor: InboxActor,
	id: string,
	raw: unknown,
	userId: string | null,
	now = Date.now(),
) {
	const v = markInput.parse(raw ?? {});
	const [row] = await db
		.update(r)
		.set({
			mark: v.mark,
			mark_note: v.mark ? (v.note ?? null) : null,
			marked_by: v.mark ? userId : null,
			updated_at: iso(now),
		})
		.where(and(eq(r.id, id), eq(r.status, "done"), readableRuns(actor)))
		.returning();
	if (!row) throw notFound("Answer");
	return runView(row, actor.masked);
}
