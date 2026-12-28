import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_ID } from "@/server/ai-agent";
import { db, schema } from "@/server/db";
import { iso } from "@/server/time";
import { createWebhook, updateWebhook } from "@/server/webhook-admin";
import * as stale from "@/server/webhook-stale";
import {
	emitInboxEvent,
	MAX_DELIVERY_ATTEMPTS,
	replayDelivery,
	replayFailed,
	retryDueDeliveries,
} from "@/server/webhooks";
import { fakeOutside, seedOrg, uid } from "./helpers";

const T0 = Date.parse("2026-11-20T20:33:00Z");
const MIN = 60_000;
/** When the cron runs: hours after the messages, as after an outage. */
const LATER = T0 + 6 * 60 * MIN;
const EVENT = "inbox.message.received";

afterEach(() => vi.restoreAllMocks());

async function setUp(o: { on?: boolean; events?: string[] } = {}) {
	const org = await seedOrg();
	const hook = await createWebhook(org.id, {
		url: "https://agent.test/hook",
		events: o.events ?? [EVENT],
		...(o.on === false ? {} : { skip_stale_retries: true }),
	});
	const conversation = async (set: Partial<typeof schema.conversations.$inferInsert> = {}) => {
		const id = crypto.randomUUID();
		await db.insert(schema.conversations).values({
			id,
			organization_id: org.id,
			subject: "Question",
			contact: "guest@guest.test",
			channel: "chat",
			last_message_at: iso(T0),
			created_at: iso(T0),
			updated_at: iso(T0),
			...set,
		});
		return id;
	};
	/** A delivery of a message that came in `min` minutes after T0; by default, due for a retry. */
	const delivery = async (
		conversationId: string,
		min: number,
		set: Partial<typeof schema.webhookDeliveries.$inferInsert> = {},
	) => {
		const id = `msg_${uid()}`;
		await db.insert(schema.webhookDeliveries).values({
			id,
			webhook_id: hook.id,
			organization_id: org.id,
			event_type: EVENT,
			payload: JSON.stringify({ type: EVENT, data: { conversation_id: conversationId } }),
			status: "pending",
			attempts: 3,
			next_attempt_at: iso(LATER - MIN),
			response_status: 504,
			created_at: iso(T0 + min * MIN),
			...set,
		});
		return id;
	};
	const line = (
		conversationId: string,
		min: number,
		set: Partial<typeof schema.chatMessages.$inferInsert> = {},
	) =>
		db.insert(schema.chatMessages).values({
			id: crypto.randomUUID(),
			organization_id: org.id,
			conversation_id: conversationId,
			author: "person",
			author_id: "u1",
			text: "Here you go",
			via: "dashboard",
			created_at: iso(T0 + min * MIN),
			...set,
		});
	/** An email reply, and how its email went. */
	const reply = async (
		conversationId: string,
		min: number,
		emailStatus: (typeof schema.emails.$inferInsert)["status"] | null,
		set: Partial<typeof schema.conversationReplies.$inferInsert> = {},
	) => {
		const at = iso(T0 + min * MIN);
		const emailId = emailStatus && crypto.randomUUID();
		if (emailId)
			await db.insert(schema.emails).values({
				id: emailId,
				organization_id: org.id,
				from: `support@${org.domain}`,
				to: ["guest@guest.test"],
				subject: "Re: Question",
				status: emailStatus,
				source: "dashboard",
				created_at: at,
			} as typeof schema.emails.$inferInsert);
		await db.insert(schema.conversationReplies).values({
			id: crypto.randomUUID(),
			organization_id: org.id,
			conversation_id: conversationId,
			status: emailId ? "sent" : "draft",
			to: ["guest@guest.test"],
			subject: "Re: Question",
			text: "Here you go",
			author_type: "person",
			author_id: "u1",
			author_name: "Team",
			email_id: emailId,
			sent_at: emailId ? at : null,
			created_at: at,
			updated_at: at,
			...set,
		});
	};
	return { org, hook, conversation, delivery, line, reply };
}

const row = async (id: string) => {
	const d = await db
		.select()
		.from(schema.webhookDeliveries)
		.where(eq(schema.webhookDeliveries.id, id))
		.get();
	if (!d) throw new Error("no delivery");
	return d;
};

/** Runs the cron; answers the ids it posted. */
async function cron(status = 200, now = LATER) {
	const posted: string[] = [];
	const result = await retryDueDeliveries(now, (async (_url, init) => {
		posted.push((init?.headers as Record<string, string>)["webhook-id"] as string);
		return new Response("", { status });
	}) as typeof fetch);
	return { posted, ...result };
}

describe("skip_stale_retries", () => {
	it("skips a retry the team has replied after, without touching the endpoint's health", async () => {
		const { hook, conversation, delivery, line, reply } = await setUp();
		await db
			.update(schema.webhooks)
			.set({ failures: 9, down_since: iso(T0) })
			.where(eq(schema.webhooks.id, hook.id));
		const chat = await conversation();
		const email = await conversation({ channel: "email" });
		await line(chat, 5);
		await reply(email, 5, "delivered");
		const ids = [await delivery(chat, 0), await delivery(email, 0)];
		const run = await cron();
		expect(run).toMatchObject({ posted: [], tried: 0, skipped: 2 });
		for (const id of ids)
			expect(await row(id)).toMatchObject({
				status: "skipped",
				skip_reason: "replied",
				attempts: 3,
				next_attempt_at: null,
				response_status: 504,
				delivered_at: null,
			});
		expect(
			await db.select().from(schema.webhooks).where(eq(schema.webhooks.id, hook.id)).get(),
		).toMatchObject({ failures: 9, down_since: iso(T0) });
	});

	it("skips a retry about a resolved conversation", async () => {
		const { conversation, delivery } = await setUp();
		const id = await delivery(await conversation({ status: "resolved" }), 0);
		expect((await cron()).posted).toEqual([]);
		expect(await row(id)).toMatchObject({ status: "skipped", skip_reason: "resolved" });
	});

	it("sends only the newest of a conversation's messages after an outage", async () => {
		const { conversation, delivery } = await setUp();
		const c = await conversation();
		const other = await conversation();
		const ids: string[] = [];
		for (const min of [0, 10, 25, 40, 61]) ids.push(await delivery(c, min));
		const alone = await delivery(other, 0);
		const run = await cron();
		expect(run.posted.sort()).toEqual([ids[4], alone].sort());
		expect(run.skipped).toBe(4);
		for (const id of ids.slice(0, 4))
			expect(await row(id)).toMatchObject({
				status: "skipped",
				skip_reason: "newer_message",
			});
		expect((await row(ids[4] as string)).status).toBe("delivered");
	});

	it("skips for a newer one that isn't due yet or was delivered", async () => {
		const { conversation, delivery } = await setUp();
		const a = await conversation();
		const b = await conversation();
		const pending = await delivery(a, 0);
		await delivery(a, 1, { next_attempt_at: iso(LATER + MIN) });
		const delivered = await delivery(b, 0);
		await delivery(b, 1, { status: "delivered", next_attempt_at: null });
		expect((await cron()).posted).toEqual([]);
		expect((await row(pending)).skip_reason).toBe("newer_message");
		expect((await row(delivered)).skip_reason).toBe("newer_message");
	});

	it("still sends when the newer one failed for good, was skipped, or is another endpoint's or event's", async () => {
		const { org, conversation, delivery } = await setUp();
		const other = await createWebhook(org.id, {
			url: "https://other.test/hook",
			events: [EVENT],
		});
		const newer = { next_attempt_at: null };
		const ids: string[] = [];
		for (const set of [
			{ ...newer, status: "failed", attempts: MAX_DELIVERY_ATTEMPTS },
			{ ...newer, status: "skipped" },
			{ ...newer, status: "delivered", webhook_id: other.id },
			{ ...newer, status: "delivered", event_type: "inbox.conversation.created" },
		]) {
			const c = await conversation();
			ids.push(await delivery(c, 0));
			await delivery(c, 1, set);
		}
		expect((await cron()).posted.sort()).toEqual(ids.sort());
	});

	it("still sends an unanswered message: what didn't reach the customer isn't a reply", async () => {
		const { org, conversation, delivery, line, reply } = await setUp();
		const ids: string[] = [];
		const each = async (then: (c: string) => Promise<unknown>) => {
			const c = await conversation();
			ids.push(await delivery(c, 10));
			await then(c);
		};
		await each(async () => {});
		// Before the message, or at its very moment (an inbox rule's automatic reply).
		await each((c) => line(c, 5));
		await each((c) => reply(c, 10, "delivered"));
		// Not the team's: the customer, Mailroom, the AI on its own.
		await each((c) => line(c, 20, { author: "visitor" }));
		await each((c) => line(c, 20, { author: "system", author_id: null }));
		await each((c) => line(c, 20, { author: "agent", author_id: AI_ID }));
		await each((c) => reply(c, 20, "sent", { author_type: "agent", author_id: AI_ID }));
		// Didn't go out: a draft, failed, still waiting, scheduled for later.
		await each((c) => reply(c, 20, null));
		await each((c) => reply(c, 20, "failed"));
		await each((c) => reply(c, 20, "queued"));
		await each((c) => reply(c, 24 * 60, "scheduled"));
		await each((c) => line(c, 20, { delivery: "failed" }));
		await each((c) =>
			db.insert(schema.conversationNotes).values({
				id: crypto.randomUUID(),
				organization_id: org.id,
				conversation_id: c,
				author_type: "person",
				author_name: "Team",
				text: "Looking into it",
				created_at: iso(T0 + 20 * MIN),
				updated_at: iso(T0 + 20 * MIN),
			}),
		);
		const run = await cron();
		expect(run.posted.sort()).toEqual(ids.sort());
		expect(run.skipped).toBe(0);
	});

	it("takes an AI draft someone approved, and an agent's or API reply, as the team's", async () => {
		const { conversation, delivery, line } = await setUp();
		const ids: string[] = [];
		for (const set of [
			{ author: "agent", author_id: AI_ID, sent_by: "Team" },
			{ author: "agent", author_id: "cred1" },
			{ author: "api", author_id: null },
		]) {
			const c = await conversation();
			ids.push(await delivery(c, 0));
			await line(c, 5, set);
		}
		expect((await cron()).posted).toEqual([]);
		for (const id of ids) expect((await row(id)).skip_reason).toBe("replied");
	});

	it("never skips a first try, at once or by the cron", async () => {
		const { org, conversation, delivery } = await setUp();
		const c = await conversation({ status: "resolved" });
		const id = await delivery(c, 0, { attempts: 0, response_status: null });
		expect((await cron()).posted).toEqual([id]);
		const posted: string[] = [];
		fakeOutside({
			extra: async (url) => {
				if (url.host !== "agent.test") return undefined;
				posted.push(url.href);
				return new Response("ok");
			},
		});
		await emitInboxEvent(org.id, EVENT, null, { conversation_id: c, message_id: "m1" }, T0);
		await vi.waitFor(() => expect(posted).toHaveLength(1));
	});

	it("changes nothing with the setting off (the default) or for other events", async () => {
		const off = await setUp({ on: false });
		expect(off.hook.skip_stale_retries).toBe(false);
		const a = await off.delivery(await off.conversation({ status: "resolved" }), 0);
		const on = await setUp({ events: [EVENT, "inbox.conversation.created"] });
		const b = await on.delivery(await on.conversation({ status: "resolved" }), 0, {
			event_type: "inbox.conversation.created",
		});
		const check = vi.spyOn(stale, "staleRetries");
		expect((await cron()).posted.sort()).toEqual([a, b].sort());
		expect(check).not.toHaveBeenCalled();
	});

	it("sends when the check fails", async () => {
		const { conversation, delivery } = await setUp();
		const c = await conversation({ status: "resolved" });
		// Its payload can't be read, so nothing can be told about the run.
		const ids = [await delivery(c, 0), await delivery(c, 1, { payload: "{" })];
		vi.spyOn(console, "error").mockImplementation(() => {});
		const run = await cron();
		expect(run.posted.sort()).toEqual(ids.sort());
		expect(run).toMatchObject({ skipped: 0, delivered: 2 });
	});

	it("sends when the database doesn't answer the check", async () => {
		const { conversation, delivery } = await setUp();
		const id = await delivery(await conversation({ status: "resolved" }), 0);
		vi.spyOn(db, "all").mockRejectedValue(new Error("D1_ERROR: no answer"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await cron()).toMatchObject({ posted: [id], skipped: 0, delivered: 1 });
		expect(await row(id)).toMatchObject({ status: "delivered", skip_reason: null });
	});

	it("replays a skipped delivery only when asked for that one", async () => {
		const { org, hook, conversation, delivery } = await setUp();
		const id = await delivery(await conversation({ status: "resolved" }), 0);
		await cron();
		expect((await row(id)).status).toBe("skipped");
		expect(await replayFailed(org.id, hook.id, { now: LATER })).toBe(0);
		expect((await row(id)).status).toBe("skipped");
		const posted: string[] = [];
		fakeOutside({
			extra: async (url) => {
				if (url.host !== "agent.test") return undefined;
				posted.push(url.href);
				return new Response("ok");
			},
		});
		expect(await replayDelivery(org.id, id)).toBe(true);
		expect(posted).toHaveLength(1);
		expect(await row(id)).toMatchObject({ status: "delivered", skip_reason: null });
	});

	it("checks a full run with the same two queries", async () => {
		const { conversation, delivery } = await setUp();
		for (let i = 0; i < 120; i++)
			await delivery(await conversation({ status: "resolved" }), i % 60);
		const all = vi.spyOn(db, "all");
		expect(await cron()).toMatchObject({ posted: [], skipped: 120 });
		expect(all).toHaveBeenCalledTimes(2);
	});

	it("is turned on and off by an update that leaves the rest alone", async () => {
		const { org, hook } = await setUp({ on: false });
		expect(await updateWebhook(org.id, hook.id, { skip_stale_retries: true })).toMatchObject({
			skip_stale_retries: true,
			enabled: true,
			events: [EVENT],
			url: hook.url,
		});
		expect(await updateWebhook(org.id, hook.id, { enabled: true })).toMatchObject({
			skip_stale_retries: true,
		});
	});
});
