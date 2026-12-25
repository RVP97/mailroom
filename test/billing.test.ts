import { and, asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	handleBillingWebhook,
	purgeBillingPending,
	saveBillingConnector,
} from "@/server/billing-connectors";
import { companyForEmail, upsertCompany } from "@/server/companies";
import { db, schema } from "@/server/db";
import {
	base64,
	hex,
	hmac,
	stripeCheckout,
	stripeEvent,
	stripeInvoice,
	stripePrice,
	stripeRequest,
	stripeSubscription,
} from "./billing-payloads";
import { seedOrg, uid } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
});

const NOW = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60_000;
const DAY = 86_400_000;
const SECRET = "whsec_4fJq8Zk2Ns7Vb1Xc";

async function connect(provider = "stripe", secret = SECRET, org?: { id: string }) {
	const o = org ?? (await seedOrg());
	const c = await saveBillingConnector(o.id, {
		provider,
		name: provider,
		signing_secret: secret,
	});
	/** A Stripe event, `at` it was made and delivered. */
	const stripe = async (type: string, object: Record<string, unknown>, at = NOW) => {
		const res = await handleBillingWebhook(
			c.id,
			await stripeRequest(secret, stripeEvent(type, object, at), at),
			at,
		);
		expect(res.status).toBe(200);
		return (await res.json()) as { event?: string | null; repeated?: boolean };
	};
	return { org: o, id: c.id, stripe };
}

const eventsOf = (org: { id: string }, email: string) =>
	db
		.select({
			name: schema.contactEvents.name,
			data: schema.contactEvents.data,
			value: schema.contactEvents.value,
			currency: schema.contactEvents.currency,
		})
		.from(schema.contactEvents)
		.innerJoin(schema.contacts, eq(schema.contacts.id, schema.contactEvents.contact_id))
		.where(
			and(eq(schema.contactEvents.organization_id, org.id), eq(schema.contacts.email, email)),
		)
		.orderBy(asc(schema.contactEvents.created_at));

const scale = (o: Record<string, unknown> = {}, recurring = {}) =>
	stripePrice({ nickname: "Scale", ...o }, recurring);

describe("Stripe", () => {
	it("a subscription that starts before its checkout completes is recorded with it", async () => {
		const { org, stripe } = await connect();
		// Stripe's order: the subscription, then the invoice and the checkout.
		await stripe(
			"customer.subscription.created",
			stripeSubscription({}, [{ price: scale({ unit_amount: 49900 }) }]),
		);
		const who = { email: "ceo@hyperion.dev", name: "Elena Vance" };
		expect(await eventsOf(org, who.email)).toEqual([]);

		await stripe(
			"checkout.session.completed",
			stripeCheckout({ amount_total: 49900, customer_details: who }),
			NOW + 1000,
		);
		const events = await eventsOf(org, who.email);
		expect(events.map((e) => e.name).sort()).toEqual([
			"billing.checkout_completed",
			"billing.subscription_started",
		]);
		expect(events.find((e) => e.name === "billing.subscription_started")?.data).toMatchObject({
			plan: "Scale",
			mrr: 499,
			currency: "USD",
			price_id: "price_1MowQULkdIwHu7ixraBm864M",
		});
		expect(await companyForEmail(org.id, who.email)).toMatchObject({
			name: "Hyperion",
			plan: "Scale",
			mrr: 499,
		});
		const contact = await db
			.select()
			.from(schema.contacts)
			.where(eq(schema.contacts.email, who.email))
			.get();
		expect(contact).toMatchObject({ first_name: "Elena", last_name: "Vance" });
		expect(contact?.company_id).toBeTruthy();
	});

	it("one payment counts once in revenue, whichever of its events comes first", async () => {
		const { org, stripe } = await connect();
		const email = "jennyrosen@example.com";
		await stripe("invoice.payment_succeeded", stripeInvoice());
		await stripe("invoice.paid", stripeInvoice());
		await stripe("checkout.session.completed", stripeCheckout());
		// Subscriptions say what they cost, and aren't payments.
		await stripe("customer.subscription.updated", stripeSubscription());
		const events = await eventsOf(org, email);
		expect(events).toHaveLength(4);
		expect(events.filter((e) => e.value !== null)).toEqual([
			expect.objectContaining({
				name: "billing.payment_succeeded",
				value: 10,
				currency: "USD",
			}),
		]);
		// The next month's invoice is another payment.
		await stripe("invoice.payment_succeeded", stripeInvoice({ id: "in_2" }), NOW + 30 * DAY);
		expect((await eventsOf(org, email)).filter((e) => e.value !== null)).toHaveLength(2);
	});

	it("an unpaid checkout and a failed payment aren't revenue", async () => {
		const { org, stripe } = await connect();
		await stripe("checkout.session.completed", stripeCheckout({ payment_status: "unpaid" }));
		await stripe("invoice.payment_failed", stripeInvoice({ amount_paid: 0, status: "open" }));
		const events = await eventsOf(org, "jennyrosen@example.com");
		expect(events.map((e) => [e.name, e.value])).toEqual(
			expect.arrayContaining([
				["billing.checkout_completed", null],
				["billing.payment_failed", null],
			]),
		);
		expect(events.find((e) => e.name === "billing.payment_failed")?.data).toMatchObject({
			amount: 10,
			currency: "USD",
		});
	});

	it.each([
		["monthly, one seat", [{ price: scale() }], 10],
		["monthly, 12 seats", [{ price: scale(), quantity: 12 }], 120],
		["yearly", [{ price: scale({ unit_amount: 120000 }, { interval: "year" }) }], 100],
		[
			"yearly, 5 seats",
			[{ price: scale({ unit_amount: 9900 }, { interval: "year" }), quantity: 5 }],
			41.25,
		],
		["every 3 months", [{ price: scale({ unit_amount: 3000 }, { interval_count: 3 }) }], 10],
		["weekly", [{ price: scale({ unit_amount: 300 }, { interval: "week" }) }], 13],
		[
			"a base price and seats",
			[{ price: scale({ unit_amount: 5000 }) }, { price: scale(), quantity: 3 }],
			80,
		],
		[
			"usage-based items count nothing",
			[
				{ price: scale() },
				{
					price: scale({ unit_amount: 2 }, { usage_type: "metered" }),
					quantity: undefined,
				},
			],
			10,
		],
		[
			"fractions of a cent",
			[
				{
					price: scale({ unit_amount: null, unit_amount_decimal: "0.5" }),
					quantity: 10_000,
				},
			],
			50,
		],
		[
			"packages of 5",
			[
				{
					price: scale({ transform_quantity: { divide_by: 5, round: "up" } }),
					quantity: 12,
				},
			],
			30,
		],
	])("MRR: %s", async (_name, items, mrr) => {
		const { org, stripe } = await connect();
		await stripe("invoice.paid", stripeInvoice({ customer_email: "a@initech.dev" }));
		await stripe("customer.subscription.created", stripeSubscription({}, items));
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			plan: "Scale",
			mrr,
		});
	});

	it("reads currencies without cents, and leaves an MRR it can't tell alone", async () => {
		const { org, stripe } = await connect();
		await upsertCompany(org.id, { name: "Initech KK", domain: "initech.dev", mrr: 7 });
		await stripe("invoice.paid", stripeInvoice({ customer_email: "a@initech.dev" }));
		const tiered = scale({
			billing_scheme: "tiered",
			tiers_mode: "graduated",
			unit_amount: null,
			unit_amount_decimal: null,
		});
		await stripe("customer.subscription.created", stripeSubscription({}, [{ price: tiered }]));
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			// A name a person gave it stays.
			name: "Initech KK",
			plan: "Scale",
			mrr: 7,
		});
		await stripe(
			"customer.subscription.updated",
			stripeSubscription({ currency: "jpy" }, [{ price: scale({ currency: "jpy" }) }]),
			NOW + MIN,
		);
		expect((await companyForEmail(org.id, "a@initech.dev"))?.mrr).toBe(1000);
	});

	it("a trial counts no MRR, says when it ends, and cancelling takes it all away", async () => {
		const { org, stripe } = await connect();
		const email = "a@initech.dev";
		await stripe("invoice.paid", stripeInvoice({ customer_email: email, amount_paid: 0 }));
		const items = [{ price: scale() }];
		const trialEnd = NOW + 14 * DAY;
		const trialing = stripeSubscription(
			{ status: "trialing", trial_end: trialEnd / 1000 },
			items,
		);
		await stripe("customer.subscription.created", trialing);
		expect(await companyForEmail(org.id, email)).toMatchObject({ plan: "Scale", mrr: 0 });
		const ending = await stripe(
			"customer.subscription.trial_will_end",
			trialing,
			NOW + 11 * DAY,
		);
		expect(ending.event).toBe("billing.trial_ending");
		expect(
			(await eventsOf(org, email)).find((e) => e.name === "billing.trial_ending")?.data,
		).toMatchObject({ plan: "Scale", trial_ends_at: new Date(trialEnd).toISOString() });

		await stripe("customer.subscription.updated", stripeSubscription({}, items), trialEnd);
		expect((await companyForEmail(org.id, email))?.mrr).toBe(10);
		const over = await stripe(
			"customer.subscription.deleted",
			stripeSubscription({ status: "canceled", ended_at: trialEnd / 1000 }, items),
			trialEnd + DAY,
		);
		expect(over.event).toBe("billing.subscription_canceled");
		expect(await companyForEmail(org.id, email)).toMatchObject({ plan: null, mrr: 0 });
		expect((await eventsOf(org, email)).at(-1)?.name).toBe("billing.subscription_canceled");
	});

	it("a company's MRR is all its people's subscriptions, and an older event changes nothing", async () => {
		const { org, stripe } = await connect();
		const pro = [{ price: scale({ nickname: "Pro", unit_amount: 5000 }) }];
		await stripe("invoice.paid", stripeInvoice({ customer_email: "a@initech.dev" }));
		await stripe(
			"customer.updated",
			{ id: "cus_2", object: "customer", email: "b@initech.dev", name: null },
			NOW,
		);
		await stripe("customer.subscription.created", stripeSubscription({}, [{ price: scale() }]));
		const second = { id: "sub_2", customer: "cus_2" };
		await stripe("customer.subscription.created", stripeSubscription(second, pro), NOW + MIN);
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			plan: "Pro",
			mrr: 60,
		});
		await stripe(
			"customer.subscription.deleted",
			stripeSubscription({ ...second, status: "canceled" }, pro),
			NOW + 3 * MIN,
		);
		const left = { plan: "Scale", mrr: 10 };
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject(left);
		// An update from before the end, delivered after it.
		await stripe(
			"customer.subscription.updated",
			stripeSubscription(second, pro),
			NOW + 2 * MIN,
		);
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject(left);
	});

	it("a personal address gets the events and makes no company", async () => {
		const { org, stripe } = await connect();
		await stripe("invoice.paid", stripeInvoice({ customer_email: "jenny@gmail.com" }));
		await stripe("customer.subscription.created", stripeSubscription({}, [{ price: scale() }]));
		expect(await eventsOf(org, "jenny@gmail.com")).toHaveLength(2);
		expect(
			await db
				.select()
				.from(schema.companies)
				.where(eq(schema.companies.organization_id, org.id)),
		).toEqual([]);
	});

	it("an event whose customer stays unknown is let go after a day", async () => {
		const { org, stripe } = await connect();
		await stripe("customer.subscription.trial_will_end", stripeSubscription());
		await purgeBillingPending(NOW + DAY - 1);
		expect(await db.select().from(schema.billingPending)).toHaveLength(1);
		// The email comes too late for "your trial ends soon".
		await stripe("invoice.paid", stripeInvoice(), NOW + 2 * DAY);
		expect((await eventsOf(org, "jennyrosen@example.com")).map((e) => e.name)).toEqual([
			"billing.invoice_paid",
		]);
		expect(await db.select().from(schema.billingPending)).toEqual([]);
	});

	it("handles an event once, and refuses an old signature", async () => {
		const { org, id } = await connect();
		const event = stripeEvent("invoice.payment_succeeded", stripeInvoice(), NOW);
		const send = async (sentAt: number, now: number) =>
			handleBillingWebhook(id, await stripeRequest(SECRET, event, sentAt), now);
		expect((await send(NOW, NOW)).status).toBe(200);
		// Stripe signs each retry anew.
		const again = await send(NOW + 60 * MIN, NOW + 60 * MIN);
		expect(await again.json()).toEqual({ received: true, repeated: true });
		expect(await eventsOf(org, "jennyrosen@example.com")).toHaveLength(1);

		expect((await send(NOW, NOW + 4 * MIN)).status).toBe(200);
		expect((await send(NOW, NOW + 6 * MIN)).status).toBe(401);
		expect((await send(NOW + 6 * MIN, NOW)).status).toBe(401);
		const connector = await db
			.select()
			.from(schema.billingConnectors)
			.where(eq(schema.billingConnectors.id, id))
			.get();
		expect(connector?.last_error).toContain("more than 5 minutes ago");
		expect(connector?.events_processed).toBe(1);
	});

	it("an event that fails is handled when Stripe sends it again", async () => {
		const { org, id } = await connect();
		const automations = await import("@/server/automations");
		const failing = vi
			.spyOn(automations, "recordEvent")
			.mockRejectedValueOnce(new Error("D1_ERROR: internal error"));
		const event = stripeEvent("invoice.payment_succeeded", stripeInvoice(), NOW);
		await expect(
			handleBillingWebhook(id, await stripeRequest(SECRET, event, NOW), NOW),
		).rejects.toThrow("D1_ERROR");
		failing.mockRestore();
		const res = await handleBillingWebhook(
			id,
			await stripeRequest(SECRET, event, NOW + MIN),
			NOW + MIN,
		);
		expect(res.status).toBe(200);
		expect(await eventsOf(org, "jennyrosen@example.com")).toEqual([
			expect.objectContaining({ name: "billing.payment_succeeded", value: 10 }),
		]);
	});

	it("takes any of the signatures sent while a secret is rolled", async () => {
		const { id } = await connect();
		const body = JSON.stringify(stripeEvent("invoice.paid", stripeInvoice(), NOW));
		const t = NOW / 1000;
		const ours = hex(await hmac(SECRET, `${t}.${body}`));
		const other = hex(await hmac("whsec_other", `${t}.${body}`));
		const post = (signature: string) =>
			handleBillingWebhook(
				id,
				new Request("https://mail.test/", {
					method: "POST",
					headers: { "stripe-signature": signature },
					body,
				}),
				NOW,
			);
		expect((await post(`t=${t},v1=${other},v0=${ours}`)).status).toBe(401);
		expect((await post(`t=${t},v1=${ours},v1=${other},v0=${other}`)).status).toBe(200);
	});
});

describe("Polar", () => {
	const subscription = (o: Record<string, unknown> = {}) => ({
		id: "e2a1b2c3-0000-4000-8000-000000000001",
		amount: 120000,
		currency: "usd",
		recurring_interval: "year",
		recurring_interval_count: 1,
		status: "active",
		cancel_at_period_end: false,
		customer_id: "c1",
		customer: { id: "c1", email: "a@initech.dev", name: "Ana Ruiz" },
		product: { id: "p1", name: "Team" },
		...o,
	});
	const post = async (
		id: string,
		key: string | Uint8Array,
		payload: unknown,
		o: { sentAt?: number; msg?: string; now?: number } = {},
	) => {
		const body = JSON.stringify(payload);
		const msg = o.msg ?? `msg_${uid()}`;
		const ts = String(Math.floor((o.sentAt ?? NOW) / 1000));
		return handleBillingWebhook(
			id,
			new Request("https://mail.test/", {
				method: "POST",
				headers: {
					"webhook-id": msg,
					"webhook-timestamp": ts,
					"webhook-signature": `v1,${base64(await hmac(key, `${msg}.${ts}.${body}`))}`,
				},
				body,
			}),
			o.now ?? NOW,
		);
	};
	const event = (type: string, data: unknown, at = NOW) => ({
		type,
		timestamp: new Date(at).toISOString(),
		data,
	});

	it("verifies older secrets (the key as written) and Standard Webhooks ones (base64)", async () => {
		const active = event("subscription.active", subscription());
		const older = await connect("polar", "polar_whs_ovZbCsS6zU9RxsVnYfUgjSbtEXyBUVs1");
		expect(
			(await post(older.id, "polar_whs_ovZbCsS6zU9RxsVnYfUgjSbtEXyBUVs1", active)).status,
		).toBe(200);
		expect((await post(older.id, "polar_whs_someone_else", active)).status).toBe(401);

		const key = crypto.getRandomValues(new Uint8Array(24));
		const newer = await connect("polar", `whsec_${base64(key)}`);
		expect((await post(newer.id, key, active)).status).toBe(200);
		expect((await post(newer.id, key, active, { now: NOW + 6 * MIN })).status).toBe(401);
	});

	it("works out MRR from the interval, and handles each webhook-id once", async () => {
		const secret = "polar_whs_ovZbCsS6zU9RxsVnYfUgjSbtEXyBUVs1";
		const { org, id } = await connect("polar", secret);
		const active = event("subscription.active", subscription());
		await post(id, secret, active, { msg: "msg_1" });
		const again = await post(id, secret, active, { msg: "msg_1" });
		expect(await again.json()).toEqual({ received: true, repeated: true });
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			plan: "Team",
			mrr: 100,
		});

		// Scheduled to end: still paying. Then it ends.
		const later = NOW + MIN;
		await post(
			id,
			secret,
			event("subscription.canceled", subscription({ cancel_at_period_end: true }), later),
		);
		expect((await companyForEmail(org.id, "a@initech.dev"))?.mrr).toBe(100);
		await post(
			id,
			secret,
			event("subscription.revoked", subscription({ status: "canceled" }), later + MIN),
		);
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			plan: null,
			mrr: 0,
		});

		const events = await eventsOf(org, "a@initech.dev");
		expect(events).toHaveLength(3);
		expect(events.every((e) => e.value === null)).toBe(true);
	});

	it("an order's payment counts once", async () => {
		const secret = "polar_whs_ovZbCsS6zU9RxsVnYfUgjSbtEXyBUVs1";
		const { org, id } = await connect("polar", secret);
		const order = {
			id: "o1",
			status: "paid",
			paid: true,
			total_amount: 2900,
			currency: "usd",
			customer_id: "c1",
			customer: { id: "c1", email: "a@initech.dev", name: "Ana Ruiz" },
			product: { id: "p1", name: "Team" },
		};
		await post(id, secret, event("order.created", order));
		await post(id, secret, event("order.paid", order));
		const events = await eventsOf(org, "a@initech.dev");
		expect(events).toHaveLength(2);
		expect(events.filter((e) => e.value !== null)).toEqual([
			expect.objectContaining({ value: 29, currency: "USD" }),
		]);
	});
});

describe("Lemon Squeezy", () => {
	it("syncs the plan and the last payment, and takes the same delivery once", async () => {
		const secret = "lemon-secret";
		const { org, id } = await connect("lemonsqueezy", secret);
		const post = async (event_name: string, dataId: string, attributes: object) => {
			const body = JSON.stringify({
				meta: { event_name },
				data: {
					type: "subscriptions",
					id: dataId,
					attributes: {
						customer_id: 42,
						user_email: "a@initech.dev",
						user_name: "Ana Ruiz",
						...attributes,
					},
				},
			});
			const res = await handleBillingWebhook(
				id,
				new Request("https://mail.test/", {
					method: "POST",
					headers: { "x-signature": hex(await hmac(secret, body)) },
					body,
				}),
				NOW,
			);
			expect(res.status).toBe(200);
			return res.json();
		};
		const started = {
			status: "active",
			variant_name: "Studio",
			updated_at: "2026-12-10T12:00:00.000000Z",
		};
		await post("subscription_created", "7", started);
		expect(await post("subscription_created", "7", started)).toMatchObject({ repeated: true });
		await post("subscription_payment_success", "90", {
			subscription_id: 7,
			total: 1900,
			currency: "USD",
			status: "paid",
			updated_at: "2026-12-10T12:00:01.000000Z",
		});
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			plan: "Studio",
			mrr: 19,
		});
		await post("subscription_expired", "7", {
			...started,
			status: "expired",
			updated_at: "2027-01-10T12:00:00.000000Z",
		});
		expect(await companyForEmail(org.id, "a@initech.dev")).toMatchObject({
			plan: null,
			mrr: 0,
		});
		const values = (await eventsOf(org, "a@initech.dev")).map((e) => e.value);
		expect(values).toHaveLength(3);
		expect(values.filter((v) => v !== null)).toEqual([19]);
	});

	it("counts a subscription's first payment once, and each renewal, whatever order they come in", async () => {
		const secret = "lemon-secret";
		const { org, id } = await connect("lemonsqueezy", secret);
		const post = async (event_name: string, dataId: string, attributes: object) => {
			const body = JSON.stringify({
				meta: { event_name },
				data: {
					id: dataId,
					attributes: {
						customer_id: 43,
						user_email: "b@initech.dev",
						currency: "USD",
						status: "paid",
						total: 1900,
						...attributes,
					},
				},
			});
			const res = await handleBillingWebhook(
				id,
				new Request("https://mail.test/", {
					method: "POST",
					headers: { "x-signature": hex(await hmac(secret, body)) },
					body,
				}),
				NOW,
			);
			expect(res.status).toBe(200);
		};
		const invoice = { subscription_id: 8, updated_at: "2026-12-10T12:00:01.000000Z" };
		await post("subscription_payment_success", "90", { ...invoice, billing_reason: "initial" });
		expect((await companyForEmail(org.id, "b@initech.dev"))?.mrr).toBe(19);
		await post("order_created", "91", { updated_at: "2026-12-10T12:00:00.000000Z" });
		// The renewal's invoice has the number of that order, and it is told twice.
		for (const second of ["01", "02"])
			await post("subscription_payment_success", "91", {
				subscription_id: 8,
				billing_reason: "renewal",
				updated_at: `2027-01-10T12:00:${second}.000000Z`,
			});
		const events = await eventsOf(org, "b@initech.dev");
		expect(events).toHaveLength(4);
		expect(
			events
				.filter((e) => e.value !== null)
				.map((e) => [e.name, e.value])
				.sort(),
		).toEqual([
			["billing.checkout_completed", 19],
			["billing.payment_succeeded", 19],
		]);
	});
});
