import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/server/db";
import type { Dispatcher } from "@/server/dispatcher";
import { createEmails, parseSend } from "@/server/send";
import { iso } from "@/server/time";
import {
	getBrandTransport,
	handleTransportWebhook,
	postmarkEvent,
	resendEvent,
	saveBrandTransport,
	transportView,
} from "@/server/transports";
import { sign } from "@/server/webhooks";
import { fakeOutside, seedOrg, uid } from "./helpers";

const SECRET = `whsec_${btoa("a secret of twenty-four b")}`;
const PASSWORD = "correct-horse_battery-1";
const POSTMARK_KEY = "0f3c1a52-1111-4222-8333-944445555666";

type Call = { path: string; headers: Headers; body: Record<string, unknown> };
type Answer = (call: Call) => Response | Promise<Response>;

/** A provider that answers with `answer`; every call it got. */
function provider(answer: { fn: Answer }) {
	const calls: Call[] = [];
	const outside = fakeOutside({
		extra: async (url, init) => {
			if (url.host !== "api.resend.com" && url.host !== "api.postmarkapp.com") return;
			expect(init?.signal).toBeInstanceOf(AbortSignal);
			const call = {
				path: url.pathname + url.search,
				headers: new Headers(init?.headers),
				body: init?.body ? JSON.parse(String(init.body)) : {},
			};
			calls.push(call);
			return answer.fn(call);
		},
	});
	return { calls, sends: outside.sends };
}

async function brand(name: "resend" | "postmark") {
	const org = await seedOrg();
	await saveBrandTransport(org.id, {
		provider: name,
		api_key: name === "resend" ? "re_test_123456789" : POSTMARK_KEY,
		webhook_secret: name === "resend" ? SECRET : PASSWORD,
	});
	return org;
}

const emailRow = async (id: string) =>
	(await db
		.select()
		.from(schema.emails)
		.where(eq(schema.emails.id, id))
		.get()) as typeof schema.emails.$inferSelect;

async function send(org: { id: string; domain: string }, more: Record<string, unknown> = {}) {
	const [r] = await createEmails(
		org.id,
		[
			parseSend({
				from: `"Acme, Inc" <hi@${org.domain}>`,
				to: [`u-${uid()}@cliente.test`],
				subject: "Hello",
				html: "<p>Hi</p>",
				...more,
			}),
		],
		{ skipDns: true },
	);
	return r as { id: string; status: string };
}

/** The email comes due now, and the Dispatcher runs once. */
async function dispatch(id: string) {
	await db
		.update(schema.emails)
		.set({ send_at: iso(Date.now() - 1000) })
		.where(eq(schema.emails.id, id));
	const ns = (env as unknown as { DISPATCHER: DurableObjectNamespace<Dispatcher> }).DISPATCHER;
	await runInDurableObject(ns.get(ns.idFromName("dispatcher")), async (o: Dispatcher, state) => {
		await o.alarm();
		await state.storage.deleteAlarm();
	});
}

const counted = async (org: string, metric: string) =>
	(
		await db.select().from(schema.dailyStats).where(eq(schema.dailyStats.organization_id, org))
	).reduce((n, r) => n + Number((r as unknown as Record<string, number>)[metric] ?? 0), 0);

beforeEach(async () => {
	vi.restoreAllMocks();
	await db.delete(schema.emails);
});

/** The first bytes of each kind of file. */
const PNG = btoa("\x89PNG\r\n\x1a\nrest");
const PDF = btoa("%PDF-1.7 rest");
const FILES = {
	attachments: [
		{
			filename: "logo.png",
			content: PNG,
			content_id: "logo",
			content_type: "image/png",
		},
		{ filename: "terms.pdf", content: PDF },
	],
	tags: [{ name: "campaign", value: "spring" }],
	reply_to: ["a@acme.test", "b@acme.test"],
	headers: { "X-Own": "1", "Reply-To": "evil@x.test" },
};

describe("sending through Resend", () => {
	it("passes attachments, tags and an idempotency key, and counts the email as sent", async () => {
		const org = await brand("resend");
		const { calls, sends } = provider({ fn: () => Response.json({ id: "re_1" }) });
		const { id, status } = await send(org, FILES);
		expect(status).toBe("sent");
		expect(sends).toHaveLength(0);
		expect(calls).toHaveLength(1);
		const { headers, body } = calls[0] as Call;
		expect(headers.get("idempotency-key")).toBe(`mailroom/${id}`);
		expect(body.attachments).toEqual([
			{
				filename: "logo.png",
				content: PNG,
				content_type: "image/png",
				content_id: "logo",
			},
			{ filename: "terms.pdf", content: PDF, content_type: "application/pdf" },
		]);
		expect(body.tags).toEqual([
			{ name: "mailroom_id", value: id },
			{ name: "campaign", value: "spring" },
		]);
		expect(body.reply_to).toEqual(["a@acme.test", "b@acme.test"]);
		expect(body.headers).toMatchObject({ "X-Own": "1" });
		expect(body.headers).not.toHaveProperty("Reply-To");
		expect(await emailRow(id)).toMatchObject({
			status: "sent",
			message_id: "resend:re_1",
			last_event: "sent",
		});
		expect(await counted(org.id, "sent")).toBe(1);
	});

	it("tries again with the same key after no answer, a 500 or a try under way", async () => {
		const org = await brand("resend");
		const answers: Answer[] = [
			() => {
				throw new DOMException("The operation timed out", "TimeoutError");
			},
			() => Response.json({ name: "application_error", message: "x" }, { status: 500 }),
			() =>
				Response.json(
					{ name: "concurrent_idempotent_requests", message: "x" },
					{ status: 409 },
				),
			() => Response.json({ id: "re_2" }),
		];
		const { calls } = provider({ fn: (c) => (answers.shift() as Answer)(c) });
		const { id, status } = await send(org);
		expect(status).toBe("queued");
		expect(await emailRow(id)).toMatchObject({
			status: "queued",
			attempts: 1,
			message_id: null,
		});
		await dispatch(id);
		await dispatch(id);
		expect(await emailRow(id)).toMatchObject({ status: "queued", attempts: 3 });
		await dispatch(id);
		expect(await emailRow(id)).toMatchObject({ status: "sent", message_id: "resend:re_2" });
		expect(new Set(calls.map((c) => c.headers.get("idempotency-key")))).toEqual(
			new Set([`mailroom/${id}`]),
		);
	});

	it("fails at once what Resend will never take", async () => {
		const org = await brand("resend");
		const { calls } = provider({
			fn: () =>
				Response.json(
					{ name: "validation_error", message: "The domain is not verified" },
					{ status: 403 },
				),
		});
		const { id } = await send(org);
		expect(calls).toHaveLength(1);
		const row = await emailRow(id);
		expect(row.status).toBe("failed");
		expect(row.error).toContain("not verified");
	});

	it("holds email while the key is refused, says why, and clears it once a send works", async () => {
		const org = await brand("resend");
		const answer: { fn: Answer } = {
			fn: () =>
				Response.json(
					{ name: "validation_error", message: "API key is invalid" },
					{ status: 401 },
				),
		};
		provider(answer);
		const { id } = await send(org);
		expect(await emailRow(id)).toMatchObject({ status: "queued", attempts: 0 });
		expect(transportView(await getBrandTransport(org.id)).error).toContain(
			"API key is invalid",
		);
		answer.fn = () => Response.json({ id: "re_3" });
		await dispatch(id);
		expect((await emailRow(id)).status).toBe("sent");
		expect(transportView(await getBrandTransport(org.id)).error).toBeNull();
	});

	it("waits as long as a rate limit says, without using up tries or raising an alarm", async () => {
		const org = await brand("resend");
		provider({
			fn: () =>
				Response.json(
					{ name: "rate_limit_exceeded", message: "slow down" },
					{ status: 429, headers: { "retry-after": "60" } },
				),
		});
		const from = Date.now();
		const { id } = await send(org);
		const row = await emailRow(id);
		expect(row).toMatchObject({ status: "queued", attempts: 0 });
		const wait = Date.parse(row.send_at as string) - from;
		expect(wait).toBeGreaterThanOrEqual(60_000);
		expect(wait).toBeLessThan(5 * 60_000);
		expect(transportView(await getBrandTransport(org.id)).error).toBeNull();
	});
});

describe("sending through Postmark", () => {
	const ok = (id: string) => Response.json({ ErrorCode: 0, Message: "OK", MessageID: id });

	it("passes attachments, tags and every reply address in its own format", async () => {
		const org = await brand("postmark");
		const { calls } = provider({ fn: () => ok("pm-1") });
		const { id } = await send(org, {
			...FILES,
			tags: [...FILES.tags, { name: "a_name_longer_than_twenty", value: "x" }],
		});
		expect(calls.map((c) => c.path)).toEqual(["/email"]);
		const { headers, body } = calls[0] as Call;
		expect(headers.get("x-postmark-server-token")).toBe(POSTMARK_KEY);
		expect(body).toMatchObject({
			From: `"Acme, Inc" <hi@${org.domain}>`,
			ReplyTo: "a@acme.test, b@acme.test",
			Tag: "campaign:spring",
			Metadata: { mailroom_id: id, campaign: "spring" },
			TrackOpens: false,
			TrackLinks: "None",
			Attachments: [
				{
					Name: "logo.png",
					Content: PNG,
					ContentType: "image/png",
					ContentID: "cid:logo",
				},
				{ Name: "terms.pdf", Content: PDF, ContentType: "application/pdf" },
			],
		});
		expect(body.Metadata).not.toHaveProperty("a_name_longer_than_twenty");
		expect(await emailRow(id)).toMatchObject({ status: "sent", message_id: "postmark:pm-1" });
	});

	it("asks whether it has an email before sending it again, and doesn't if it does", async () => {
		const org = await brand("postmark");
		let sent = 0;
		const { calls } = provider({
			fn: (c) => {
				if (c.path === "/email") {
					sent++;
					throw new DOMException("The operation timed out", "TimeoutError");
				}
				return Response.json({ TotalCount: 1, Messages: [{ MessageID: "pm-2" }] });
			},
		});
		const { id } = await send(org);
		expect((await emailRow(id)).status).toBe("queued");
		await dispatch(id);
		expect(sent).toBe(1);
		expect(calls[1]?.path).toBe(
			`/messages/outbound?count=1&offset=0&metadata_mailroom_id=${id}`,
		);
		expect(await emailRow(id)).toMatchObject({ status: "sent", message_id: "postmark:pm-2" });
	});

	it("sends again only once it says it doesn't have it", async () => {
		const org = await brand("postmark");
		const answers: [string, Answer][] = [
			["/email", () => new Response("oops", { status: 500 })],
			["/messages/outbound", () => new Response("busy", { status: 503 })],
			["/messages/outbound", () => Response.json({ TotalCount: 0, Messages: [] })],
			["/email", () => ok("pm-3")],
		];
		provider({
			fn: (c) => {
				const [path, answer] = answers.shift() as [string, Answer];
				expect(c.path.split("?")[0]).toBe(path);
				return answer(c);
			},
		});
		const { id } = await send(org);
		await dispatch(id);
		expect(await emailRow(id)).toMatchObject({ status: "queued", attempts: 2 });
		await dispatch(id);
		expect(await emailRow(id)).toMatchObject({ status: "sent", message_id: "postmark:pm-3" });
		expect(answers).toHaveLength(0);
	});

	it("asks first too about an email a run died sending", async () => {
		const org = await brand("postmark");
		const answer: { fn: Answer } = { fn: () => new Response("x", { status: 503 }) };
		const { calls } = provider(answer);
		const { id } = await send(org);
		await db
			.update(schema.emails)
			.set({ status: "sending", attempts: 0, locked_until: iso(Date.now() - 1000) })
			.where(eq(schema.emails.id, id));
		answer.fn = () => Response.json({ TotalCount: 1, Messages: [{ MessageID: "pm-4" }] });
		await dispatch(id);
		expect(calls.map((c) => c.path.split("?")[0])).toEqual(["/email", "/messages/outbound"]);
		expect((await emailRow(id)).message_id).toBe("postmark:pm-4");
	});

	it("tells an email's fault from the account's", async () => {
		const org = await brand("postmark");
		const answer: { fn: Answer } = {
			fn: () =>
				Response.json({ ErrorCode: 406, Message: "Inactive recipient" }, { status: 422 }),
		};
		provider(answer);
		expect((await emailRow((await send(org)).id)).status).toBe("failed");
		answer.fn = () =>
			Response.json({ ErrorCode: 413, Message: "Not approved" }, { status: 422 });
		expect((await emailRow((await send(org)).id)).status).toBe("queued");
	});
});

describe("webhooks from Resend and Postmark", () => {
	const post = (headers: Record<string, string>, body: unknown) =>
		new Request("https://mail.test/webhooks/x/y", {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
	async function fromResend(
		org: string,
		body: unknown,
		o: { id?: string; at?: number; secret?: string } = {},
	) {
		const id = o.id ?? `msg_${uid()}`;
		const at = Math.floor((o.at ?? Date.now()) / 1000);
		return handleTransportWebhook(
			"resend",
			org,
			post(
				{
					"svix-id": id,
					"svix-timestamp": String(at),
					"svix-signature": `v1,bm90aGluZw== ${await sign(o.secret ?? SECRET, id, at, JSON.stringify(body))}`,
				},
				body,
			),
		);
	}
	const fromPostmark = (org: string, body: unknown, password = PASSWORD) =>
		handleTransportWebhook(
			"postmark",
			org,
			post({ authorization: `Basic ${btoa(`mailroom:${password}`)}` }, body),
		);
	const event = (type: string, id: string, to: string, more: object = {}) => ({
		type: `email.${type}`,
		created_at: iso(),
		data: { email_id: "re_9", to: [to], tags: { mailroom_id: id }, ...more },
	});
	const suppressed = (org: string) =>
		db
			.select()
			.from(schema.suppressions)
			.where(eq(schema.suppressions.organization_id, org))
			.all();

	it("Resend: delivered, then complained: status, counters and suppression, once each", async () => {
		const org = await brand("resend");
		provider({ fn: () => Response.json({ id: "re_9" }) });
		const { id } = await send(org, { to: ["Ana@cliente.test"] });
		const delivered = event("delivered", id, "ana@cliente.test");
		expect((await fromResend(org.id, delivered, { id: "msg_1" })).status).toBe(200);
		expect((await fromResend(org.id, delivered, { id: "msg_1" })).status).toBe(200);
		expect((await emailRow(id)).status).toBe("delivered");
		expect(await counted(org.id, "delivered")).toBe(1);
		await fromResend(org.id, event("complained", id, "ana@cliente.test"));
		expect((await emailRow(id)).status).toBe("complained");
		expect(await suppressed(org.id)).toEqual([
			expect.objectContaining({ address: "ana@cliente.test", reason: "complaint" }),
		]);
		expect(await counted(org.id, "complained")).toBe(1);
		// Counted when it was taken; Resend's own word for it adds nothing.
		await fromResend(org.id, event("sent", id, "ana@cliente.test"));
		expect(await counted(org.id, "sent")).toBe(1);
	});

	it("refuses a wrong signature, an old one, and a brand with no secret", async () => {
		const org = await brand("resend");
		provider({ fn: () => Response.json({ id: "re_9" }) });
		const { id } = await send(org);
		const body = event("bounced", id, "u@cliente.test", { bounce: { type: "Permanent" } });
		const wrong = `whsec_${btoa("some other secret, not it")}`;
		expect((await fromResend(org.id, body, { secret: wrong })).status).toBe(401);
		expect((await fromResend(org.id, body, { at: Date.now() - 10 * 60_000 })).status).toBe(401);
		expect((await handleTransportWebhook("resend", org.id, post({}, body))).status).toBe(401);
		expect((await fromPostmark(org.id, body, "")).status).toBe(401);
		const bare = await seedOrg();
		expect((await fromResend(bare.id, body)).status).toBe(401);
		expect((await emailRow(id)).status).toBe("sent");
	});

	it("never touches another brand's email", async () => {
		const org = await brand("resend");
		const other = await brand("resend");
		provider({ fn: () => Response.json({ id: "re_9" }) });
		const { id } = await send(org);
		const body = event("bounced", id, "u@cliente.test", { bounce: { type: "Permanent" } });
		expect(await (await fromResend(other.id, body)).text()).toBe("ignored");
		expect((await emailRow(id)).status).toBe("sent");
		expect(await suppressed(org.id)).toEqual([]);
	});

	it("Postmark: a hard bounce suppresses, a soft one doesn't, also back on SES", async () => {
		const org = await brand("postmark");
		provider({ fn: () => Response.json({ ErrorCode: 0, MessageID: `pm-${uid()}` }) });
		const hard = await send(org);
		const soft = await send(org);
		await saveBrandTransport(org.id, { provider: "ses" });
		const bounced = (id: string, Type: string, ID: number) => ({
			RecordType: "Bounce",
			ID,
			Type,
			Email: `${Type}@cliente.test`,
			BouncedAt: iso(),
			Details: "smtp;550 no such user",
			Metadata: { mailroom_id: id },
		});
		expect((await fromPostmark(org.id, bounced(hard.id, "HardBounce", 1))).status).toBe(200);
		expect((await fromPostmark(org.id, bounced(soft.id, "SoftBounce", 2))).status).toBe(200);
		expect(await emailRow(hard.id)).toMatchObject({
			status: "bounced",
			bounce_type: "Permanent/HardBounce",
			error: "smtp;550 no such user",
		});
		expect((await emailRow(soft.id)).status).toBe("soft_bounced");
		expect((await suppressed(org.id)).map((s) => s.address)).toEqual([
			"hardbounce@cliente.test",
		]);
		expect(await counted(org.id, "bounced")).toBe(1);
		expect(await counted(org.id, "soft_bounced")).toBe(1);
	});

	it("puts right an email that went though Postmark never answered", async () => {
		const org = await brand("postmark");
		provider({
			fn: () => {
				throw new DOMException("The operation timed out", "TimeoutError");
			},
		});
		const { id } = await send(org);
		await db.update(schema.emails).set({ status: "failed" }).where(eq(schema.emails.id, id));
		await fromPostmark(org.id, {
			RecordType: "Delivery",
			MessageID: "pm-5",
			Recipient: "u@cliente.test",
			DeliveredAt: iso(),
			Metadata: { mailroom_id: id },
		});
		expect(await emailRow(id)).toMatchObject({
			status: "delivered",
			message_id: "postmark:pm-5",
		});
	});

	it("reads each provider's events as SES's, and leaves out answers and opens", () => {
		const r = (type: string, data = {}) => resendEvent({ type: `email.${type}`, data });
		expect(r("opened")).toBeNull();
		expect(r("clicked")).toBeNull();
		expect(r("delivery_delayed")?.eventType).toBe("DeliveryDelay");
		expect(r("failed", { failed: { reason: "x" } })?.reject?.reason).toBe("x");
		expect(r("bounced", { bounce: { type: "Temporary" } })?.bounce?.bounceType).toBe(
			"Transient",
		);
		expect(r("suppressed")?.bounce?.bounceSubType).toBe("EmailValidationSuppressed");
		const p = (Type: string) => postmarkEvent({ RecordType: "Bounce", Type });
		expect(p("AutoResponder")).toBeNull();
		expect(p("Unsubscribe")).toBeNull();
		expect(p("Transient")?.eventType).toBe("DeliveryDelay");
		expect(p("SpamComplaint")?.eventType).toBe("Complaint");
		expect(postmarkEvent({ RecordType: "Open" })).toBeNull();
	});
});

describe("the transport's settings", () => {
	it("keeps a key and secret through SES, never for the other provider", async () => {
		const org = await brand("resend");
		await saveBrandTransport(org.id, { provider: "ses" });
		const back = await saveBrandTransport(org.id, { provider: "resend", enabled: true });
		expect(back).toMatchObject({ configured: true, enabled: true, webhook_configured: true });
		expect(back.webhook_url).toMatch(new RegExp(`/webhooks/resend/${org.id}$`));
		await saveBrandTransport(org.id, { provider: "ses" });
		await expect(
			saveBrandTransport(org.id, { provider: "postmark", enabled: true }),
		).rejects.toThrow(/api_key/);
		expect(await saveBrandTransport(org.id, { provider: "postmark" })).toMatchObject({
			configured: false,
			enabled: false,
			webhook_configured: false,
		});
	});

	it("says what a webhook secret should look like", async () => {
		const org = await brand("resend");
		await expect(
			saveBrandTransport(org.id, { provider: "resend", webhook_secret: "nope" }),
		).rejects.toThrow(/whsec_/);
	});
});
