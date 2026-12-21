/**
 * Stripe and Polar events as they arrive. The objects are the examples in their API references
 * (docs.stripe.com/api/subscriptions/object, /invoices/object, /checkout/sessions/object;
 * polar.sh/docs/api-reference), less the fields nothing here could read. Note what a Stripe
 * subscription lacks: the customer's email, and any amount outside its items' prices.
 */

type Json = Record<string, unknown>;

export async function hmac(key: string | Uint8Array, message: string) {
	const raw = typeof key === "string" ? new TextEncoder().encode(key) : key;
	const k = await crypto.subtle.importKey(
		"raw",
		raw as BufferSource,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message)));
}
export const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

export const CUSTOMER = "cus_Na6dX7aXxi11N4";
export const SUBSCRIPTION = "sub_1MowQVLkdIwHu7ixeRlqHVzs";

export const stripePrice = (o: Json = {}, recurring: Json = {}) => ({
	id: "price_1MowQULkdIwHu7ixraBm864M",
	object: "price",
	active: true,
	billing_scheme: "per_unit",
	created: 1679609766,
	currency: "usd",
	custom_unit_amount: null,
	livemode: false,
	lookup_key: null,
	metadata: {},
	nickname: null,
	product: "prod_Na6dGcTsmU0I4R",
	recurring: {
		interval: "month",
		interval_count: 1,
		trial_period_days: null,
		usage_type: "licensed",
		...recurring,
	},
	tax_behavior: "unspecified",
	tiers_mode: null,
	transform_quantity: null,
	type: "recurring",
	unit_amount: 1000,
	unit_amount_decimal: "1000",
	...o,
});

export const stripeSubscription = (o: Json = {}, items: Json[] = [{}]) => ({
	id: SUBSCRIPTION,
	object: "subscription",
	billing_cycle_anchor: 1679609767,
	cancel_at: null,
	cancel_at_period_end: false,
	canceled_at: null,
	collection_method: "charge_automatically",
	created: 1679609767,
	currency: "usd",
	customer: CUSTOMER,
	description: null,
	discounts: null,
	ended_at: null,
	items: {
		object: "list",
		data: items.map((x) => ({
			id: "si_Na6dzxczY5fwHx",
			object: "subscription_item",
			created: 1679609768,
			current_period_end: 1682288167,
			current_period_start: 1679609767,
			metadata: {},
			price: stripePrice(),
			quantity: 1,
			subscription: SUBSCRIPTION,
			...x,
		})),
		has_more: false,
		total_count: items.length,
		url: `/v1/subscription_items?subscription=${SUBSCRIPTION}`,
	},
	latest_invoice: "in_1MowQWLkdIwHu7ixuzkSPfKd",
	livemode: false,
	metadata: {},
	start_date: 1679609767,
	status: "active",
	trial_end: null,
	trial_start: null,
	...o,
});

export const stripeInvoice = (o: Json = {}) => ({
	id: "in_1MowQWLkdIwHu7ixuzkSPfKd",
	object: "invoice",
	account_country: "US",
	account_name: "Stripe Docs",
	amount_due: 1000,
	amount_paid: 1000,
	amount_remaining: 0,
	billing_reason: "subscription_create",
	created: 1679609767,
	currency: "usd",
	customer: CUSTOMER,
	customer_email: "jennyrosen@example.com",
	customer_name: "Jenny Rosen",
	lines: { object: "list", data: [], has_more: false, total_count: 0 },
	metadata: {},
	parent: {
		quote_details: null,
		subscription_details: { metadata: {}, subscription: SUBSCRIPTION },
		type: "subscription_details",
	},
	status: "paid",
	subtotal: 1000,
	total: 1000,
	...o,
});

export const stripeCheckout = (o: Json = {}) => ({
	id: "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u",
	object: "checkout.session",
	amount_subtotal: 1000,
	amount_total: 1000,
	client_reference_id: null,
	created: 1679600215,
	currency: "usd",
	customer: CUSTOMER,
	customer_creation: null,
	customer_details: {
		address: null,
		email: "jennyrosen@example.com",
		name: "Jenny Rosen",
		phone: null,
		tax_exempt: "none",
		tax_ids: [],
	},
	customer_email: null,
	invoice: "in_1MowQWLkdIwHu7ixuzkSPfKd",
	livemode: false,
	metadata: {},
	mode: "subscription",
	payment_intent: null,
	payment_status: "paid",
	status: "complete",
	subscription: SUBSCRIPTION,
	...o,
});

let n = 0;
/** The event around an object. */
export const stripeEvent = (type: string, object: Json, at: number, o: Json = {}) => ({
	id: `evt_1NG8Du2eZvKYlo2CUI79${String(++n).padStart(4, "0")}`,
	object: "event",
	api_version: "2025-03-31.basil",
	created: Math.floor(at / 1000),
	data: { object },
	livemode: false,
	pending_webhooks: 1,
	request: { id: null, idempotency_key: null },
	type,
	...o,
});

/** Posted as Stripe signs it: https://docs.stripe.com/webhooks#verify-manually. */
export async function stripeRequest(secret: string, event: unknown, sentAt: number) {
	const body = JSON.stringify(event);
	const t = Math.floor(sentAt / 1000);
	return new Request("https://mail.test/hooks/billing/x", {
		method: "POST",
		headers: { "stripe-signature": `t=${t},v1=${hex(await hmac(secret, `${t}.${body}`))}` },
		body,
	});
}
