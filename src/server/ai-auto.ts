import { waitUntil } from "cloudflare:workers";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { type AiAutoMode, buildContext, callLlm, getAiSettings } from "./ai";
import { DATA_RULE, jsonIn } from "./ai-prompt";
import { db, schema } from "./db";
import { ApiError } from "./errors";
import type { InboxActor } from "./inboxes";
import { organizationOf } from "./org-aws";
import { reportError } from "./sentry";
import { iso } from "./time";

/**
 * Automatic drafts and replies (Settings → General, "Automatic replies"): after an email or a
 * chat message came in and the inbox's rules ran, the AI writes a draft for the team, or answers
 * when the Help Center covers the question and hands the rest over with a note.
 *
 * People come first: it stays quiet when someone has the conversation or answered lately, and
 * looks again right before it sends. Nobody reads what it sends, so its prompt has nothing only
 * the team may know (buildContext, reader "customer").
 */

const AI_ID = "ai-assistant";
const AI_NAME = "AI Assistant";

export const AUTO_LIMITS = {
	/** Answers in a row without a person: past these, a person takes over. */
	replies: 5,
	/** After someone on the team wrote, the AI doesn't answer for this long. */
	quietHours: 24,
	/** A Worker gets about 30 seconds after its response; the model gets what's left of these. */
	totalMs: 25_000,
	modelMs: 20_000,
};

export type AutoOutcome =
	| { did: "nothing"; why: string }
	| { did: "draft" | "reply" }
	| { did: "handed_over"; why: string };

const nothing = (why: string): AutoOutcome => ({ did: "nothing", why });

/** Runs maybeAutoRespond once the response is out: a visitor or SNS never waits for the model. */
export function autoRespondLater(
	brandId: string,
	conversationId: string,
	messageId: string,
	now = Date.now(),
) {
	const work = maybeAutoRespond(brandId, conversationId, messageId, { now });
	try {
		waitUntil(work);
	} catch {
		// Outside a request: it runs on its own (it never rejects).
	}
}

/** The newest thing the customer wrote, by email or in the chat. */
async function newestInbound(conversationId: string) {
	const re = schema.receivedEmails;
	const cm = schema.chatMessages;
	const [email, line] = await Promise.all([
		db
			.select({ id: re.id, at: re.created_at })
			.from(re)
			.where(eq(re.conversation_id, conversationId))
			.orderBy(desc(re.created_at), desc(re.id))
			.limit(1)
			.get(),
		db
			.select({ id: cm.id, at: cm.created_at })
			.from(cm)
			.where(and(eq(cm.conversation_id, conversationId), eq(cm.author, "visitor")))
			.orderBy(desc(cm.created_at), desc(cm.id))
			.limit(1)
			.get(),
	]);
	if (!email || !line) return email ?? line ?? null;
	return email.at > line.at ? email : line;
}

/**
 * When the team last wrote (null: never), and how many answers the AI has sent since. An AI draft
 * a person sent is the person's; a rule's automatic answer is nobody's; Mailroom's own chat line
 * ("Connecting you with someone…") promises a person, so it counts as the team.
 */
async function teamActivity(conversationId: string) {
	const rp = schema.conversationReplies;
	const cm = schema.chatMessages;
	const [replies, lines] = await Promise.all([
		db
			.select({
				type: rp.author_type,
				id: rp.author_id,
				name: rp.author_name,
				sent_by: rp.sent_by,
				status: rp.status,
				sent_at: rp.sent_at,
				updated_at: rp.updated_at,
			})
			.from(rp)
			.where(
				and(
					eq(rp.conversation_id, conversationId),
					inArray(rp.status, ["sent", "sending"]),
				),
			)
			.orderBy(desc(rp.updated_at))
			.limit(50),
		db
			.select({ type: cm.author, id: cm.author_id, sent_by: cm.sent_by, at: cm.created_at })
			.from(cm)
			.where(and(eq(cm.conversation_id, conversationId), ne(cm.author, "visitor")))
			.orderBy(desc(cm.created_at))
			.limit(50),
	]);
	const all = [
		...replies
			.filter((r) => !(r.type === "api" && !r.id && r.name === "Rules"))
			.map((r) => ({
				at: r.sent_at ?? r.updated_at,
				ai: r.id === AI_ID && !r.sent_by && r.status === "sent",
			})),
		...lines.map((l) => ({ at: l.at, ai: l.id === AI_ID && !l.sent_by })),
	].sort((a, b) => b.at.localeCompare(a.at));
	const person = all.findIndex((x) => !x.ai);
	return {
		personAt: person < 0 ? null : (all[person]?.at ?? null),
		automatic: person < 0 ? all.length : person,
	};
}

/**
 * Whether round robin gave it to whoever has it: with it on, every conversation has someone the
 * moment it arrives, before anyone looked. A person's choice, a rule's or a claim isn't this.
 */
async function onlyByTurn(x: typeof schema.conversations.$inferSelect) {
	if (x.claimed_until) return false;
	const { ROUND_ROBIN } = await import("./inbox-workflow");
	const ia = schema.inboxActivity;
	const last = await db
		.select({ type: ia.actor_type, detail: ia.detail })
		.from(ia)
		.where(and(eq(ia.conversation_id, x.id), eq(ia.action, "conversation.assigned")))
		.orderBy(desc(ia.created_at))
		.limit(1)
		.get();
	const detail = last?.detail as { to?: string; by?: string } | null | undefined;
	return last?.type === "system" && detail?.by === ROUND_ROBIN && detail.to === x.assignee_name;
}

/**
 * Why the AI must leave this conversation alone right now; null: it may go on. Read fresh each
 * time: before asking the model, and again before anything it wrote is saved or sent.
 */
async function standDown(
	conversationId: string,
	messageId: string,
	mode: AiAutoMode,
	now: number,
): Promise<string | null> {
	const { holderOf } = await import("./inbox-workflow");
	const [x, newest, team] = await Promise.all([
		db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, conversationId))
			.get(),
		newestInbound(conversationId),
		teamActivity(conversationId),
	]);
	if (!x) return "gone";
	if (x.held_at) return "held";
	if (x.status !== "open") return "resolved";
	if (x.snoozed_until && x.snoozed_until > iso(now)) return "snoozed";
	if (holderOf(x, now) && !(await onlyByTurn(x))) return "assigned";
	// Each message has its own run: the newest one's answers them all.
	if (newest?.id !== messageId) return "newer_message";
	if (team.personAt) {
		// A draft is only for the team: it waits just for a reply to this very message.
		const quietSince =
			mode === "reply" ? iso(now - AUTO_LIMITS.quietHours * 3_600_000) : newest.at;
		if (team.personAt >= quietSince) return "person_replied";
	}
	return null;
}

/** Tells the team it's theirs, with the draft if there's one. The same note isn't left twice. */
async function handOver(
	actor: InboxActor,
	conversationId: string,
	why: string,
	draft: string | null,
	now: number,
): Promise<AutoOutcome> {
	const [{ saveDraft }, { addNote }] = await Promise.all([
		import("./conversations"),
		import("./inbox-workflow"),
	]);
	const nt = schema.conversationNotes;
	const text = `AI Assistant handed this to the team: ${why}`;
	const [x, last] = await Promise.all([
		db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, conversationId))
			.get(),
		db
			.select({ text: nt.text })
			.from(nt)
			.where(and(eq(nt.conversation_id, conversationId), eq(nt.author_id, AI_ID)))
			.orderBy(desc(nt.created_at))
			.limit(1)
			.get(),
	]);
	if (!x) return nothing("gone");
	if (last?.text !== text) await addNote(actor, x, { text }, now);
	if (draft) await saveDraft(actor, conversationId, { text: draft }, { now });
	return { did: "handed_over", why };
}

const messageOf = (error: unknown) =>
	error instanceof ApiError ? error.message : "something failed on our side";

/**
 * Answers `messageId` (a received email's id or a chat line's), drafts an answer, or hands the
 * conversation to the team, as the organization set. Never throws.
 */
export async function maybeAutoRespond(
	brandId: string,
	conversationId: string,
	messageId: string,
	o: { now?: number; timeoutMs?: number } = {},
): Promise<AutoOutcome> {
	const started = Date.now();
	/** `now`, moved on by the time this has taken: an answer is never dated before its question. */
	const clock = () => (o.now ?? started) + (Date.now() - started);
	try {
		const orgId = await organizationOf(brandId);
		const cfg = await getAiSettings(orgId);
		if (!cfg?.api_key_encrypted || cfg.auto_mode === "off") return nothing("off");
		const mode = cfg.auto_mode as AiAutoMode;

		const before = await standDown(conversationId, messageId, mode, clock());
		if (before) return nothing(before);
		const row = await db
			.select({ inbox_id: schema.conversations.inbox_id })
			.from(schema.conversations)
			.where(eq(schema.conversations.id, conversationId))
			.get();
		const actor: InboxActor = {
			organizationId: orgId,
			brands: [brandId],
			inboxIds: row?.inbox_id ? [row.inbox_id] : null,
			type: "agent",
			id: AI_ID,
			name: AI_NAME,
			reader: `agent:${AI_ID}`,
			permissions: new Set(["read", "draft", "send", "notes", "triage"]),
			sendScope: "replies",
			masked: false,
		};
		if (
			mode === "reply" &&
			(await teamActivity(conversationId)).automatic >= AUTO_LIMITS.replies
		)
			return await handOver(
				actor,
				conversationId,
				`it already answered ${AUTO_LIMITS.replies} times without a person, so it stopped.`,
				null,
				clock(),
			);

		const ctx = await buildContext(actor, conversationId, { reader: "customer" });
		// Only files: nothing it can read.
		if (!ctx.question) return nothing("no_text");

		let raw: string;
		try {
			raw = await callLlm(
				cfg,
				[
					{
						role: "system",
						content: [
							"You are an automated support agent. A customer reads your reply as it is: nobody checks it first.",
							DATA_RULE,
							"Answer only from the help articles, saved replies and action results given. Set confident to true only when they directly answer the question without guessing. Set it to false when the customer asks for a person, is upset, or needs something done or decided.",
							"Write the reply in the customer's language, brief and in plain sentences.",
							'Respond with JSON only: {"confident":boolean,"reply":"the answer for the customer","reason":"brief internal reason"}',
							cfg.system_prompt ? `Brand instructions:\n${cfg.system_prompt}` : null,
						]
							.filter(Boolean)
							.join("\n\n"),
					},
					{
						role: "user",
						content: [
							ctx.subject,
							ctx.customerSummary,
							ctx.kbSnippets || "(No help article matches.)",
							ctx.savedSnippets,
							`The conversation, oldest first:\n${ctx.transcript}`,
						]
							.filter(Boolean)
							.join("\n\n"),
					},
				],
				{
					maxTokens: 700,
					temperature: 0.2,
					timeoutMs:
						o.timeoutMs ??
						Math.min(
							AUTO_LIMITS.modelMs,
							Math.max(1000, AUTO_LIMITS.totalMs - (Date.now() - started)),
						),
				},
			);
		} catch (error) {
			// callLlm reported it already.
			const now = clock();
			const since = await standDown(conversationId, messageId, mode, now);
			if (since) return nothing(since);
			return await handOver(
				actor,
				conversationId,
				`it couldn't answer. ${messageOf(error)}`,
				null,
				now,
			);
		}

		const answer = jsonIn(raw);
		const reply = typeof answer?.reply === "string" ? answer.reply.trim() : "";
		const reason =
			typeof answer?.reason === "string"
				? answer.reason.replace(/\s+/g, " ").trim().slice(0, 300)
				: "";

		// The model took a while: a person, a rule or the customer may have moved on since.
		const now = clock();
		const since = await standDown(conversationId, messageId, mode, now);
		if (since) return nothing(since);
		if (!reply)
			return await handOver(
				actor,
				conversationId,
				answer && reason ? reason : "it couldn't write a usable answer.",
				null,
				now,
			);

		const { saveDraft, sendReply } = await import("./conversations");
		if (mode === "draft") {
			await saveDraft(actor, conversationId, { text: reply }, { now });
			return { did: "draft" };
		}
		if (answer?.confident !== true)
			return await handOver(
				actor,
				conversationId,
				reason || "it wasn't sure of the answer.",
				reply,
				now,
			);
		const { sender } = await import("./inbox-api");
		try {
			await sendReply(
				actor,
				conversationId,
				{ text: reply },
				sender({ source: "agent" }),
				// The message's id: the same answer never goes in a chat twice.
				{ now, automatic: true, clientId: `ai:${messageId}` },
			);
			return { did: "reply" };
		} catch (error) {
			await reportError(error);
			return await handOver(
				actor,
				conversationId,
				`its answer wasn't sent, or not completely. ${messageOf(error)}`,
				null,
				now,
			);
		}
	} catch (error) {
		await reportError(error);
		return nothing("error");
	}
}
