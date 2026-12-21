import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { handleApi } from "@/server/api";
import { authenticate, createKey } from "@/server/api-keys";
import { purge } from "@/server/cron";
import { db, schema } from "@/server/db";
import { settleRequestLogs } from "@/server/request-logs";
import { outcomeOf, settleTestEmails } from "@/server/test-mode";
import { iso } from "@/server/time";
import { createWebhook } from "@/server/webhook-admin";
import { fakeOutside, seedOrg } from "./helpers";

// A batch is settled after the answer: here the test waits for it (settled()).
const later: Promise<unknown>[] = [];
vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: (p: Promise<unknown>) => {
		later.push(p);
	},
}));
const settled = async () => {
	while (later.length) await Promise.all(later.splice(0));
};

const call = async (
	key: string,
	method: string,
	path: string,
	body?: unknown,
	headers: Record<string, string> = {},
) => {
	const res = await handleApi(
		new Request(`https://mailroom.test/api${path}`, {
			method,
			headers: { authorization: `Bearer ${key}`, ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	// biome-ignore lint/suspicious/noExplicitAny: the tests read whatever came back.
	return { status: res.status, body: (await res.json()) as any };
};

/** An organization with a test key, a live key and a webhook taking every email event. */
async function setUp(permission: "full" | "sending" = "full") {
	const hooked: { type: string; data: Record<string, unknown> }[] = [];
	const outside = fakeOutside({
		extra: async (url, init) => {
			if (url.host !== "app.example.com") return undefined;
			hooked.push(JSON.parse(String(init?.body)));
			return new Response("ok");
		},
	});
	const org = await seedOrg();
	const make = (test: boolean) =>
		createKey({ organizationId: org.id, name: test ? "test" : "live", permission, test });
	const [test, live] = [await make(true), await make(false)];
	await createWebhook(org.id, {
		url: "https://app.example.com/hook",
		events: [
			"email.sent",
			"email.delivered",
			"email.bounced",
			"email.complained",
			"email.suppressed",
			"email.scheduled",
		],
	});
	return { ...org, from: `Shop <hello@${org.domain}>`, test, live, hooked, outside };
}

const email = (o: { from: string }, to: string | string[], more = {}) => ({
	from: o.from,
	to,
	subject: "Your order",
	html: "<p>Hi</p>",
	...more,
});

describe("test mode", () => {
	it("makes keys that say they're for tests, and knows them by the row, not the name", async () => {
		const o = await setUp();
		expect(o.test.token).toMatch(/^mr_test_[A-Za-z0-9]{40}$/);
		expect(await authenticate(`Bearer ${o.test.token}`)).toMatchObject({ test: true });
		expect(await authenticate(`Bearer ${o.live.token}`)).toMatchObject({ test: false });
		const made = await call(o.live.token, "POST", "/api-keys", { name: "CI", test: true });
		expect(made.body.token).toMatch(/^mr_test_/);
		const { body } = await call(o.live.token, "GET", "/api-keys");
		expect(body.data.filter((k: { test: boolean }) => k.test)).toHaveLength(2);
	});

	it("decides what happens by the address, as Resend's and SES's test addresses do", () => {
		expect(outcomeOf("delivered@resend.dev")).toBe("delivered");
		expect(outcomeOf("Ana <Bounced+signup@Resend.dev>")).toBe("bounced");
		expect(outcomeOf("complained@resend.dev")).toBe("complained");
		expect(outcomeOf("suppressed@resend.dev")).toBe("suppressed");
		expect(outcomeOf("bounce@simulator.amazonses.com")).toBe("bounced");
		expect(outcomeOf("complaint@simulator.amazonses.com")).toBe("complained");
		expect(outcomeOf("bounced@shop.example")).toBe("delivered");
		expect(outcomeOf("constructor@resend.dev")).toBe("delivered");
	});

	it("keeps each email apart, tells the webhooks and reaches nobody", async () => {
		const o = await setUp();
		const ends: Record<string, { status: string; hooks: string[] }> = {
			"ana@cliente.test": { status: "delivered", hooks: ["email.sent", "email.delivered"] },
			"bounced@resend.dev": { status: "bounced", hooks: ["email.sent", "email.bounced"] },
			"complained@resend.dev": {
				status: "complained",
				hooks: ["email.sent", "email.delivered", "email.complained"],
			},
			"suppressed@resend.dev": { status: "suppressed", hooks: ["email.suppressed"] },
		};
		for (const [to, end] of Object.entries(ends)) {
			o.hooked.length = 0;
			const sent = await call(o.test.token, "POST", "/emails", email(o, to));
			expect(sent).toEqual({ status: 200, body: { id: expect.any(String) } });
			await settled();
			const { body } = await call(o.test.token, "GET", `/emails/${sent.body.id}`);
			expect(body).toMatchObject({ test: true, status: end.status, html: "<p>Hi</p>" });
			expect(body.events.map((e: { type: string }) => e.type)).toEqual(end.hooks);
			expect(o.hooked.map((h) => h.type).sort()).toEqual([...end.hooks].sort());
			for (const h of o.hooked)
				expect(h.data).toMatchObject({ test: true, email_id: sent.body.id, to: [to] });
		}
		// SES was never called, nor DNS; nothing real was written.
		expect(o.outside.sends).toHaveLength(0);
		expect(o.outside.calls.filter((u) => !u.startsWith("https://app.example.com"))).toEqual([]);
		for (const table of [
			schema.emails,
			schema.emailEvents,
			schema.suppressions,
			schema.dailyStats,
			schema.providerStats,
		])
			expect(
				await db.select().from(table).where(eq(table.organization_id, o.id)),
			).toHaveLength(0);
	});

	it("gives a bounce its reason, and leaves suppressed addresses out of the rest", async () => {
		const o = await setUp();
		const { body: sent } = await call(
			o.test.token,
			"POST",
			"/emails",
			email(o, ["delivered@resend.dev", "bounced+2@resend.dev", "suppressed@resend.dev"]),
		);
		await settled();
		const { body } = await call(o.test.token, "GET", `/emails/${sent.id}`);
		expect(body.status).toBe("bounced");
		expect(body.dropped_recipients).toEqual({ "suppressed@resend.dev": "suppressed (bounce)" });
		expect(o.hooked.find((h) => h.type === "email.bounced")?.data).toMatchObject({
			bounce: { type: "Permanent", message: expect.stringContaining("5.1.1") },
			bounced_recipients: ["bounced+2@resend.dev"],
		});
	});

	it("checks a test email as a real one", async () => {
		const o = await setUp();
		const other = await call(o.test.token, "POST", "/emails", {
			...email(o, "a@b.test"),
			from: "x@not-ours.test",
		});
		expect(other).toMatchObject({ status: 403, body: { name: "invalid_from_address" } });
		const bad = await call(o.test.token, "POST", "/emails", { ...email(o, "nope") });
		expect(bad.status).toBe(422);
	});

	it("sends once per Idempotency-Key, apart from a live key's", async () => {
		const o = await setUp();
		const key = { "idempotency-key": "order-1" };
		const first = await call(o.test.token, "POST", "/emails", email(o, "a@b.test"), key);
		const again = await call(o.test.token, "POST", "/emails", email(o, "a@b.test"), key);
		expect(again.body).toEqual(first.body);
		const other = await call(o.test.token, "POST", "/emails", email(o, "c@b.test"), key);
		expect(other).toMatchObject({
			status: 409,
			body: { name: "invalid_idempotent_request" },
		});
		const live = await call(o.live.token, "POST", "/emails", email(o, "c@b.test"), key);
		expect(live.status).toBe(200);
		expect(live.body.id).not.toBe(first.body.id);
		expect(o.outside.sends).toHaveLength(1);
	});

	it("takes a batch, and the cron finishes what the request didn't", async () => {
		const o = await setUp();
		const batch = Array.from({ length: 60 }, (_, i) => email(o, `p${i}@b.test`));
		const { body } = await call(o.test.token, "POST", "/emails/batch", batch, {
			"idempotency-key": "b",
		});
		expect(body.data).toHaveLength(60);
		await settled();
		const waiting = () =>
			db
				.select()
				.from(schema.testEmails)
				.where(
					and(
						eq(schema.testEmails.organization_id, o.id),
						eq(schema.testEmails.status, "queued"),
					),
				);
		expect(await waiting()).toHaveLength(10);
		await settleTestEmails(Date.now());
		await settled();
		expect(await waiting()).toHaveLength(0);
		const again = await call(o.test.token, "POST", "/emails/batch", batch, {
			"idempotency-key": "b",
		});
		expect(again.body).toEqual(body);
	});

	it("schedules, moves and cancels, and sends when it's due", async () => {
		const o = await setUp();
		const at = (hours: number) => iso(Date.now() + hours * 3_600_000);
		const make = async () =>
			(
				await call(
					o.test.token,
					"POST",
					"/emails",
					email(o, "a@b.test", { scheduled_at: at(1) }),
				)
			).body.id as string;
		const [kept, gone] = [await make(), await make()];
		await settled();
		expect(o.hooked.map((h) => h.type)).toEqual(["email.scheduled", "email.scheduled"]);
		const moved = at(5);
		const patch = await call(o.test.token, "PATCH", `/emails/${kept}`, { scheduled_at: moved });
		expect(patch.body).toEqual({ object: "email", id: kept });
		expect((await call(o.test.token, "POST", `/emails/${gone}/cancel`)).status).toBe(200);
		expect((await call(o.test.token, "POST", `/emails/${gone}/cancel`)).body.name).toBe(
			"not_scheduled",
		);
		const status = async (id: string) =>
			(await call(o.test.token, "GET", `/emails/${id}`)).body.status;
		await settleTestEmails(Date.now() + 2 * 3_600_000);
		expect([await status(kept), await status(gone)]).toEqual(["scheduled", "canceled"]);
		await settleTestEmails(Date.now() + 6 * 3_600_000);
		await settled();
		expect([await status(kept), await status(gone)]).toEqual(["delivered", "canceled"]);
	});

	it("reaches only its test emails, and a live key never sees them", async () => {
		const o = await setUp();
		const { body: real } = await call(o.live.token, "POST", "/emails", email(o, "a@b.test"));
		const { body: fake } = await call(o.test.token, "POST", "/emails", email(o, "a@b.test"));
		await settled();
		expect((await call(o.test.token, "GET", `/emails/${real.id}`)).status).toBe(404);
		expect((await call(o.live.token, "GET", `/emails/${fake.id}`)).status).toBe(404);
		const ids = async (token: string) =>
			(await call(token, "GET", "/emails")).body.data.map((e: { id: string }) => e.id);
		expect(await ids(o.test.token)).toEqual([fake.id]);
		expect(await ids(o.live.token)).toEqual([real.id]);
		// Another organization's test key doesn't either.
		const stranger = await setUp();
		expect((await call(stranger.test.token, "GET", `/emails/${fake.id}`)).status).toBe(404);
		for (const [method, path] of [
			["GET", "/contacts"],
			["POST", "/contacts"],
			["GET", "/emails/receiving"],
			["GET", "/api-keys"],
			["POST", "/api-keys"],
			["DELETE", `/domains/${o.domainId}`],
			["GET", "/inboxes"],
			["POST", "/broadcasts"],
		] as const)
			expect(
				await call(o.test.token, method, path, method === "POST" ? {} : undefined),
			).toMatchObject({ status: 403, body: { name: "test_api_key" } });
		expect((await call(o.test.token, "GET", "/status")).status).toBe(200);
	});

	it("keeps a sending-only test key to sending", async () => {
		const o = await setUp("sending");
		const sent = await call(o.test.token, "POST", "/emails", email(o, "a@b.test"));
		expect(sent.status).toBe(200);
		expect((await call(o.test.token, "GET", `/emails/${sent.body.id}`)).body.name).toBe(
			"restricted_api_key",
		);
	});

	it("logs the call without linking it to a real email, and forgets both in time", async () => {
		const o = await setUp();
		await call(o.test.token, "POST", "/emails", email(o, "a@b.test"));
		await call(
			o.test.token,
			"POST",
			"/emails",
			email(o, "a@b.test", { scheduled_at: iso(Date.now() + 86_400_000) }),
		);
		await settled();
		await settleRequestLogs();
		const logs = await db
			.select()
			.from(schema.apiRequests)
			.where(eq(schema.apiRequests.organization_id, o.id));
		expect(logs.map((l) => l.email_id)).toEqual([null, null]);
		await purge(Date.now() + 40 * 86_400_000);
		const left = await db
			.select({ status: schema.testEmails.status })
			.from(schema.testEmails)
			.where(eq(schema.testEmails.organization_id, o.id));
		expect(left).toEqual([{ status: "scheduled" }]);
	});
});
