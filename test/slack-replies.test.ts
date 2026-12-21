import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/server/db";
import {
	handleSlackInboundWebhook,
	saveOrgWebhookIntegration,
	slackText,
} from "@/server/issue-links";
import { appLink } from "@/server/org-handles";
import { formatChannelPayload } from "@/server/team-alerts";
import { iso } from "@/server/time";
import { once, purgeReceipts } from "@/server/webhook-receipts";
import { seedOrg, uid } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
});

const NOW = Date.parse("2026-12-10T12:00:00Z");
const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";

async function hmac(message: string) {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(SECRET),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
	return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function slackOrg() {
	const org = await seedOrg();
	await saveOrgWebhookIntegration(org.id, { kind: "slack", secret: SECRET, enabled: true });
	return org;
}

/** An event as Slack delivers it (the Events API's outer event). */
async function deliver(
	org: { id: string },
	event: Record<string, unknown>,
	o: { event_id?: string; sentAt?: number; now?: number } = {},
) {
	const ts = String(Math.floor((o.sentAt ?? NOW) / 1000));
	const body = JSON.stringify({
		token: "one-long-verification-token",
		team_id: "T123ABC456",
		api_app_id: "A123ABC456",
		event: { type: "message", channel: "C123ABC456", event_ts: event.ts, ...event },
		type: "event_callback",
		event_id: o.event_id ?? `Ev${uid()}`,
		event_time: Number(ts),
	});
	return handleSlackInboundWebhook(
		org.id,
		new Request(`https://mail.test/hooks/slack/${org.id}`, {
			method: "POST",
			headers: {
				"x-slack-request-timestamp": ts,
				"x-slack-signature": `v0=${await hmac(`v0:${ts}:${body}`)}`,
			},
			body,
		}),
		o.now ?? NOW,
	);
}

/** A website chat as src/server/chat.ts makes one: its id is a UUID. */
async function chat(org: { id: string }, channel = "chat") {
	const id = crypto.randomUUID();
	const at = iso(NOW);
	await db.insert(schema.conversations).values({
		id,
		organization_id: org.id,
		channel,
		subject: "Chat",
		contact: "Visitor",
		status: "open",
		last_message_at: at,
		last_inbound_at: at,
		created_at: at,
		updated_at: at,
	});
	return id;
}

const lines = (id: string) =>
	db
		.select()
		.from(schema.chatMessages)
		.where(eq(schema.chatMessages.conversation_id, id))
		.orderBy(asc(schema.chatMessages.created_at));
const notes = (id: string) =>
	db
		.select()
		.from(schema.conversationNotes)
		.where(eq(schema.conversationNotes.conversation_id, id));

describe("replying from Slack", () => {
	it("a plain reply in the thread of a chat's alert reaches the visitor", async () => {
		const org = await slackOrg();
		const id = await chat(org);
		// Slack tells the app about the alert Mailroom's webhook just posted.
		const alert = formatChannelPayload(
			"slack",
			"chat.started",
			{ title: "New live chat from Ana", body: "Chat" },
			await appLink(org.id, `/received/${id}`),
		);
		const posted = await deliver(org, {
			subtype: "bot_message",
			bot_id: "B123ABC456",
			ts: "1765368000.000100",
			...alert,
		});
		expect(await posted.json()).toMatchObject({ mode: "thread", conversation_id: id });
		const res = await deliver(org, {
			user: "U123ABC456",
			ts: "1765368060.000200",
			thread_ts: "1765368000.000100",
			text: "It's fixed &amp; live: <https://acme.test/x|acme.test/x>",
		});
		expect(await res.json()).toMatchObject({ mode: "chat_reply", conversation_id: id });
		expect((await lines(id)).map((l) => [l.author, l.text])).toEqual([
			["person", "It's fixed & live: https://acme.test/x"],
		]);
		// "note:" keeps it on the team; a reply in a thread about nothing goes nowhere.
		await deliver(org, {
			user: "U123ABC456",
			ts: "1765368061.000200",
			thread_ts: "1765368000.000100",
			text: "note: they're on the old plan",
		});
		expect((await notes(id)).map((n) => n.text)).toEqual(["they're on the old plan"]);
		const lost = await deliver(org, {
			user: "U123ABC456",
			ts: "1765368062.000200",
			thread_ts: "1765000000.000100",
			text: "lunch?",
		});
		expect(await lost.json()).toEqual({ ok: true, ignored: true });
		expect(await lines(id)).toHaveLength(1);
	});

	it("takes a conversation's real id or link at the start, and then its thread", async () => {
		const org = await slackOrg();
		const id = await chat(org);
		const link = await appLink(org.id, `/received/${id}`);
		expect(
			await (
				await deliver(org, { user: "U1", ts: "100.1", text: `${id}: Hello there` })
			).json(),
		).toMatchObject({ mode: "chat_reply" });
		await deliver(org, { user: "U1", ts: "100.2", thread_ts: "100.1", text: "And again" });
		await deliver(org, { user: "U1", ts: "200.1", text: `<${link}>: By link` });
		expect((await lines(id)).map((l) => l.text)).toEqual([
			"Hello there",
			"And again",
			"By link",
		]);
		// Talking about it isn't answering it.
		await deliver(org, { user: "U1", ts: "300.1", text: `can someone look at ${id} please` });
		expect(await lines(id)).toHaveLength(3);
	});

	it("reaches only the organization's own conversations", async () => {
		const org = await slackOrg();
		const other = await seedOrg();
		const id = await chat(other);
		const res = await deliver(org, { user: "U1", ts: "1.1", text: `${id}: hi` });
		expect(await res.json()).toEqual({ ok: true, found: false });
		await deliver(org, { bot_id: "B1", ts: "2.1", text: `https://x.test/received/${id}` });
		await deliver(org, { user: "U1", ts: "2.2", thread_ts: "2.1", text: "hi" });
		expect(await lines(id)).toEqual([]);
	});

	it("handles an event once, and refuses an old signature", async () => {
		const org = await slackOrg();
		const id = await chat(org, "email");
		const ev = { user: "U1", ts: "1.1", text: `${id}: Calling them` };
		await deliver(org, ev, { event_id: "Ev123ABC456" });
		const again = await deliver(org, ev, { event_id: "Ev123ABC456" });
		expect(await again.json()).toEqual({ ok: true, repeated: true });
		expect(await notes(id)).toHaveLength(1);
		const old = await deliver(org, ev, { sentAt: NOW - 5 * 60_000 - 1000 });
		expect(old.status).toBe(401);
		const ahead = await deliver(org, ev, { sentAt: NOW + 6 * 60_000 });
		expect(ahead.status).toBe(401);
		expect((await deliver(org, ev, { sentAt: NOW - 4 * 60_000 })).status).toBe(200);
	});

	it("reads Slack's markup as text", () => {
		expect(
			slackText("a &lt;b&gt; <https://x.test/a|the page> <@U1|ana> <!here> <#C1|ops>"),
		).toBe("a <b> the page (https://x.test/a) @ana @here #ops");
	});
});

describe("webhook receipts", () => {
	it("lets a failed event be sent again, and tells a retry it's still being handled", async () => {
		const key = `test:${uid()}`;
		await expect(
			once(
				key,
				async () => {
					throw new Error("down");
				},
				NOW,
			),
		).rejects.toThrow("down");
		const during = await once(
			key,
			async () => (await once(key, async () => "twice", NOW)).state,
			NOW,
		);
		expect(during).toEqual({ state: "ran", value: "busy" });
		expect(await once(key, async () => "twice", NOW + 3_600_000)).toEqual({ state: "done" });
		await purgeReceipts(NOW + 36 * 86_400_000);
		expect((await once(key, async () => 1, NOW)).state).toBe("ran");
	});

	it("takes an event over from a Worker that died", async () => {
		const key = `test:${uid()}`;
		await db.insert(schema.webhookReceipts).values({ key, claimed_at: iso(NOW) });
		expect((await once(key, async () => 1, NOW + 60_000)).state).toBe("busy");
		expect((await once(key, async () => 1, NOW + 121_000)).state).toBe("ran");
	});
});
