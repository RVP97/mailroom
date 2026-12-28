import { waitUntil } from "cloudflare:workers";
import { and, asc, eq, gt, gte, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { isPrivateWebhookHost } from "../lib/safe-url";
import { utf8Base64 } from "./aws/mime";
import { orgOf } from "./brands";
import { batch, db, raw, schema } from "./db";
import { retrying } from "./db/retry";
import { iso } from "./time";

/**
 * Webhooks: each organization's endpoints get its emails' events, in Resend's shape and signed
 * the Standard Webhooks way (svix-* headers too, so Resend's and Svix's verifiers work). A
 * delivery is tried at once; failures are retried by the cron on Svix's schedule, then given up.
 * An endpoint can have retries about a conversation that was dealt with skipped (webhook-stale.ts).
 */

export const WEBHOOK_EVENTS = [
	"email.sent",
	"email.delivered",
	"email.delivery_delayed",
	"email.bounced",
	"email.complained",
	"email.opened",
	"email.clicked",
	"email.failed",
	"email.suppressed",
	"email.scheduled",
	"email.unsubscribed",
	"email.received",
	"inbox.message.received",
	"inbox.conversation.created",
	"inbox.draft.created",
	"inbox.reply.sent",
	"inbox.conversation.resolved",
	"inbox.conversation.assigned",
	"inbox.conversation.tagged",
	"inbox.conversation.snoozed",
	"inbox.conversation.woke",
	"inbox.note.created",
	"inbox.message.held",
	"inbox.sla.warning",
	"inbox.sla.breached",
	"inbox.csat.received",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Conversation events (src/server/conversations.ts): the only ones an inbox's own webhook gets. */
export const INBOX_EVENTS = WEBHOOK_EVENTS.filter((e) => e.startsWith("inbox.")) as InboxEvent[];
export type InboxEvent = Extract<WebhookEvent, `inbox.${string}`>;

/** Seconds after the first try (Svix's schedule): then the delivery is given up. */
const RETRY_AFTER_S = [5, 5 * 60, 30 * 60, 2 * 3600, 5 * 3600, 10 * 3600, 10 * 3600];
export const MAX_DELIVERY_ATTEMPTS = RETRY_AFTER_S.length + 1;
/** Deliveries tried per cron run: each is one outside call and one D1 write. */
const PER_RUN = 200;
/** Failures in a row before an endpoint is Down: new events then wait for the retries. */
export const DOWN_AFTER = 8;
/** While Down, a new event's first try waits this long (the retries probe the endpoint). */
const DOWN_WAIT_MS = 5 * 60_000;
/** A try under way (10 seconds' timeout at most): nobody else takes the delivery meanwhile. */
const IN_FLIGHT_MS = 60_000;

export function newSecret() {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return `whsec_${utf8Base64(bytes)}`;
}

/** Standard Webhooks' signature: base64 HMAC-SHA256 of «id.timestamp.body». */
export async function sign(secret: string, id: string, timestamp: number, body: string) {
	const bytes = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
	const key = await crypto.subtle.importKey(
		"raw",
		bytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(`${id}.${timestamp}.${body}`),
	);
	return `v1,${utf8Base64(new Uint8Array(mac))}`;
}

export async function signedHeaders(secret: string, id: string, body: string, now = Date.now()) {
	const ts = Math.floor(now / 1000);
	const signature = await sign(secret, id, ts, body);
	return {
		"content-type": "application/json",
		"user-agent": "Mailroom-Webhooks/1",
		"webhook-id": id,
		"webhook-timestamp": String(ts),
		"webhook-signature": signature,
		"svix-id": id,
		"svix-timestamp": String(ts),
		"svix-signature": signature,
	};
}

const hooksCache = new Map<
	string,
	{ value: (typeof schema.webhooks.$inferSelect)[]; until: number }
>();
export const forgetHooks = (organizationId: string) => hooksCache.delete(organizationId);

async function hooksOf(organizationId: string) {
	const hit = hooksCache.get(organizationId);
	if (hit && hit.until > Date.now()) return hit.value;
	const value = await db
		.select()
		.from(schema.webhooks)
		.where(
			and(
				eq(schema.webhooks.organization_id, organizationId),
				eq(schema.webhooks.enabled, true),
			),
		);
	hooksCache.set(organizationId, { value, until: Date.now() + 15_000 });
	return value;
}

type EmailSummary = Pick<
	typeof schema.emails.$inferSelect,
	"id" | "from" | "to" | "subject" | "created_at" | "tags"
>;

/** The event as Resend sends it. */
export function payloadOf(
	type: string,
	email: EmailSummary | null,
	emailId: string,
	data: Record<string, unknown>,
	now: number,
) {
	return {
		type,
		created_at: iso(now),
		data: {
			email_id: emailId,
			...(email
				? {
						created_at: email.created_at,
						from: email.from,
						to: email.to,
						subject: email.subject,
						tags: Object.fromEntries((email.tags ?? []).map((t) => [t.name, t.value])),
					}
				: {}),
			...data,
		},
	};
}

/** An event's deliveries, ready: the statements that record them, and their first try after. */
export interface PreparedEvent {
	statements: Parameters<typeof batch>[0];
	/** Tries each one now, in the background; the cron takes any that never answers. Never throws. */
	attempt: () => Promise<void>;
}

const NOTHING: PreparedEvent = { statements: [], attempt: async () => {} };

/**
 * An email's event (of a brand) for its organization's webhooks: recorded for each subscribed endpoint and
 * tried right away (in the background).
 */
export async function emitEvent(...event: Parameters<typeof prepareEvent>) {
	const { statements, attempt } = await prepareEvent(...event);
	if (!statements.length) return;
	await retrying(() => batch(statements));
	await attempt();
}

/**
 * The same, for a caller that records it with its own writes: in one batch, the event and its
 * deliveries are both saved or neither is.
 */
export async function prepareEvent(
	organizationId: string,
	type: WebhookEvent,
	emailId: string,
	data: Record<string, unknown>,
	now = Date.now(),
	email?: EmailSummary | null,
): Promise<PreparedEvent> {
	// A brand's events go to its organization's webhooks (not to an inbox's own: those get only
	// their inbox's conversation events, emitInboxEvent).
	const org = await orgOf(organizationId);
	const hooks = (await hooksOf(org)).filter((h) => h.events.includes(type) && !h.inbox_id);
	if (!hooks.length) return NOTHING;
	const summary =
		email ??
		(await db
			.select({
				id: schema.emails.id,
				from: schema.emails.from,
				to: schema.emails.to,
				subject: schema.emails.subject,
				created_at: schema.emails.created_at,
				tags: schema.emails.tags,
			})
			.from(schema.emails)
			.where(eq(schema.emails.id, emailId))
			.get()) ??
		null;
	// Which brand it's about; organization_id is its first name, kept for apps that read it.
	const payload = JSON.stringify(
		payloadOf(
			type,
			summary,
			emailId,
			{
				...data,
				brand_id: organizationId,
				...(org !== organizationId ? { organization_id: organizationId } : {}),
			},
			now,
		),
	);
	return prepareDeliveries(hooks, emailId, type, payload, now);
}

/**
 * A conversation event (src/server/conversations.ts) for the organization's webhooks that take
 * it and, when it's about an inbox, that inbox's own: never another inbox's.
 */
export async function emitInboxEvent(
	brandId: string,
	type: InboxEvent,
	inboxId: string | null,
	data: Record<string, unknown>,
	now = Date.now(),
) {
	const org = await orgOf(brandId);
	const hooks = (await hooksOf(org)).filter(
		(h) => h.events.includes(type) && (!h.inbox_id || h.inbox_id === inboxId),
	);
	if (!hooks.length) return;
	const payload = JSON.stringify({
		type,
		created_at: iso(now),
		data: { ...data, brand_id: brandId },
	});
	const about = (data.message_id ?? data.reply_id ?? data.draft_id ?? data.conversation_id) as
		| string
		| undefined;
	const { statements, attempt } = prepareDeliveries(hooks, about ?? null, type, payload, now);
	await retrying(() => batch(statements));
	await attempt();
}

type Hook = typeof schema.webhooks.$inferSelect;

/** A delivery for each endpoint, and its first try. */
function prepareDeliveries(
	hooks: Hook[],
	emailId: string | null,
	type: string,
	payload: string,
	now: number,
): PreparedEvent {
	const rows = hooks.map((h) => ({
		id: `msg_${crypto.randomUUID().replace(/-/g, "")}`,
		webhook_id: h.id,
		organization_id: h.organization_id,
		email_id: emailId,
		event_type: type,
		payload,
		status: "pending",
		// A Down endpoint isn't hammered: its events queue for the retries. A healthy one's first
		// try is the one below; the cron only takes it if that never answered (a Worker that died).
		next_attempt_at: iso(h.down_since ? now + DOWN_WAIT_MS : now + IN_FLIGHT_MS),
		created_at: iso(now),
	}));
	// An endpoint deleted since it was read (they're cached a few seconds) is skipped, not an
	// error that would undo what's saved with it; a repeated try finds its own row.
	const statements = rows.map((r) =>
		raw(
			`INSERT OR IGNORE INTO webhook_deliveries (id, webhook_id, organization_id, email_id, event_type, payload, status, next_attempt_at, created_at)
			SELECT ?1, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM webhooks WHERE id = ?2`,
			r.id,
			r.webhook_id,
			r.organization_id,
			r.email_id,
			r.event_type,
			r.payload,
			r.status,
			r.next_attempt_at,
			r.created_at,
		),
	);
	const attempt = async () => {
		const tries = Promise.all(
			rows.map((r) => {
				const hook = hooks.find((h) => h.id === r.webhook_id);
				return hook && !hook.down_since ? deliverOne({ ...r, attempts: 0 }, hook) : null;
			}),
		).catch((error) => console.error("webhooks: first try failed", error));
		try {
			waitUntil(tries);
		} catch {
			await tries;
		}
	};
	return { statements, attempt };
}

/** Outbound webhook retries in flight at once: leaves room under Workers' 6-connection limit for D1. */
const RETRY_CONCURRENCY = 5;
/** No try starts this close to the end of its claim: one takes up to 10 s, and its writes. */
const LAST_TRY_MS = 15_000;

/** Reads at most `maxChars` of a response body and cancels the rest so huge responses cannot OOM. */
async function readBoundedText(res: Response, maxChars = 500): Promise<string> {
	if (!res.body) return (await res.text().catch(() => "")).slice(0, maxChars);
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let out = "";
	try {
		while (out.length < maxChars) {
			const { done, value } = await reader.read();
			if (done) break;
			out += decoder.decode(value, { stream: true });
		}
		out += decoder.decode();
	} catch {
		// Best-effort snippet only.
	} finally {
		await reader.cancel().catch(() => {});
	}
	return out.slice(0, maxChars);
}

/** Tries one delivery and records how it went. */
export async function deliverOne(
	d: { id: string; payload: string; attempts: number },
	hook: { id?: string; url: string; secret: string },
	fetcher: typeof fetch = fetch,
	now = Date.now(),
) {
	let status = 0;
	let body = "";
	if (isPrivateWebhookHost(hook.url)) {
		body = "refused: private or local webhook host";
	} else {
		try {
			const res = await fetcher(hook.url, {
				method: "POST",
				headers: await signedHeaders(hook.secret, d.id, d.payload, now),
				body: d.payload,
				redirect: "manual",
				signal: AbortSignal.timeout(10_000),
			});
			status = res.status;
			body = await readBoundedText(res, 500);
		} catch (error) {
			body = error instanceof Error ? error.message : String(error);
		}
	}
	const attempts = d.attempts + 1;
	const ok = status >= 200 && status < 300;
	const wait = RETRY_AFTER_S[attempts - 1];
	await retrying(() =>
		db
			.update(schema.webhookDeliveries)
			.set(
				ok
					? {
							status: "delivered",
							attempts,
							response_status: status,
							response_body: body,
							delivered_at: iso(now),
							next_attempt_at: null,
						}
					: wait === undefined
						? {
								status: "failed",
								attempts,
								response_status: status || null,
								response_body: body,
								next_attempt_at: null,
							}
						: {
								attempts,
								response_status: status || null,
								response_body: body,
								next_attempt_at: iso(now + wait * 1000),
							},
			)
			// A delivery that already went (another try answered first) stays delivered.
			.where(
				and(
					eq(schema.webhookDeliveries.id, d.id),
					sql`${schema.webhookDeliveries.status} <> 'delivered'`,
				),
			),
	);
	if (hook.id) await recordHealth(hook.id, ok, now);
	return ok;
}

/**
 * An endpoint's health: DOWN_AFTER failures in a row make it Down (its new events wait for the
 * retries instead of a first try); one success makes it healthy again.
 */
async function recordHealth(webhookId: string, ok: boolean, now: number) {
	const h = schema.webhooks;
	if (ok) {
		// Only write and bust the hooks cache when recovering from prior failures or Down state.
		const [row] = await retrying(() =>
			db
				.update(h)
				.set({ failures: 0, down_since: null })
				.where(and(eq(h.id, webhookId), or(gt(h.failures, 0), isNotNull(h.down_since))))
				.returning({ org: h.organization_id }),
		);
		if (row) forgetHooks(row.org);
		return;
	}
	const [row] = await db
		.update(h)
		.set({
			failures: sql`${h.failures} + 1`,
			down_since: sql`CASE WHEN ${h.down_since} IS NULL AND ${h.failures} + 1 >= ${DOWN_AFTER} THEN ${iso(now)} ELSE ${h.down_since} END`,
		})
		.where(eq(h.id, webhookId))
		.returning({ org: h.organization_id, down: h.down_since, failures: h.failures });
	if (row && row.failures === DOWN_AFTER) forgetHooks(row.org);
}

/**
 * Sends again every delivery of an endpoint that was given up in the last `days` (up to 1,000):
 * after fixing it, nothing is lost. The cron sends them, oldest first. Skipped ones aren't failed:
 * they stay skipped.
 */
export async function replayFailed(
	organizationId: string,
	webhookId: string,
	o: { days?: number; now?: number } = {},
) {
	const now = o.now ?? Date.now();
	const w = schema.webhookDeliveries;
	const ids = await db
		.select({ id: w.id })
		.from(w)
		.where(
			and(
				eq(w.webhook_id, webhookId),
				eq(w.organization_id, organizationId),
				eq(w.status, "failed"),
				gte(w.created_at, iso(now - (o.days ?? 7) * 86_400_000)),
			),
		)
		.orderBy(asc(w.created_at))
		.limit(1000);
	for (let i = 0; i < ids.length; i += 90)
		await retrying(() =>
			db
				.update(w)
				.set({
					status: "pending",
					// One more try each, then given up again if it still fails.
					attempts: MAX_DELIVERY_ATTEMPTS - 1,
					next_attempt_at: iso(now),
				})
				.where(
					inArray(
						w.id,
						ids.slice(i, i + 90).map((r) => r.id),
					),
				),
		);
	return ids.length;
}

type Due = typeof schema.webhookDeliveries.$inferSelect;

/**
 * Marks the retries that no longer matter as skipped and answers their ids: they aren't sent, and
 * the endpoint's health doesn't change. If that can't be told or saved, none is: they're sent.
 */
async function skipStale(claimed: Due[], claim: string, now: number): Promise<Set<string>> {
	const w = schema.webhookDeliveries;
	try {
		const { STALE_EVENT, staleRetries } = await import("./webhook-stale");
		// Never a first try, even one the cron makes (the endpoint was Down, or a Worker died).
		const retries = claimed.filter((d) => d.attempts > 0 && d.event_type === STALE_EVENT);
		if (!retries.length) return new Set();
		const stale = await staleRetries(retries, now);
		if (!stale.size) return new Set();
		const reasons = JSON.stringify(Object.fromEntries(stale));
		await retrying(() =>
			db
				.update(w)
				.set({
					status: "skipped",
					skip_reason: sql`(SELECT value FROM json_each(${reasons}) WHERE key = webhook_deliveries.id)`,
					next_attempt_at: null,
				})
				.where(
					and(
						sql`${w.id} IN (SELECT key FROM json_each(${reasons}))`,
						// Still this run's: someone may have pressed "Send again" meanwhile.
						eq(w.status, "pending"),
						eq(w.next_attempt_at, claim),
					),
				),
		);
		return new Set(stale.keys());
	} catch (error) {
		console.error("webhooks: stale retries not checked, sending them", error);
		const { reportError } = await import("./sentry");
		await reportError(error).catch(() => {});
		return new Set();
	}
}

/** Cron: deliveries due for another try. */
export async function retryDueDeliveries(now = Date.now(), fetcher: typeof fetch = fetch) {
	const w = schema.webhookDeliveries;
	const started = Date.now();
	const due = await db
		.select({
			d: w,
			hookId: schema.webhooks.id,
			url: schema.webhooks.url,
			secret: schema.webhooks.secret,
			enabled: schema.webhooks.enabled,
			skipStale: schema.webhooks.skip_stale_retries,
		})
		.from(w)
		.innerJoin(schema.webhooks, eq(schema.webhooks.id, w.webhook_id))
		.where(and(eq(w.status, "pending"), lte(w.next_attempt_at, iso(now))))
		.orderBy(asc(w.next_attempt_at))
		.limit(PER_RUN);
	// Claimed first (moved past this run), so two crons overlapping never try one twice.
	const claim = iso(now + IN_FLIGHT_MS);
	const claimed = new Set<string>();
	const ids = due.map((x) => x.d.id);
	// 90 at a time: D1 takes 100 parameters a statement.
	for (let i = 0; i < ids.length; i += 90)
		for (const r of await db
			.update(w)
			.set({ next_attempt_at: claim })
			.where(
				and(
					inArray(w.id, ids.slice(i, i + 90)),
					eq(w.status, "pending"),
					lte(w.next_attempt_at, iso(now)),
				),
			)
			.returning({ id: w.id }))
			claimed.add(r.id);
	const mine = due.filter((x) => claimed.has(x.d.id));
	const checked = mine.filter((x) => x.enabled && x.skipStale).map((x) => x.d);
	const skipped = checked.length ? await skipStale(checked, claim, now) : new Set<string>();
	const work = mine.filter((x) => !skipped.has(x.d.id));
	let cursor = 0;
	let tried = 0;
	let delivered = 0;
	const worker = async () => {
		// With slow endpoints the claims would run out before the list does, and the next cron would
		// post the rest at the same time as this one: they're left for it instead.
		while (Date.now() - started < IN_FLIGHT_MS - LAST_TRY_MS) {
			const item = work[cursor++];
			if (!item) return;
			tried++;
			const { d, hookId, url, secret, enabled } = item;
			if (!enabled) {
				await retrying(() =>
					db
						.update(w)
						.set({
							status: "failed",
							response_body: "endpoint disabled",
							next_attempt_at: null,
						})
						.where(eq(w.id, d.id)),
				);
				continue;
			}
			if (await deliverOne(d, { id: hookId, url, secret }, fetcher, now)) delivered++;
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(RETRY_CONCURRENCY, work.length) }, () => worker()),
	);
	return { tried, delivered, skipped: skipped.size };
}

/** Sends again a delivery (any state, skipped too), as a new try. */
export async function replayDelivery(organizationId: string, deliveryId: string) {
	const w = schema.webhookDeliveries;
	const row = await db
		.select({
			d: w,
			id: schema.webhooks.id,
			url: schema.webhooks.url,
			secret: schema.webhooks.secret,
		})
		.from(w)
		.innerJoin(schema.webhooks, eq(schema.webhooks.id, w.webhook_id))
		.where(and(eq(w.id, deliveryId), eq(w.organization_id, organizationId)))
		.get();
	if (!row) return null;
	const now = Date.now();
	await retrying(() =>
		db
			.update(w)
			.set({ status: "pending", skip_reason: null, next_attempt_at: iso(now + IN_FLIGHT_MS) })
			.where(eq(w.id, deliveryId)),
	);
	return deliverOne({ ...row.d, attempts: Math.max(0, row.d.attempts - 1) }, row, fetch, now);
}

/** A test event to one endpoint. */
export async function sendTestEvent(organizationId: string, webhookId: string) {
	const hook = await db
		.select()
		.from(schema.webhooks)
		.where(
			and(
				eq(schema.webhooks.id, webhookId),
				eq(schema.webhooks.organization_id, organizationId),
			),
		)
		.get();
	if (!hook) return null;
	const now = Date.now();
	const id = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
	const payload = JSON.stringify(
		payloadOf(
			"email.delivered",
			{
				id: "00000000-0000-0000-0000-000000000000",
				from: "Mailroom <test@example.com>",
				to: ["delivered@example.com"],
				subject: "Test event from Mailroom",
				created_at: iso(now),
				tags: [{ name: "test", value: "true" }],
			},
			"00000000-0000-0000-0000-000000000000",
			{},
			now,
		),
	);
	await db.insert(schema.webhookDeliveries).values({
		id,
		webhook_id: hook.id,
		organization_id: organizationId,
		event_type: "email.delivered",
		payload,
		status: "pending",
		created_at: iso(now),
	});
	return deliverOne({ id, payload, attempts: MAX_DELIVERY_ATTEMPTS - 1 }, hook);
}
