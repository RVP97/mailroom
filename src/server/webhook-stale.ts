import { sql } from "drizzle-orm";
import { AI_ID } from "./ai-agent";
import { db } from "./db";
import { iso } from "./time";

/**
 * Retries of `inbox.message.received` that no longer matter, for endpoints with
 * skip_stale_retries on. An outage otherwise ends in one late delivery per message, all about a
 * conversation someone already answered. Unsure means not stale: a question nobody answered must
 * still arrive.
 */

/** "replied": the team answered after it. "resolved": the conversation is, now. "newer_message":
 * a later message of the conversation reached this endpoint, or is still on its way to it. */
export type SkipReason = "replied" | "resolved" | "newer_message";

export const STALE_EVENT = "inbox.message.received";

interface Retry {
	id: string;
	webhook_id: string;
	payload: string;
	/** When Mailroom took the message in: a reply after it could have been about it. */
	created_at: string;
}

function conversationOf(payload: string): string | null {
	const id = JSON.parse(payload)?.data?.conversation_id;
	return typeof id === "string" ? id : null;
}

/**
 * Which of these retries to skip, and why: two queries however many there are. Throws when it
 * can't tell; the caller then sends them.
 */
export async function staleRetries(retries: Retry[], now: number) {
	const stale = new Map<string, SkipReason>();
	const about = retries.flatMap((r) => {
		const conversation = conversationOf(r.payload);
		return conversation ? [{ ...r, conversation }] : [];
	});
	if (!about.length) return stale;
	const conversations = JSON.stringify([...new Set(about.map((r) => r.conversation))]);
	const hooks = JSON.stringify([...new Set(about.map((r) => r.webhook_id))]);
	const since = about.map((r) => r.created_at).sort()[0] as string;
	const [states, newest] = await Promise.all([
		// Only what reached the customer is a reply: not a draft, one still waiting to go (send
		// later, the undo window, a paused brand), one that failed, or the AI's own answer that
		// nobody on the team approved.
		db.all<{ id: string; status: string; replied_at: string | null }>(sql`
			SELECT c.id AS id, c.status AS status, max(
				coalesce((
					SELECT max(r.sent_at) FROM conversation_replies AS r JOIN emails AS e ON e.id = r.email_id
					WHERE r.conversation_id = c.id AND r.status = 'sent' AND r.sent_at <= ${iso(now)}
						AND e.status NOT IN ('queued', 'scheduled', 'sending', 'failed', 'canceled', 'suppressed')
						AND NOT (r.author_id IS ${AI_ID} AND r.sent_by IS NULL)
				), ''),
				coalesce((
					SELECT max(m.created_at) FROM chat_messages AS m
					WHERE m.conversation_id = c.id AND m.author IN ('person', 'agent', 'api')
						AND (m.delivery IS NULL OR m.delivery = 'sent')
						AND NOT (m.author_id IS ${AI_ID} AND m.sent_by IS NULL)
				), '')
			) AS replied_at
			FROM conversations AS c WHERE c.id IN (SELECT value FROM json_each(${conversations}))`),
		// By when Mailroom took them in, not by the messages' own dates: whoever got the later
		// delivery could already read the earlier message.
		db.all<{ webhook_id: string; conversation: string; at: string }>(sql`
			SELECT d.webhook_id AS webhook_id, json_extract(d.payload, '$.data.conversation_id') AS conversation,
				max(d.created_at) AS at
			FROM webhook_deliveries AS d
			WHERE d.webhook_id IN (SELECT value FROM json_each(${hooks})) AND d.created_at > ${since}
				AND d.event_type = ${STALE_EVENT} AND d.status IN ('pending', 'delivered')
				AND json_extract(d.payload, '$.data.conversation_id') IN (SELECT value FROM json_each(${conversations}))
			GROUP BY 1, 2`),
	]);
	const stateOf = new Map(states.map((s) => [s.id, s]));
	const newestOf = new Map(newest.map((n) => [`${n.webhook_id} ${n.conversation}`, n.at]));
	for (const r of about) {
		const state = stateOf.get(r.conversation);
		// Strictly after: an inbox rule's automatic reply has the very time of its message.
		if ((state?.replied_at ?? "") > r.created_at) stale.set(r.id, "replied");
		else if (state?.status === "resolved") stale.set(r.id, "resolved");
		else if ((newestOf.get(`${r.webhook_id} ${r.conversation}`) ?? "") > r.created_at)
			stale.set(r.id, "newer_message");
	}
	return stale;
}
