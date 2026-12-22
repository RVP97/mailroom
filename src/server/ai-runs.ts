import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { maskDigits } from "../lib/permissions";
import type { AgentAnswer } from "./ai-agent";
import { searchWords } from "./ai-search";
import { batch, db, schema } from "./db";
import { retrying } from "./db/retry";
import { notFound } from "./errors";
import type { InboxActor } from "./inboxes";
import { reportError } from "./sentry";
import { iso } from "./time";

/**
 * What the AI agent did with each message: its answer, what it rests on, what it looked up, why a
 * person got it. The team sees it beside the conversation, and what nothing answered becomes the
 * list of articles worth writing.
 */

const r = schema.aiRuns;
const c = schema.conversations;
export type AiRunRow = typeof r.$inferSelect;
export type RunOutcome = "answered" | "drafted" | "handed_over" | "nothing";

/** An answer as ai_runs keeps it. */
export const runFields = (a: AgentAnswer) => ({
	status: "done",
	cause: a.cause,
	reason: a.reason.slice(0, 500) || null,
	question: a.question.slice(0, 4000) || null,
	reply: a.reply.slice(0, 8000) || null,
	sources: a.sources,
	steps: a.steps,
	model: a.model,
	input_tokens: a.tokens.input,
	output_tokens: a.tokens.output,
	cost_usd: a.cost,
	ms: a.ms,
	gap: a.gap,
});

/** Keeps a live run. Never throws: the answer already went, or the note is already there. */
export async function saveRun(
	x: { brandId: string; conversationId: string; messageId: string },
	a: AgentAnswer,
	o: { outcome: RunOutcome; itemId?: string | null; toldCustomer?: boolean; now: number },
) {
	try {
		const row = {
			id: `run_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
			organization_id: x.brandId,
			conversation_id: x.conversationId,
			message_id: x.messageId,
			...runFields(a),
			outcome: o.outcome,
			item_id: o.itemId ?? null,
			told_customer: o.toldCustomer ?? false,
			created_at: iso(o.now),
			updated_at: iso(o.now),
		};
		await retrying(async () => db.insert(r).values(row).onConflictDoNothing());
		// The reply or the note already told open tabs; this one brings what it rests on.
		const { notifyInboxChange } = await import("./inbox-live");
		await notifyInboxChange(x.brandId, {
			kind: "updated",
			conversation_id: x.conversationId,
		});
	} catch (error) {
		await reportError(error);
	}
}

/** Whether the customer was told a person will answer, since `since`. */
export async function toldCustomer(conversationId: string, since: string) {
	const row = await db
		.select({ id: r.id })
		.from(r)
		.where(
			and(
				eq(r.conversation_id, conversationId),
				eq(r.told_customer, true),
				gte(r.created_at, since),
			),
		)
		.limit(1)
		.get();
	return !!row;
}

/** A run for the team. `masked`: someone who sees digits dotted. */
export function runView(row: AiRunRow, masked = false) {
	const show = <T extends string | null>(s: T): T => (masked && s ? maskDigits(s) : s) as T;
	return {
		id: row.id,
		conversation_id: row.conversation_id,
		message_id: row.message_id,
		status: row.status as "queued" | "running" | "done",
		outcome: row.outcome as RunOutcome | null,
		cause: row.cause,
		reason: show(row.reason),
		question: show(row.question),
		person_answer: show(row.person_answer),
		reply: show(row.reply),
		item_id: row.item_id,
		told_customer: row.told_customer,
		sources: (row.sources ?? []).map(({ id, kind, ref, title, url, public: open, cited }) => ({
			id,
			kind,
			ref,
			title,
			url,
			public: open,
			cited,
		})),
		steps: (row.steps ?? []).map((s) => ({
			...s,
			input: show(s.input),
			result: show(s.result),
		})),
		model: row.model,
		tokens: { input: row.input_tokens, output: row.output_tokens },
		cost_usd: row.cost_usd,
		ms: row.ms,
		mark: row.mark as "good" | "bad" | null,
		mark_note: row.mark_note,
		created_at: row.created_at,
	};
}

type Reader = Pick<InboxActor, "brands" | "inboxIds" | "masked">;

/** Runs of conversations this person can open. */
export function readableRuns(actor: Reader) {
	if (!actor.brands.length || actor.inboxIds?.length === 0) return sql`0`;
	return and(
		inArray(r.organization_id, actor.brands.slice(0, 40)),
		actor.inboxIds
			? inArray(
					r.conversation_id,
					db
						.select({ id: c.id })
						.from(c)
						.where(inArray(c.inbox_id, actor.inboxIds.slice(0, 40))),
				)
			: undefined,
	);
}

/** What the agent did in a conversation, newest first (tests aren't part of it). */
export async function conversationRuns(actor: Reader, conversationId: string, limit = 5) {
	const rows = await db
		.select()
		.from(r)
		.where(and(eq(r.conversation_id, conversationId), isNull(r.test_id), readableRuns(actor)))
		.orderBy(desc(r.created_at))
		.limit(limit);
	return rows.map((x) => runView(x, actor.masked));
}

// ── What it couldn't answer ──────────────────────────────────────────────────

const GAP_DAYS = 90;

type Gap = { id: string; ids: string[]; words: Set<string>; question: string; at: string };

/** The same question in other words: half of the words in common, or one inside the other. */
function alike(a: Set<string>, b: Set<string>) {
	if (!a.size || !b.size) return false;
	const common = [...a].filter((w) => b.has(w)).length;
	const least = Math.min(a.size, b.size);
	return common / (a.size + b.size - common) >= 0.5 || (least >= 2 && common === least);
}

/** Questions nothing answered, the same ones together, most asked first. */
async function gapGroups(actor: Reader, now: number) {
	const rows = await db
		.select({
			id: r.id,
			gap: r.gap,
			brand: r.organization_id,
			conversation: r.conversation_id,
			message: r.message_id,
			at: r.created_at,
		})
		.from(r)
		.where(
			and(
				readableRuns(actor),
				isNotNull(r.gap),
				isNull(r.gap_closed_at),
				gte(r.created_at, iso(now - GAP_DAYS * 86_400_000)),
				// Asked again since (a new article, other instructions) and answered: not a gap.
				sql`NOT EXISTS (SELECT 1 FROM ai_runs later WHERE later.conversation_id = ${r.conversation_id}
					AND later.message_id IS ${r.message_id} AND later.status = 'done'
					AND later.gap IS NULL AND later.outcome <> 'nothing' AND later.created_at > ${r.created_at})`,
			),
		)
		.orderBy(desc(r.created_at))
		.limit(500);
	const groups: (Gap & { brand: string; conversations: Set<string> })[] = [];
	for (const x of rows) {
		const words = new Set(searchWords(x.gap ?? ""));
		const g = groups.find((y) => y.brand === x.brand && alike(y.words, words));
		if (g) {
			g.ids.push(x.id);
			g.conversations.add(x.conversation);
		} else
			groups.push({
				id: x.id,
				ids: [x.id],
				words,
				question: x.gap ?? "",
				at: x.at,
				brand: x.brand,
				conversations: new Set([x.conversation]),
			});
	}
	return groups.sort(
		(a, b) => b.conversations.size - a.conversations.size || b.at.localeCompare(a.at),
	);
}

export async function agentGaps(actor: Reader, now = Date.now(), limit = 20) {
	const groups = (await gapGroups(actor, now)).slice(0, limit);
	return groups.map((g) => ({
		id: g.id,
		question: actor.masked ? maskDigits(g.question) : g.question,
		brand_id: g.brand,
		/** Conversations it came up in. */
		times: g.conversations.size,
		conversations: [...g.conversations].slice(0, 5),
		last_at: g.at,
	}));
}

/** Takes a question, and the ones grouped with it, off the list. */
export async function closeGap(actor: Reader, id: string, now = Date.now()) {
	const g = (await gapGroups(actor, now)).find((x) => x.ids.includes(id));
	if (!g) {
		// Closed a moment ago (a second click): the same answer.
		const known = await db
			.select({ id: r.id })
			.from(r)
			.where(and(eq(r.id, id), isNotNull(r.gap), readableRuns(actor)))
			.get();
		if (known) return { closed: 0 };
		throw notFound("Question");
	}
	const at = iso(now);
	const parts = Array.from({ length: Math.ceil(g.ids.length / 90) }, (_, i) =>
		g.ids.slice(i * 90, (i + 1) * 90),
	);
	await batch(
		parts.map((ids) =>
			db.update(r).set({ gap_closed_at: at, updated_at: at }).where(inArray(r.id, ids)),
		),
	);
	return { closed: g.conversations.size };
}
