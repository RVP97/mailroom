import { and, desc, eq, gte, lt, or } from "drizzle-orm";
import { z } from "zod";
import { conversationId, customerLine, firstInbox } from "./channel-inbound";
import type { ChatLine } from "./chat";
import {
	DELIVERY_STALE_MS,
	EXTERNAL_CHANNELS,
	type ExternalChannel,
	isExternalChannel,
	UNSURE,
} from "./chat-delivery";
import { db, schema } from "./db";
import { retrying } from "./db/retry";
import type { VisitorSessionContext } from "./db/schema";
import { baseUrl } from "./env";
import { ApiError, notFound, validation } from "./errors";
import type { InboxActor } from "./inboxes";
import { decryptSecret, encryptSecret, organizationOf } from "./org-aws";
import { iso } from "./time";
import { busyResponse, once } from "./webhook-receipts";

/**
 * Omnichannel Shared Inbox bridges:
 *  - WhatsApp Business Cloud API (/hooks/whatsapp/:orgId): Meta hub.challenge verification +
 *    HMAC-SHA256 X-Hub-Signature-256 inbound webhook + Graph API outbound replies.
 *  - Telegram Bot API (/hooks/telegram/:orgId): X-Telegram-Bot-Api-Secret-Token verification +
 *    Bot API sendMessage outbound replies.
 * Both thread directly into the same 3-pane Inbox, Live Hub, SLA engine & Contact timeline.
 */

export type OmnichannelKind = ExternalChannel;

type Conversation = typeof schema.conversations.$inferSelect;

interface WhatsAppSecrets {
	app_secret: string;
	access_token: string;
	verify_token: string;
	phone_number_id: string;
}

interface TelegramSecrets {
	bot_token: string;
	secret_token: string;
}

async function hmacHex(secret: string, body: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
	return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEq(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

const whatsappInput = z.object({
	phone_number_id: z.string().trim().min(4).max(80),
	verify_token: z.string().trim().min(4).max(200).optional(),
	app_secret: z.string().trim().min(6).max(300).optional(),
	access_token: z.string().trim().min(10).max(1000).optional(),
	enabled: z.boolean().optional(),
});

const telegramInput = z.object({
	bot_username: z.string().trim().max(80).optional(),
	bot_token: z.string().trim().min(10).max(300).optional(),
	secret_token: z.string().trim().min(6).max(256).optional(),
	enabled: z.boolean().optional(),
});

export async function listOmnichannelSettings(organizationId: string) {
	const org = await organizationOf(organizationId);
	const rows = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(eq(schema.orgWebhookIntegrations.organization_id, org));
	const base = baseUrl().replace(/\/$/, "");
	const wa = rows.find((r) => r.kind === "whatsapp");
	const tg = rows.find((r) => r.kind === "telegram");
	return {
		whatsapp: {
			configured: Boolean(wa?.secret_encrypted),
			enabled: Boolean(wa?.enabled && wa?.secret_encrypted),
			phone_number_id: wa?.config?.phone_number_id ?? "",
			verify_token_hint:
				wa?.config?.verify_token_hint ??
				(wa?.config?.verify_token ? `…${String(wa.config.verify_token).slice(-4)}` : null),
			secret_hint: wa?.secret_hint ?? null,
			webhook_url: `${base}/hooks/whatsapp/${org}`,
			updated_at: wa?.updated_at ?? null,
		},
		telegram: {
			configured: Boolean(tg?.secret_encrypted),
			enabled: Boolean(tg?.enabled && tg?.secret_encrypted),
			bot_username: tg?.config?.bot_username ?? "",
			secret_hint: tg?.secret_hint ?? null,
			webhook_url: `${base}/hooks/telegram/${org}`,
			updated_at: tg?.updated_at ?? null,
		},
	};
}

export async function saveWhatsAppSettings(
	organizationId: string,
	raw: unknown,
	userId: string | null = null,
	now = Date.now(),
) {
	const v = whatsappInput.parse(raw ?? {});
	const org = await organizationOf(organizationId);
	const existing = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, org),
				eq(schema.orgWebhookIntegrations.kind, "whatsapp"),
			),
		)
		.get();
	const prevSecrets: Partial<WhatsAppSecrets> = existing?.secret_encrypted
		? (JSON.parse(await decryptSecret(existing.secret_encrypted)) as Partial<WhatsAppSecrets>)
		: {};
	const appSecret = v.app_secret ?? prevSecrets.app_secret;
	const accessToken = v.access_token ?? prevSecrets.access_token;
	const verifyToken = v.verify_token ?? prevSecrets.verify_token;
	if (!appSecret || !accessToken || !verifyToken)
		throw validation("WhatsApp requires Verify Token, App Secret, and Cloud API Access Token");

	const secrets: WhatsAppSecrets = {
		app_secret: appSecret,
		access_token: accessToken,
		verify_token: verifyToken,
		phone_number_id: v.phone_number_id,
	};
	const row = {
		organization_id: org,
		kind: "whatsapp",
		secret_encrypted: await encryptSecret(JSON.stringify(secrets)),
		secret_hint: `…${accessToken.slice(-4)}`,
		config: {
			phone_number_id: v.phone_number_id,
			verify_token_hint: `…${verifyToken.slice(-4)}`,
		},
		enabled: v.enabled ?? true,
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
	return (await listOmnichannelSettings(org)).whatsapp;
}

export async function saveTelegramSettings(
	organizationId: string,
	raw: unknown,
	userId: string | null = null,
	now = Date.now(),
) {
	const v = telegramInput.parse(raw ?? {});
	const org = await organizationOf(organizationId);
	const existing = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, org),
				eq(schema.orgWebhookIntegrations.kind, "telegram"),
			),
		)
		.get();
	const prevSecrets: Partial<TelegramSecrets> = existing?.secret_encrypted
		? (JSON.parse(await decryptSecret(existing.secret_encrypted)) as Partial<TelegramSecrets>)
		: {};
	const botToken = v.bot_token ?? prevSecrets.bot_token;
	const secretToken = v.secret_token ?? prevSecrets.secret_token;
	if (!botToken || !secretToken)
		throw validation("Telegram requires both Bot Token and Webhook Secret Token");

	const secrets: TelegramSecrets = { bot_token: botToken, secret_token: secretToken };
	const row = {
		organization_id: org,
		kind: "telegram",
		secret_encrypted: await encryptSecret(JSON.stringify(secrets)),
		secret_hint: `…${botToken.slice(-4)}`,
		config: { bot_username: v.bot_username ?? existing?.config?.bot_username ?? "" },
		enabled: v.enabled ?? true,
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
	return (await listOmnichannelSettings(org)).telegram;
}

async function ingestOmnichannelMessage(o: {
	orgId: string;
	channel: OmnichannelKind;
	contactAddress: string;
	senderName: string;
	text: string;
	context: VisitorSessionContext;
	/** The provider's id of the message. */
	messageId: string | null;
	now: number;
}) {
	const at = iso(o.now);
	const existing = await db
		.select()
		.from(schema.conversations)
		.where(
			and(
				eq(schema.conversations.organization_id, o.orgId),
				eq(schema.conversations.channel, o.channel),
				eq(schema.conversations.contact_address, o.contactAddress),
			),
		)
		.orderBy(desc(schema.conversations.last_message_at))
		.get();
	const inbox_id = existing?.inbox_id ?? (await firstInbox(o.orgId));
	const name = o.senderName || existing?.visitor_name || null;
	const context = { ...(existing?.visitor_context ?? {}), ...o.context, updated_at: at };
	return customerLine(
		{
			to: existing
				? { ...existing, inbox_id }
				: {
						id: conversationId(),
						organization_id: o.orgId,
						inbox_id,
						channel: o.channel,
						subject: `${EXTERNAL_CHANNELS[o.channel]} · ${o.senderName || o.contactAddress}`,
						contact: o.senderName
							? `${o.senderName} <${o.contactAddress}>`
							: o.contactAddress,
						contact_address: o.contactAddress,
						visitor_name: name,
						visitor_context: context,
					},
			created: !existing,
			text: o.text,
			from: o.senderName || o.contactAddress,
			channel: o.channel,
			client_id: o.messageId ? `${o.channel}:${o.messageId}` : null,
			set: { visitor_name: name, visitor_context: context },
		},
		o.now,
	);
}

/** Takes a message once by the provider's id for it. */
async function takeOnce<T>(
	key: string | null,
	run: () => Promise<T>,
	now: number,
): ReturnType<typeof once<T>> {
	return key ? once(key, run, now) : { state: "ran" as const, value: await run() };
}

/** Public webhook handler: GET/POST /hooks/whatsapp/:orgId */
export async function handleWhatsAppWebhook(
	orgId: string,
	request: Request,
	now = Date.now(),
): Promise<Response> {
	const integration = await db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, orgId),
				eq(schema.orgWebhookIntegrations.kind, "whatsapp"),
				eq(schema.orgWebhookIntegrations.enabled, true),
			),
		)
		.get();
	if (!integration?.secret_encrypted) return new Response("Not configured", { status: 404 });
	const secrets = JSON.parse(
		await decryptSecret(integration.secret_encrypted),
	) as WhatsAppSecrets;

	// Meta webhook verification handshake
	if (request.method === "GET") {
		const url = new URL(request.url);
		const mode = url.searchParams.get("hub.mode");
		const token = url.searchParams.get("hub.verify_token") ?? "";
		const challenge = url.searchParams.get("hub.challenge") ?? "";
		if (mode === "subscribe" && safeEq(token, secrets.verify_token)) {
			return new Response(challenge, { status: 200 });
		}
		return new Response("Forbidden", { status: 403 });
	}

	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	const rawBody = await request.text();
	const got = (request.headers.get("x-hub-signature-256") ?? "")
		.replace(/^sha256=/i, "")
		.toLowerCase();
	const expected = await hmacHex(secrets.app_secret, rawBody);
	if (!got || !safeEq(expected, got)) return new Response("Invalid signature", { status: 401 });

	let payload: {
		entry?: {
			changes?: {
				value?: {
					contacts?: { wa_id?: string; profile?: { name?: string } }[];
					messages?: {
						id?: string;
						from?: string;
						type?: string;
						text?: { body?: string };
					}[];
					statuses?: {
						id?: string;
						status?: string;
						errors?: WhatsAppError[];
					}[];
				};
			}[];
		}[];
	};
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return new Response("Invalid JSON", { status: 400 });
	}

	let ingested = 0;
	let busy = false;
	for (const entry of payload.entry ?? []) {
		for (const change of entry.changes ?? []) {
			const val = change.value;
			const names = new Map(
				(val?.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? ""]),
			);
			for (const msg of val?.messages ?? []) {
				const phone = msg.from?.trim();
				const text = msg.text?.body?.trim();
				if (!phone || !text) continue;
				const id = msg.id?.trim() || null;
				const out = await takeOnce(
					id && `whatsapp:${orgId}:${id}`,
					() =>
						ingestOmnichannelMessage({
							orgId,
							channel: "whatsapp",
							contactAddress: `wa:${phone}`,
							senderName: names.get(phone) || `+${phone}`,
							text,
							context: {
								external_channel: "whatsapp",
								external_phone: phone,
							},
							messageId: id,
							now,
						}),
					now,
				);
				if (out.state === "ran") ingested++;
				if (out.state === "busy") busy = true;
			}
			// WhatsApp takes a message first and may say later that it couldn't deliver it.
			for (const st of val?.statuses ?? []) {
				if (!st.id || st.status !== "failed") continue;
				await failedLater(orgId, st.id, st.errors?.[0], now);
			}
		}
	}
	// Meta sends the whole delivery again; what was taken isn't taken twice.
	if (busy) return busyResponse();
	return Response.json({ ok: true, ingested });
}

/** Public webhook handler: POST /hooks/telegram/:orgId */
export async function handleTelegramWebhook(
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
				eq(schema.orgWebhookIntegrations.kind, "telegram"),
				eq(schema.orgWebhookIntegrations.enabled, true),
			),
		)
		.get();
	if (!integration?.secret_encrypted) return new Response("Not configured", { status: 404 });
	const secrets = JSON.parse(
		await decryptSecret(integration.secret_encrypted),
	) as TelegramSecrets;

	const got = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
	if (!got || !safeEq(got, secrets.secret_token)) {
		return new Response("Invalid secret token", { status: 401 });
	}

	let update: {
		update_id?: number;
		message?: {
			text?: string;
			chat?: { id?: number | string };
			from?: { first_name?: string; last_name?: string; username?: string };
		};
	};
	try {
		update = (await request.json()) as typeof update;
	} catch {
		return new Response("Invalid JSON", { status: 400 });
	}

	const msg = update.message;
	const chatId = msg?.chat?.id != null ? String(msg.chat.id) : "";
	const text = msg?.text?.trim() ?? "";
	if (!chatId || !text) return Response.json({ ok: true, ingested: 0 });

	const senderName =
		[msg?.from?.first_name, msg?.from?.last_name].filter(Boolean).join(" ") ||
		(msg?.from?.username ? `@${msg.from.username}` : `Telegram ${chatId}`);

	const id = update.update_id != null ? String(update.update_id) : null;
	const out = await takeOnce(
		id && `telegram:${orgId}:${id}`,
		() =>
			ingestOmnichannelMessage({
				orgId,
				channel: "telegram",
				contactAddress: `tg:${chatId}`,
				senderName,
				text,
				context: {
					external_channel: "telegram",
					external_chat_id: chatId,
					external_username: msg?.from?.username,
				},
				messageId: id,
				now,
			}),
		now,
	);
	if (out.state === "busy") return busyResponse();
	if (out.state !== "ran") return Response.json({ ok: true, ingested: 0, repeated: true });
	return Response.json({ ok: true, ingested: 1, ...out.value });
}

// ── The team's replies ─────────────────────────────────────────────────────

/** Both take text up to this long. */
const MAX_TEXT = 4096;
/** WhatsApp delivers free text only this long after the customer's last message. */
const WINDOW_MS = 24 * 60 * 60_000;
/** WhatsApp's code for a reply past that. */
const WINDOW_CODE = 131047;
/** An access token that expired or was revoked. */
const TOKEN_CODE = 190;
const SEND_TIMEOUT_MS = 20_000;

const WINDOW_CLOSED =
	"WhatsApp only delivers replies within 24 hours of the customer's last message, and that time has passed. You can reply here once they write again, or send them an approved template from WhatsApp Manager.";

interface WhatsAppError {
	code?: number;
	title?: string;
	message?: string;
	error_data?: { details?: string };
}

const integrationOf = async (orgId: string, channel: OmnichannelKind) =>
	db
		.select()
		.from(schema.orgWebhookIntegrations)
		.where(
			and(
				eq(schema.orgWebhookIntegrations.organization_id, await organizationOf(orgId)),
				eq(schema.orgWebhookIntegrations.kind, channel),
				eq(schema.orgWebhookIntegrations.enabled, true),
			),
		)
		.get();

const notConnected = (channel: OmnichannelKind) =>
	new ApiError(
		409,
		"channel_not_connected",
		`${EXTERNAL_CHANNELS[channel]} isn't connected. Connect it in Settings to reply here.`,
	);

export const filesRefused = (channel: OmnichannelKind) =>
	new ApiError(
		422,
		"files_not_supported",
		`Mailroom can't send files to ${EXTERNAL_CHANNELS[channel]} yet. Send the reply as text, with a link to the file.`,
	);

/** Refuses, before it's saved, a reply the channel wouldn't deliver. Other channels take anything. */
export async function assertDeliverable(
	x: Conversation,
	m: { text: string; files: number },
	now = Date.now(),
) {
	if (!isExternalChannel(x.channel)) return;
	const name = EXTERNAL_CHANNELS[x.channel];
	if (m.files) throw filesRefused(x.channel);
	if (m.text.length > MAX_TEXT)
		throw new ApiError(
			422,
			"message_too_long",
			`${name} takes up to ${MAX_TEXT.toLocaleString("en-US")} characters in a message, and this has ${m.text.length.toLocaleString("en-US")}. Send it in parts.`,
		);
	if (
		x.channel === "whatsapp" &&
		x.last_inbound_at &&
		Date.parse(x.last_inbound_at) < now - WINDOW_MS
	)
		throw new ApiError(409, "whatsapp_window_closed", WINDOW_CLOSED);
	if (!(await integrationOf(x.organization_id, x.channel))?.secret_encrypted)
		throw notConnected(x.channel);
}

/** The provider said no, in words for the person who wrote it. */
function refused(channel: OmnichannelKind, status: number, e: WhatsAppError) {
	if (channel === "whatsapp" && e.code === WINDOW_CODE)
		return new ApiError(409, "whatsapp_window_closed", WINDOW_CLOSED);
	if ((channel === "whatsapp" && e.code === TOKEN_CODE) || status === 401)
		return new ApiError(
			502,
			`${channel}_send_failed`,
			`${EXTERNAL_CHANNELS[channel]} no longer takes the token Mailroom has. Paste a new one in Settings.`,
		);
	const why = e.error_data?.details ?? e.message ?? e.title ?? `error ${status}`;
	return new ApiError(
		// Telegram's 403: they blocked the bot or left. Nothing here is broken.
		channel === "telegram" && status === 403 ? 409 : 502,
		`${channel}_send_failed`,
		`${EXTERNAL_CHANNELS[channel]} refused it: ${why.slice(0, 300)}`,
	);
}

async function post(channel: OmnichannelKind, url: string, init: RequestInit) {
	let res: Response;
	try {
		res = await fetch(url, {
			method: "POST",
			...init,
			signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
		});
	} catch {
		// Not the error itself: Telegram's address has the bot's token in it.
		throw new ApiError(504, `${channel}_no_answer`, UNSURE(EXTERNAL_CHANNELS[channel]));
	}
	const body = (await res.json().catch(() => ({}))) as {
		error?: WhatsAppError;
		messages?: { id?: string }[];
		ok?: boolean;
		description?: string;
		result?: { message_id?: number };
	};
	if (!res.ok || body.error || body.ok === false)
		throw refused(channel, res.status, body.error ?? { message: body.description });
	return body;
}

/** Delivers a team's reply through WhatsApp's Cloud API or Telegram's Bot API: the message's id
 * there. Throws, in words a person can act on, when it isn't taken. */
export async function sendOmnichannelReply(
	orgId: string,
	channel: OmnichannelKind,
	context: VisitorSessionContext | null | undefined,
	contactAddress: string,
	text: string,
): Promise<{ external_id: string | null }> {
	const integration = await integrationOf(orgId, channel);
	if (!integration?.secret_encrypted) throw notConnected(channel);
	const secrets = JSON.parse(await decryptSecret(integration.secret_encrypted));
	const to =
		channel === "whatsapp"
			? context?.external_phone || contactAddress.replace(/^wa:/, "")
			: context?.external_chat_id || contactAddress.replace(/^tg:/, "");
	if (!to) throw validation("This conversation has no number or chat to reply to");

	if (channel === "whatsapp") {
		const { phone_number_id, access_token } = secrets as WhatsAppSecrets;
		const body = await post(
			channel,
			`https://graph.facebook.com/v21.0/${encodeURIComponent(phone_number_id)}/messages`,
			{
				headers: {
					authorization: `Bearer ${access_token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					messaging_product: "whatsapp",
					to,
					type: "text",
					text: { body: text },
				}),
			},
		);
		return { external_id: body.messages?.[0]?.id ?? null };
	}
	const { bot_token } = secrets as TelegramSecrets;
	const body = await post(channel, `https://api.telegram.org/bot${bot_token}/sendMessage`, {
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ chat_id: to, text }),
	});
	return { external_id: body.result?.message_id != null ? String(body.result.message_id) : null };
}

const cm = schema.chatMessages;
type Delivery = Pick<ChatLine, "delivery" | "delivery_error" | "delivery_at" | "external_id">;

/** Shows a line's new state wherever the conversation is open. */
async function showLine(line: ChatLine, now: number) {
	const [{ pushToRoom }, { linesFor, teamLines }] = await Promise.all([
		import("./chat-room"),
		import("./chat"),
	]);
	const [[theirs], [team]] = await Promise.all([
		linesFor("visitor", [line], now),
		teamLines([line], now),
	]);
	await pushToRoom(
		line.conversation_id,
		{ type: "message", message: theirs },
		{ type: "message", message: team },
	);
}

/** WhatsApp's news about a message can come before its id is saved on the line: the receipt it
 * leaves (failedLater) is looked for here once the id is. */
const failedKey = (orgId: string, externalId: string) => `whatsapp-failed:${orgId}:${externalId}:`;

/**
 * Sends a saved line ("sending") on to WhatsApp or Telegram and keeps how it went on it. Never
 * throws: the reply is saved, and what's wrong shows under it.
 */
export async function deliverLine(x: Conversation, line: ChatLine, now = Date.now()) {
	if (!isExternalChannel(x.channel)) return line;
	let went: Delivery;
	try {
		// The same reply sent twice at once is one line: only the send that saved it goes on.
		const mine = await db.select({ id: cm.id }).from(cm).where(eq(cm.id, line.id)).get();
		if (!mine) {
			const { lineByClientId } = await import("./chat");
			return (line.client_id && (await lineByClientId(x.id, line.client_id))) || line;
		}
		const { external_id } = await sendOmnichannelReply(
			x.organization_id,
			x.channel,
			x.visitor_context,
			x.contact_address ?? "",
			line.text,
		);
		went = { delivery: "sent", delivery_error: null, delivery_at: iso(now), external_id };
	} catch (error) {
		const known = error instanceof ApiError;
		console.error("omnichannel: reply not delivered", line.id, error);
		// The customer's side of it (the 24 hours, a blocked bot) only shows on the line.
		if (!known || error.status >= 500) {
			const { reportError } = await import("./sentry");
			await reportError(error);
		}
		went = {
			delivery: "failed",
			delivery_error: known ? error.message : "Something went wrong in Mailroom.",
			delivery_at: iso(now),
			external_id: null,
		};
	}
	const out = { ...line, ...went };
	try {
		await retrying(async () => db.update(cm).set(went).where(eq(cm.id, line.id)));
		if (went.external_id && x.channel === "whatsapp") {
			const key = failedKey(await organizationOf(x.organization_id), went.external_id);
			const r = schema.webhookReceipts;
			const told = await db
				.select({ key: r.key })
				.from(r)
				.where(and(gte(r.key, key), lt(r.key, `${key}~`)))
				.get();
			if (told) {
				const why = refused("whatsapp", 400, {
					code: Number(told.key.slice(key.length)),
					message: `its error ${told.key.slice(key.length)}`,
				});
				Object.assign(out, { delivery: "failed", delivery_error: why.message });
				await db
					.update(cm)
					.set({ delivery: "failed", delivery_error: why.message })
					.where(eq(cm.id, line.id));
			}
		}
		await showLine(out, now);
	} catch (error) {
		// Not saved: it stays "sending", and turns to "may have arrived" in a while.
		console.error("omnichannel: delivery not saved", line.id, error);
	}
	return out;
}

/** WhatsApp took a reply and then couldn't deliver it. */
async function failedLater(
	orgId: string,
	externalId: string,
	error: WhatsAppError | undefined,
	now: number,
) {
	await once(
		`${failedKey(orgId, externalId)}${error?.code ?? 0}`,
		async () => {
			const line = await db.select().from(cm).where(eq(cm.external_id, externalId)).get();
			// Another app's on the same number, or one still being saved (deliverLine looks).
			if (!line || (await organizationOf(line.organization_id)) !== orgId) return;
			const [failed] = await db
				.update(cm)
				.set({
					delivery: "failed",
					delivery_error: refused("whatsapp", 400, error ?? {}).message,
					delivery_at: iso(now),
				})
				.where(and(eq(cm.id, line.id), eq(cm.external_id, externalId)))
				.returning();
			if (!failed) return;
			await showLine(failed, now);
			const { notifyInboxChange } = await import("./inbox-live");
			await notifyInboxChange(failed.organization_id, {
				kind: "updated",
				conversation_id: failed.conversation_id,
			});
		},
		now,
	);
}

/** Sends a reply that wasn't delivered again, as the same line. */
export async function retryDelivery(
	actor: InboxActor,
	conversation: string,
	lineId: string,
	now = Date.now(),
) {
	const [{ need, logInbox }, { conversationFor }, { teamLines }] = await Promise.all([
		import("./inboxes"),
		import("./conversations"),
		import("./chat"),
	]);
	need(actor, "send");
	const { c: x } = await conversationFor(actor, conversation);
	const line = await db
		.select()
		.from(cm)
		.where(and(eq(cm.id, lineId), eq(cm.conversation_id, x.id)))
		.get();
	if (!line?.delivery) throw notFound("Reply");
	await assertDeliverable(x, { text: line.text, files: 0 }, now);
	// One retry at a time: two people pressing it send it once.
	const [mine] = await db
		.update(cm)
		.set({ delivery: "sending", delivery_error: null, delivery_at: iso(now) })
		.where(
			and(
				eq(cm.id, line.id),
				or(
					eq(cm.delivery, "failed"),
					and(
						eq(cm.delivery, "sending"),
						lt(cm.delivery_at, iso(now - DELIVERY_STALE_MS)),
					),
				),
			),
		)
		.returning();
	if (!mine)
		throw new ApiError(
			409,
			"not_failed",
			line.delivery === "sent"
				? "This reply was already delivered"
				: "This reply is being sent now",
		);
	const out = await deliverLine(x, mine, now);
	await logInbox(actor, {
		brandId: x.organization_id,
		inboxId: x.inbox_id,
		conversationId: x.id,
		action: "reply.resent",
		detail: { reply_id: line.id, channel: x.channel, delivered: out.delivery === "sent" },
		now,
	});
	const [view] = await teamLines([out], now);
	return view;
}
