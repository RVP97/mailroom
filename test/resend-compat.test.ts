import { eq } from "drizzle-orm";
import { Resend } from "resend";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { db, schema } from "@/server/db";
import { handleSns } from "@/server/events";
import { fakeOutside, seedOrg, snsNotification, useTopic } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

/**
 * Resend's own Node SDK against this API: an app that moves to Mailroom changes its key and base
 * URL and keeps its code. What the SDK sends and reads is theirs, so this also notices when a new
 * version of it asks for something Mailroom doesn't answer.
 */

beforeAll(useTopic);

const API = "https://mailroom.test/api";

/** An organization and Resend's SDK pointed at it; `hooks` takes what its webhooks receive. */
async function setup(permission: "full" | "sending" = "full") {
	const org = await seedOrg();
	const { token } = await createKey({ organizationId: org.id, name: "sdk", permission });
	const hooks: { body: string; headers: Record<string, string> }[] = [];
	const aws = fakeOutside({
		extra: async (url, init) => {
			if (url.host !== "hooks.test") return undefined;
			hooks.push({
				body: String(init?.body),
				headers: init?.headers as Record<string, string>,
			});
			return new Response("ok");
		},
	});
	const outside = vi.mocked(globalThis.fetch).getMockImplementation() as typeof fetch;
	vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
		const request = input instanceof Request ? input : new Request(String(input), init);
		return request.url.startsWith(API) ? handleApi(request) : outside(input, init);
	});
	return { ...org, aws, hooks, token, resend: new Resend(token, { baseUrl: API }) };
}

/** The SDK's answer, which must not be an error. */
async function ok<T>(answer: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> {
	const { data, error } = await answer;
	expect(error).toBeNull();
	return data as T;
}

const recipients = (send: { body: Record<string, unknown> } | undefined) =>
	(send?.body.Destination as { ToAddresses?: string[] } | undefined)?.ToAddresses;

describe("Resend's Node SDK", () => {
	it("sends an email with everything it can carry, once per idempotency key, and reads it back", async () => {
		const { resend, domain, aws } = await setup();
		const email = {
			from: `Hotel <hola@${domain}>`,
			to: ["ana@cliente.test"],
			cc: "beto@cliente.test",
			replyTo: `help@${domain}`,
			subject: "Your booking",
			html: "<p>Hi</p>",
			text: "Hi",
			headers: { "X-Entity-Ref-ID": "B-31" },
			tags: [{ name: "booking", value: "B-31" }],
			attachments: [{ filename: "a.txt", content: Buffer.from("hello") }],
		};
		const first = await ok(resend.emails.send(email, { idempotencyKey: "booking/B-31" }));
		const again = await ok(resend.emails.send(email, { idempotencyKey: "booking/B-31" }));
		expect(again.id).toBe(first.id);
		expect(aws.sends).toHaveLength(1);
		const read = await ok(resend.emails.get(first.id));
		expect(read).toMatchObject({
			object: "email",
			id: first.id,
			to: ["ana@cliente.test"],
			cc: ["beto@cliente.test"],
			subject: "Your booking",
			last_event: "sent",
		});
	});

	it("reads errors in Resend's shape", async () => {
		const { resend, domain } = await setup();
		const bad = await resend.emails.send({
			from: "someone@not-yours.test",
			to: "ana@cliente.test",
			subject: "s",
			text: "t",
		});
		expect(bad.data).toBeNull();
		expect(bad.error).toMatchObject({ statusCode: 403, name: expect.any(String) });
		const missing = await resend.emails.get("nope");
		expect(missing.error).toMatchObject({ statusCode: 404, name: "not_found" });
		const invalid = await resend.emails.send({
			from: `a@${domain}`,
			to: "not an address",
			subject: "s",
			text: "t",
		});
		expect(invalid.error).toMatchObject({ statusCode: 422, name: "validation_error" });
	});

	it("sends a batch", async () => {
		const { resend, domain, aws } = await setup("sending");
		const sent = await ok(
			resend.batch.send(
				["ana", "beto"].map((n) => ({
					from: `a@${domain}`,
					to: `${n}@cliente.test`,
					subject: n,
					text: "t",
				})),
			),
		);
		expect(sent.data).toHaveLength(2);
		// A batch goes out after its answer.
		await vi.waitFor(() =>
			expect(aws.sends.map((s) => recipients(s)?.[0]).toSorted()).toEqual([
				"ana@cliente.test",
				"beto@cliente.test",
			]),
		);
	});

	it("schedules in words, reschedules and cancels", async () => {
		const { resend, domain, aws } = await setup();
		const before = Date.now();
		const { id } = await ok(
			resend.emails.send({
				from: `a@${domain}`,
				to: "ana@cliente.test",
				subject: "later",
				text: "t",
				scheduledAt: "in 1 hour",
			}),
		);
		const at = async () =>
			Date.parse((await ok(resend.emails.get(id))).scheduled_at as unknown as string);
		expect(await at()).toBeGreaterThanOrEqual(before + 3_600_000 - 1000);
		expect(await at()).toBeLessThanOrEqual(Date.now() + 3_600_000);
		const moved = new Date(Date.now() + 86_400_000).toISOString();
		await ok(resend.emails.update({ id, scheduledAt: moved }));
		expect(await at()).toBe(Date.parse(moved));
		const words = await resend.emails.update({ id, scheduledAt: "whenever you like" });
		expect(words.error).toMatchObject({ statusCode: 422, name: "validation_error" });
		await ok(resend.emails.cancel(id));
		expect(await ok(resend.emails.get(id))).toMatchObject({ last_event: "canceled" });
		expect(aws.sends).toHaveLength(0);
	});

	it("pages through emails both ways", async () => {
		const { resend, domain } = await setup();
		const ids: string[] = [];
		for (let i = 0; i < 5; i++) {
			const { id } = await ok(
				resend.emails.send({
					from: `a@${domain}`,
					to: "ana@cliente.test",
					subject: `${i}`,
					text: "t",
				}),
			);
			// A time of its own for each, so newest first is a known order.
			await db
				.update(schema.emails)
				.set({ created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() })
				.where(eq(schema.emails.id, id));
			ids.unshift(id);
		}
		const page = async (o: { limit: number; after?: string; before?: string }) => {
			const r = await ok(resend.emails.list(o as Parameters<typeof resend.emails.list>[0]));
			return { ids: r.data.map((e) => e.id), more: r.has_more };
		};
		expect(await page({ limit: 2 })).toEqual({ ids: ids.slice(0, 2), more: true });
		expect(await page({ limit: 2, after: ids[1] })).toEqual({
			ids: ids.slice(2, 4),
			more: true,
		});
		expect(await page({ limit: 2, after: ids[3] })).toEqual({ ids: ids.slice(4), more: false });
		// Back from the last: the two just newer than it, still newest first.
		expect(await page({ limit: 2, before: ids[4] })).toEqual({
			ids: ids.slice(2, 4),
			more: true,
		});
		expect(await page({ limit: 2, before: ids[2] })).toEqual({
			ids: ids.slice(0, 2),
			more: false,
		});
		const both = await resend.emails.list({
			after: ids[0],
			before: ids[4],
		} as unknown as Parameters<typeof resend.emails.list>[0]);
		expect(both.error).toMatchObject({ statusCode: 422, name: "validation_error" });
	});

	it("creates a webhook with `endpoint`, reads its secret, and verifies what it receives", async () => {
		const { resend, domain, hooks } = await setup();
		const made = await ok(
			resend.webhooks.create({
				endpoint: "https://hooks.test/resend",
				events: ["email.delivered"],
			}),
		);
		expect(made.signing_secret).toMatch(/^whsec_/);
		const read = await ok(resend.webhooks.get(made.id));
		expect(read).toMatchObject({
			object: "webhook",
			endpoint: "https://hooks.test/resend",
			status: "enabled",
			events: ["email.delivered"],
			signing_secret: made.signing_secret,
		});
		const listed = await ok(resend.webhooks.list());
		expect(listed.data.map((w) => w.endpoint)).toEqual(["https://hooks.test/resend"]);
		expect(JSON.stringify(listed)).not.toContain("whsec_");

		const { id } = await ok(
			resend.emails.send({
				from: `a@${domain}`,
				to: "ana@cliente.test",
				subject: "s",
				text: "t",
			}),
		);
		const row = await db.select().from(schema.emails).where(eq(schema.emails.id, id)).get();
		await handleSns(
			await snsNotification({
				eventType: "Delivery",
				mail: { messageId: row?.message_id, tags: { mailroom_id: [id] } },
				delivery: { recipients: ["ana@cliente.test"], smtpResponse: "250 ok" },
			}),
		);
		await vi.waitFor(() => expect(hooks).toHaveLength(1));
		const got = hooks[0] as (typeof hooks)[number];
		const check = (payload: string) =>
			resend.webhooks.verify({
				payload,
				headers: {
					id: got.headers["svix-id"] as string,
					timestamp: got.headers["svix-timestamp"] as string,
					signature: got.headers["svix-signature"] as string,
				},
				webhookSecret: made.signing_secret,
			});
		expect(check(got.body)).toMatchObject({ type: "email.delivered", data: { email_id: id } });
		expect(() => check(got.body.replace("email.delivered", "email.opened"))).toThrow();

		await ok(resend.webhooks.update(made.id, { status: "disabled" }));
		expect(await ok(resend.webhooks.get(made.id))).toMatchObject({ status: "disabled" });
		await ok(resend.webhooks.remove(made.id));
		expect((await resend.webhooks.get(made.id)).error).toMatchObject({ statusCode: 404 });
	});

	it("keeps contacts in segments", async () => {
		const { resend } = await setup();
		const segment = await ok(resend.segments.create({ name: "VIP" }));
		const inSegment = await ok(
			resend.contacts.create({
				email: "ana@cliente.test",
				firstName: "Ana",
				segments: [{ id: segment.id }],
			}),
		);
		await ok(resend.contacts.create({ email: "beto@cliente.test" }));
		const list = await ok(resend.contacts.list({ segmentId: segment.id }));
		expect(list.data.map((c) => c.id)).toEqual([inSegment.id]);
		await ok(
			resend.contacts.segments.add({ email: "beto@cliente.test", segmentId: segment.id }),
		);
		const page = await ok(resend.contacts.list({ segmentId: segment.id, limit: 1 }));
		expect(page).toMatchObject({ has_more: true });
		const rest = await ok(
			resend.contacts.list({ segmentId: segment.id, limit: 1, after: page.data[0]?.id }),
		);
		expect(rest.has_more).toBe(false);
		expect(new Set([...page.data, ...rest.data].map((c) => c.email))).toEqual(
			new Set(["ana@cliente.test", "beto@cliente.test"]),
		);
		await ok(
			resend.contacts.segments.remove({ email: "beto@cliente.test", segmentId: segment.id }),
		);
		expect((await ok(resend.contacts.list({ segmentId: segment.id }))).data).toHaveLength(1);
		await ok(resend.contacts.update({ email: "ana@cliente.test", lastName: "Paz" }));
		expect(await ok(resend.contacts.get("ana@cliente.test"))).toMatchObject({
			first_name: "Ana",
			last_name: "Paz",
		});
		await ok(resend.contacts.remove("ana@cliente.test"));
		await ok(resend.segments.remove(segment.id));
	});

	it("honors topicId: who opted out, or never opted in to an opt-out topic, isn't sent to", async () => {
		const { resend, domain, aws } = await setup();
		const news = await ok(
			resend.topics.create({ name: "News", defaultSubscription: "opt_in" }),
		);
		const promos = await ok(
			resend.topics.create({ name: "Promos", defaultSubscription: "opt_out" }),
		);
		await ok(resend.contacts.create({ email: "ana@cliente.test" }));
		await ok(resend.contacts.create({ email: "beto@cliente.test" }));
		await ok(
			resend.contacts.topics.update({
				email: "ana@cliente.test",
				topics: [
					{ id: news.id, subscription: "opt_out" },
					{ id: promos.id, subscription: "opt_in" },
				],
			}),
		);
		const send = (topicId: string) =>
			resend.emails.send({
				from: `a@${domain}`,
				to: ["ana@cliente.test", "beto@cliente.test", "extra@cliente.test"],
				subject: "s",
				text: "t",
				topicId,
			});
		await ok(send(news.id));
		await ok(send(promos.id));
		expect(aws.sends.map((s) => recipients(s)?.toSorted())).toEqual([
			["beto@cliente.test", "extra@cliente.test"],
			["ana@cliente.test"],
		]);
		const other = await setup();
		const theirs = await ok(
			other.resend.topics.create({ name: "Theirs", defaultSubscription: "opt_in" }),
		);
		const foreign = await other.resend.emails.send({
			from: `a@${other.domain}`,
			to: "ana@cliente.test",
			subject: "s",
			text: "t",
			topicId: news.id,
		});
		expect(foreign.error).toMatchObject({ statusCode: 404 });
		expect(theirs.id).not.toBe(news.id);
	});

	it("says truthfully whether there are more broadcasts", async () => {
		const { resend, domain } = await setup();
		const segment = await ok(resend.segments.create({ name: "All" }));
		const ids: string[] = [];
		for (const name of ["one", "two", "three"]) {
			const b = await ok(
				resend.broadcasts.create({
					name,
					segmentId: segment.id,
					from: `a@${domain}`,
					subject: name,
					html: "<p>x</p>",
				}),
			);
			ids.push(b.id);
		}
		const first = await ok(resend.broadcasts.list({ limit: 2 }));
		expect(first).toMatchObject({ has_more: true });
		const next = await ok(resend.broadcasts.list({ limit: 2, after: first.data[1]?.id }));
		expect(next.has_more).toBe(false);
		expect([...first.data, ...next.data].map((b) => b.id).toSorted()).toEqual(ids.toSorted());
		await ok(resend.broadcasts.remove(ids[0] as string));
	});

	it("manages domains, API keys, templates and suppressions", async () => {
		const { resend, domain, domainId } = await setup();
		const domains = await ok(resend.domains.list());
		expect(domains).toMatchObject({ has_more: false, data: [{ id: domainId, name: domain }] });
		expect(await ok(resend.domains.get(domainId))).toMatchObject({ name: domain });

		const key = await ok(resend.apiKeys.create({ name: "ci", permission: "sending_access" }));
		expect(key.token).toMatch(/^mr_/);
		expect((await ok(resend.apiKeys.list())).data.map((k) => k.name)).toContain("ci");
		await ok(resend.apiKeys.remove(key.id));

		const template = await ok(
			resend.templates.create({
				name: "welcome",
				from: `a@${domain}`,
				subject: "Hi {{{NAME}}}",
				html: "<p>Hi {{{NAME}}}</p>",
				variables: [{ key: "NAME", type: "string", fallbackValue: "there" }],
			}),
		);
		await ok(resend.templates.publish(template.id));
		const greeting = await ok(
			resend.emails.send({
				to: "ana@cliente.test",
				template: { id: template.id, variables: { NAME: "Ana" } },
			} as unknown as Parameters<typeof resend.emails.send>[0]),
		);
		expect(await ok(resend.emails.get(greeting.id))).toMatchObject({ subject: "Hi Ana" });

		for (const n of ["no", "never", "stop"])
			await ok(resend.suppressions.add({ email: `${n}@cliente.test` }));
		const seen: string[] = [];
		for (let after: string | undefined; ; ) {
			const page = await ok(resend.suppressions.list({ limit: 2, after }));
			seen.push(...page.data.map((s) => s.email));
			if (!page.has_more) break;
			after = page.data.at(-1)?.id;
			expect(seen.length).toBeLessThan(4);
		}
		expect(seen.toSorted()).toEqual([
			"never@cliente.test",
			"no@cliente.test",
			"stop@cliente.test",
		]);
		expect(await ok(resend.suppressions.get("no@cliente.test"))).toMatchObject({
			email: "no@cliente.test",
			origin: "manual",
		});
		await ok(resend.suppressions.remove("no@cliente.test"));
	});
});

describe("webhook names", () => {
	it("refuses a url and an endpoint that disagree, and one without either", async () => {
		const { token } = await setup();
		const post = async (body: unknown) => {
			const res = await handleApi(
				new Request(`${API}/webhooks`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					body: JSON.stringify(body),
				}),
			);
			return { status: res.status, body: (await res.json()) as Record<string, unknown> };
		};
		const events = ["email.sent"];
		expect(
			(await post({ url: "https://a.test", endpoint: "https://b.test", events })).status,
		).toBe(422);
		expect((await post({ events })).status).toBe(422);
		const made = await post({ url: "https://a.test/x", events });
		expect(made.status).toBe(201);
		expect(made.body).toMatchObject({ url: "https://a.test/x", endpoint: "https://a.test/x" });
		expect(made.body.secret).toBe(made.body.signing_secret);
	});
});
