import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleBillingWebhook, saveBillingConnector } from "@/server/billing-connectors";
import { handleChangelogPage } from "@/server/changelog-public";
import { companyForEmail, domainFromEmail, listCompanies, upsertCompany } from "@/server/companies";
import { createSegment, createTopic, upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { insightDetail } from "@/server/insight-detail";
import { statsByTag } from "@/server/insights";
import {
	checkFeed,
	createNewsletter,
	handleNewsletterPage,
	issueCounts,
	previewArchive,
	updateNewsletter,
} from "@/server/newsletters";
import { handlePoll, pollBase, votersToSegment } from "@/server/polls";
import { inPublicScope, type PublicScope } from "@/server/public-host";
import {
	creditReferral,
	handleReferral,
	handleReferralPage,
	referralCode,
	referralPageUrl,
} from "@/server/referrals";
import { creditFor, purchaseOf, revenueOf } from "@/server/revenue";
import * as sentry from "@/server/sentry";
import { confirmToken, createForm, handleSubscribe, listForms } from "@/server/signup-forms";
import {
	conversationSurveyBase,
	createSurvey,
	handleSurveyPage,
	listResponses,
	recordResponse,
	surveyBase,
} from "@/server/surveys";
import { iso } from "@/server/time";
import { syncTurnstile, verifyTurnstile } from "@/server/turnstile";
import {
	hex,
	hmac,
	stripeCheckout,
	stripeEvent,
	stripeInvoice,
	stripePrice,
	stripeRequest,
	stripeSubscription,
} from "./billing-payloads";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

const NOW = Date.parse("2026-12-15T12:00:00Z");
const DAY = 86_400_000;
const SECRET = "whsec_audit_secret_1234";

const vars = env as unknown as {
	CLOUDFLARE_ACCOUNT_ID?: string;
	CLOUDFLARE_API_TOKEN?: string;
	API_IP_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
};

afterEach(() => {
	vi.restoreAllMocks();
	vars.CLOUDFLARE_ACCOUNT_ID = undefined;
	vars.CLOUDFLARE_API_TOKEN = undefined;
	vars.API_IP_LIMIT = undefined;
});

const scopeOf = (org: { id: string; domain: string }): PublicScope => ({
	base: `https://links.${org.domain}`,
	organizationId: org.id,
	domain: org.domain,
});

describe("MD4 audit: billing connectors & revenue", () => {
	it("preserves paid revenue when an invoice arrives before its customer email, and deduplicates", async () => {
		const org = await seedOrg();
		const conn = await saveBillingConnector(org.id, {
			provider: "stripe",
			name: "Stripe",
			signing_secret: SECRET,
		});
		const send = async (type: string, object: Record<string, unknown>, at = NOW) => {
			const res = await handleBillingWebhook(
				conn.id,
				await stripeRequest(SECRET, stripeEvent(type, object, at), at),
				at,
			);
			expect(res.status).toBe(200);
		};
		const cus = `cus_${uid()}`;
		const inv = `in_${uid()}`;
		// Invoice arrives first with NO customer_email, only customer id.
		await send(
			"invoice.payment_succeeded",
			stripeInvoice({ id: inv, customer: cus, customer_email: null, amount_paid: 4900 }),
			NOW,
		);
		// Customer email arrives a second later via customer.created.
		const email = `founder-${uid()}@acme.dev`;
		await send(
			"customer.created",
			{ id: cus, object: "customer", email, name: "Ada Lovelace" },
			NOW + 1000,
		);
		// Checkout for the same invoice arrives later: must NOT double-count revenue.
		await send(
			"checkout.session.completed",
			stripeCheckout({
				customer: cus,
				invoice: inv,
				amount_total: 4900,
				customer_details: { email, name: "Ada Lovelace" },
			}),
			NOW + 2000,
		);
		const events = await db
			.select({
				name: schema.contactEvents.name,
				value: schema.contactEvents.value,
				currency: schema.contactEvents.currency,
			})
			.from(schema.contactEvents)
			.innerJoin(schema.contacts, eq(schema.contacts.id, schema.contactEvents.contact_id))
			.where(
				and(
					eq(schema.contactEvents.organization_id, org.id),
					eq(schema.contacts.email, email),
				),
			);
		const paid = events.filter((e) => e.value !== null);
		expect(paid).toEqual([{ name: "billing.payment_succeeded", value: 49, currency: "USD" }]);
	});

	it("handles Lemon Squeezy zero/three-decimal currencies, skips unpaid orders, and deduplicates order + payment", async () => {
		const org = await seedOrg();
		const secret = "lemon-audit-secret";
		const conn = await saveBillingConnector(org.id, {
			provider: "lemonsqueezy",
			name: "Lemon",
			signing_secret: secret,
		});
		const post = async (event_name: string, dataId: string, attributes: object) => {
			const body = JSON.stringify({
				meta: { event_name },
				data: {
					type: "orders",
					id: dataId,
					attributes: {
						customer_id: 99,
						user_email: "buyer@tokyo.dev",
						user_name: "Kenji Sato",
						updated_at: iso(NOW),
						...attributes,
					},
				},
			});
			const res = await handleBillingWebhook(
				conn.id,
				new Request("https://mail.test/", {
					method: "POST",
					headers: { "x-signature": hex(await hmac(secret, body)) },
					body,
				}),
				NOW,
			);
			expect(res.status).toBe(200);
		};
		// Pending order must not count as revenue.
		await post("order_created", "ord_pending", {
			status: "pending",
			total: 5000,
			currency: "JPY",
		});
		// Paid JPY order + its subscription's initial invoice, which names no order: counted once at ¥5000 (not ¥50).
		await post("order_created", "ord_jpy_1", {
			status: "paid",
			total: 5000,
			currency: "JPY",
		});
		await post("subscription_payment_success", "inv_jpy_1", {
			subscription_id: "sub_jpy",
			billing_reason: "initial",
			status: "paid",
			total: 5000,
			currency: "JPY",
		});
		// 3-decimal currency (KWD): 12500 fils = 12.5 KWD.
		await post("order_created", "ord_kwd_1", {
			status: "paid",
			total: 12500,
			currency: "KWD",
		});
		const events = await db
			.select({
				name: schema.contactEvents.name,
				value: schema.contactEvents.value,
				currency: schema.contactEvents.currency,
			})
			.from(schema.contactEvents)
			.innerJoin(schema.contacts, eq(schema.contacts.id, schema.contactEvents.contact_id))
			.where(
				and(
					eq(schema.contactEvents.organization_id, org.id),
					eq(schema.contacts.email, "buyer@tokyo.dev"),
				),
			);
		const paid = events.filter((e) => e.value !== null);
		expect(paid).toEqual([
			{ name: "billing.checkout_completed", value: 5000, currency: "JPY" },
			{ name: "billing.checkout_completed", value: 12.5, currency: "KWD" },
		]);
		expect((await companyForEmail(org.id, "buyer@tokyo.dev"))?.mrr).toBe(5000);
	});

	it("returns null MRR instead of NaN/negative for invalid Stripe item quantities", async () => {
		const org = await seedOrg();
		const conn = await saveBillingConnector(org.id, {
			provider: "stripe",
			name: "Stripe",
			signing_secret: SECRET,
		});
		const email = `badqty-${uid()}@globex.dev`;
		await upsertCompany(org.id, { name: "Globex", domain: "globex.dev", mrr: 42 });
		await handleBillingWebhook(
			conn.id,
			await stripeRequest(
				SECRET,
				stripeEvent("invoice.paid", stripeInvoice({ customer_email: email }), NOW),
				NOW,
			),
			NOW,
		);
		await handleBillingWebhook(
			conn.id,
			await stripeRequest(
				SECRET,
				stripeEvent(
					"customer.subscription.created",
					stripeSubscription({}, [
						{ price: stripePrice({ nickname: "Pro" }), quantity: -3 },
					]),
					NOW + 1000,
				),
				NOW + 1000,
			),
			NOW + 1000,
		);
		// Invalid negative quantity -> mrr is null -> existing company MRR (42) stays untouched.
		expect((await companyForEmail(org.id, email))?.mrr).toBe(42);
	});

	it("clamps future email clicks in creditFor and trims currency whitespace in purchaseOf", async () => {
		const org = await seedOrg();
		const email = `buyer-${uid()}@guest.test`;
		const bId = `b_${uid()}`;
		const chatId = `cv_${uid()}`;
		// Opened 2 days before NOW, but clicked 1 day AFTER NOW.
		await db.insert(schema.emails).values({
			id: crypto.randomUUID(),
			organization_id: org.id,
			from: `news@${org.domain}`,
			to: [email],
			recipient: email,
			subject: "Promo",
			status: "sent",
			source: "broadcast",
			broadcast_id: bId,
			opened_at: iso(NOW - 2 * DAY),
			clicked_at: iso(NOW + DAY),
			created_at: iso(NOW - 3 * DAY),
		});
		// Chat happened 1 hour before NOW — should win over the 2-day-old open!
		await db.insert(schema.conversations).values({
			id: chatId,
			organization_id: org.id,
			subject: "Help",
			contact: email,
			contact_address: email,
			channel: "chat",
			last_message_at: iso(NOW - 3_600_000),
			last_inbound_at: iso(NOW - 3_600_000),
			created_at: iso(NOW - 3_600_000),
			updated_at: iso(NOW - 3_600_000),
		});
		const credit = await creditFor(org.id, email, NOW);
		expect(credit).toMatchObject({ type: "chat", id: chatId });
		expect(purchaseOf({ value: 25, currency: " usd " })).toEqual({
			value: 25,
			currency: "USD",
		});
		// Org-scoped revenueOf returns empty for another brand.
		expect(await revenueOf("broadcast", bId, [org.id])).toEqual([]);
	});
});

describe("MD4 audit: Turnstile Sentry reporting", () => {
	it("reports Cloudflare siteverify 5xx and network failures to Sentry", async () => {
		const org = await seedOrg();
		await db.insert(schema.turnstileWidgets).values({
			organization_id: org.id,
			sitekey: "0x4-site",
			secret: "0x4-secret",
			domains: ["mailroom.test"],
			updated_at: iso(NOW),
		});
		const reported: unknown[] = [];
		vi.spyOn(sentry, "reportError").mockImplementation(async (err) => {
			reported.push(err);
		});
		fakeOutside({
			extra: async (url) => {
				if (url.host === "challenges.cloudflare.com")
					return new Response("upstream error", { status: 503 });
				return undefined;
			},
		});
		expect(await verifyTurnstile(org.id, "tok", "203.0.113.1")).toBe(false);
		expect(reported).toHaveLength(1);

		fakeOutside({
			extra: async (url) => {
				if (url.host === "challenges.cloudflare.com") throw new Error("network down");
				return undefined;
			},
		});
		expect(await verifyTurnstile(org.id, "tok", "203.0.113.1")).toBe(false);
		expect(reported).toHaveLength(2);

		const org2 = await seedOrg();
		vars.CLOUDFLARE_ACCOUNT_ID = "acct-err";
		vars.CLOUDFLARE_API_TOKEN = "tok-err";
		fakeOutside({
			extra: async (url) => {
				if (url.host === "api.cloudflare.com")
					return Response.json(
						{ success: false, errors: [{ message: "rate limited" }] },
						{ status: 429 },
					);
				return undefined;
			},
		});
		const msg = await syncTurnstile(org2.id, "Brand", NOW);
		expect(msg).toContain("rate limited");
		expect(reported).toHaveLength(3);
	});
});

describe("MD4 audit: newsletters SSRF, XSS/CSS, isolation, and D1 chunking", () => {
	it("blocks private/loopback RSS URLs on save and blocks SSRF redirects in checkFeed", async () => {
		const org = await seedOrg();
		await expect(
			createNewsletter(org.id, {
				name: "SSRF Test",
				rss_url: "http://127.0.0.1/feed.xml",
			}),
		).rejects.toThrow(/private or local/i);
		await expect(
			createNewsletter(org.id, {
				name: "Metadata Test",
				rss_url: "http://169.254.169.254/latest/meta-data/",
			}),
		).rejects.toThrow(/private or local/i);

		const n = await createNewsletter(org.id, {
			name: "Redirect Test",
			rss_url: "https://blog.example.com/feed.xml",
		});
		fakeOutside({
			extra: async (url) => {
				if (url.hostname === "blog.example.com") {
					return new Response(null, {
						status: 302,
						headers: { location: "http://127.0.0.1/internal" },
					});
				}
				return undefined;
			},
		});
		expect(await checkFeed(n, NOW)).toBeNull();
		const updated = await db
			.select({ rss_error: schema.newsletters.rss_error })
			.from(schema.newsletters)
			.where(eq(schema.newsletters.id, n.id))
			.get();
		expect(updated?.rss_error).toMatch(/private or local/i);
	});

	it("blocks cross-brand form embedding and CSS cover URL breakout in previewArchive", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const formB = await createForm(orgB.id, {
			name: "Secret Brand B Form",
			title: "Brand B Exclusive",
			from: `hi@${orgB.domain}`,
		});
		const nA = await createNewsletter(orgA.id, { name: "Brand A News" });
		const html = await previewArchive(nA, {
			form_id: formB.id,
			look: { cover: "https://cdn.test/pic.jpg');background:url(https://evil.test/x" },
		});
		expect(html).not.toContain("Brand B Exclusive");
		expect(html).not.toContain(`/subscribe/${formB.id}`);
		// Its quote and parentheses are encoded, so it stays inside the cover's own url().
		expect(html).toContain("pic.jpg%27%29;background:url%28https://evil.test/x");
		expect(html).not.toMatch(/background:url\(["']?https:\/\/evil\.test/);
		// Even a valid-scheme cover with apostrophe/parens stored directly is percent-encoded before esc().
		const html2 = await previewArchive(
			{
				...nA,
				look: { cover: "https://cdn.test/o'hara(1).jpg" },
			},
			{},
		);
		expect(html2).toContain("https://cdn.test/o%27hara%281%29.jpg");
		expect(html2).not.toContain("&#39;)");
	});

	it("hides scheduled broadcasts on /view/<id>, handles >100 issueCounts, and preserves $& in issuePage", async () => {
		const org = await seedOrg();
		const n = await createNewsletter(org.id, {
			name: "Deals $$ & $& Weekly",
			public: true,
		});
		const schedId = crypto.randomUUID();
		const sent1Id = crypto.randomUUID();
		const sent2Id = crypto.randomUUID();
		await db.insert(schema.broadcasts).values([
			{
				id: schedId,
				organization_id: org.id,
				name: "Scheduled",
				from: `hi@${org.domain}`,
				subject: "Unpublished Scheduled Broadcast",
				html: "<p>Secret launch</p>",
				newsletter_id: n.id,
				status: "scheduled",
				scheduled_at: iso(NOW + DAY),
				created_at: iso(NOW - 3000),
				updated_at: iso(NOW - 3000),
			},
			{
				id: sent1Id,
				organization_id: org.id,
				name: "Issue 1",
				from: `hi@${org.domain}`,
				subject: "Issue 1",
				html: "<html><head></head><body><p>Body one</p></body></html>",
				newsletter_id: n.id,
				status: "sent",
				started_at: iso(NOW - 2000),
				slug: "issue-1",
				web: true,
				created_at: iso(NOW - 2000),
				updated_at: iso(NOW - 2000),
			},
			{
				id: sent2Id,
				organization_id: org.id,
				name: "Issue 2",
				from: `hi@${org.domain}`,
				subject: "Save $$ & $& today",
				html: "<p>Body two</p>",
				newsletter_id: n.id,
				status: "sent",
				started_at: iso(NOW - 1000),
				slug: "issue-2",
				web: true,
				created_at: iso(NOW - 1000),
				updated_at: iso(NOW - 1000),
			},
		]);
		expect(
			(await handleNewsletterPage(new Request(`https://mailroom.test/view/${schedId}`)))
				.status,
		).toBe(404);

		// Sent issue with $& in another issue's title must not corrupt </body> replacement.
		const page = await handleNewsletterPage(
			new Request(`https://mailroom.test/n/${n.slug}/issue-1`),
		);
		const text = await page.text();
		expect(text).toContain("Save $$ &amp; $&amp; today");
		expect(text.match(/<\/body>/gi)).toHaveLength(1);

		// Turning newsletter private immediately invalidates cache.
		await updateNewsletter(org.id, n.id, { public: false });
		expect(
			(await handleNewsletterPage(new Request(`https://mailroom.test/view/${sent1Id}`)))
				.status,
		).toBe(200);

		// >100 newsletter IDs stay safely under D1's 100-parameter limit.
		const many = [n.id, ...Array.from({ length: 115 }, (_, i) => `nl_missing_${i}`)];
		const counts = await issueCounts(many);
		expect(counts.get(n.id)).toBe(2);
	});
});

describe("MD4 audit: polls, surveys, signup forms, referrals & changelog isolation and safety", () => {
	it("isolates polls across custom domains, rejects POST, and scopes votersToSegment", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const { contact } = await upsertContact(orgB.id, { email: `v-${uid()}@b.test` });
		const bcBId = crypto.randomUUID();
		await db.insert(schema.broadcasts).values({
			id: bcBId,
			organization_id: orgB.id,
			name: "Poll",
			from: `hi@${orgB.domain}`,
			subject: "Poll",
			status: "sent",
			started_at: iso(NOW - 1000),
			design: {
				version: 1,
				theme: {} as never,
				blocks: [
					{
						id: "p1",
						type: "poll",
						question: "Pick?",
						options: ["A", "B"],
						align: "left",
					},
				],
			},
			created_at: iso(NOW - 1000),
			updated_at: iso(NOW - 1000),
		});
		const base = await pollBase(bcBId, contact.id);
		// POST rejected with 405.
		expect((await handlePoll(new Request(`${base}/p1/0`, { method: "POST" }))).status).toBe(
			405,
		);
		// On orgA's custom host, orgB's poll and web poll return 404.
		const foreignVote = await inPublicScope(scopeOf(orgA), () =>
			handlePoll(new Request(`${base}/p1/0`)),
		);
		expect(foreignVote.status).toBe(404);
		const foreignWeb = await inPublicScope(scopeOf(orgA), () =>
			handlePoll(new Request(`https://links.${orgA.domain}/poll/web/${bcBId}`)),
		);
		expect(foreignWeb.status).toBe(404);
		// Valid vote on main host works, then orgA cannot pull orgB's voters into orgA's segment.
		expect((await handlePoll(new Request(`${base}/p1/0`))).status).toBe(200);
		const segA = await createSegment(orgA.id, { name: "Stolen" });
		expect(await votersToSegment(orgA.id, bcBId, "p1", 0, segA.id, NOW)).toEqual({ added: 0 });
	});

	it("isolates surveys across custom domains & cross-org conversations, persists email, and handles concurrent upserts", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const sB = await createSurvey(orgB.id, { kind: "nps" });
		const { contact: cB } = await upsertContact(orgB.id, { email: `s-${uid()}@b.test` });
		const convA = crypto.randomUUID();
		await db.insert(schema.conversations).values({
			id: convA,
			organization_id: orgA.id,
			subject: "Org A ticket",
			contact: "u@a.test",
			contact_address: "u@a.test",
			last_message_at: iso(NOW),
			created_at: iso(NOW),
			updated_at: iso(NOW),
		});

		// Unsupported HTTP method -> 405.
		expect(
			(
				await handleSurveyPage(
					new Request(`https://mailroom.test/s/${sB.id}`, { method: "PUT" }),
				)
			).status,
		).toBe(405);
		// Custom host isolation.
		const foreign = await inPublicScope(scopeOf(orgA), () =>
			handleSurveyPage(new Request(`https://links.${orgA.domain}/s/${sB.id}`)),
		);
		expect(foreign.status).toBe(404);
		// Cross-org signed conversation link paired with orgB's survey -> 404 on GET and POST!
		const convBaseA = await conversationSurveyBase(convA);
		const crossPath = new URL(`${convBaseA}/${sB.id}/10`).pathname;
		expect(
			(await handleSurveyPage(new Request(`https://mailroom.test${crossPath}`))).status,
		).toBe(404);
		expect(
			(
				await handleSurveyPage(
					new Request(`https://mailroom.test${crossPath}`, {
						method: "POST",
						headers: { "x-mailroom-survey": "auto" },
					}),
				)
			).status,
		).toBe(404);

		// Contact email survey link persists contact email on survey_responses.
		const cBase = await surveyBase(cB.id);
		const cPath = new URL(`${cBase}/${sB.id}/9`).pathname;
		const auto = await handleSurveyPage(
			new Request(`https://mailroom.test${cPath}`, {
				method: "POST",
				headers: { "x-mailroom-survey": "auto" },
			}),
			NOW,
		);
		expect(auto.status).toBe(204);
		const [resp] = await listResponses(sB);
		expect(resp?.email).toBe(cB.email);

		// Concurrent recordResponse calls for the same contact never crash with UNIQUE constraint.
		const { contact: cB2 } = await upsertContact(orgB.id, { email: `race-${uid()}@b.test` });
		await Promise.all([
			recordResponse(
				sB,
				{ value: 8, contact_id: cB2.id, email: cB2.email, source: "email" },
				NOW,
			),
			recordResponse(
				sB,
				{ value: 9, contact_id: cB2.id, email: cB2.email, source: "email" },
				NOW,
			),
			recordResponse(
				sB,
				{ value: 10, contact_id: cB2.id, email: cB2.email, source: "email" },
				NOW,
			),
		]);
		const all = await listResponses(sB);
		expect(all.filter((r) => r.contact_id === cB2.id)).toHaveLength(1);
	});

	it("fixes topic alreadySubscribed, enforces single-use confirm tokens, and isolates confirm across custom hosts", async () => {
		fakeOutside();
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		expect(await listForms([])).toEqual([]);
		await expect(
			createForm(orgA.id, { name: "Bad", from: `hi@${orgA.domain}\r\nBcc: evil@x.test` }),
		).rejects.toThrow(/line breaks/i);

		const topic = await createTopic(orgA.id, {
			name: "Product News",
			default_subscription: "opt_out",
		});
		const form = await createForm(orgA.id, {
			name: "Topic Form",
			title: "Weekly\nUpdates",
			from: `hi@${orgA.domain}`,
			topic_id: topic.id,
		});
		const email = `topic-${uid()}@reader.test`;
		// Already opted into the topic -> no confirmation email sent.
		await upsertContact(orgA.id, {
			email,
			topics: [{ id: topic.id, subscription: "opt_in" }],
		});
		const res = await handleSubscribe(
			new Request(`https://mailroom.test/subscribe/${form.id}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ email }),
			}),
			NOW,
		);
		expect(res.status).toBe(200);
		const sentForExisting = await db
			.select()
			.from(schema.emails)
			.where(
				and(eq(schema.emails.organization_id, orgA.id), eq(schema.emails.recipient, email)),
			);
		expect(sentForExisting).toHaveLength(0);

		// New subscriber gets confirmation even with newline in form.title.
		const fresh = `fresh-${uid()}@reader.test`;
		const res2 = await handleSubscribe(
			new Request(`https://mailroom.test/subscribe/${form.id}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ email: fresh }),
			}),
			NOW,
		);
		expect(res2.status).toBe(200);
		const sentForFresh = await db
			.select()
			.from(schema.emails)
			.where(
				and(eq(schema.emails.organization_id, orgA.id), eq(schema.emails.recipient, fresh)),
			);
		expect(sentForFresh).toHaveLength(1);
		expect(sentForFresh[0]?.subject).toBe("Confirm your subscription to Weekly Updates");

		// Confirm token cannot be used on another org's custom host.
		const token = await confirmToken({ f: form.id, e: fresh }, NOW);
		const foreignGet = await inPublicScope(scopeOf(orgB), () =>
			handleSubscribe(
				new Request(`https://links.${orgB.domain}/subscribe/confirm?t=${token}`),
				NOW,
			),
		);
		expect(foreignGet.status).toBe(400);
		const foreignPost = await inPublicScope(scopeOf(orgB), () =>
			handleSubscribe(
				new Request(`https://links.${orgB.domain}/subscribe/confirm`, {
					method: "POST",
					body: new URLSearchParams({ t: token }),
				}),
				NOW,
			),
		);
		expect(foreignPost.status).toBe(400);
		expect(
			(
				await handleSubscribe(
					new Request(`https://mailroom.test/subscribe/confirm?t=${token}`, {
						method: "DELETE",
					}),
					NOW,
				)
			).status,
		).toBe(405);

		// Replaying POST /subscribe/confirm with the same token only fires onFormSubmitted once.
		const automations = await import("@/server/automations");
		const spy = vi.spyOn(automations, "onFormSubmitted").mockResolvedValue(undefined as never);
		const confirmReq = () =>
			new Request("https://mailroom.test/subscribe/confirm", {
				method: "POST",
				body: new URLSearchParams({ t: token }),
			});
		expect((await handleSubscribe(confirmReq(), NOW)).status).toBe(200);
		expect((await handleSubscribe(confirmReq(), NOW + 1000)).status).toBe(200);
		expect(spy).toHaveBeenCalledTimes(1);
	});

	it("prevents concurrent double-crediting in creditReferral and isolates /r/ across custom hosts", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const formB = await createForm(orgB.id, { name: "F", from: `hi@${orgB.domain}` });
		await createNewsletter(orgB.id, {
			name: "Ref News",
			form_id: formB.id,
			referrals: true,
			referral_rewards: [{ count: 1, reward: "Mug" }],
		});
		const { contact: referrer } = await upsertContact(orgB.id, {
			email: `ref-${uid()}@b.test`,
		});
		const { contact: friend } = await upsertContact(orgB.id, {
			email: `friend-${uid()}@b.test`,
		});
		const code = await referralCode(referrer);

		// Concurrent calls to creditReferral for the same friend must only increment once.
		const results = await Promise.all([
			creditReferral(orgB.id, code, friend, NOW),
			creditReferral(orgB.id, code, friend, NOW),
			creditReferral(orgB.id, code, friend, NOW),
		]);
		expect(results.filter(Boolean)).toHaveLength(1);
		const after = await db
			.select({ referrals: schema.contacts.referrals })
			.from(schema.contacts)
			.where(eq(schema.contacts.id, referrer.id))
			.get();
		expect(after?.referrals).toBe(1);

		// Custom host isolation on /r/<code> and /r/<code>/me/<sig>, plus CSP nonce on valid page.
		const foreignGo = await inPublicScope(scopeOf(orgA), () => handleReferral(code));
		expect(foreignGo.status).toBe(404);
		const pageUrl = await referralPageUrl(code);
		const sig = pageUrl.split("/me/")[1] ?? "";
		const foreignMe = await inPublicScope(scopeOf(orgA), () => handleReferralPage(code, sig));
		expect(foreignMe.status).toBe(404);

		const ownMe = await handleReferralPage(code, sig);
		expect(ownMe.status).toBe(200);
		const csp = ownMe.headers.get("content-security-policy") ?? "";
		expect(csp).toMatch(/script-src 'nonce-[a-f0-9]+'/);
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	});

	it("hardens public changelog with shownHere, reaction rate limit, CSP nonce, and template tag stripping", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const bcId = `bc_${uid()}`;
		await db.insert(schema.broadcasts).values({
			id: bcId,
			organization_id: orgB.id,
			name: "Release",
			from: `hi@${orgB.domain}`,
			subject: "Hi {{{FIRST_NAME|friend}}}, v3 shipped",
			preview_text: "Details for {{{contact.plan|everyone}}}",
			ab_test: {
				subjects: ["Variant A", "Winner: {{{FIRST_NAME|friends}}} v3 is live"],
				size: 20,
				metric: "opens",
				wait_minutes: 60,
				winner: 2,
			},
			html: "<p>body</p>",
			status: "sent",
			web: true,
			completed_at: iso(NOW),
			created_at: iso(NOW),
			updated_at: iso(NOW),
		});

		// Cross-org custom host returns 404 for page, feed, and react.
		expect(
			(
				await inPublicScope(scopeOf(orgA), () =>
					handleChangelogPage(
						new Request(`https://links.${orgA.domain}/changelog/${orgB.slug}`),
					),
				)
			).status,
		).toBe(404);
		expect(
			(
				await inPublicScope(scopeOf(orgA), () =>
					handleChangelogPage(
						new Request(`https://links.${orgA.domain}/changelog/${orgB.slug}/react`, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ id: bcId, emoji: "🔥" }),
						}),
					),
				)
			).status,
		).toBe(404);

		// HTML has CSP nonce, strips template tags, and picks A/B test winner subject.
		const res = await handleChangelogPage(
			new Request(`https://mailroom.test/changelog/${orgB.slug}`),
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-security-policy")).toMatch(/script-src 'nonce-[a-f0-9]+'/);
		const html = await res.text();
		expect(html).toContain("Winner: friends v3 is live");
		expect(html).not.toContain("{{{");

		// Malformed null JSON body returns 422 (never 500).
		const nullBody = await handleChangelogPage(
			new Request(`https://mailroom.test/changelog/${orgB.slug}/react`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "null",
			}),
		);
		expect(nullBody.status).toBe(422);

		// Rate limit on POST /react returns 429.
		vars.API_IP_LIMIT = { limit: async () => ({ success: false }) };
		const limited = await handleChangelogPage(
			new Request(`https://mailroom.test/changelog/${orgB.slug}/react`, {
				method: "POST",
				headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.5" },
				body: JSON.stringify({ id: bcId, emoji: "🔥" }),
			}),
		);
		expect(limited.status).toBe(429);
	});
});

describe("MD4 audit: companies & insights", () => {
	it("scopes companyForEmail by organization_id, rejects invalid domains, and supports >50-byte domains & searches", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const compB = await upsertCompany(
			orgB.id,
			{ name: "Brand B Corp", domain: "brandb.dev" },
			{ now: NOW },
		);
		const emailA = `user-${uid()}@other.dev`;
		// Simulate a mislinked contact whose company_id points to another brand's company.
		await db.insert(schema.contacts).values({
			id: crypto.randomUUID(),
			organization_id: orgA.id,
			email: emailA,
			company_id: compB.id,
			created_at: iso(NOW),
			updated_at: iso(NOW),
		});
		expect(await companyForEmail(orgA.id, emailA)).toBeNull();

		// Invalid domains with wildcards or consecutive dots are rejected.
		expect(domainFromEmail("x@a_b.com")).toBeNull();
		expect(domainFromEmail("x@bad..com")).toBeNull();
		await expect(upsertCompany(orgA.id, { name: "Bad", domain: "..com" })).rejects.toThrow(
			/valid domain/i,
		);

		// >50-byte domain and >50-byte search query succeed (no D1 LIKE 50-byte limit error).
		const longDomain = `${"enterprise".repeat(5)}.example.com`; // 62 chars
		const longName = "Very Long Enterprise Corporation Name Exceeding Fifty Bytes";
		const created = await upsertCompany(
			orgA.id,
			{ name: longName, domain: longDomain },
			{ now: NOW },
		);
		const memberEmail = `cto@${longDomain}`;
		await upsertContact(orgA.id, { email: memberEmail }, NOW);
		expect((await companyForEmail(orgA.id, memberEmail))?.id).toBe(created.id);
		const found = await listCompanies([orgA.id], { search: longName });
		expect(found.map((c) => c.id)).toEqual([created.id]);
	});

	it("filters mailroom_* tags in SQL before LIMIT in statsByTag and handles @ in display names in insightDetail", async () => {
		const org = await seedOrg();
		// Insert 25 distinct mailroom_* internal tags (each with 2 emails) + 1 real user tag (with 1 email).
		const rows: (typeof schema.emails.$inferInsert)[] = [];
		for (let i = 0; i < 25; i++) {
			for (let j = 0; j < 2; j++) {
				rows.push({
					id: crypto.randomUUID(),
					organization_id: org.id,
					from: `"@support" <noreply@${org.domain}>`,
					to: ["reader@gmail.com"],
					recipient: "reader@gmail.com",
					subject: "Internal",
					status: "delivered",
					tags: [{ name: `mailroom_internal_${i}`, value: "1" }],
					sent_at: iso(NOW - 5000),
					delivered_at: iso(NOW - 3000),
					created_at: iso(NOW - 6000),
				});
			}
		}
		rows.push({
			id: crypto.randomUUID(),
			organization_id: org.id,
			from: `"@support" <noreply@${org.domain}>`,
			to: ["reader@gmail.com"],
			recipient: "reader@gmail.com",
			subject: "User tagged",
			status: "delivered",
			tags: [{ name: "campaign", value: "winter" }],
			sent_at: iso(NOW - 5000),
			delivered_at: iso(NOW - 3000),
			created_at: iso(NOW - 6000),
		});
		for (const r of rows) await db.insert(schema.emails).values(r);

		const tags = await statsByTag(org.id, 7, NOW, 5);
		expect(tags).toHaveLength(1);
		expect(tags[0]).toMatchObject({ name: "campaign", value: "winter", sent: 1 });

		const detail = await insightDetail(
			org.id,
			{ kind: "tag", name: "campaign", value: "winter" },
			7,
			NOW,
		);
		expect(detail.bySender[0]?.domain).toBe(org.domain);
	});
});
