import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { retrying } from "./db/retry";
import { baseUrl } from "./env";
import { ApiError, notFound, validation } from "./errors";
import type { InboxActor } from "./inboxes";
import { decryptSecret, encryptSecret, organizationOf } from "./org-aws";
import { iso } from "./time";
import { busyResponse, once, recentTimestamp } from "./webhook-receipts";

/**
 * Conversation <-> GitHub / Linear issue links + inbound webhook handlers:
 *  - Link any GitHub issue, Linear issue, or external ticket URL to an Inbox conversation.
 *  - Inbound POST /hooks/issues/:orgId/:provider verifies GitHub (X-Hub-Signature-256) or Linear
 *    (Linear-Signature) webhooks: when an issue is closed/completed, marks linked rows closed,
 *    posts an internal note on each linked conversation, and reopens it so support notifies the customer.
 *  - Inbound POST /hooks/slack/:orgId verifies X-Slack-Signature (v0=HMAC-SHA256) and routes
 *    replies in the thread of a conversation's alert back into Mailroom.
 */

export type IssueLinkRow = typeof schema.conversationIssues.$inferSelect;
export type IntegrationKind = "github" | "linear" | "slack" | "whatsapp";

const linkInput = z.object({
	url: z
		.string()
		.trim()
		.url("url: paste a valid GitHub, Linear, or issue URL")
		.refine((u) => /^https?:\/\//i.test(u), "url: must start with http:// or https://")
		.max(500),
	title: z.string().trim().max(200).optional(),
	reopen_on_close: z.boolean().optional(),
});

export function parseIssueUrl(rawUrl: string): {
	provider: "github" | "linear" | "url";
	external_id: string;
	defaultTitle: string;
} {
	const gh = /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(?:issues|pull)\/(\d+)/i.exec(rawUrl);
	if (gh?.[1] && gh[2]) {
		const ext = `${gh[1].toLowerCase()}#${gh[2]}`;
		return { provider: "github", external_id: ext, defaultTitle: `${gh[1]} #${gh[2]}` };
	}
	const lin = /^https?:\/\/linear\.app\/[^/\s]+\/issue\/([A-Z0-9]+-\d+)/i.exec(rawUrl);
	if (lin?.[1]) {
		const ext = lin[1].toUpperCase();
		return { provider: "linear", external_id: ext, defaultTitle: ext };
	}
	return {
		provider: "url",
		external_id: rawUrl.slice(0, 200),
		defaultTitle: rawUrl.slice(0, 80),
	};
}

/** The conversation, if this person or agent may see it: an id alone gives access to nothing. */
async function conversationSeenBy(actor: InboxActor, id: string) {
	const { conversationFor } = await import("./conversations");
	return (await conversationFor(actor, id)).c;
}

export async function listConversationIssues(actor: InboxActor, conversationId: string) {
	await conversationSeenBy(actor, conversationId);
	return db
		.select()
		.from(schema.conversationIssues)
		.where(eq(schema.conversationIssues.conversation_id, conversationId))
		.orderBy(desc(schema.conversationIssues.created_at));
}

export async function linkConversationIssue(
	actor: InboxActor,
	conversationId: string,
	raw: unknown,
	userId: string | null = null,
	now = Date.now(),
) {
	const v = linkInput.parse(raw ?? {});
	const parsed = parseIssueUrl(v.url);
	const conversation = await conversationSeenBy(actor, conversationId);
	const row: IssueLinkRow = {
		id: `isl_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
		organization_id: conversation.organization_id,
		conversation_id: conversation.id,
		provider: parsed.provider,
		external_id: parsed.external_id,
		title: v.title?.trim() || parsed.defaultTitle,
		url: v.url,
		status: "open",
		reopen_on_close: v.reopen_on_close ?? true,
		created_by: userId,
		created_at: iso(now),
		updated_at: iso(now),
	};
	await db.insert(schema.conversationIssues).values(row);
	return row;
}

export async function unlinkConversationIssue(
	actor: InboxActor,
	conversationId: string,
	id: string,
) {
	await conversationSeenBy(actor, conversationId);
	const [removed] = await db
		.delete(schema.conversationIssues)
		.where(
			and(
				eq(schema.conversationIssues.id, id),
				eq(schema.conversationIssues.conversation_id, conversationId),
			),
		)
		.returning({ id: schema.conversationIssues.id });
	if (!removed) throw notFound("Issue link");
	return { deleted: true, id: removed.id };
}

// ── Inbound webhook integration secrets ──────────────────────────────────────

export async function listOrgWebhookIntegrations(organizationId: string) {
	const org = await organizationOf(organizationId);
	const rows = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(eq(schema.orgWebhookIntegrations.organization_id, org));
	const base = baseUrl().replace(/\/$/, "");
	return (["github", "linear", "slack"] as const).map((kind) => {
		const row = rows.find((r) => r.kind === kind);
		return {
			kind,
			configured: Boolean(row?.secret_encrypted),
			secret_hint: row?.secret_hint ?? null,
			enabled: row?.enabled ?? false,
			webhook_url:
				kind === "slack"
					? `${base}/hooks/slack/${org}`
					: `${base}/hooks/issues/${org}/${kind}`,
			updated_at: row?.updated_at ?? null,
		};
	});
}

export async function saveOrgWebhookIntegration(
	organizationId: string,
	raw: {
		kind: IntegrationKind;
		secret?: string;
		enabled?: boolean;
		config?: Record<string, string>;
	},
	userId: string | null = null,
	now = Date.now(),
) {
	const org = await organizationOf(organizationId);
	const existing = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, org),
				eq(schema.orgWebhookIntegrations.kind, raw.kind),
			),
		)
		.get();
	let encrypted = existing?.secret_encrypted ?? null;
	let hint = existing?.secret_hint ?? null;
	if (raw.secret?.trim()) {
		if (raw.secret.trim().length < 6) throw validation("secret: must be at least 6 characters");
		encrypted = await encryptSecret(raw.secret.trim());
		hint = `…${raw.secret.trim().slice(-4)}`;
	}
	const row = {
		organization_id: org,
		kind: raw.kind,
		secret_encrypted: encrypted,
		secret_hint: hint,
		config: raw.config ?? existing?.config ?? null,
		enabled: raw.enabled ?? existing?.enabled ?? Boolean(encrypted),
		updated_by: userId,
		updated_at: iso(now),
	};
	await db
		.insert(schema.orgWebhookIntegrations)
		.values(row)
		.onConflictDoUpdate({
			target: [
				schema.orgWebhookIntegrations.organization_id,
				schema.orgWebhookIntegrations.kind,
			],
			set: row,
		});
	return {
		kind: row.kind,
		configured: Boolean(row.secret_encrypted),
		secret_hint: row.secret_hint,
		enabled: row.enabled,
	};
}

// ── Signature verification & inbound handlers ────────────────────────────────

async function hmacHex(secret: string, message: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
	return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEq(a: string, b: string) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/** POST /hooks/issues/:orgId/:provider (github | linear). */
export async function handleIssueWebhook(
	orgId: string,
	provider: "github" | "linear",
	request: Request,
	now = Date.now(),
): Promise<Response> {
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	const integration = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, orgId),
				eq(schema.orgWebhookIntegrations.kind, provider),
				eq(schema.orgWebhookIntegrations.enabled, true),
			),
		)
		.get();
	if (!integration?.secret_encrypted) return new Response("Not configured", { status: 404 });

	const rawBody = await request.text();
	const secret = await decryptSecret(integration.secret_encrypted);
	const expected = await hmacHex(secret, rawBody);
	const got =
		provider === "github"
			? (request.headers.get("x-hub-signature-256") ?? "")
					.replace(/^sha256=/i, "")
					.toLowerCase()
			: (request.headers.get("linear-signature") ?? "").toLowerCase();
	if (!got || !safeEq(expected, got)) return new Response("Invalid signature", { status: 401 });

	let payload: Record<string, unknown>;
	try {
		payload = JSON.parse(rawBody) as Record<string, unknown>;
	} catch {
		return new Response("Invalid JSON", { status: 400 });
	}

	let externalId: string | null = null;
	let closed = false;
	let title = "";

	if (provider === "github") {
		const action = String(payload.action ?? "");
		const repo = String(
			(payload.repository as Record<string, unknown> | undefined)?.full_name ?? "",
		).toLowerCase();
		const issue = (payload.issue ?? payload.pull_request) as
			| Record<string, unknown>
			| undefined;
		if (repo && issue?.number) {
			externalId = `${repo}#${issue.number}`;
			title = String(issue.title ?? externalId);
			closed = action === "closed";
		}
	} else {
		const data = (payload.data ?? {}) as Record<string, unknown>;
		const stateType = String(
			(data.state as Record<string, unknown> | undefined)?.type ?? "",
		).toLowerCase();
		if (data.identifier) {
			externalId = String(data.identifier).toUpperCase();
			title = String(data.title ?? externalId);
			closed = stateType === "completed" || stateType === "canceled";
		}
	}

	if (!externalId || !closed) return Response.json({ ok: true, updated: 0 });

	const { brandIds } = await import("./brands");
	const brands = await brandIds(orgId);
	const links = await db
		.select()
		.from(schema.conversationIssues)
		.where(
			and(
				eq(schema.conversationIssues.provider, provider),
				eq(schema.conversationIssues.external_id, externalId),
			),
		);
	const matching = links.filter((l) => brands.includes(l.organization_id));
	let updated = 0;

	const { notifyInboxChange } = await import("./inbox-live");
	for (const link of matching) {
		const [closedLink] = await db
			.update(schema.conversationIssues)
			.set({ status: "closed", updated_at: iso(now) })
			.where(
				and(
					eq(schema.conversationIssues.id, link.id),
					eq(schema.conversationIssues.status, "open"),
				),
			)
			.returning({ id: schema.conversationIssues.id });
		if (!closedLink) continue;

		await db.insert(schema.conversationNotes).values({
			id: `nt_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
			organization_id: link.organization_id,
			conversation_id: link.conversation_id,
			author_type: "agent",
			author_id: null,
			author_name: provider === "github" ? "GitHub" : "Linear",
			text: `Linked ${provider === "github" ? "GitHub" : "Linear"} issue ${link.external_id} ("${title || link.title}") was closed. Ready to notify the customer!\n${link.url}`,
			mentions: null,
			created_at: iso(now),
			updated_at: iso(now),
		});

		if (link.reopen_on_close) {
			await db
				.update(schema.conversations)
				.set({ status: "open", snoozed_until: null, updated_at: iso(now) })
				.where(
					and(
						eq(schema.conversations.id, link.conversation_id),
						eq(schema.conversations.organization_id, link.organization_id),
					),
				);
		}
		await notifyInboxChange(link.organization_id, {
			kind: "updated",
			conversation_id: link.conversation_id,
		});
		updated++;
	}

	return Response.json({ ok: true, external_id: externalId, updated });
}

interface SlackMessage {
	type?: string;
	subtype?: string;
	bot_id?: string;
	text?: string;
	user?: string;
	channel?: string;
	ts?: string;
	thread_ts?: string;
}

/** A conversation's id: a UUID, or conv_… (WhatsApp, Telegram and the portal). */
const CONVERSATION_ID =
	"conv_[A-Za-z0-9_-]{6,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** "<id>: Hello" (or "/reply <id> Hello", or the conversation's link in the id's place). Only at the
 * start: an id mentioned in the middle of a message isn't an answer to its customer. */
const ADDRESSED = new RegExp(
	`^(?:/?reply\\s+)?(?:https?://\\S*/received/)?(${CONVERSATION_ID})[:\\s]+([\\s\\S]+)$`,
	"i",
);
const LINKED = new RegExp(`/received/(${CONVERSATION_ID})(?![A-Za-z0-9_-])`, "i");

/** Slack's message markup as plain text: links, mentions, and its three escaped characters. */
export function slackText(raw: string) {
	return raw
		.replace(
			/<(https?:[^|>]+|mailto:[^|>]+)(?:\|([^>]*))?>/g,
			(_, url: string, label?: string) => {
				const address = url.replace(/^mailto:/, "");
				return !label || address.includes(label) ? address : `${label} (${address})`;
			},
		)
		.replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
		.replace(
			/<@([A-Z0-9]+)(?:\|([^>]*))?>/g,
			(_, id: string, name?: string) => `@${name || id}`,
		)
		.replace(/<!([a-z]+)[^>]*>/g, "@$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

/**
 * POST /hooks/slack/:orgId: Slack Events API receiver for two-way replies.
 *
 * Mailroom's alerts go out through an incoming webhook, which never says which message it made.
 * Slack does tell the app, as an event, about the alert it just posted: its "Open in Mailroom" link
 * says which conversation it's about, and its `ts` is the thread. So a plain reply in that thread is
 * a reply to the conversation. "<conversation id>: text" works anywhere, and makes its thread one too.
 */
export async function handleSlackInboundWebhook(
	orgId: string,
	request: Request,
	now = Date.now(),
): Promise<Response> {
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	const integration = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, orgId),
				eq(schema.orgWebhookIntegrations.kind, "slack"),
				eq(schema.orgWebhookIntegrations.enabled, true),
			),
		)
		.get();
	if (!integration?.secret_encrypted) return new Response("Not configured", { status: 404 });

	const rawBody = await request.text();
	const ts = request.headers.get("x-slack-request-timestamp") ?? "";
	const sig = request.headers.get("x-slack-signature") ?? "";
	if (!ts || !sig) return new Response("Missing Slack signature", { status: 401 });

	const secret = await decryptSecret(integration.secret_encrypted);
	const expected = `v0=${await hmacHex(secret, `v0:${ts}:${rawBody}`)}`;
	if (!safeEq(expected, sig)) return new Response("Invalid signature", { status: 401 });
	if (!recentTimestamp(ts, now)) return new Response("Request is too old", { status: 401 });

	let payload: { type?: string; challenge?: string; event_id?: string; event?: SlackMessage };
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return new Response("Invalid JSON", { status: 400 });
	}
	if (payload.type === "url_verification" && payload.challenge) {
		return Response.json({ challenge: payload.challenge });
	}

	const ev = payload.event;
	if (ev?.type !== "message") return Response.json({ ok: true, ignored: true });
	const handle = () => slackMessage(orgId, ev, payload.event_id ?? null, now);
	if (!payload.event_id) return Response.json(await handle());
	const out = await once(`slack:${orgId}:${payload.event_id}`, handle, now);
	if (out.state === "busy") return busyResponse();
	return Response.json(out.state === "ran" ? out.value : { ok: true, repeated: true });
}

async function slackMessage(orgId: string, ev: SlackMessage, eventId: string | null, now: number) {
	const st = schema.slackThreads;
	const conversation = async (id: string) => {
		const { brandIds } = await import("./brands");
		const brands = await brandIds(orgId);
		const x = await db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, id))
			.get();
		return x && brands.includes(x.organization_id) ? x : null;
	};
	const remember = async (id: string) => {
		const thread = ev.thread_ts ?? ev.ts;
		const { channel } = ev;
		if (!channel || !thread) return;
		await retrying(async () =>
			db
				.insert(st)
				.values({
					organization_id: orgId,
					channel,
					thread_ts: thread,
					conversation_id: id,
					created_at: iso(now),
				})
				.onConflictDoNothing(),
		);
	};

	// Posted by an app: never a reply, but a conversation's alert starts its thread.
	if (ev.bot_id) {
		const id = ev.thread_ts ? null : LINKED.exec(JSON.stringify(ev))?.[1];
		const about = id ? await conversation(id) : null;
		if (!about) return { ok: true, ignored: true };
		await remember(about.id);
		return { ok: true, mode: "thread", conversation_id: about.id };
	}
	// Edits, deletions, joins: only what someone wrote now.
	if (ev.subtype && ev.subtype !== "thread_broadcast" && ev.subtype !== "file_share")
		return { ok: true, ignored: true };
	const text = slackText(ev.text ?? "").trim();
	if (!text) return { ok: true, ignored: true };

	const addressed = ADDRESSED.exec(text);
	let id = addressed?.[1] ?? null;
	if (!id && ev.thread_ts && ev.channel)
		id =
			(
				await db
					.select({ id: st.conversation_id })
					.from(st)
					.where(
						and(
							eq(st.organization_id, orgId),
							eq(st.channel, ev.channel),
							eq(st.thread_ts, ev.thread_ts),
						),
					)
					.get()
			)?.id ?? null;
	if (!id) return { ok: true, ignored: true };
	const conv = await conversation(id);
	if (!conv) return { ok: true, found: false };
	if (addressed) await remember(conv.id);

	// "note: …" stays with the team; so does any reply about an email, which goes out from Mailroom.
	const said = (addressed?.[2] ?? text).trim();
	const isNote = /^note:\s*/i.test(said);
	const cleanText = said.replace(/^note:\s*/i, "").trim();
	if (!cleanText) return { ok: true, ignored: true };
	const { notifyInboxChange } = await import("./inbox-live");
	const note = async (words: string) => {
		await db.insert(schema.conversationNotes).values({
			id: `nt_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
			organization_id: conv.organization_id,
			conversation_id: conv.id,
			author_type: "person",
			author_id: null,
			author_name: `Slack (${ev.user ?? "teammate"})`,
			text: words,
			mentions: null,
			created_at: iso(now),
			updated_at: iso(now),
		});
		await notifyInboxChange(conv.organization_id, { kind: "note", conversation_id: conv.id });
	};

	if (isNote || conv.channel === "email") {
		await note(cleanText);
		return { ok: true, mode: "note", conversation_id: conv.id };
	}

	// A chat, WhatsApp or Telegram: straight to the customer.
	const { teamSays } = await import("./chat");
	try {
		await teamSays(
			{
				type: "person",
				id: null,
				name: `Slack (${ev.user ?? "Team"})`,
				organizationId: orgId,
				permissions: new Set(["read", "triage", "notes", "send"]),
				reader: `slack:${ev.user ?? "team"}`,
			},
			conv,
			{ text: cleanText, via: "api", client_id: eventId ? `slack:${eventId}` : null },
			now,
		);
	} catch (error) {
		// Refused (too long, WhatsApp's 24 hours): nobody sees an error in Slack, so say it here.
		if (!(error instanceof ApiError) || error.status >= 500) throw error;
		await note(`This reply from Slack wasn't sent: ${error.message}\n\n${cleanText}`);
		return { ok: true, mode: "not_sent", conversation_id: conv.id };
	}
	return { ok: true, mode: "chat_reply", conversation_id: conv.id };
}
