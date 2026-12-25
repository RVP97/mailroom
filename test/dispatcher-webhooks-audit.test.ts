import { env } from "cloudflare:workers";
import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sesCall } from "@/server/aws/ses";
import { signV4 } from "@/server/aws/sigv4";
import { spkiOfCertificate, trustedSnsUrl, verifySns } from "@/server/aws/sns";
import { refreshTenants } from "@/server/cron";
import { db, schema } from "@/server/db";
import { rateGate } from "@/server/dispatcher";
import { applySesEvent, handleSns } from "@/server/events";
import { Pacer } from "@/server/pacer";
import { createEmails, parseSend } from "@/server/send";
import { streamStats } from "@/server/sending-limits";
import { dayOf, iso } from "@/server/time";
import { countDomainSentToday, countDomainToday, warmupDayLimit } from "@/server/warmup";
import { createWebhook, updateWebhook } from "@/server/webhook-admin";
import { once } from "@/server/webhook-receipts";
import {
	DOWN_AFTER,
	deliverOne,
	MAX_DELIVERY_ATTEMPTS,
	replayDelivery,
	retryDueDeliveries,
} from "@/server/webhooks";
import { fakeOutside, seedOrg, signedSns, TOPIC, uid, useTopic } from "./helpers";

beforeAll(useTopic);

const FIXED_NOW = Date.parse("2026-12-15T18:00:00.000Z");

describe("webhook SSRF & delivery hardening", () => {
	it("rejects non-https, loopback, private, link-local, metadata and lookalike hosts on create and update", async () => {
		const org = await seedOrg();
		const badUrls = [
			"http://hooks.example.com/cb",
			"http://localhost:3000/hook",
			"http://127.0.0.1:8080/hook",
			"http://localhost.evil.test/hook",
			"http://127.0.0.1.evil.test/hook",
			"https://localhost/hook",
			"https://127.0.0.1/hook",
			"https://169.254.169.254/latest/meta-data/",
			"https://10.0.0.5/internal",
			"https://172.16.0.1/internal",
			"https://192.168.1.1/internal",
			"https://[::1]/hook",
			"https://[::ffff:127.0.0.1]/hook",
			"https://metadata.google.internal/computeMetadata/v1/",
		];
		for (const bad of badUrls) {
			await expect(
				createWebhook(org.id, { url: bad, events: ["email.delivered"] }),
			).rejects.toThrow();
		}

		const ok = await createWebhook(org.id, {
			url: "https://hooks.public.test/events",
			events: ["email.delivered"],
		});
		await expect(
			updateWebhook(org.id, ok.id, { url: "https://169.254.169.254/latest/meta-data/" }),
		).rejects.toThrow(/private or local/i);
	});

	it("blocks private hosts at delivery time without calling fetch, and bounds large response bodies", async () => {
		const org = await seedOrg();
		const hook = await createWebhook(org.id, {
			url: "https://hooks.public.test/ok",
			events: ["email.delivered"],
		});

		const privateDeliveryId = `msg_${uid()}`;
		await db.insert(schema.webhookDeliveries).values({
			id: privateDeliveryId,
			webhook_id: hook.id,
			organization_id: org.id,
			event_type: "email.delivered",
			payload: '{"type":"email.delivered"}',
			status: "pending",
			created_at: iso(FIXED_NOW),
		});
		const fetcher = vi.fn(async () => new Response("should not be called", { status: 200 }));
		const ok = await deliverOne(
			{ id: privateDeliveryId, payload: '{"type":"email.delivered"}', attempts: 0 },
			{ id: hook.id, url: "https://169.254.169.254/latest/meta-data/", secret: hook.secret },
			fetcher as unknown as typeof fetch,
			FIXED_NOW,
		);
		expect(ok).toBe(false);
		expect(fetcher).not.toHaveBeenCalled();
		const row = await db
			.select()
			.from(schema.webhookDeliveries)
			.where(eq(schema.webhookDeliveries.id, privateDeliveryId))
			.get();
		expect(row?.response_body).toMatch(/private or local/i);

		// Huge streamed response is truncated to 500 chars and cancelled early.
		let chunksRead = 0;
		const bigDeliveryId = `msg_${uid()}`;
		await db.insert(schema.webhookDeliveries).values({
			id: bigDeliveryId,
			webhook_id: hook.id,
			organization_id: org.id,
			event_type: "email.delivered",
			payload: '{"type":"email.delivered"}',
			status: "pending",
			created_at: iso(FIXED_NOW),
		});
		const hugeStreamFetcher = (async () => {
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					chunksRead++;
					controller.enqueue(new TextEncoder().encode("x".repeat(400)));
					if (chunksRead >= 100) controller.close();
				},
			});
			return new Response(stream, { status: 200 });
		}) as unknown as typeof fetch;

		const bigOk = await deliverOne(
			{ id: bigDeliveryId, payload: '{"type":"email.delivered"}', attempts: 0 },
			hook,
			hugeStreamFetcher,
			FIXED_NOW,
		);
		expect(bigOk).toBe(true);
		expect(chunksRead).toBeLessThan(10);
		const bigRow = await db
			.select()
			.from(schema.webhookDeliveries)
			.where(eq(schema.webhookDeliveries.id, bigDeliveryId))
			.get();
		expect(bigRow?.status).toBe("delivered");
		expect(bigRow?.response_body?.length).toBe(500);
	});

	it("bounds retryDueDeliveries outbound concurrency under Workers' 6-connection limit", async () => {
		const org = await seedOrg();
		const hook = await createWebhook(org.id, {
			url: "https://hooks.concurrent.test/events",
			events: ["email.delivered"],
		});
		const count = 15;
		const dueAt = FIXED_NOW - 10_000;
		for (let i = 0; i < count; i++) {
			await db.insert(schema.webhookDeliveries).values({
				id: `msg_conc_${uid()}_${i}`,
				webhook_id: hook.id,
				organization_id: org.id,
				event_type: "email.delivered",
				payload: '{"type":"email.delivered"}',
				status: "pending",
				next_attempt_at: iso(dueAt),
				created_at: iso(dueAt),
			});
		}

		let inFlight = 0;
		let peakInFlight = 0;
		const slowFetcher = (async () => {
			inFlight++;
			peakInFlight = Math.max(peakInFlight, inFlight);
			await new Promise((r) => setTimeout(r, 15));
			inFlight--;
			return new Response("ok", { status: 200 });
		}) as unknown as typeof fetch;

		const res = await retryDueDeliveries(FIXED_NOW, slowFetcher);
		expect(res.delivered).toBeGreaterThanOrEqual(count);
		expect(peakInFlight).toBeLessThanOrEqual(5);
	});

	it("sets next_attempt_at when replayDelivery resets a failed delivery to pending", async () => {
		const org = await seedOrg();
		const hook = await createWebhook(org.id, {
			url: "https://hooks.replay.test/events",
			events: ["email.delivered"],
		});
		const id = `msg_rep_${uid()}`;
		await db.insert(schema.webhookDeliveries).values({
			id,
			webhook_id: hook.id,
			organization_id: org.id,
			event_type: "email.delivered",
			payload: '{"type":"email.delivered"}',
			status: "failed",
			attempts: MAX_DELIVERY_ATTEMPTS,
			next_attempt_at: null,
			created_at: iso(FIXED_NOW - 60_000),
		});

		let seenPendingNextAttempt: string | null | undefined;
		fakeOutside({
			extra: async (url) => {
				if (url.host !== "hooks.replay.test") return undefined;
				const mid = await db
					.select({
						status: schema.webhookDeliveries.status,
						next: schema.webhookDeliveries.next_attempt_at,
					})
					.from(schema.webhookDeliveries)
					.where(eq(schema.webhookDeliveries.id, id))
					.get();
				seenPendingNextAttempt = mid?.next;
				return new Response("ok", { status: 200 });
			},
		});

		expect(await replayDelivery(org.id, id)).toBe(true);
		expect(seenPendingNextAttempt).not.toBeNull();
		expect(seenPendingNextAttempt).toBeTruthy();
	});

	it("keeps healthy endpoints clean and resets failures only when recovering from Down", async () => {
		const org = await seedOrg();
		const hook = await createWebhook(org.id, {
			url: "https://hooks.health.test/events",
			events: ["email.delivered"],
		});
		const failFetcher = (async () =>
			new Response("err", { status: 500 })) as unknown as typeof fetch;
		for (let i = 0; i < DOWN_AFTER; i++) {
			const id = `msg_down_${uid()}_${i}`;
			await db.insert(schema.webhookDeliveries).values({
				id,
				webhook_id: hook.id,
				organization_id: org.id,
				event_type: "email.delivered",
				payload: "{}",
				status: "pending",
				created_at: iso(FIXED_NOW),
			});
			await deliverOne({ id, payload: "{}", attempts: 0 }, hook, failFetcher, FIXED_NOW);
		}
		const down = await db
			.select()
			.from(schema.webhooks)
			.where(eq(schema.webhooks.id, hook.id))
			.get();
		expect(down?.failures).toBe(DOWN_AFTER);
		expect(down?.down_since).not.toBeNull();

		const okFetcher = (async () =>
			new Response("ok", { status: 200 })) as unknown as typeof fetch;
		const recId = `msg_rec_${uid()}`;
		await db.insert(schema.webhookDeliveries).values({
			id: recId,
			webhook_id: hook.id,
			organization_id: org.id,
			event_type: "email.delivered",
			payload: "{}",
			status: "pending",
			created_at: iso(FIXED_NOW),
		});
		await deliverOne({ id: recId, payload: "{}", attempts: 0 }, hook, okFetcher, FIXED_NOW);
		const back = await db
			.select()
			.from(schema.webhooks)
			.where(eq(schema.webhooks.id, hook.id))
			.get();
		expect(back).toMatchObject({ failures: 0, down_since: null });
	});
});

describe("webhook receipt claim-steal race", () => {
	it("does not delete a newer worker's completed receipt when a stale worker fails late", async () => {
		const key = `stripe:evt_race_${uid()}`;
		let rejectFirst!: (err: Error) => void;
		const firstPromise = once(
			key,
			() =>
				new Promise<string>((_, reject) => {
					rejectFirst = reject;
				}),
			FIXED_NOW,
		);

		// Wait until first claim is written, then second worker steals it past STALE_MS (2 min).
		await vi.waitFor(async () => {
			const row = await db
				.select()
				.from(schema.webhookReceipts)
				.where(eq(schema.webhookReceipts.key, key))
				.get();
			expect(row).toBeTruthy();
		});

		const second = await once(key, async () => "second-ok", FIXED_NOW + 3 * 60_000);
		expect(second).toEqual({ state: "ran", value: "second-ok" });

		// First worker now fails after Worker B already succeeded: must NOT delete Worker B's receipt.
		rejectFirst(new Error("stale timeout"));
		await expect(firstPromise).rejects.toThrow(/stale timeout/);

		const third = await once(key, async () => "third-duplicate", FIXED_NOW + 4 * 60_000);
		expect(third).toEqual({ state: "done" });
	});
});

describe("SNS verification & SES event hardening", () => {
	it("rejects non-default ports, credentials, query strings, non-.pem cert URLs, 404 certs, and truncated DER", async () => {
		expect(trustedSnsUrl("https://sns.us-east-1.amazonaws.com:8443/c.pem")).toBeNull();
		expect(trustedSnsUrl("https://user:pass@sns.us-east-1.amazonaws.com/c.pem")).toBeNull();
		expect(trustedSnsUrl("https://sns.us-east-1.amazonaws.com:443/c.pem")).not.toBeNull();

		const base = await signedSns({
			Type: "Notification",
			MessageId: `m-${uid()}`,
			TopicArn: TOPIC,
			Message: '{"eventType":"Delivery"}',
			Timestamp: "2026-12-15T18:00:00.000Z",
		});

		const fetchCalled = vi.fn(async () => new Response("nope", { status: 404 }));
		expect(
			await verifySns(
				{ ...base, SigningCertURL: `${base.SigningCertURL}?cachebust=1` },
				fetchCalled as unknown as typeof fetch,
			),
		).toBe(false);
		expect(
			await verifySns(
				{ ...base, SigningCertURL: "https://sns.us-east-1.amazonaws.com/not-a-pem.txt" },
				fetchCalled as unknown as typeof fetch,
			),
		).toBe(false);
		expect(fetchCalled).not.toHaveBeenCalled();

		// A 404 from the cert host proves nothing about the message: SNS delivers it again.
		expect(
			await verifySns(
				{
					...base,
					SigningCertURL: `https://sns.us-east-1.amazonaws.com/missing-${uid()}.pem`,
				},
				fetchCalled as unknown as typeof fetch,
			),
		).toBe("unchecked");

		// Malformed/truncated DER cert throws cleanly in spkiOfCertificate and is unchecked in verifySns.
		expect(() => spkiOfCertificate(new Uint8Array([0x30, 0x80, 0x00]))).toThrow();
		expect(() => spkiOfCertificate(new Uint8Array([0x30, 0x10, 0x01]))).toThrow();
		const badCertFetch = (async () =>
			new Response(
				"-----BEGIN CERTIFICATE-----\nMIA=\n-----END CERTIFICATE-----",
			)) as unknown as typeof fetch;
		expect(
			await verifySns(
				{
					...base,
					SigningCertURL: `https://sns.us-east-1.amazonaws.com/bad-${uid()}.pem`,
				},
				badCertFetch,
			),
		).toBe("unchecked");
	});

	it("handles non-object SNS payloads, missing MessageId, and SubscriptionConfirmation network failures cleanly", async () => {
		expect(await handleSns(null as never)).toBe("invalid");
		expect(await handleSns([] as never)).toBe("invalid");
		expect(await handleSns("hello" as never)).toBe("invalid");

		const noId = await signedSns({
			Type: "Notification",
			MessageId: "",
			TopicArn: TOPIC,
			Message: '{"eventType":"Delivery"}',
			Timestamp: "2026-12-15T18:00:00.000Z",
		});
		fakeOutside();
		expect(await handleSns(noId)).toBe("invalid");

		const nullMsg = await signedSns({
			Type: "Notification",
			MessageId: `m-${uid()}`,
			TopicArn: TOPIC,
			Message: "null",
			Timestamp: "2026-12-15T18:00:00.000Z",
		});
		expect(await handleSns(nullMsg)).toBe("ignored");

		const sub = await signedSns({
			Type: "SubscriptionConfirmation",
			MessageId: `sub-${uid()}`,
			TopicArn: TOPIC,
			Message: "Confirm",
			Timestamp: "2026-12-15T18:00:00.000Z",
			Token: "tok",
			SubscribeURL: `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${TOPIC}&Token=tok`,
		});
		const subTimeout = (async (url: URL | string) => {
			const s = String(url);
			if (s.endsWith(".pem")) return fetch(s);
			throw new DOMException("network drop", "TimeoutError");
		}) as unknown as typeof fetch;
		expect(await handleSns(sub, { fetcher: subTimeout, now: FIXED_NOW })).toBe("retry");
	});

	it("preserves hard-bounce bounce_type and error when an out-of-order soft bounce arrives later", async () => {
		const org = await seedOrg();
		fakeOutside();
		const [sent] = await createEmails(org.id, [
			parseSend({
				from: `a@${org.domain}`,
				to: `oob-${uid()}@cliente.test`,
				subject: "s",
				text: "t",
			}),
		]);
		const emailId = sent?.id as string;
		const saved = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.id, emailId))
			.get();

		await applySesEvent(
			{
				eventType: "Bounce",
				mail: {
					messageId: saved?.message_id ?? undefined,
					tags: { mailroom_id: [emailId] },
				},
				bounce: {
					bounceType: "Permanent",
					bounceSubType: "General",
					timestamp: "2026-12-15T18:01:00.000Z",
					bouncedRecipients: [
						{ emailAddress: saved?.to[0], diagnosticCode: "550 5.1.1 user unknown" },
					],
				},
			},
			`evt-hard-${uid()}`,
			FIXED_NOW,
		);

		// Earlier soft bounce arrives out-of-order after the hard bounce.
		await applySesEvent(
			{
				eventType: "Bounce",
				mail: {
					messageId: saved?.message_id ?? undefined,
					tags: { mailroom_id: [emailId] },
				},
				bounce: {
					bounceType: "Transient",
					bounceSubType: "MailboxFull",
					timestamp: "2026-12-15T18:00:30.000Z",
					bouncedRecipients: [
						{ emailAddress: saved?.to[0], diagnosticCode: "452 mailbox full" },
					],
				},
			},
			`evt-soft-${uid()}`,
			FIXED_NOW,
		);

		const after = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.id, emailId))
			.get();
		expect(after?.status).toBe("bounced");
		expect(after?.bounce_type).toBe("Permanent/General");
		expect(after?.error).toContain("550 5.1.1 user unknown");
	});
});

describe("SigV4 S3 single-encoding & SES throttling", () => {
	it("single-encodes S3 canonical URI segments instead of double-encoding %XX", async () => {
		const credentials = {
			accessKeyId: "AKIDEXAMPLE",
			secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
		};
		const url = new URL("https://my-bucket.s3.us-east-1.amazonaws.com/inbound/msg%201%40test");
		const now = new Date("2026-12-15T18:00:00Z");
		const headers = await signV4({
			method: "GET",
			url,
			body: "",
			region: "us-east-1",
			service: "s3",
			credentials,
			contentType: "application/octet-stream",
			now,
		});

		const sha = (s: string) => createHash("sha256").update(s).digest("hex");
		const hmac = (k: string | Buffer, s: string) => createHmac("sha256", k).update(s).digest();
		const amzDate = "20261215T180000Z";
		const canonical = [
			"GET",
			"/inbound/msg%201%40test",
			"",
			"content-type:application/octet-stream",
			"host:my-bucket.s3.us-east-1.amazonaws.com",
			`x-amz-content-sha256:${sha("")}`,
			`x-amz-date:${amzDate}`,
			"",
			"content-type;host;x-amz-content-sha256;x-amz-date",
			sha(""),
		].join("\n");
		const scope = "20261215/us-east-1/s3/aws4_request";
		const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha(canonical)].join("\n");
		let key = hmac(`AWS4${credentials.secretAccessKey}`, "20261215");
		for (const part of ["us-east-1", "s3", "aws4_request"]) key = hmac(key, part);
		const expectedSig = createHmac("sha256", key).update(toSign).digest("hex");

		expect(headers.authorization).toContain(`Signature=${expectedSig}`);
	});

	it("retries ThrottlingException via throttled hook in sesCall", async () => {
		let calls = 0;
		const waited: number[] = [];
		const res = await sesCall<{ ok: boolean }>(
			{
				region: "us-east-1",
				credentials: { accessKeyId: "AKIA", secretAccessKey: "SECRET" },
				fetcher: (async () => {
					calls++;
					if (calls === 1) {
						return new Response(JSON.stringify({ message: "Rate exceeded" }), {
							status: 400,
							headers: { "x-amzn-errortype": "ThrottlingException:" },
						});
					}
					return Response.json({ ok: true });
				}) as unknown as typeof fetch,
			},
			"GET",
			"/v2/email/account",
			undefined,
			5000,
			async () => {
				waited.push(calls);
			},
		);
		expect(res).toEqual({ ok: true });
		expect(calls).toBe(2);
		expect(waited).toEqual([1]);
	});
});

describe("Pacer & Dispatcher DO resilience", () => {
	it("guards Pacer.reserve against zero, negative, NaN and Infinity rates", () => {
		const p = new Pacer();
		for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
			const wait = p.reserve(`acct-${String(bad)}`, bad, false, 10_000);
			expect(Number.isFinite(wait)).toBe(true);
			expect(wait).toBe(0);
			const nextWait = p.reserve(`acct-${String(bad)}`, bad, false, 10_000);
			expect(Number.isFinite(nextWait)).toBe(true);
			expect(nextWait).toBe(1000);
		}
	});

	it("retries once and degrades gracefully in rateGate when Dispatcher DO fails", async () => {
		const vars = env as unknown as { DISPATCHER: unknown };
		const orig = vars.DISPATCHER;
		let attempts = 0;
		try {
			// Succeeds on retry (second stub).
			vars.DISPATCHER = {
				idFromName: (n: string) => n,
				get: () => ({
					reserve: async () => {
						attempts++;
						if (attempts === 1) throw new Error("DO overloaded");
						return 0;
					},
				}),
			};
			await expect(
				rateGate(undefined, { key: "default", perSecond: 50 }, false),
			).resolves.toBeUndefined();
			expect(attempts).toBe(2);

			// Fails on both attempts: warns and resolves rather than crashing an already-persisted send.
			attempts = 0;
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			vars.DISPATCHER = {
				idFromName: (n: string) => n,
				get: () => ({
					reserve: async () => {
						attempts++;
						throw new Error("DO unreachable");
					},
				}),
			};
			await expect(
				rateGate(undefined, { key: "default", perSecond: 50 }, false),
			).resolves.toBeUndefined();
			expect(attempts).toBe(2);
			expect(warn).toHaveBeenCalled();
			warn.mockRestore();
		} finally {
			vars.DISPATCHER = orig;
		}
	});
});

describe("sending-limits, warmup & cron hardening", () => {
	it("classifies marketing subdomains under marketing stream and aggregates without overwriting", async () => {
		const org = await seedOrg();
		// Add a marketing domain alongside the default transactional domain.
		const mktDomain = `mkt-${uid()}.test`;
		await db.insert(schema.domains).values({
			id: `dom_${uid()}`,
			organization_id: org.id,
			name: mktDomain,
			status: "verified",
			dkim_tokens: [],
			region: "us-east-1",
			purpose: "marketing",
			created_at: iso(FIXED_NOW),
		});

		const today = dayOf(FIXED_NOW);
		const futureDay = dayOf(FIXED_NOW + 3 * 86_400_000);
		await db.insert(schema.domainStats).values([
			{
				organization_id: org.id,
				day: today,
				domain: mktDomain,
				sent: 100,
				bounced: 5,
				soft_bounced: 2,
				complained: 1,
			},
			{
				organization_id: org.id,
				day: today,
				domain: `news.${mktDomain}`,
				sent: 100,
				bounced: 15,
				soft_bounced: 3,
				complained: 1,
			},
			{
				organization_id: org.id,
				day: today,
				domain: `tx.${org.domain}`,
				sent: 50,
				bounced: 1,
				soft_bounced: 0,
				complained: 0,
			},
			// Future day relative to FIXED_NOW must not bleed into FIXED_NOW's window.
			{
				organization_id: org.id,
				day: futureDay,
				domain: mktDomain,
				sent: 999,
				bounced: 999,
				soft_bounced: 0,
				complained: 0,
			},
		]);

		const stats = await streamStats(FIXED_NOW);
		const mkt = stats.get(`${org.id}:marketing`);
		const tx = stats.get(`${org.id}:transactional`);
		expect(mkt).toMatchObject({
			sent: 200,
			bounced: 20,
			softBounced: 5,
			complained: 2,
			bounceRate: 0.1,
			complaintRate: 0.01,
		});
		expect(tx).toMatchObject({
			sent: 50,
			bounced: 1,
			bounceRate: 0.02,
		});
	});

	it("counts subdomain and trailing-space sends in domain warm-up and guards invalid daily_max", async () => {
		const safeLimit = warmupDayLimit(
			{
				enabled: true,
				start_date: "2026-12-15",
				daily_start: 100,
				daily_max: 0,
				ramp_days: 14,
				pause_bounce_rate: 0.03,
			},
			FIXED_NOW,
		);
		expect(Number.isFinite(safeLimit.limit)).toBe(true);
		expect(safeLimit.limit).toBe(100);

		const org = await seedOrg();
		await db.insert(schema.emails).values([
			{
				id: `wu_root_${uid()}`,
				organization_id: org.id,
				from: `Root <hello@${org.domain}> `,
				to: ["a@cliente.test"],
				subject: "root",
				status: "sent",
				sent_at: iso(FIXED_NOW - 1000),
				created_at: iso(FIXED_NOW - 1000),
			},
			{
				id: `wu_sub_${uid()}`,
				organization_id: org.id,
				from: `News <promo@mail.${org.domain}>`,
				to: ["b@cliente.test"],
				subject: "sub",
				status: "bounced",
				sent_at: iso(FIXED_NOW - 500),
				created_at: iso(FIXED_NOW - 500),
			},
			{
				id: `wu_going_${uid()}`,
				organization_id: org.id,
				from: `ops@sub.${org.domain}`,
				to: ["c@cliente.test"],
				subject: "going",
				status: "sending",
				sent_at: null,
				created_at: iso(FIXED_NOW - 100),
			},
			// Next day's email must not be counted in FIXED_NOW's day.
			{
				id: `wu_nextday_${uid()}`,
				organization_id: org.id,
				from: `hello@${org.domain}`,
				to: ["d@cliente.test"],
				subject: "tomorrow",
				status: "sent",
				sent_at: iso(FIXED_NOW + 2 * 86_400_000),
				created_at: iso(FIXED_NOW + 2 * 86_400_000),
			},
		]);

		const sentCounts = await countDomainSentToday(org.id, org.domain, FIXED_NOW);
		expect(sentCounts).toEqual({ sent: 2, bounced: 1 });

		// Also verify countDomainToday retries a transient D1 batch error.
		const real = env.DB as D1Database;
		const origBatch = real.batch.bind(real);
		let batchCalls = 0;
		const spy = vi.spyOn(real, "batch").mockImplementation(async (stmts) => {
			if (batchCalls++ === 0) throw new Error("D1_ERROR: Network connection lost.");
			return origBatch(stmts);
		});
		try {
			const fullCounts = await countDomainToday(org.id, org.domain, FIXED_NOW, []);
			expect(fullCounts).toEqual({ sent: 2, bounced: 1, going: 1 });
			expect(batchCalls).toBe(2);
		} finally {
			spy.mockRestore();
		}
	});

	it("continues refreshing remaining stale tenants in refreshTenants when one tenant fails", async () => {
		const broken = await seedOrg();
		const healthy = await seedOrg();
		await db
			.update(schema.orgSending)
			.set({ tenant_checked_at: null })
			.where(eq(schema.orgSending.organization_id, broken.id));
		await db
			.update(schema.orgSending)
			.set({ tenant_checked_at: iso(FIXED_NOW - 60 * 60_000) })
			.where(eq(schema.orgSending.organization_id, healthy.id));

		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const refreshed: string[] = [];
		try {
			await refreshTenants(FIXED_NOW, async (id) => {
				if (id === broken.id) throw new Error("SES tenant missing");
				refreshed.push(id);
			});
		} finally {
			errSpy.mockRestore();
		}
		expect(refreshed).toContain(healthy.id);
	});
});
