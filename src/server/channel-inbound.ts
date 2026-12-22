import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { indexMessage } from "./message-index";
import { iso } from "./time";

/**
 * A customer's line from WhatsApp, Telegram or the customer portal: into its conversation (a new
 * one, or theirs again, reopened) and on through what an email or a website chat goes through:
 * the open tabs and the team's alerts, the inbox's rules, round robin and SLA, the webhooks and
 * the automations. The AI agent doesn't answer on these channels by itself.
 */

const c = schema.conversations;
const cm = schema.chatMessages;
type Conversation = typeof c.$inferSelect;

export const conversationId = () => `conv_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

/** The inbox these channels' conversations go to: the brand's first. */
export async function firstInbox(brandId: string) {
	const row = await db
		.select({ id: schema.inboxes.id })
		.from(schema.inboxes)
		.where(eq(schema.inboxes.organization_id, brandId))
		.limit(1)
		.get();
	return row?.id ?? null;
}

export async function customerLine(
	o: {
		/** The conversation it goes in, or the new one it starts. */
		to:
			| Conversation
			| (Pick<
					typeof c.$inferInsert,
					"id" | "organization_id" | "inbox_id" | "channel" | "subject" | "contact"
			  > &
					Partial<typeof c.$inferInsert>);
		created: boolean;
		text: string;
		/** Their name, or their address when that's all there is. */
		from: string;
		/** What rules see: "chat" for the portal, whose tickets can be emails (and an email's
		 * automatic answer isn't for someone writing in the portal). */
		channel: string;
		/** The provider's id of the message: a line is kept once for each. */
		client_id?: string | null;
		/** What else changes on a conversation that goes on. */
		set?: Partial<typeof c.$inferInsert>;
	},
	now = Date.now(),
) {
	const at = iso(now);
	const text = o.text.trim().slice(0, 8000);
	const snippet = text.replace(/\s+/g, " ").slice(0, 180);
	const x = o.to;
	const inboxId = x.inbox_id ?? null;
	if (o.client_id) {
		const again = await db
			.select({ id: cm.id })
			.from(cm)
			.where(and(eq(cm.conversation_id, x.id), eq(cm.client_id, o.client_id)))
			.get();
		if (again) return { conversation_id: x.id, message_id: again.id };
	}
	const line: typeof cm.$inferInsert = {
		id: `cm_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
		organization_id: x.organization_id,
		conversation_id: x.id,
		inbox_id: inboxId,
		author: "visitor",
		author_id: null,
		author_name: o.from,
		text,
		via: "widget",
		client_id: o.client_id ?? null,
		created_at: at,
	};
	await db.batch([
		o.created
			? db.insert(c).values({
					...(x as typeof c.$inferInsert),
					status: "open",
					messages: 1,
					snippet,
					last_message_at: at,
					last_inbound_at: at,
					created_at: at,
					updated_at: at,
				})
			: db
					.update(c)
					.set({
						...o.set,
						inbox_id: inboxId,
						messages: sql`${c.messages} + 1`,
						status: "open",
						resolved_at: null,
						snoozed_until: null,
						snippet,
						last_message_at: sql`max(${c.last_message_at}, ${at})`,
						last_inbound_at: sql`max(coalesce(${c.last_inbound_at}, ''), ${at})`,
						updated_at: at,
					})
					.where(eq(c.id, x.id)),
		db.insert(cm).values(line),
	]);

	await indexMessage("chat", line.id);
	// It's saved: from here on nothing may make the provider send it again.
	try {
		await tell(x, line, o, text, snippet, now);
	} catch (error) {
		console.error("channels: after a customer's line", error);
		const { reportError } = await import("./sentry");
		await reportError(error);
	}
	return { conversation_id: x.id, message_id: line.id };
}

async function tell(
	x: Parameters<typeof customerLine>[0]["to"],
	line: typeof cm.$inferInsert,
	o: { created: boolean; from: string; channel: string },
	text: string,
	snippet: string,
	now: number,
) {
	const channel = o.channel;
	const subject = x.subject ?? "";
	const [{ pushToRoom }, { teamLines, linesFor }, { notifyInboxChange }, { onInbound }, conv] =
		await Promise.all([
			import("./chat-room"),
			import("./chat"),
			import("./inbox-live"),
			import("./inbox-workflow"),
			import("./conversations"),
		]);
	const saved = await db.select().from(cm).where(eq(cm.id, line.id)).get();
	if (saved) {
		const [[team], [theirs]] = await Promise.all([
			teamLines([saved], now),
			linesFor("visitor", [saved], now),
		]);
		await pushToRoom(
			x.id,
			{ type: "message", message: theirs },
			{ type: "message", message: team },
		);
	}
	if (x.status === "resolved") await pushToRoom(x.id, { type: "conversation", status: "open" });
	await notifyInboxChange(x.organization_id, {
		kind: "chat",
		conversation_id: x.id,
		channel,
		subject,
		contact: o.from,
		unread: true,
	});
	// "Sofia <wa:52…>"; the portal knows who writes by their email, whoever opened the ticket.
	const from = o.from.includes("@") ? o.from : (x.contact ?? o.from);
	await onInbound(
		x.id,
		{
			messageId: null,
			from,
			to: [],
			subject,
			text,
			attachments: 0,
			channel,
			created: o.created,
			flags: null,
			at: now,
			topic: null,
		},
		now,
	);
	const about = {
		id: x.id,
		organization_id: x.organization_id,
		inbox_id: x.inbox_id ?? null,
		subject,
	};
	const summary = {
		message_id: line.id,
		channel,
		from,
		received_at: iso(now),
		snippet,
		attachments: 0,
	};
	if (o.created) await conv.inboxEvent(about, "inbox.conversation.created", summary, now);
	await conv.inboxEvent(about, "inbox.message.received", summary, now);
}
