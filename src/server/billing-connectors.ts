import { and, asc, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { BILLING_PROVIDERS, type BillingProvider } from "../lib/billing-providers";
import { domainFromEmail, upsertCompany } from "./companies";
import { db, schema } from "./db";
import { retrying } from "./db/retry";
import { baseUrl } from "./env";
import { notFound, validation } from "./errors";
import { decryptSecret, encryptSecret } from "./org-aws";
import { iso } from "./time";
import { busyResponse, once, recentTimestamp } from "./webhook-receipts";

/**
 * Native Stripe, Polar & Lemon Squeezy webhook connectors.
 * Paste a provider webhook signing secret once -> Mailroom verifies every webhook signature,
 * syncs the customer into Contacts & B2B Companies (plan, MRR), and fires normalized
 * billing.* contact events with revenue attribution so Automations run with zero glue code.
 *
 * Stripe's subscriptions name their customer by id only, so each customer's email is kept from
 * their checkouts, invoices and customer events; a subscription's event that comes first waits
 * for it.
 */

export type BillingConnectorRow = typeof schema.billingConnectors.$inferSelect;

const connectorInput = z.object({
	id: z.string().optional(),
	provider: z.enum(BILLING_PROVIDERS),
	name: z.string().trim().min(1, "name: give the connector a name").max(80),
	signing_secret: z.string().trim().min(6).max(500).optional(),
	enabled: z.boolean().optional(),
});

export function connectorWebhookUrl(id: string) {
	return `${baseUrl().replace(/\/$/, "")}/hooks/billing/${id}`;
}

export function billingConnectorView(row: BillingConnectorRow) {
	return {
		id: row.id,
		brand_id: row.organization_id,
		provider: row.provider as BillingProvider,
		name: row.name,
		secret_hint: row.secret_hint,
		webhook_url: connectorWebhookUrl(row.id),
		enabled: row.enabled,
		events_processed: row.events_processed,
		last_event_at: row.last_event_at,
		last_error: row.last_error,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

export async function listBillingConnectors(brands: string[]) {
	if (!brands.length) return [];
	const rows = await db
		.select()
		.from(schema.billingConnectors)
		.where(inArray(schema.billingConnectors.organization_id, brands))
		.orderBy(desc(schema.billingConnectors.created_at));
	return rows.map(billingConnectorView);
}

export async function saveBillingConnector(
	brandId: string,
	raw: unknown,
	userId: string | null = null,
	now = Date.now(),
) {
	const v = connectorInput.parse(raw ?? {});
	const existing = v.id
		? await db
				.select()
				.from(schema.billingConnectors)
				.where(
					and(
						eq(schema.billingConnectors.id, v.id),
						eq(schema.billingConnectors.organization_id, brandId),
					),
				)
				.get()
		: null;
	if (v.id && !existing) throw notFound("Billing connector");

	let encrypted = existing?.secret_encrypted ?? "";
	let hint = existing?.secret_hint ?? "";
	if (v.signing_secret) {
		encrypted = await encryptSecret(v.signing_secret);
		hint = `…${v.signing_secret.slice(-4)}`;
	} else if (!existing) {
		throw validation(
			"signing_secret: paste the webhook signing secret from your billing provider",
		);
	}

	const row: BillingConnectorRow = {
		id: existing?.id ?? `bil_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
		organization_id: brandId,
		provider: v.provider,
		name: v.name,
		secret_encrypted: encrypted,
		secret_hint: hint,
		enabled: v.enabled ?? existing?.enabled ?? true,
		events_processed: existing?.events_processed ?? 0,
		last_event_at: existing?.last_event_at ?? null,
		last_error: v.signing_secret ? null : (existing?.last_error ?? null),
		created_by: existing?.created_by ?? userId,
		created_at: existing?.created_at ?? iso(now),
		updated_at: iso(now),
	};
	if (existing) {
		await db
			.update(schema.billingConnectors)
			.set(row)
			.where(
				and(
					eq(schema.billingConnectors.id, existing.id),
					eq(schema.billingConnectors.organization_id, brandId),
				),
			);
	} else {
		await db.insert(schema.billingConnectors).values(row);
	}
	return billingConnectorView(row);
}

export async function deleteBillingConnector(brands: string[], id: string) {
	if (!brands.length) throw notFound("Billing connector");
	const [removed] = await db
		.delete(schema.billingConnectors)
		.where(
			and(
				eq(schema.billingConnectors.id, id),
				inArray(schema.billingConnectors.organization_id, brands),
			),
		)
		.returning({ id: schema.billingConnectors.id });
	if (!removed) throw notFound("Billing connector");
	return { deleted: true, id: removed.id };
}

// ── HMAC signature verification ──────────────────────────────────────────────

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

async function hmacBase64(secretBytes: Uint8Array, message: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		secretBytes as BufferSource,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
	let bin = "";
	for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
	return btoa(bin);
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

export async function verifyBillingSignature(
	provider: BillingProvider,
	secret: string,
	rawBody: string,
	headers: Headers,
	now = Date.now(),
): Promise<boolean> {
	if (provider === "stripe") {
		const parts = (headers.get("stripe-signature") ?? "").split(",").map((p) => {
			const i = p.indexOf("=");
			return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
		});
		const t = parts.find(([k]) => k === "t")?.[1];
		if (!t || !recentTimestamp(t, now)) return false;
		const expected = await hmacHex(secret, `${t}.${rawBody}`);
		// Several v1 while a rolled secret's old one still works: one per secret.
		return parts.some(([k, v]) => k === "v1" && timingSafeEqual(expected, v));
	}
	if (provider === "lemonsqueezy") {
		// Lemon Squeezy signs no timestamp, so an old one can't be told by its age.
		const sig = (headers.get("x-signature") ?? "").trim().toLowerCase();
		if (!sig) return false;
		const expected = await hmacHex(secret, rawBody);
		return timingSafeEqual(expected, sig);
	}
	// Polar uses Standard Webhooks (webhook-id, webhook-timestamp, webhook-signature: "v1,<b64>")
	const id = headers.get("webhook-id") ?? "";
	const ts = headers.get("webhook-timestamp") ?? "";
	const sent = (headers.get("webhook-signature") ?? "")
		.split(/\s+/)
		.filter((s) => s.startsWith("v1,"))
		.map((s) => s.slice(3));
	if (!id || !sent.length || !recentTimestamp(ts, now)) return false;
	for (const key of polarKeys(secret)) {
		const expected = await hmacBase64(key, `${id}.${ts}.${rawBody}`);
		if (sent.some((s) => timingSafeEqual(expected, s))) return true;
	}
	return false;
}

/** Polar's older secrets are the key as written, prefix and all; newer ones are base64 after it. */
function polarKeys(secret: string) {
	const keys = [new TextEncoder().encode(secret)];
	try {
		const bin = atob(secret.replace(/^(polar_whs_|whsec_)/, ""));
		if (bin) keys.push(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
	} catch {
		// Not base64: an older one.
	}
	return keys;
}

// ── Reading events ───────────────────────────────────────────────────────────

type Json = Record<string, unknown>;

interface BillingSubscription {
	id: string;
	status: string;
	/** undefined: this event doesn't say, so what's known stays. */
	plan?: string | null;
	/** Per month; null when it can't be told (tiers, usage). */
	mrr?: number | null;
	currency: string;
}

interface BillingEvent {
	/** null: it only says who a customer is. */
	event: string | null;
	/** When the provider made it. */
	at: string;
	customer_id: string | null;
	email: string | null;
	name: string | null;
	subscription: BillingSubscription | null;
	/** Money that came in. `ref` is the payment's own id: a checkout and its invoice share one. */
	paid: { ref: string | null; value: number; currency: string } | null;
	data: Json;
}

const obj = (x: unknown): Json => (x && typeof x === "object" ? (x as Json) : {});
const str = (x: unknown) =>
	(typeof x === "string" || typeof x === "number") && String(x).trim() ? String(x).trim() : null;
const num = (x: unknown) => (x === null || x === undefined || x === "" ? Number.NaN : Number(x));
const emailOf = (...xs: unknown[]) => {
	for (const x of xs) {
		const e = z.email().max(320).safeParse(str(x)?.toLowerCase());
		if (e.success) return e.data;
	}
	return null;
};
const eventName = (type: string) => `billing.${type.replace(/[^a-z0-9]+/gi, "_")}`;
const currencyOf = (x: unknown) => str(x)?.toUpperCase() ?? "USD";
const timeOf = (x: unknown, now: number) => {
	const t = Date.parse(str(x) ?? "");
	return iso(Number.isNaN(t) ? now : t);
};

/** Currencies the providers count in whole units, and those with three decimals. The rest are in
 * hundredths, among them ISK and UGX, which Stripe keeps in hundredths. */
const WHOLE = new Set("BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF".split(" "));
const THOUSANDTHS = new Set("BHD JOD KWD OMR TND".split(" "));
const major = (amount: number, currency: string) =>
	amount / (WHOLE.has(currency) ? 1 : THOUSANDTHS.has(currency) ? 1000 : 100);
const cents = (n: number) => Math.round(n * 100) / 100;

/** How many of an interval go in a month. */
function perMonth(interval: unknown, count: unknown) {
	const months = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 }[String(interval)];
	const every = num(count ?? 1);
	return months && every > 0 ? months / every : null;
}

const STRIPE_EVENTS: Record<string, string> = {
	"checkout.session.completed": "billing.checkout_completed",
	"invoice.payment_succeeded": "billing.payment_succeeded",
	"invoice.payment_failed": "billing.payment_failed",
	"customer.subscription.created": "billing.subscription_started",
	"customer.subscription.updated": "billing.subscription_updated",
	"customer.subscription.deleted": "billing.subscription_canceled",
	"customer.subscription.trial_will_end": "billing.trial_ending",
};

/** What a Stripe subscription's items cost per month, before discounts and tax. Usage-based items
 * count nothing; null when a price has no fixed amount (tiers). */
function stripeMonthly(items: Json[], currency: string) {
	let total = 0;
	for (const item of items) {
		const price = obj(item.price);
		const recurring = obj(price.recurring);
		if (recurring.usage_type === "metered") continue;
		const amount = num(price.unit_amount ?? price.unit_amount_decimal);
		const months = perMonth(recurring.interval, recurring.interval_count);
		if (!Number.isFinite(amount) || amount < 0 || months === null) return null;
		const pack = obj(price.transform_quantity);
		const qty = num(item.quantity ?? 1);
		const div = num(pack.divide_by ?? 1);
		if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(div) || div <= 0) return null;
		const units = qty / div;
		total += amount * (pack.round === "down" ? Math.floor(units) : Math.ceil(units)) * months;
	}
	return cents(major(total, currency));
}

/** The plan's name: the price's nickname ("Price description" in Stripe), else `plan` in the
 * price's or the subscription's metadata, else the lookup key. Stripe sends no product name. */
function stripePlan(sub: Json, items: Json[]) {
	for (const { price } of items) {
		const p = obj(price);
		const name = str(p.nickname) ?? str(obj(p.metadata).plan);
		if (name) return name;
	}
	return (
		str(obj(sub.metadata).plan) ??
		items.map((x) => str(obj(x.price).lookup_key)).find(Boolean) ??
		null
	);
}

function readStripe(payload: Json, now: number): BillingEvent {
	const type = String(payload.type ?? "");
	const o = obj(obj(payload.data).object);
	const kind = str(o.object);
	const details = obj(o.customer_details);
	const currency = currencyOf(o.currency);
	const created = num(payload.created);
	const id = str(o.id);
	const data: Json = { provider: "stripe", stripe_type: type, object_id: id };
	const read: BillingEvent = {
		event: STRIPE_EVENTS[type] ?? eventName(type),
		at: iso(created > 0 ? created * 1000 : now),
		customer_id: str(o.customer),
		email: emailOf(o.customer_email, details.email, o.receipt_email),
		name: str(details.name) ?? str(o.customer_name),
		subscription: null,
		paid: null,
		data,
	};
	if (kind === "customer") {
		const gone = type === "customer.deleted";
		return {
			...read,
			event: null,
			customer_id: gone ? null : id,
			email: gone ? null : emailOf(o.email),
			name: str(o.name),
		};
	}
	if (kind === "subscription" && id) {
		const all = obj(o.items).data;
		const items = (Array.isArray(all) ? all : []).map(obj);
		const trialEnd = num(o.trial_end);
		read.subscription = {
			id,
			status: type === "customer.subscription.deleted" ? "canceled" : (str(o.status) ?? ""),
			plan: stripePlan(o, items),
			mrr: items.length ? stripeMonthly(items, currency) : null,
			currency,
		};
		Object.assign(data, {
			price_id: str(obj(items[0]?.price).id),
			cancel_at_period_end: o.cancel_at_period_end === true,
			...(trialEnd > 0 ? { trial_ends_at: iso(trialEnd * 1000) } : {}),
		});
		return read;
	}
	if (kind === "checkout.session" && o.payment_status === "paid") {
		const total = num(o.amount_total);
		if (total > 0) read.paid = { ref: str(o.invoice), value: major(total, currency), currency };
	}
	if (type === "invoice.payment_succeeded" || type === "invoice.paid") {
		const total = num(o.amount_paid);
		if (total > 0) read.paid = { ref: id, value: major(total, currency), currency };
	}
	if (type === "invoice.payment_failed" && num(o.amount_due) > 0)
		Object.assign(data, { amount: major(num(o.amount_due), currency), currency });
	// Payment intents, charges and the like name a customer too: kept only when they give an email.
	if (!read.email && !STRIPE_EVENTS[type]) read.event = null;
	return read;
}

const POLAR_EVENTS: Record<string, string> = {
	"order.paid": "billing.payment_succeeded",
	"order.created": "billing.checkout_completed",
	"subscription.active": "billing.subscription_started",
	"subscription.updated": "billing.subscription_updated",
	"subscription.canceled": "billing.subscription_canceled",
	"subscription.revoked": "billing.subscription_canceled",
};

function readPolar(payload: Json, now: number): BillingEvent {
	const type = String(payload.type ?? "");
	const d = obj(payload.data);
	const customer = obj(d.customer ?? d.user);
	const currency = currencyOf(d.currency);
	const id = str(d.id);
	const plan = str(obj(d.product).name);
	const data: Json = { provider: "polar", polar_type: type, object_id: id };
	const read: BillingEvent = {
		event: POLAR_EVENTS[type] ?? eventName(type),
		at: timeOf(payload.timestamp, now),
		customer_id: str(d.customer_id) ?? str(customer.id),
		email: emailOf(customer.email, d.customer_email),
		name: str(customer.name),
		subscription: null,
		paid: null,
		data,
	};
	if (type.startsWith("subscription.") && id) {
		const months = perMonth(d.recurring_interval, d.recurring_interval_count);
		const amount = num(d.amount);
		read.subscription = {
			id,
			status: type === "subscription.revoked" ? "canceled" : (str(d.status) ?? ""),
			plan,
			mrr:
				months !== null && Number.isFinite(amount)
					? cents(major(amount * months, currency))
					: null,
			currency,
		};
		data.cancel_at_period_end = d.cancel_at_period_end === true;
	} else if (type.startsWith("order.")) {
		if (plan) data.plan = plan;
		const total = num(d.total_amount ?? d.amount);
		if (
			total > 0 &&
			(type === "order.paid" ||
				(type === "order.created" && (d.paid === true || d.status === "paid")))
		)
			read.paid = { ref: id, value: major(total, currency), currency };
	}
	return read;
}

const LEMON_EVENTS: Record<string, string> = {
	order_created: "billing.checkout_completed",
	subscription_created: "billing.subscription_started",
	subscription_payment_success: "billing.payment_succeeded",
	subscription_payment_failed: "billing.payment_failed",
	subscription_cancelled: "billing.subscription_canceled",
};

function readLemon(payload: Json, now: number): BillingEvent {
	const type = String(obj(payload.meta).event_name ?? "");
	const attrs = obj(obj(payload.data).attributes);
	const id = str(obj(payload.data).id);
	const currency = currencyOf(attrs.currency);
	const total = num(attrs.total ?? attrs.subtotal);
	const value = total > 0 ? major(total, currency) : null;
	const plan = str(attrs.variant_name) ?? str(attrs.product_name);
	const paying = type.startsWith("subscription_payment_");
	const subscriptionId = paying ? str(attrs.subscription_id) : id;
	const orderPaid =
		type === "order_created" &&
		(!attrs.status || String(attrs.status).toLowerCase() === "paid");
	// A subscription's first payment comes twice: as its order, always sent, and as its `initial`
	// invoice, which names no order. The order counts as revenue; that invoice says the amount only.
	const firstInvoice =
		type === "subscription_payment_success" && attrs.billing_reason === "initial";
	const paid =
		value !== null && (orderPaid || (type === "subscription_payment_success" && !firstInvoice));
	// Orders and invoices are numbered apart: an invoice's own number can be some order's too.
	const paidRef = type === "order_created" ? id : id && `invoice:${id}`;
	return {
		event: LEMON_EVENTS[type] ?? eventName(type),
		at: timeOf(attrs.updated_at, now),
		customer_id: str(attrs.customer_id),
		email: emailOf(attrs.user_email),
		name: str(attrs.user_name),
		// A Lemon Squeezy subscription has no price on it, so its last payment stands for its month.
		subscription:
			type.startsWith("subscription_") && subscriptionId
				? type === "subscription_payment_success"
					? {
							id: subscriptionId,
							status: "active",
							mrr: value !== null ? cents(value) : undefined,
							currency,
						}
					: paying
						? null
						: { id: subscriptionId, status: str(attrs.status) ?? "", plan, currency }
				: null,
		paid: paid ? { ref: paidRef, value: value as number, currency } : null,
		data: {
			provider: "lemonsqueezy",
			ls_type: type,
			...(plan ? { plan } : {}),
			...((type === "subscription_payment_failed" || firstInvoice) && value
				? { amount: value, currency }
				: {}),
		},
	};
}

const READERS: Record<BillingProvider, (payload: Json, now: number) => BillingEvent> = {
	stripe: readStripe,
	polar: readPolar,
	lemonsqueezy: readLemon,
};

// ── Keeping what they say ────────────────────────────────────────────────────

const customers = schema.billingCustomers;
const subscriptions = schema.billingSubscriptions;
const pending = schema.billingPending;

/** An event waits this long for its customer's email: a "trial ends soon" weeks late helps no one. */
const WAIT_MS = 86_400_000;

const customerOf = (connectorId: string, customerId: string) =>
	db
		.select()
		.from(customers)
		.where(and(eq(customers.connector_id, connectorId), eq(customers.customer_id, customerId)))
		.get();

async function saveSubscription(connectorId: string, customerId: string, e: BillingEvent) {
	const s = e.subscription;
	if (!s) return;
	const set = {
		customer_id: customerId,
		status: s.status,
		currency: s.currency,
		event_at: e.at,
		...(s.plan !== undefined ? { plan: s.plan } : {}),
		...(s.mrr !== undefined ? { mrr: s.mrr } : {}),
	};
	// Events come in any order. Stripe's times are in whole seconds: at the same one, the
	// subscription's start and anything after its end are the older news.
	const later =
		e.event === "billing.subscription_started"
			? sql`${subscriptions.event_at} < ${e.at}`
			: sql`(${subscriptions.event_at} < ${e.at} OR (${subscriptions.event_at} = ${e.at} AND ${subscriptions.status} <> 'canceled'))`;
	await retrying(async () =>
		db
			.insert(subscriptions)
			.values({ connector_id: connectorId, subscription_id: s.id, ...set })
			.onConflictDoUpdate({
				target: [subscriptions.connector_id, subscriptions.subscription_id],
				set,
				setWhere: later,
			}),
	);
}

/**
 * The company at a domain, from its people's subscriptions: MRR is the sum of the paying ones (in
 * the currency of the latest), the plan the biggest one's. Nothing left clears a plan that came
 * from this customer, and one written by hand stays.
 */
async function syncCompany(
	c: BillingConnectorRow,
	customerId: string,
	domain: string,
	now: number,
) {
	const theirs = sql`FROM billing_subscriptions s
		JOIN billing_customers p ON p.connector_id = s.connector_id AND p.customer_id = s.customer_id
		JOIN billing_connectors b ON b.id = s.connector_id
		WHERE p.domain = ${domain} AND b.organization_id = ${c.organization_id}`;
	const paying = sql`s.status IN ('active', 'past_due')`;
	const current = sql`s.status IN ('active', 'past_due', 'trialing', 'on_trial')`;
	const update = async () => {
		const res = await retrying(async () =>
			db.run(sql`UPDATE companies SET
			mrr = CASE WHEN EXISTS (SELECT 1 ${theirs} AND ${paying} AND s.mrr IS NULL) THEN mrr
				ELSE (SELECT round(coalesce(sum(s.mrr), 0), 2) ${theirs} AND ${paying}
					AND s.currency = (SELECT s.currency ${theirs} AND ${paying} ORDER BY s.event_at DESC LIMIT 1)) END,
			plan = coalesce(
				(SELECT s.plan ${theirs} AND ${current} AND s.plan IS NOT NULL ORDER BY s.mrr DESC, s.event_at DESC LIMIT 1),
				CASE WHEN plan IN (SELECT plan FROM billing_subscriptions
					WHERE connector_id = ${c.id} AND customer_id = ${customerId} AND plan IS NOT NULL)
				THEN NULL ELSE plan END),
			updated_at = ${iso(now)}
			WHERE organization_id = ${c.organization_id} AND domain = ${domain}`),
		);
		return (res.meta.changes ?? 0) > 0;
	};
	if (await update()) return;
	const worth = await db.get(
		sql`SELECT 1 AS yes ${theirs} AND ${current} AND (s.plan IS NOT NULL OR s.mrr > 0) LIMIT 1`,
	);
	if (!worth) return;
	const name = domain.split(".")[0] ?? domain;
	const made = await upsertCompany(
		c.organization_id,
		{ name: name.charAt(0).toUpperCase() + name.slice(1), domain },
		{ now },
	).catch((error: unknown) => ({ error }));
	// Another event made it at the same moment: then it's there to update.
	if (!(await update()) && "error" in made) throw made.error;
}

/** The contact, and the event on their timeline, which starts the automations waiting for it. */
async function record(
	c: BillingConnectorRow,
	who: { email: string; name: string | null },
	event: string,
	data: Json,
	now: number,
) {
	const [{ upsertContact }, { recordEvent }] = await Promise.all([
		import("./contacts"),
		import("./automations"),
	]);
	const [first, ...rest] = who.name?.split(/\s+/) ?? [];
	await upsertContact(
		c.organization_id,
		{
			email: who.email,
			...(first ? { first_name: first } : {}),
			...(rest.length ? { last_name: rest.join(" ") } : {}),
		},
		now,
	);
	await recordEvent(c.organization_id, { event, email: who.email, data }, now);
}

type PendingEvent = {
	event: string;
	data: Json;
	paid?: BillingEvent["paid"];
};

async function recordWithPaid(
	c: BillingConnectorRow,
	who: { email: string; name: string | null },
	event: string,
	data: Json,
	paid: BillingEvent["paid"],
	now: number,
) {
	if (!paid) return record(c, who, event, data, now);
	const { value, currency } = paid;
	const counted = () => record(c, who, event, { ...data, value, currency }, now);
	if (!paid.ref) return counted();
	// `value` makes an event a purchase in Revenue. A checkout and its invoice tell of one payment:
	// the first has the value, the other says the amount only.
	const first = await once(`billing-paid:${c.id}:${paid.ref}`, counted, now);
	if (first.state !== "ran")
		await record(c, who, event, { ...data, amount: value, currency }, now);
}

/** Records what waited for this customer's email, oldest first. */
async function recordWaiting(
	c: BillingConnectorRow,
	customerId: string,
	who: { email: string; name: string | null },
	now: number,
) {
	const waiting = await db
		.select({ id: pending.id })
		.from(pending)
		.where(and(eq(pending.connector_id, c.id), eq(pending.customer_id, customerId)))
		.orderBy(asc(pending.created_at));
	for (const { id } of waiting) {
		// Whoever deletes it records it.
		const [row] = await db.delete(pending).where(eq(pending.id, id)).returning();
		if (!row || row.created_at < iso(now - WAIT_MS)) continue;
		const payload = row.event as PendingEvent;
		try {
			await recordWithPaid(c, who, payload.event, payload.data, payload.paid ?? null, now);
		} catch (error) {
			await retrying(async () => db.insert(pending).values(row).onConflictDoNothing());
			throw error;
		}
	}
}

async function takeEvent(c: BillingConnectorRow, e: BillingEvent, now: number) {
	const customerId = e.customer_id ?? e.email;
	if (!customerId) return;
	// Saved before the customer is looked up, and the customer before the subscriptions are: of two
	// events at the same moment, one sees both.
	await saveSubscription(c.id, customerId, e);
	const before = await customerOf(c.id, customerId);
	if (e.email)
		await retrying(async () =>
			db
				.insert(customers)
				.values({
					connector_id: c.id,
					customer_id: customerId,
					email: e.email as string,
					name: e.name,
					domain: domainFromEmail(e.email as string),
					event_at: e.at,
				})
				.onConflictDoUpdate({
					target: [customers.connector_id, customers.customer_id],
					set: {
						email: e.email as string,
						...(e.name ? { name: e.name } : {}),
						domain: domainFromEmail(e.email as string),
						event_at: e.at,
					},
					setWhere: lte(customers.event_at, e.at),
				}),
		);
	const known = e.email ? await customerOf(c.id, customerId) : before;

	if (known && (e.subscription || known.domain !== before?.domain)) {
		const has = await db
			.select({ id: subscriptions.subscription_id })
			.from(subscriptions)
			.where(
				and(
					eq(subscriptions.connector_id, c.id),
					eq(subscriptions.customer_id, customerId),
				),
			)
			.limit(1);
		if (has.length)
			for (const domain of new Set([before?.domain, known.domain]))
				if (domain) await syncCompany(c, customerId, domain, now);
	}

	if (known) await recordWaiting(c, customerId, known, now);
	if (!e.event) return;
	const s = e.subscription;
	const data: Json = {
		...e.data,
		...(s?.plan ? { plan: s.plan } : {}),
		...(s?.mrr ? { mrr: s.mrr, currency: s.currency } : {}),
	};
	if (!known) {
		const queued: PendingEvent = {
			event: e.event,
			data,
			...(e.paid ? { paid: e.paid } : {}),
		};
		await db.insert(pending).values({
			id: crypto.randomUUID(),
			connector_id: c.id,
			customer_id: customerId,
			event: queued as (typeof pending.$inferInsert)["event"],
			created_at: iso(now),
		});
		// The email may have come while this was being written.
		const since = await customerOf(c.id, customerId);
		if (since) await recordWaiting(c, customerId, since, now);
		return;
	}
	const who = { email: e.email ?? known.email, name: e.name ?? known.name };
	await recordWithPaid(c, who, e.event, data, e.paid, now);
}

/** Daily (cron.ts). */
export async function purgeBillingPending(now = Date.now()) {
	await retrying(async () =>
		db.delete(pending).where(lt(pending.created_at, iso(now - WAIT_MS))),
	);
}

async function sha256(text: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Public webhook handler mounted at POST /hooks/billing/:id. */
export async function handleBillingWebhook(
	id: string,
	request: Request,
	now = Date.now(),
): Promise<Response> {
	if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
	const connector = await db
		.select()
		.from(schema.billingConnectors)
		.where(eq(schema.billingConnectors.id, id))
		.get();
	if (!connector?.enabled) return new Response("Not found", { status: 404 });

	const provider = connector.provider as BillingProvider;
	const rawBody = await request.text();
	const secret = await decryptSecret(connector.secret_encrypted);
	if (!(await verifyBillingSignature(provider, secret, rawBody, request.headers, now))) {
		await retrying(async () =>
			db
				.update(schema.billingConnectors)
				.set({
					last_error:
						"An event was refused: its signature doesn't match the signing secret, or it was signed more than 5 minutes ago",
					updated_at: iso(now),
				})
				.where(eq(schema.billingConnectors.id, connector.id)),
		).catch(() => {});
		return new Response("Invalid signature", { status: 401 });
	}

	let parsed: Json;
	try {
		parsed = obj(JSON.parse(rawBody));
	} catch {
		return new Response("Invalid JSON", { status: 400 });
	}

	const read = READERS[provider](parsed, now);
	// The same on every try. Lemon Squeezy gives its events no id, so theirs is what they say.
	const eventId =
		(provider === "stripe" ? str(parsed.id) : null) ??
		(provider === "polar" ? request.headers.get("webhook-id") : null) ??
		(await sha256(rawBody));
	const out = await once(
		`billing:${connector.id}:${eventId}`,
		() => takeEvent(connector, read, now),
		now,
	);
	if (out.state === "busy") return busyResponse();
	if (out.state === "done") return Response.json({ received: true, repeated: true });

	await db
		.update(schema.billingConnectors)
		.set({
			events_processed: sql`${schema.billingConnectors.events_processed} + 1`,
			last_event_at: iso(now),
			last_error: null,
			updated_at: iso(now),
		})
		.where(eq(schema.billingConnectors.id, connector.id));

	return Response.json({ received: true, event: read.event });
}
