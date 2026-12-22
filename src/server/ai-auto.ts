import { waitUntil } from "cloudflare:workers";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { type AiAutoMode, getAiSettings, type OrgAiRow } from "./ai";
import { type AgentAnswer, AI_ID, agentActor, runSupportAgent, withLinks } from "./ai-agent";
import { saveRun, toldCustomer } from "./ai-runs";
import { CHAT_LIMITS } from "./chat";
import { isExternalChannel } from "./chat-delivery";
import { db, schema } from "./db";
import { ApiError } from "./errors";
import type { InboxActor } from "./inboxes";
import { organizationOf } from "./org-aws";
import { reportError } from "./sentry";
import { iso } from "./time";

/**
 * The AI agent, live (Settings → AI): after an email or a chat message came in and the inbox's
 * rules ran, it writes a draft for the team, or answers when what it knows covers the question and
 * hands the rest over with a note. How it finds and checks an answer is in ai-agent.ts.
 *
 * People come first: it stays quiet when someone has the conversation or answered lately, and
 * looks again right before it changes or sends anything. Nobody reads what it sends, so its prompt
 * has nothing only the team may know (buildContext, reader "customer").
 */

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
	const quietFrom = iso(now - AUTO_LIMITS.quietHours * 3_600_000);
	const [x, newest, team, told] = await Promise.all([
		db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, conversationId))
			.get(),
		newestInbound(conversationId),
		teamActivity(conversationId),
		mode === "reply" ? toldCustomer(conversationId, quietFrom) : false,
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
		if (team.personAt >= (mode === "reply" ? quietFrom : newest.at)) return "person_replied";
	}
	// The customer was told a person will answer: the next word is a person's.
	if (told) return "handed_over";
	return null;
}

/** Tells the team it's theirs, with the draft if there's one. The same note isn't left twice. */
async function handOver(
	actor: InboxActor,
	conversationId: string,
	why: string,
	draft: string | null,
	now: number,
): Promise<{ outcome: AutoOutcome; itemId: string | null }> {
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
			.select({ id: nt.id, text: nt.text })
			.from(nt)
			.where(and(eq(nt.conversation_id, conversationId), eq(nt.author_id, AI_ID)))
			.orderBy(desc(nt.created_at))
			.limit(1)
			.get(),
	]);
	if (!x) return { outcome: nothing("gone"), itemId: null };
	const note = last?.text === text ? last : await addNote(actor, x, { text }, now);
	const saved = draft ? await saveDraft(actor, conversationId, { text: draft }, { now }) : null;
	return { outcome: { did: "handed_over", why }, itemId: saved?.id ?? note.id };
}

/**
 * Tells the customer a person will answer, when the organization wrote what to say. Best effort:
 * the note for the team is there already.
 */
async function tellCustomer(
	actor: InboxActor,
	cfg: OrgAiRow,
	conversationId: string,
	messageId: string,
	now: number,
): Promise<boolean> {
	const text = cfg.handover_message?.trim();
	if (cfg.auto_mode !== "reply" || !text) return false;
	try {
		const [{ sendReply }, { sender }] = await Promise.all([
			import("./conversations"),
			import("./inbox-api"),
		]);
		await sendReply(actor, conversationId, { text }, sender({ source: "agent" }), {
			now,
			automatic: true,
			clientId: `ai-handover:${messageId}`,
		});
		return true;
	} catch (error) {
		await reportError(error);
		return false;
	}
}

/** The actions that changed something, for the note. */
const ranText = (a: AgentAnswer) =>
	`It already ran ${a.changed.join(", ")} for the customer: check it before doing it again.`;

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
		const mode = cfg.auto_mode as Exclude<AiAutoMode, "off">;

		const before = await standDown(conversationId, messageId, mode, clock());
		if (before) return nothing(before);
		const row = await db
			.select({ inbox_id: schema.conversations.inbox_id })
			.from(schema.conversations)
			.where(eq(schema.conversations.id, conversationId))
			.get();
		const actor = agentActor(orgId, brandId, row?.inbox_id ?? null);
		if (
			mode === "reply" &&
			(await teamActivity(conversationId)).automatic >= AUTO_LIMITS.replies
		)
			return (
				await handOver(
					actor,
					conversationId,
					`it already answered ${AUTO_LIMITS.replies} times without a person, so it stopped.`,
					null,
					clock(),
				)
			).outcome;

		const answer = await runSupportAgent({
			cfg,
			actor,
			brandId,
			conversationId,
			messageId,
			mode,
			totalMs: Math.max(1000, AUTO_LIMITS.totalMs - (Date.now() - started)),
			modelMs: AUTO_LIMITS.modelMs,
			timeoutMs: o.timeoutMs,
			stillFree: async () => !(await standDown(conversationId, messageId, mode, clock())),
		});
		if (answer.outcome === "nothing" && answer.reason === "no_text") return nothing("no_text");
		const keep = (done: Omit<Parameters<typeof saveRun>[2], "now">) =>
			saveRun({ brandId, conversationId, messageId }, answer, { ...done, now: clock() });

		// The model took a while: a person, a rule or the customer may have moved on since.
		const now = clock();
		const since = await standDown(conversationId, messageId, mode, now);
		if (since) {
			// What it already did can't be undone: whoever has it now must know.
			if (answer.changed.length && since !== "gone") {
				const { itemId } = await handOver(
					actor,
					conversationId,
					ranText(answer),
					null,
					now,
				);
				await keep({ outcome: "handed_over", itemId });
			}
			return nothing(since);
		}
		if (answer.outcome === "nothing") {
			await keep({ outcome: "nothing" });
			return nothing("no_answer_needed");
		}

		/** A person takes it: the note, the draft, and the word to the customer. */
		const toTeam = async (why: string, draft: string | null) => {
			const at = clock();
			const text = answer.changed.length ? `${why} ${ranText(answer)}` : why;
			const { outcome, itemId } = await handOver(actor, conversationId, text, draft, at);
			const told =
				outcome.did === "handed_over" &&
				(await tellCustomer(actor, cfg, conversationId, messageId, at));
			await keep({ outcome: "handed_over", itemId, toldCustomer: told });
			return outcome;
		};

		const { saveDraft, sendReply } = await import("./conversations");
		const { channel } = (await db
			.select({ channel: schema.conversations.channel })
			.from(schema.conversations)
			.where(eq(schema.conversations.id, conversationId))
			.get()) ?? { channel: "email" };
		const text = withLinks(answer, {
			markdown: !isExternalChannel(channel),
			max: channel === "email" ? undefined : CHAT_LIMITS.teamText,
		});
		if (mode === "draft") {
			if (!answer.reply) return await toTeam(answer.reason, null);
			const draft = await saveDraft(actor, conversationId, { text }, { now });
			await keep({ outcome: "drafted", itemId: draft.id });
			return { did: "draft" };
		}
		if (answer.outcome === "handed_over")
			return await toTeam(answer.reason, answer.reply || null);
		const { sender } = await import("./inbox-api");
		let sent: { id: string };
		try {
			sent = await sendReply(
				actor,
				conversationId,
				{ text },
				sender({ source: "agent" }),
				// The message's id: the same answer never goes in a chat twice.
				{ now, automatic: true, clientId: `ai:${messageId}` },
			);
		} catch (error) {
			await reportError(error);
			const why = `its answer wasn't sent, or not completely. ${messageOf(error)}`;
			const { outcome, itemId } = await handOver(actor, conversationId, why, null, now);
			answer.cause = "failed";
			answer.reason = why;
			await keep({ outcome: "handed_over", itemId });
			return outcome;
		}
		await keep({ outcome: "answered", itemId: sent.id });
		return { did: "reply" };
	} catch (error) {
		await reportError(error);
		return nothing("error");
	}
}
