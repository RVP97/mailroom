import { and, asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DELIVERY_STALE_MS } from "@/server/chat-delivery";
import { getConversation, sendReply } from "@/server/conversations";
import { db, schema } from "@/server/db";
import type { InboxActor } from "@/server/inboxes";
import {
	handleTelegramWebhook,
	handleWhatsAppWebhook,
	retryDelivery,
	saveTelegramSettings,
	saveWhatsAppSettings,
} from "@/server/omnichannel";
import { iso } from "@/server/time";
import { hex, hmac } from "./billing-payloads";
import { seedOrg, uid } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
});

const NOW = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const PHONE = "16505551234";

async function setup() {
	const org = await seedOrg();
	const inboxId = `inb_${uid()}`;
	await db.insert(schema.inboxes).values({
		id: inboxId,
		organization_id: org.id,
		name: "Support",
		address: `support-${inboxId}@acme.com`,
		created_at: iso(NOW),
		updated_at: iso(NOW),
	} as typeof schema.inboxes.$inferInsert);
	const secret = `app_${uid()}`;
	await saveWhatsAppSettings(org.id, {
		phone_number_id: "106540352242922",
		verify_token: "verify-me",
		app_secret: secret,
		access_token: "EAAG_test_access_token",
	});
	const tgSecret = `tg_${uid()}`;
	await saveTelegramSettings(org.id, {
		bot_token: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
		secret_token: tgSecret,
	});
	const actor = {
		type: "person",
		id: "u1",
		name: "Ana Ruiz",
		organizationId: org.id,
		brands: [org.id],
		inboxIds: null,
		sendScope: "anyone",
		permissions: new Set(["read", "triage", "notes", "draft", "send"]),
		reader: "user:u1",
		masked: false,
	} as unknown as InboxActor;

	/** As Meta delivers it (developers.facebook.com/docs/whatsapp/cloud-api/webhooks). */
	const whatsapp = async (value: Record<string, unknown>, now = NOW) => {
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				{
					id: "102290129340398",
					changes: [
						{
							value: {
								messaging_product: "whatsapp",
								metadata: {
									display_phone_number: "15550783881",
									phone_number_id: "106540352242922",
								},
								...value,
							},
							field: "messages",
						},
					],
				},
			],
		});
		return handleWhatsAppWebhook(
			org.id,
			new Request(`https://mail.test/hooks/whatsapp/${org.id}`, {
				method: "POST",
				headers: { "x-hub-signature-256": `sha256=${hex(await hmac(secret, body))}` },
				body,
			}),
			now,
		);
	};
	const write = (text: string, o: { id?: string; now?: number } = {}) =>
		whatsapp(
			{
				contacts: [{ profile: { name: "Sheena Nelson" }, wa_id: PHONE }],
				messages: [
					{
						from: PHONE,
						id: o.id ?? `wamid.${uid()}`,
						timestamp: String(Math.floor((o.now ?? NOW) / 1000)),
						type: "text",
						text: { body: text },
					},
				],
			},
			o.now,
		);
	const telegram = (text: string, update_id: number, now = NOW) =>
		handleTelegramWebhook(
			org.id,
			new Request(`https://mail.test/hooks/telegram/${org.id}`, {
				method: "POST",
				headers: { "x-telegram-bot-api-secret-token": tgSecret },
				body: JSON.stringify({
					update_id,
					message: {
						message_id: 1365,
						from: { id: 987654, is_bot: false, first_name: "Diego" },
						chat: { id: 987654, first_name: "Diego", type: "private" },
						date: Math.floor(now / 1000),
						text,
					},
				}),
			}),
			now,
		);
	const conversation = async (channel = "whatsapp") => {
		const x = await db
			.select()
			.from(schema.conversations)
			.where(
				and(
					eq(schema.conversations.organization_id, org.id),
					eq(schema.conversations.channel, channel),
				),
			)
			.get();
		if (!x) throw new Error("no conversation");
		return x;
	};
	const lines = (id: string) =>
		db
			.select()
			.from(schema.chatMessages)
			.where(eq(schema.chatMessages.conversation_id, id))
			.orderBy(asc(schema.chatMessages.created_at));
	const reply = (id: string, body: Record<string, unknown>, now = NOW + MIN) =>
		sendReply(
			actor,
			id,
			body,
			{
				dashboard: true,
				send: async () => {
					throw new Error("not by email");
				},
			},
			{ now },
		) as Promise<{ id: string; delivery?: { state: string; error: string | null } | null }>;
	return { org, inboxId, actor, whatsapp, write, telegram, conversation, lines, reply };
}

const accepted = (id: string) => () =>
	Promise.resolve(
		Response.json({
			messaging_product: "whatsapp",
			contacts: [{ input: PHONE, wa_id: PHONE }],
			messages: [{ id }],
		}),
	);
const fetches = () => vi.spyOn(globalThis, "fetch");

describe("a message from WhatsApp or Telegram", () => {
	it("is taken once, however often the provider sends it", async () => {
		const t = await setup();
		await t.write("Hello", { id: "wamid.A" });
		const again = await t.write("Hello", { id: "wamid.A", now: NOW + MIN });
		expect(await again.json()).toEqual({ ok: true, ingested: 0 });
		await t.write("Are you there?", { id: "wamid.B", now: NOW + 2 * MIN });
		const x = await t.conversation();
		expect((await t.lines(x.id)).map((l) => l.text)).toEqual(["Hello", "Are you there?"]);
		expect(x.messages).toBe(2);

		await t.telegram("Hi", 10000);
		expect(await (await t.telegram("Hi", 10000)).json()).toMatchObject({ repeated: true });
		expect(await t.lines((await t.conversation("telegram")).id)).toHaveLength(1);
	});

	it("goes through the inbox's rules, SLA and alerts, and reopens a resolved conversation", async () => {
		const t = await setup();
		await db
			.update(schema.inboxes)
			.set({
				settings: { sla: { enabled: true } },
			})
			.where(eq(schema.inboxes.id, t.inboxId));
		await db.insert(schema.inboxRules).values({
			id: `rul_${uid()}`,
			organization_id: t.org.id,
			inbox_id: t.inboxId,
			name: "WhatsApp refunds",
			position: 1,
			enabled: true,
			match: "all",
			conditions: [
				{ field: "channel", op: "is", value: "whatsapp" },
				{ field: "text", op: "contains", value: "refund" },
			],
			actions: [{ type: "add_tag", value: "refund" }],
			created_at: iso(NOW),
			updated_at: iso(NOW),
		} as unknown as typeof schema.inboxRules.$inferInsert);
		const live = await import("@/server/inbox-live");
		const told = vi.spyOn(live, "notifyInboxChange");
		await t.write("I want a refund");
		const x = await t.conversation();
		expect(x.tags).toEqual(["refund"]);
		// The default for a normal priority: 8 hours.
		expect(x.sla_first_due_at).toBe(iso(NOW + 8 * HOUR));
		expect(told).toHaveBeenCalledWith(
			t.org.id,
			expect.objectContaining({ unread: true, conversation_id: x.id }),
		);

		await db
			.update(schema.conversations)
			.set({ status: "resolved", resolved_at: iso(NOW), snoozed_until: iso(NOW + HOUR) })
			.where(eq(schema.conversations.id, x.id));
		await t.write("Hello?", { now: NOW + 10 * MIN });
		expect(await t.conversation()).toMatchObject({
			status: "open",
			resolved_at: null,
			snoozed_until: null,
		});
	});
});

describe("a reply to WhatsApp or Telegram", () => {
	it("keeps that it was delivered, with the provider's id", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		fetches().mockImplementationOnce(accepted("wamid.OUT"));
		const sent = await t.reply(x.id, { text: "Hi Sheena" });
		expect(sent.delivery).toMatchObject({ state: "sent", error: null });
		expect((await t.lines(x.id)).at(-1)).toMatchObject({
			delivery: "sent",
			external_id: "wamid.OUT",
		});

		await t.telegram("Hi", 1);
		const tg = await t.conversation("telegram");
		fetches().mockResolvedValueOnce(
			Response.json({ ok: true, result: { message_id: 1366, text: "Hi" } }),
		);
		await t.reply(tg.id, { text: "Hi Diego" });
		expect((await t.lines(tg.id)).at(-1)).toMatchObject({
			delivery: "sent",
			external_id: "1366",
		});
	});

	it("that isn't delivered says so and why, and can be sent again once", async () => {
		const t = await setup();
		await t.telegram("Hi", 1);
		const x = await t.conversation("telegram");
		const reported = vi.spyOn(await import("@/server/sentry"), "reportError");
		const net = fetches().mockResolvedValueOnce(
			Response.json(
				{
					ok: false,
					error_code: 403,
					description: "Forbidden: bot was blocked by the user",
				},
				{ status: 403 },
			),
		);
		const failed = await t.reply(x.id, { text: "Hi Diego" });
		expect(reported).not.toHaveBeenCalled();
		const view = await getConversation(t.actor, x.id, { markRead: false });
		const line = view.timeline.find((l) => l.id === failed.id);
		expect(line).toMatchObject({
			delivery: {
				state: "failed",
				error: "Telegram refused it: Forbidden: bot was blocked by the user",
			},
		});

		net.mockImplementation(async () =>
			Response.json({ ok: true, result: { message_id: 1367 } }),
		);
		const tries = await Promise.allSettled([
			retryDelivery(t.actor, x.id, failed.id, NOW + 2 * MIN),
			retryDelivery(t.actor, x.id, failed.id, NOW + 2 * MIN),
		]);
		expect(tries.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(net).toHaveBeenCalledTimes(2);
		// The same line, not a second one.
		const lines = await t.lines(x.id);
		expect(lines).toHaveLength(2);
		expect(lines.at(-1)).toMatchObject({ delivery: "sent", delivery_error: null });
		await expect(retryDelivery(t.actor, x.id, failed.id, NOW + 3 * MIN)).rejects.toThrow(
			"already delivered",
		);
	});

	it("sent twice at the same moment goes out once", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		const net = fetches().mockImplementation(accepted("wamid.OUT"));
		const { teamSays } = await import("@/server/chat");
		const say = () =>
			teamSays(t.actor, x, { text: "Hi", via: "dashboard", client_id: "same" }, NOW + MIN);
		const [a, b] = await Promise.all([say(), say()]);
		expect(a.id).toBe(b.id);
		expect(net).toHaveBeenCalledOnce();
		expect(await t.lines(x.id)).toHaveLength(2);
	});

	it("with no answer from the provider may have arrived, and its token isn't shown", async () => {
		const t = await setup();
		await t.telegram("Hi", 1);
		const x = await t.conversation("telegram");
		const reported = vi.spyOn(await import("@/server/sentry"), "reportError");
		fetches().mockRejectedValueOnce(new Error("https://api.telegram.org/bot123456:ABC failed"));
		const out = await t.reply(x.id, { text: "Hi" });
		expect(out.delivery?.state).toBe("failed");
		expect(out.delivery?.error).toContain("may have arrived");
		expect(out.delivery?.error).not.toContain("123456");
		// The provider failing is worth an alert; a customer who blocked the bot isn't.
		expect(reported).toHaveBeenCalledOnce();
	});

	it("left behind while sending shows as not delivered after a while", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		fetches().mockImplementationOnce(accepted("wamid.OUT"));
		const sent = await t.reply(x.id, { text: "Hi" });
		await db
			.update(schema.chatMessages)
			.set({ delivery: "sending", delivery_at: iso(NOW) })
			.where(eq(schema.chatMessages.id, sent.id));
		const state = async (now: number) => {
			const view = await getConversation(t.actor, x.id, { markRead: false, now });
			const line = view.timeline.find((l) => l.id === sent.id);
			return line?.type === "chat" ? line.delivery?.state : null;
		};
		expect(await state(NOW + DELIVERY_STALE_MS)).toBe("sending");
		expect(await state(NOW + DELIVERY_STALE_MS + 1)).toBe("failed");
	});

	it("refuses files and long texts before anything is saved or sent", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		const net = fetches();
		const file = { filename: "a.txt", content: btoa("hello") };
		await expect(t.reply(x.id, { attachments: [file] })).rejects.toThrow(
			"Mailroom can't send files to WhatsApp yet",
		);
		await expect(t.reply(x.id, { text: "See this", attachments: [file] })).rejects.toThrow(
			"can't send files",
		);
		await expect(t.reply(x.id, { text: "a".repeat(4097) })).rejects.toThrow(
			"takes up to 4,096 characters",
		);
		expect(net).not.toHaveBeenCalled();
		expect(await t.lines(x.id)).toHaveLength(1);
	});

	it("explains WhatsApp's 24 hours, and is allowed again once the customer writes", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		const net = fetches().mockImplementation(accepted("wamid.OUT"));
		const late = NOW + 24 * HOUR + 1;
		await expect(t.reply(x.id, { text: "Hi" }, late)).rejects.toMatchObject({
			code: "whatsapp_window_closed",
			message: expect.stringContaining("within 24 hours of the customer's last message"),
		});
		expect(net).not.toHaveBeenCalled();
		await t.write("Still there?", { now: late });
		expect((await t.reply(x.id, { text: "Hi" }, late + MIN)).delivery?.state).toBe("sent");
	});

	it("that WhatsApp takes and then can't deliver turns to not delivered", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		fetches()
			.mockImplementationOnce(accepted("wamid.ONE"))
			.mockImplementationOnce(accepted("wamid.TWO"));
		const failed = (id: string) =>
			t.whatsapp({
				statuses: [
					{
						id,
						status: "failed",
						timestamp: "1765368000",
						recipient_id: PHONE,
						errors: [
							{
								code: 131047,
								title: "Re-engagement message",
								message: "Re-engagement message",
								error_data: {
									details:
										"Message failed to send because more than 24 hours have passed since the customer last replied to this number.",
								},
							},
						],
					},
				],
			});
		const one = await t.reply(x.id, { text: "One" });
		expect(one.delivery?.state).toBe("sent");
		expect((await failed("wamid.ONE")).status).toBe(200);
		const lineOf = async (id: string) => (await t.lines(x.id)).find((l) => l.id === id);
		expect(await lineOf(one.id)).toMatchObject({
			delivery: "failed",
			delivery_error: expect.stringContaining("within 24 hours"),
		});

		// The news can beat the reply's own id into the database.
		await failed("wamid.TWO");
		const two = await t.reply(x.id, { text: "Two" }, NOW + 2 * MIN);
		expect(two.delivery).toMatchObject({
			state: "failed",
			error: expect.stringContaining("within 24 hours"),
		});
		expect((await lineOf(two.id))?.delivery).toBe("failed");
	});

	it("on a channel that was turned off is refused", async () => {
		const t = await setup();
		await t.write("Hello");
		const x = await t.conversation();
		await db
			.update(schema.orgWebhookIntegrations)
			.set({ enabled: false })
			.where(eq(schema.orgWebhookIntegrations.organization_id, t.org.id));
		await expect(t.reply(x.id, { text: "Hi" })).rejects.toThrow("WhatsApp isn't connected");
	});
});
