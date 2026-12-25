import { eq } from "drizzle-orm";
import { z } from "zod";
import { TRANSPORT_PROVIDERS, type TransportProvider } from "../lib/transports";
import { typeOf } from "./aws/mime";
import { db, schema } from "./db";
import { baseUrl, maxSendRate } from "./env";
import { validation } from "./errors";
import type { SesEvent } from "./events";
import { decryptSecret, encryptSecret } from "./org-aws";
import { iso } from "./time";
import { sign } from "./webhooks";

/**
 * Optional pluggable sending transport per brand: Amazon SES is always the default ($0.10/1k),
 * but new self-hosted installs can plug in a Resend or Postmark API key to start sending in
 * 2 minutes while waiting for AWS SES production access approval.
 *
 * Never twice, never lost:
 * - Resend takes an Idempotency-Key (the email's id, kept 24 hours), so a send with no answer is
 *   simply tried again.
 * - Postmark has none. A send with no answer (a timeout, a dropped connection, a 500) may have
 *   gone, so it's tried again only after asking Postmark whether it has an email with this one's
 *   id in its metadata. What's left to chance is Postmark taking longer than the wait between
 *   tries (a minute or more) to list an email it took. One that never got an answer ends as
 *   failed, without a message id, and Postmark's webhook corrects it if it did go.
 *
 * What happened to each email comes back at /webhooks/resend/<brand> and /webhooks/postmark/<brand>
 * and goes through applySesEvent like SES's events: status, suppressions, counters, limits, webhooks.
 */

export type BrandTransportRow = typeof schema.brandTransports.$inferSelect;
type External = Exclude<TransportProvider, "ses">;

const NAME: Record<External, string> = { resend: "Resend", postmark: "Postmark" };

/** A webhook's secret as each provider has it. */
const SECRET: Record<External, { is: RegExp; says: string }> = {
	resend: {
		is: /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/,
		says: "webhook_secret: paste the webhook's signing secret from Resend (whsec_…)",
	},
	postmark: {
		is: /^[A-Za-z0-9_-]{16,200}$/,
		says: "webhook_secret: a password of 16 or more letters, numbers, - and _ (the one in the webhook's address)",
	},
};

/** Whether a saved key or secret is this provider's: Resend's start with re_ and whsec_. */
const isOf = (provider: External, value: string) =>
	/^(re|whsec)_/.test(value) === (provider === "resend");

const transportInput = z.object({
	provider: z.enum(TRANSPORT_PROVIDERS),
	api_key: z.string().trim().min(6).max(500).optional(),
	/** Resend's signing secret, or the password in Postmark's webhook address. */
	webhook_secret: z.string().trim().max(500).optional(),
	clear_key: z.boolean().optional(),
	enabled: z.boolean().optional(),
});

export function transportView(row: BrandTransportRow | null) {
	const provider = (row?.provider ?? "ses") as TransportProvider;
	return {
		provider,
		configured: Boolean(row?.api_key_encrypted),
		api_key_hint: row?.api_key_hint ?? null,
		enabled: Boolean(row?.enabled && row.provider !== "ses" && row.api_key_encrypted),
		/** Where the provider posts what happened to each email. */
		webhook_url:
			row && provider !== "ses"
				? `${baseUrl()}/webhooks/${provider}/${row.organization_id}`
				: null,
		webhook_configured: Boolean(row?.webhook_secret_encrypted),
		/** Why the account refuses to send, until a send works again. */
		error: row?.error ?? null,
		error_at: row?.error_at ?? null,
		updated_at: row?.updated_at ?? null,
	};
}

export async function getBrandTransport(brandId: string) {
	const row =
		(await db
			.select()
			.from(schema.brandTransports)
			.where(eq(schema.brandTransports.organization_id, brandId))
			.get()) ?? null;
	return row;
}

export async function saveBrandTransport(
	brandId: string,
	raw: unknown,
	userId: string | null = null,
	now = Date.now(),
) {
	const v = transportInput.parse(raw ?? {});
	const prev = await getBrandTransport(brandId);

	// Going back to SES keeps what's saved (late bounces still come in, and coming back asks for
	// nothing); going to the other provider doesn't: its key and secret are of no use there.
	const kept = async (value: string | null | undefined) =>
		value && (v.provider === "ses" || isOf(v.provider, await decryptSecret(value)))
			? value
			: null;
	let encrypted = await kept(prev?.api_key_encrypted);
	let hint = encrypted ? (prev?.api_key_hint ?? null) : null;
	if (v.clear_key || v.provider === "ses") {
		if (v.clear_key) {
			encrypted = null;
			hint = null;
		}
	} else if (v.api_key) {
		encrypted = await encryptSecret(v.api_key);
		hint = `…${v.api_key.slice(-4)}`;
	}
	let webhookSecret = await kept(prev?.webhook_secret_encrypted);
	if (v.webhook_secret && v.provider !== "ses") {
		const { is, says } = SECRET[v.provider];
		if (!is.test(v.webhook_secret)) throw validation(says);
		webhookSecret = await encryptSecret(v.webhook_secret);
	}

	const enabled =
		v.provider === "ses"
			? false
			: (v.enabled ?? Boolean(v.api_key || (encrypted && prev?.enabled)));
	if (enabled && !encrypted)
		throw validation(`api_key: paste your ${v.provider} API key to enable this transport`);

	const row: BrandTransportRow = {
		organization_id: brandId,
		provider: v.provider,
		api_key_encrypted: encrypted,
		api_key_hint: hint,
		enabled,
		webhook_secret_encrypted: webhookSecret,
		error: null,
		error_at: null,
		updated_by: userId,
		updated_at: iso(now),
	};
	await db.insert(schema.brandTransports).values(row).onConflictDoUpdate({
		target: schema.brandTransports.organization_id,
		set: row,
	});
	const { transportChanged } = await import("./provision");
	await transportChanged(brandId, enabled);
	return transportView(row);
}

// ── Sending ──────────────────────────────────────────────────────────────────

export interface ExternalSendPayload {
	/** The email's id in Mailroom: how a second try, and the provider's webhook, find the first. */
	id?: string;
	/** Tries before this one that may have gone. */
	attempts?: number;
	from: string;
	to: string[];
	cc?: string[];
	bcc?: string[];
	reply_to?: string[];
	subject: string;
	html?: string;
	text?: string;
	headers?: Record<string, string>;
	/** Content in base64; contentId for an inline image (cid:…). */
	attachments?: { filename: string; content: string; contentType?: string; contentId?: string }[];
	tags?: { name: string; value: string }[];
}

/**
 * Why a provider didn't take an email (markRefused, send.ts):
 * - refused: this email never will be; failed for good.
 * - later: the provider's trouble, or no answer; tried again, backing off, a few times.
 * - account: the key, the quota or the rate, not the email; it waits for the account, up to days.
 */
export class TransportError extends Error {
	constructor(
		readonly provider: External,
		readonly status: number | null,
		readonly kind: "refused" | "later" | "account",
		message: string,
		readonly retryAfterMs: number | null = null,
	) {
		super(message);
		this.name = "TransportError";
	}
}

const TIMEOUT_MS = 30_000;
/** Resend's default is 10 requests a second per team; the rest of the team's use keeps two. */
const RESEND_PER_SECOND = 8;
/** What Postmark keeps of an email's metadata: 10 fields, names of 20 characters, values of 80. */
const METADATA = { fields: 10, name: 20, value: 80 };

/** Built from the email itself (as the MIME for SES does): a caller's own copies are left out. */
const RESERVED =
	/^(from|to|cc|bcc|subject|date|mime-version|content-type|content-transfer-encoding|reply-to)$/i;

export interface ActiveTransport {
	row: BrandTransportRow;
	provider: External;
	/** The rate its sends keep, apart from SES's. */
	pace: { key: string; perSecond: number };
}

/** The brand's transport when it doesn't send through SES. */
export async function externalTransport(brandId: string): Promise<ActiveTransport | null> {
	const row = await getBrandTransport(brandId);
	if (!row?.enabled || !row.api_key_encrypted) return null;
	if (row.provider !== "resend" && row.provider !== "postmark") return null;
	return {
		row,
		provider: row.provider,
		pace: {
			key: `${row.provider}:${row.api_key_hint}`,
			perSecond:
				row.provider === "resend"
					? Math.min(RESEND_PER_SECOND, maxSendRate())
					: maxSendRate(),
		},
	};
}

/**
 * If the brand has an active non-SES transport (Resend or Postmark), sends via its HTTP API
 * and returns the provider's message id. Otherwise returns null so the caller uses Amazon SES.
 */
export async function sendViaExternalTransport(
	brandId: string,
	payload: ExternalSendPayload,
): Promise<string | null> {
	const transport = await externalTransport(brandId);
	return transport && sendThrough(transport, payload);
}

/** Sends one email through a brand's transport: its message id, or a TransportError. */
export async function sendThrough(t: ActiveTransport, payload: ExternalSendPayload) {
	const apiKey = await decryptSecret(t.row.api_key_encrypted as string);
	try {
		const id = await (t.provider === "resend" ? viaResend : viaPostmark)(apiKey, payload);
		if (t.row.error) await noteAccount(t, null);
		return id;
	} catch (error) {
		// A rate is over in a moment; a refused key or a spent quota needs someone to look.
		if (error instanceof TransportError && error.kind === "account" && !error.retryAfterMs)
			await noteAccount(t, error.message);
		throw error;
	}
}

/** Keeps why the account refuses to send (reported the first time), or clears it. */
async function noteAccount(t: ActiveTransport, message: string | null) {
	if (message && t.row.error) return;
	if (message)
		console.error(
			`transports: ${NAME[t.provider]} refuses the account`,
			t.row.organization_id,
			message,
		);
	await db
		.update(schema.brandTransports)
		.set({ error: message?.slice(0, 500) ?? null, error_at: message ? iso() : null })
		.where(eq(schema.brandTransports.organization_id, t.row.organization_id))
		.catch((error) => console.error("transports: account error not kept", error));
}

/** Calls a provider's API: its answer, or a TransportError when none came. */
async function ask(provider: External, url: string, init: RequestInit) {
	let res: Response;
	let text: string;
	try {
		res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
		text = await res.text();
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		throw new TransportError(
			provider,
			null,
			"later",
			`${NAME[provider]} didn't answer (${why}): the email may have gone`,
		);
	}
	let body: Record<string, unknown> = {};
	try {
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {}
	const seconds = Number(res.headers.get("retry-after"));
	return {
		status: res.status,
		ok: res.ok,
		body,
		message: `${NAME[provider]} HTTP ${res.status}: ${String(body.message ?? body.Message ?? text).slice(0, 240)}`,
		retryAfterMs: seconds > 0 ? Math.min(seconds, 3600) * 1000 : null,
	};
}

type Answer = Awaited<ReturnType<typeof ask>>;

/** A rate limit's wait: what the provider asked for, at least a few seconds and never all at once. */
const pause = (a: Answer) => Math.max(a.retryAfterMs ?? 0, 5000) + Math.floor(Math.random() * 5000);

const headersOf = (p: ExternalSendPayload): [string, string][] =>
	Object.entries(p.headers ?? {})
		.filter(([name]) => /^[!-9;-~]+$/.test(name) && !RESERVED.test(name))
		.map(([name, value]) => [name, value.replace(/[\r\n\0]+/g, " ")]);

/** Its own tags and the id its webhook brings back (nobody else's under Mailroom's names). */
const tagsOf = (p: ExternalSendPayload) => [
	...(p.id ? [{ name: "mailroom_id", value: p.id }] : []),
	...(p.tags ?? []).filter((t) => !t.name.startsWith("mailroom_")),
];

const cid = (id: string) => id.replace(/^<|>$/g, "");

async function viaResend(apiKey: string, p: ExternalSendPayload): Promise<string> {
	const headers = headersOf(p);
	const tags = tagsOf(p);
	const a = await ask("resend", "https://api.resend.com/emails", {
		method: "POST",
		headers: {
			authorization: `Bearer ${apiKey}`,
			"content-type": "application/json",
			...(p.id ? { "idempotency-key": `mailroom/${p.id}` } : {}),
		},
		body: JSON.stringify({
			from: p.from,
			to: p.to,
			...(p.cc?.length ? { cc: p.cc } : {}),
			...(p.bcc?.length ? { bcc: p.bcc } : {}),
			...(p.reply_to?.length ? { reply_to: p.reply_to } : {}),
			subject: p.subject,
			...(p.html ? { html: p.html } : {}),
			...(p.text ? { text: p.text } : {}),
			...(headers.length ? { headers: Object.fromEntries(headers) } : {}),
			...(p.attachments?.length
				? {
						attachments: p.attachments.map((f) => ({
							filename: f.filename,
							content: f.content,
							content_type: f.contentType ?? typeOf(f.filename),
							...(f.contentId ? { content_id: cid(f.contentId) } : {}),
						})),
					}
				: {}),
			...(tags.length ? { tags } : {}),
		}),
	});
	if (a.ok) return `resend:${a.body.id ?? p.id ?? crypto.randomUUID()}`;
	const name = String(a.body.name ?? "");
	const fail = (kind: TransportError["kind"], wait: number | null = null) =>
		new TransportError("resend", a.status, kind, a.message, wait);
	if (a.status === 429) throw /quota/.test(name) ? fail("account") : fail("account", pause(a));
	// A key that's missing, wrong, suspended or not allowed to send.
	if (
		a.status === 401 ||
		(a.status === 403 && /api_key|permission/.test(name)) ||
		(a.status === 400 && /api key is invalid/i.test(a.message))
	)
		throw fail("account");
	// The first try is still under way, or something else has it: soon.
	if (a.status === 409 && name !== "invalid_idempotent_request") throw fail("later");
	if (a.status >= 500 || a.status === 408) throw fail("later");
	// invalid_idempotent_request too: Resend already has this email as it was on an earlier try.
	throw fail("refused");
}

/** "Name" <a@b>, quoted so a comma in the name doesn't split Postmark's list. */
function quoted(address: string) {
	const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(address);
	const name = m?.[1]?.replace(/["\\]/g, "").trim();
	return m ? (name ? `"${name}" <${m[2]}>` : (m[2] as string)) : address.trim();
}
const list = (addresses: string[]) => addresses.map(quoted).join(", ");

/** The tags as Postmark's metadata, as many as it keeps (Mailroom's own record has them all). */
function metadataOf(p: ExternalSendPayload) {
	const out: Record<string, string> = {};
	const names = new Set<string>();
	for (const t of tagsOf(p)) {
		if (names.size >= METADATA.fields) break;
		if (t.name.length > METADATA.name || t.value.length > METADATA.value) continue;
		if (names.has(t.name.toLowerCase())) continue;
		names.add(t.name.toLowerCase());
		out[t.name] = t.value;
	}
	return out;
}

async function viaPostmark(apiKey: string, p: ExternalSendPayload): Promise<string> {
	const auth = { accept: "application/json", "x-postmark-server-token": apiKey };
	const fail = (a: Answer) => {
		const code = Number(a.body.ErrorCode ?? 0);
		const kind =
			// 10: a wrong token; 412 and 413: the account isn't approved yet; 422: a server that's
			// gone; 1480: this address isn't allowed to call.
			a.status === 401 || a.status === 429 || [10, 412, 413, 422, 1480].includes(code)
				? "account"
				: a.status >= 500 || a.status === 408
					? "later"
					: "refused";
		return new TransportError(
			"postmark",
			a.status,
			kind,
			a.message,
			a.status === 429 ? pause(a) : null,
		);
	};
	// An earlier try may have gone: Postmark says, before this one does. No answer, no send.
	if (p.id && p.attempts) {
		const found = await ask(
			"postmark",
			`https://api.postmarkapp.com/messages/outbound?count=1&offset=0&metadata_mailroom_id=${encodeURIComponent(p.id)}`,
			{ headers: auth },
		);
		if (!found.ok) {
			const error = fail(found);
			throw new TransportError(
				"postmark",
				error.status,
				error.kind === "account" ? "account" : "later",
				`${error.message} (asked whether it already has this email)`,
				error.retryAfterMs,
			);
		}
		const first = (found.body.Messages as { MessageID?: string }[] | undefined)?.[0];
		if (first?.MessageID) return `postmark:${first.MessageID}`;
	}
	const headers = headersOf(p);
	const metadata = metadataOf(p);
	const tag = (p.tags ?? []).find((t) => !t.name.startsWith("mailroom_"));
	const a = await ask("postmark", "https://api.postmarkapp.com/email", {
		method: "POST",
		headers: { ...auth, "content-type": "application/json" },
		body: JSON.stringify({
			From: quoted(p.from),
			To: list(p.to),
			...(p.cc?.length ? { Cc: list(p.cc) } : {}),
			...(p.bcc?.length ? { Bcc: list(p.bcc) } : {}),
			...(p.reply_to?.length ? { ReplyTo: list(p.reply_to) } : {}),
			Subject: p.subject,
			...(p.html ? { HtmlBody: p.html } : {}),
			...(p.text ? { TextBody: p.text } : {}),
			...(headers.length
				? { Headers: headers.map(([Name, Value]) => ({ Name, Value })) }
				: {}),
			...(p.attachments?.length
				? {
						Attachments: p.attachments.map((f) => ({
							Name: f.filename,
							Content: f.content,
							ContentType: f.contentType ?? typeOf(f.filename),
							...(f.contentId ? { ContentID: `cid:${cid(f.contentId)}` } : {}),
						})),
					}
				: {}),
			...(tag ? { Tag: `${tag.name}:${tag.value}` } : {}),
			...(Object.keys(metadata).length ? { Metadata: metadata } : {}),
			// Mailroom's own links and pixel are already in it (tracking.ts).
			TrackOpens: false,
			TrackLinks: "None",
		}),
	});
	if (!a.ok || Number(a.body.ErrorCode ?? 0) !== 0) throw fail(a);
	return `postmark:${a.body.MessageID ?? p.id ?? crypto.randomUUID()}`;
}

/** Whether a message id is one of these providers' (its prefix), not SES's. */
export const isExternalId = (messageId: string) => /^(resend|postmark):/.test(messageId);

/**
 * SES tells of each email it takes with an event, which counts it as sent; here Mailroom applies
 * the same one itself (Postmark has none, and Resend's own is ignored, so it counts once).
 */
export async function recordExternalSend(emailId: string, messageId: string, now = Date.now()) {
	const { applySesEvent } = await import("./events");
	await applySesEvent(
		{
			eventType: "Send",
			mail: { messageId, timestamp: iso(now), tags: { mailroom_id: [emailId] } },
		},
		`sent:${emailId}`,
		now,
	);
}

// ── What happened to them ────────────────────────────────────────────────────

/** A signed webhook older (or newer) than this is refused, as Svix's own check does. */
const TOLERANCE_S = 5 * 60;

function same(a: string, b: string) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/**
 * Whether a post is really the provider's. Resend signs each one (Svix: base64 HMAC-SHA256 of
 * «id.timestamp.body»). Postmark doesn't sign its webhooks; as its docs say, the address it posts
 * to carries a password (HTTP Basic), which only it and the brand know.
 */
async function isTheirs(
	provider: External,
	secret: string,
	headers: Headers,
	body: string,
	now: number,
) {
	if (provider === "postmark") {
		const basic = /^Basic\s+(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1];
		if (!basic) return false;
		try {
			const given = atob(basic);
			return same(given.slice(given.indexOf(":") + 1), secret);
		} catch {
			return false;
		}
	}
	const id = headers.get("svix-id");
	const timestamp = Number(headers.get("svix-timestamp"));
	const given = headers.get("svix-signature");
	if (!id || !given || !Number.isInteger(timestamp)) return false;
	if (Math.abs(now / 1000 - timestamp) > TOLERANCE_S) return false;
	const expected = await sign(secret, id, timestamp, body);
	// Several while the secret is being replaced.
	return given.split(" ").some((s) => same(s, expected));
}

const when = (value: unknown, now: number) => {
	const at = Date.parse(String(value ?? ""));
	return iso(Number.isNaN(at) ? now : at);
};
/** The email it's about, as SES carries it (emailOf, events.ts). */
const tagged = (id: unknown): Record<string, string[]> => (id ? { mailroom_id: [String(id)] } : {});
const text = (value: unknown) => (value == null ? undefined : String(value));

/** The same bounce as SES says it: an address to stop sending to, or a passing refusal. */
const bounce = (
	hard: boolean,
	subType: string,
	timestamp: string,
	recipients: string[],
	why?: string,
): Pick<SesEvent, "eventType" | "bounce"> => ({
	eventType: "Bounce",
	bounce: {
		bounceType: hard ? "Permanent" : "Transient",
		bounceSubType: subType,
		timestamp,
		bouncedRecipients: recipients.map((emailAddress) => ({
			emailAddress,
			diagnosticCode: why,
		})),
	},
});

type Json = Record<string, unknown>;

/**
 * Resend's event as SES's, or null for one Mailroom doesn't take from it: «sent» is applied when
 * it takes the email, and opens and clicks are Mailroom's own (src/server/tracking.ts).
 */
export function resendEvent(body: Json, now = Date.now()): SesEvent | null {
	const data = (body.data ?? {}) as Json;
	const at = when(body.created_at, now);
	const to = (Array.isArray(data.to) ? data.to : [data.to]).filter(Boolean).map(String);
	// An object by name; its older webhooks list them as they were sent.
	const tags = Array.isArray(data.tags)
		? Object.fromEntries((data.tags as Json[]).map((t) => [t.name, t.value]))
		: ((data.tags ?? {}) as Json);
	const mail = {
		messageId: data.email_id ? `resend:${data.email_id}` : undefined,
		timestamp: when(data.created_at, now),
		destination: to,
		tags: tagged(tags.mailroom_id),
	};
	switch (body.type) {
		case "email.delivered":
			return { eventType: "Delivery", mail, delivery: { timestamp: at, recipients: to } };
		case "email.delivery_delayed":
			return {
				eventType: "DeliveryDelay",
				mail,
				deliveryDelay: {
					timestamp: at,
					delayedRecipients: to.map((emailAddress) => ({ emailAddress })),
				},
			};
		case "email.bounced": {
			const b = (data.bounce ?? {}) as Json;
			return {
				mail,
				...bounce(
					b.type === "Permanent",
					text(b.subType) ?? "General",
					at,
					to,
					text(b.message),
				),
			};
		}
		// On Resend's own list of addresses that bounced or complained before: never sent.
		case "email.suppressed":
			return {
				mail,
				...bounce(
					true,
					"EmailValidationSuppressed",
					at,
					to,
					text((data.suppressed as Json | undefined)?.message),
				),
			};
		case "email.complained":
			return {
				eventType: "Complaint",
				mail,
				complaint: {
					timestamp: at,
					complainedRecipients: to.map((emailAddress) => ({ emailAddress })),
				},
			};
		case "email.failed":
			return {
				eventType: "Reject",
				mail,
				reject: { reason: text((data.failed as Json | undefined)?.reason) },
			};
		default:
			return null;
	}
}

/** Postmark's bounce types for an address that doesn't work, and for one still being tried. */
const POSTMARK_HARD = new Set(["HardBounce", "BadEmailAddress"]);
const POSTMARK_DELAY = new Set(["Transient", "DnsError"]);
/** Answers to an email that did arrive, which Postmark files as bounces. */
const POSTMARK_ANSWERS = new Set([
	"Unsubscribe",
	"Subscribe",
	"AutoResponder",
	"AddressChange",
	"OpenRelayTest",
	"ChallengeVerification",
]);

/** Postmark's event as SES's, or null for one Mailroom doesn't take from it. */
export function postmarkEvent(body: Json, now = Date.now()): SesEvent | null {
	const metadata = (body.Metadata ?? {}) as Json;
	const to = text(body.Recipient ?? body.Email);
	const recipients = to ? [to] : [];
	const at = when(body.DeliveredAt ?? body.BouncedAt, now);
	const mail = {
		messageId: body.MessageID ? `postmark:${body.MessageID}` : undefined,
		timestamp: at,
		destination: recipients,
		tags: tagged(metadata.mailroom_id),
	};
	const complaint: SesEvent = {
		eventType: "Complaint",
		mail,
		complaint: {
			timestamp: at,
			complainedRecipients: recipients.map((emailAddress) => ({ emailAddress })),
		},
	};
	if (body.RecordType === "Delivery")
		return { eventType: "Delivery", mail, delivery: { timestamp: at, recipients } };
	if (body.RecordType === "SpamComplaint") return complaint;
	if (body.RecordType !== "Bounce") return null;
	const type = text(body.Type) ?? "Unknown";
	if (type === "SpamComplaint") return complaint;
	if (POSTMARK_ANSWERS.has(type)) return null;
	const why = text(body.Details || body.Description);
	if (POSTMARK_DELAY.has(type))
		return {
			eventType: "DeliveryDelay",
			mail,
			deliveryDelay: {
				timestamp: at,
				delayType: type,
				delayedRecipients: recipients.map((emailAddress) => ({
					emailAddress,
					diagnosticCode: why,
				})),
			},
		};
	return { mail, ...bounce(POSTMARK_HARD.has(type), type, at, recipients, why) };
}

/**
 * POST /webhooks/<provider>/<brand>: one event, checked to be the provider's and applied once,
 * only to that brand's own emails. It keeps working after the brand goes back to SES, for the
 * bounces and complaints that come late. A failure answers 503, which both try again.
 */
export async function handleTransportWebhook(
	provider: External,
	brandId: string,
	request: Request,
	now = Date.now(),
): Promise<Response> {
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	const raw = await request.text();
	try {
		const row = await getBrandTransport(brandId);
		const secret = row?.webhook_secret_encrypted
			? await decryptSecret(row.webhook_secret_encrypted)
			: null;
		if (
			!secret ||
			!isOf(provider, secret) ||
			!(await isTheirs(provider, secret, request.headers, raw, now))
		)
			return new Response("invalid", { status: 401 });
		let body: Json;
		try {
			body = JSON.parse(raw) as Json;
		} catch {
			return new Response("Bad request", { status: 400 });
		}
		const event = provider === "resend" ? resendEvent(body, now) : postmarkEvent(body, now);
		if (!event) return new Response("ignored");
		// The same on every try of one event: Svix's id, or what tells Postmark's apart.
		const key =
			provider === "resend"
				? request.headers.get("svix-id")
				: [
						body.RecordType,
						body.ID ?? body.MessageID,
						body.Recipient ?? body.Email,
						body.DeliveredAt ?? body.BouncedAt,
					].join(":");
		const { applySesEvent } = await import("./events");
		return new Response(
			await applySesEvent(event, `${provider}:${brandId}:${key}`, now, { brands: [brandId] }),
		);
	} catch (error) {
		console.error(`transports: ${NAME[provider]} webhook not applied`, brandId, error);
		return new Response("retry", { status: 503 });
	}
}
