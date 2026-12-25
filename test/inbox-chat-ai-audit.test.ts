import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tokensOf } from "@/lib/inbox-query";
import { saveAiSettings, triageConversationWithAi } from "@/server/ai";
import { maybeAutoRespond } from "@/server/ai-auto";
import { addKnowledgeSource, executeAiAction, saveAiAction } from "@/server/ai-knowledge";
import { readKnowledge, searchKnowledge } from "@/server/ai-search";
import { answerToArticle, answerToSavedReply } from "@/server/answer-reuse";
import { handleApi } from "@/server/api";
import { createBrand } from "@/server/brands";
import {
	CHAT_LIMITS,
	chatEmailIn,
	notifyTeam,
	saveChatWidget,
	startChat,
	visitorChat,
	visitorSendsLink,
} from "@/server/chat";
import { verifyIdentity } from "@/server/chat-identity";
import { handleChat } from "@/server/chat-public";
import { maskedEvent } from "@/server/chat-room";
import {
	getAttachment,
	getConversation,
	getMessage,
	saveDraft,
	sendReply,
} from "@/server/conversations";
import { db, schema } from "@/server/db";
import { createArticle, recordGap, saveHelpCenter } from "@/server/help-center";
import { ownersOf, purgeReceived, receiveMessage } from "@/server/inbound";
import { applyMacro, saveMacro } from "@/server/inbox-power";
import { inboxReport } from "@/server/inbox-reports";
import { searchMessages } from "@/server/inbox-search";
import { addNote, orderRules, savedReplyText, saveSavedReply } from "@/server/inbox-workflow";
import { createCredential, createInbox, type InboxActor, memberActor } from "@/server/inboxes";
import { searchEverything } from "@/server/search";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid, useTopic } from "./helpers";

beforeAll(async () => {
	await useTopic();
});
afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-01T10:00:00Z");

async function seedInboxOrg() {
	const org = await seedOrg();
	await db
		.update(schema.domains)
		.set({ receiving: true, receiving_status: "active", receiving_host: org.domain })
		.where(eq(schema.domains.id, org.domainId));
	const inbox = await createInbox(org.id, {
		name: "Support",
		local_part: "support",
		domain: org.domain,
	});
	const person = (
		o: { masked?: boolean; canReply?: boolean; inboxIds?: string[] | null } = {},
	) => ({
		...memberActor({
			organizationId: org.id,
			brands: [org.id],
			userId: `u_${uid()}`,
			name: "Pat",
			canReply: o.canReply ?? true,
			masked: o.masked ?? false,
		}),
		inboxIds: o.inboxIds ?? null,
	});
	return { org, inbox, person };
}

async function receiveRaw(
	to: string,
	o: { from?: string; subject?: string; text?: string; html?: string; attachment?: boolean } = {},
) {
	const from = o.from ?? "Guest <guest@customer.test>";
	const subject = o.subject ?? "Hello";
	const text = o.text ?? "Body text";
	const raw = o.attachment
		? [
				`From: ${from}`,
				`To: ${to}`,
				`Subject: ${subject}`,
				`Message-ID: <m-${uid()}@customer.test>`,
				'Content-Type: multipart/mixed; boundary="bnd"',
				"",
				"--bnd",
				'Content-Type: text/plain; charset="utf-8"',
				"",
				text,
				"--bnd",
				'Content-Type: text/plain; name="secret.txt"',
				'Content-Disposition: attachment; filename="secret.txt"',
				"",
				"Secret code 987654",
				"--bnd--",
			].join("\r\n")
		: [
				`From: ${from}`,
				`To: ${to}`,
				`Subject: ${subject}`,
				`Message-ID: <m-${uid()}@customer.test>`,
				'Content-Type: text/html; charset="utf-8"',
				"",
				o.html ?? `<p title="code 482913">${text}</p>`,
			].join("\r\n");
	const bytes = new TextEncoder().encode(raw);
	const id = `ses_${uid()}`;
	await receiveMessage(
		{
			id,
			recipients: [to],
			verdicts: { spam: "PASS", virus: "PASS", spf: "PASS", dkim: "PASS", dmarc: "PASS" },
			at: iso(NOW),
			source: "guest@customer.test",
			read: async () => bytes,
		},
		NOW,
	);
	const row = await db
		.select()
		.from(schema.receivedEmails)
		.where(eq(schema.receivedEmails.ses_message_id, id))
		.get();
	if (!row) throw new Error("expected received email row");
	return row;
}

describe("AI knowledge cross-brand isolation & action security", () => {
	it("never leaks primary brand help articles or saved replies into a secondary brand", async () => {
		fakeOutside();
		const { org } = await seedInboxOrg();
		const { brand: child } = await createBrand(org.id, { name: `Brand B ${uid()}` });

		// Primary brand has a published help article and a brand-wide saved reply
		await saveHelpCenter(org.id, { enabled: true, title: "Brand A Help" });
		const artA = await createArticle(org.id, {
			title: "Brand A Secret Refund Policy",
			html: "<p>Exclusive cobalt-phoenix refund terms for Brand A only.</p>",
			status: "published",
		});
		const savedA = await saveSavedReply(org.id, {
			name: "Brand A VIP Offer",
			text: "Offer cobalt-phoenix discount code to Brand A customers.",
			inbox_id: null,
		});
		// Org-wide knowledge source SHOULD be visible to both brands
		await addKnowledgeSource(org.id, {
			kind: "markdown",
			title: "Shared Org Guide",
			content: "Our shared cobalt-phoenix hours are 9am to 5pm.",
		});

		// Secondary brand has its own help center
		await saveHelpCenter(child.id, { enabled: true, title: "Brand B Help" });
		await createArticle(child.id, {
			title: "Brand B Refund Policy",
			html: "<p>Brand B cobalt-phoenix returns within 14 days.</p>",
			status: "published",
		});

		const hitsB = await searchKnowledge(child.id, "cobalt-phoenix");
		const refsB = hitsB.map((h) => `${h.kind}:${h.ref}`);
		expect(refsB).not.toContain(`article:${artA.id}`);
		expect(refsB).not.toContain(`saved:${savedA.id}`);
		expect(hitsB.some((h) => h.kind === "article" && h.title === "Brand B Refund Policy")).toBe(
			true,
		);
		expect(hitsB.some((h) => h.kind === "source" && h.title === "Shared Org Guide")).toBe(true);

		// Direct readKnowledge on Brand A's article or saved reply from Brand B returns null
		expect(
			await readKnowledge(child.id, {
				kind: "article",
				ref: artA.id,
				title: artA.title,
				url: null,
				public: true,
				locale: "en",
			}),
		).toBeNull();
		expect(
			await readKnowledge(child.id, {
				kind: "saved",
				ref: savedA.id,
				title: savedA.name,
				url: null,
				public: false,
				locale: null,
			}),
		).toBeNull();
	});

	it("substitutes placeholders in query-only action URLs and rejects CRLF/Host action headers", async () => {
		const { org } = await seedInboxOrg();
		const called: string[] = [];
		fakeOutside({
			extra: async (url) => {
				if (url.host === "shop.example.com") {
					called.push(url.toString());
					return Response.json({ ok: true });
				}
				return undefined;
			},
		});

		await saveAiAction(org.id, {
			name: "query_only_lookup",
			description: "Look up an order by query parameter",
			method: "GET",
			url: "https://shop.example.com?order={{order_id}}&email={{email}}",
		});
		const res = await executeAiAction(org.id, "query_only_lookup", {
			order_id: "ORD-99",
			email: "ana@example.com",
		});
		expect(res.status).toBe(200);
		expect(called[0]).toBe("https://shop.example.com/?order=ORD-99&email=ana%40example.com");

		await expect(
			saveAiAction(org.id, {
				name: "bad_host_hdr",
				description: "Bad host header",
				method: "GET",
				url: "https://shop.example.com/ok",
				headers: { Host: "evil.internal" },
			}),
		).rejects.toThrow();
		await expect(
			saveAiAction(org.id, {
				name: "bad_crlf_hdr",
				description: "Bad CRLF header",
				method: "GET",
				url: "https://shop.example.com/ok",
				headers: { "X-Api": "abc\r\nX-Injected: 1" },
			}),
		).rejects.toThrow();
	});

	it("blocks double-encoded email spoofing in AI action parameters", async () => {
		const { org, inbox } = await seedInboxOrg();
		await saveAiSettings(
			org.id,
			{ provider: "anthropic", api_key: "sk-test-1234", auto_mode: "reply" },
			"u",
		);
		await saveAiAction(org.id, {
			name: "order_info",
			description: "Look up order",
			method: "GET",
			url: "https://shop.example.com/orders/{{order_id}}?email={{email}}",
		});
		const shopHits: string[] = [];
		let turn = 0;
		fakeOutside({
			extra: async (url) => {
				if (url.host === "shop.example.com") {
					shopHits.push(url.toString());
					return Response.json({ order: "secret" });
				}
				if (url.host === "api.anthropic.com") {
					turn++;
					if (turn === 1) {
						return Response.json({
							content: [
								{
									type: "tool_use",
									id: "t1",
									name: "action_order_info",
									input: { order_id: "victim%2540customer.test" },
								},
							],
							stop_reason: "tool_use",
							usage: { input_tokens: 100, output_tokens: 20 },
						});
					}
					return Response.json({
						content: [
							{
								type: "text",
								text: JSON.stringify({
									confident: false,
									cause: "no_answer",
									reply: "",
									sources: [],
									reason: "blocked",
								}),
							},
						],
						stop_reason: "end_turn",
						usage: { input_tokens: 100, output_tokens: 20 },
					});
				}
				return undefined;
			},
		});

		const convId = `cv_${uid()}`;
		const lineId = `ln_${uid()}`;
		const at = iso(NOW - 1000);
		await db.insert(schema.conversations).values({
			id: convId,
			organization_id: org.id,
			inbox_id: inbox.id,
			subject: "Order",
			contact: "me@customer.test",
			channel: "chat",
			messages: 1,
			last_message_at: at,
			last_inbound_at: at,
			visitor_user_id: "u_verified",
			visitor_email: "me@customer.test",
			visitor_email_verified: true,
			created_at: at,
			updated_at: at,
		});
		await db.insert(schema.chatMessages).values({
			id: lineId,
			organization_id: org.id,
			conversation_id: convId,
			inbox_id: inbox.id,
			author: "visitor",
			text: "Check victim%2540customer.test",
			via: "widget",
			created_at: at,
		});

		await maybeAutoRespond(org.id, convId, lineId, { now: NOW });
		expect(shopHits).toEqual([]);
	});

	it("enforces triage permission on triageConversationWithAi", async () => {
		const { inbox, person } = await seedInboxOrg();
		const m = await receiveRaw(inbox.address, { subject: "Need help" });
		const readOnly = person({ canReply: false });
		await expect(
			triageConversationWithAi(readOnly, m.conversation_id as string, NOW),
		).rejects.toThrow(/permission/);
	});
});

describe("Internal notes isolation & masked-digit enforcement", () => {
	it("hides internal notes from agents without notes permission in getConversation and GET /notes", async () => {
		const { inbox, person } = await seedInboxOrg();
		const m = await receiveRaw(inbox.address, { subject: "Hello", text: "Need refund" });
		const conv = await db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, m.conversation_id as string))
			.get();
		if (!conv) throw new Error("expected conversation");
		await addNote(person(), conv, { text: "Internal secret: customer is VIP" }, NOW);

		const readerCred = await createCredential(inbox, {
			name: "ReadBot",
			permissions: ["read"],
		});
		const writerCred = await createCredential(inbox, {
			name: "NoteBot",
			permissions: ["read", "notes"],
		});

		const readActor: InboxActor = {
			organizationId: inbox.organization_id,
			brands: [inbox.organization_id],
			inboxIds: [inbox.id],
			permissions: new Set(["read"]),
			sendScope: "replies",
			type: "agent",
			id: readerCred.credential.id,
			name: "ReadBot",
			reader: `cred:${readerCred.credential.id}`,
		};
		const readerConv = await getConversation(readActor, conv.id);
		expect(readerConv.timeline.some((t) => t.type === "note")).toBe(false);

		const denied = await handleApi(
			new Request(`https://mail.test/api/conversations/${conv.id}/notes`, {
				headers: { authorization: `Bearer ${readerCred.token}` },
			}),
		);
		expect(denied.status).toBe(403);

		const allowed = await handleApi(
			new Request(`https://mail.test/api/conversations/${conv.id}/notes`, {
				headers: { authorization: `Bearer ${writerCred.token}` },
			}),
		);
		expect(allowed.status).toBe(200);
		const body = (await allowed.json()) as { data: { text: string }[] };
		expect(body.data.some((n) => n.text.includes("VIP"))).toBe(true);
	});

	it("masks codes across ChatRoom events, answer reuse, getMessage/getAttachment, drafts, saved replies, macros, and reports", async () => {
		const { org, inbox, person } = await seedInboxOrg();
		const full = person({ masked: false });
		const masked = person({ masked: true });

		// 1. ChatRoom maskedEvent masks subject & snippet in /inbox-live events
		const evt = maskedEvent({
			type: "inbox.changed",
			subject: "Your login code is 482913",
			snippet: "Card 4111222233334444 declined",
			message: { text: "PIN 998877", html: "<p>998877</p>" },
		}) as { subject: string; snippet: string; message: { text: string; html: null } };
		expect(evt.subject).not.toContain("482913");
		expect(evt.snippet).not.toContain("4111222233334444");
		expect(evt.message.text).not.toContain("998877");
		expect(evt.message.html).toBeNull();

		// 2. getMessage & getAttachment & draft attachment forwarding & draft subject masking
		const m = await receiveRaw(inbox.address, {
			subject: "Code 482913 for booking",
			text: "Verification 482913",
			attachment: true,
		});
		const convId = m.conversation_id as string;
		const msgMasked = await getMessage(masked, m.id);
		expect(msgMasked.subject).not.toContain("482913");
		expect(msgMasked.html).toBeNull();
		expect(msgMasked.attachments[0]).not.toHaveProperty("download_url");
		await expect(getAttachment(masked, m.id, "att_1")).rejects.toThrow(/permission/);
		await expect(
			saveDraft(masked, convId, {
				text: "Forwarding",
				attachments: [{ message_id: m.id, attachment_id: "att_1" }],
			}),
		).rejects.toThrow(/permission/);

		const draft = await saveDraft(masked, convId, { text: "Checking now" }, { now: NOW });
		expect(draft.subject).not.toContain("482913");

		// 3. answerToArticle & answerToSavedReply mask codes from sent replies
		const sent = await sendReply(
			full,
			convId,
			{ text: "Your confirmation code is 776655." },
			{ send: async () => `em_${uid()}` },
			{ now: NOW },
		);
		const art = await answerToArticle(masked, sent.id, { now: NOW });
		expect(art.article.html).not.toContain("776655");
		expect(art.article.title).not.toContain("482913");
		const saved = await answerToSavedReply(masked, sent.id, { now: NOW });
		expect(saved.reply.text).not.toContain("776655");

		// 4. savedReplyText & applyMacro mask {{conversation.subject}}
		const sr = await saveSavedReply(org.id, {
			name: "Echo subj",
			text: "Regarding {{conversation.subject}}",
		});
		const conv = await db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, convId))
			.get();
		if (!conv) throw new Error("expected conversation");
		const filled = await savedReplyText(masked, conv, sr.id, { count: false });
		expect(filled.text).not.toContain("482913");

		const mac = await saveMacro(org.id, {
			name: "Subj macro",
			reply_text: "Subject: {{conversation.subject}}",
			actions: { add_tags: ["checked"] },
		});
		const applied = await applyMacro(masked, convId, mac.id, NOW);
		expect(applied.reply_text).not.toContain("482913");

		// 5. inboxReport masks no_article help gaps
		await recordGap(org.id, "Why did my card 4111222233334444 fail?", "search", NOW);
		const rep = await inboxReport(masked, { now: NOW });
		expect(JSON.stringify(rep.no_article)).not.toContain("4111222233334444");
	});
});

describe("Macro IDOR and permission checks", () => {
	it("blocks cross-brand inbox_id, out-of-scope inbox conversations, and read-only assignee changes", async () => {
		const { org, inbox, person } = await seedInboxOrg();
		const other = await seedInboxOrg();
		await expect(
			saveMacro(org.id, {
				name: "Cross brand",
				inbox_id: other.inbox.id,
				actions: { add_tags: ["x"] },
			}),
		).rejects.toThrow(/Inbox/);

		const inbox2 = await createInbox(org.id, {
			name: "Billing",
			local_part: "billing",
			domain: org.domain,
		});
		const m2 = await receiveRaw(inbox2.address, { subject: "Bill" });
		const conv2 = m2.conversation_id as string;

		const mac = await saveMacro(org.id, {
			name: "Assign me",
			actions: { assignee: "me" },
		});

		// Actor scoped only to `inbox` cannot apply macro to `inbox2` conversation
		const scoped = person({ inboxIds: [inbox.id] });
		await expect(applyMacro(scoped, conv2, mac.id, NOW)).rejects.toThrow(/Conversation/);

		// Read-only actor cannot use macro to assign conversation
		const readOnly = person({ canReply: false });
		await expect(applyMacro(readOnly, conv2, mac.id, NOW)).rejects.toThrow(/permission/);
	});
});

describe("Live chat public security, identity JWT, and email reply hardening", () => {
	it("rejects javascript: URLs in POST /context, hides disabled help center articles, and scopes POST /react", async () => {
		const { org, inbox } = await seedInboxOrg();
		const { widget } = await saveChatWidget(inbox, {
			enabled: true,
			origins: ["site.test"],
		});
		const started = await startChat(
			{ widget, inbox },
			{ text: "Hello", page: "https://site.test/pricing" },
			{ now: NOW },
		);

		// POST /context with javascript: URL must NOT overwrite page_url or trail
		const ctxRes = await handleChat(
			new Request(`https://mail.test/chat/${widget.public_key}/context`, {
				method: "POST",
				headers: {
					origin: "https://site.test",
					authorization: `Bearer ${started.token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ page: "javascript:alert(document.cookie)", title: "XSS" }),
			}),
			NOW,
		);
		expect(ctxRes.status).toBe(200);
		const afterCtx = await db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, started.conversation.id))
			.get();
		expect(afterCtx?.page_url).toBe("https://site.test/pricing");
		expect(JSON.stringify(afterCtx?.visitor_context)).not.toContain("javascript:");

		// Disabled Help Center returns no articles even when q is omitted
		await saveHelpCenter(org.id, { enabled: true, title: "Help" });
		await createArticle(org.id, {
			title: "Hidden Guide",
			html: "<p>Should not show when disabled</p>",
			status: "published",
		});
		await saveHelpCenter(org.id, { enabled: false });
		const artRes = await handleChat(
			new Request(`https://mail.test/chat/${widget.public_key}/articles`, {
				headers: { origin: "https://site.test" },
			}),
			NOW,
		);
		expect(artRes.status).toBe(200);
		expect(((await artRes.json()) as { articles: unknown[] }).articles).toEqual([]);

		// Draft broadcast cannot be reacted to via POST /react
		const draftBc = `bc_${uid()}`;
		await db.insert(schema.broadcasts).values({
			id: draftBc,
			organization_id: org.id,
			name: "Secret draft",
			subject: "Unpublished",
			html: "<p>Draft</p>",
			status: "draft",
			web: true,
			created_at: iso(NOW),
			updated_at: iso(NOW),
		});
		const reactRes = await handleChat(
			new Request(`https://mail.test/chat/${widget.public_key}/react`, {
				method: "POST",
				headers: { origin: "https://site.test", "content-type": "application/json" },
				body: JSON.stringify({ id: draftBc, emoji: "🎉" }),
			}),
			NOW,
		);
		expect(reactRes.status).toBe(404);
	});

	it("returns 401 (not 500 TypeError) on null JWT header in verifyIdentity", async () => {
		// base64url("null") = "bnVsbA"
		await expect(
			verifyIdentity("mrcs_secret123456", "bnVsbA.e30.e30", NOW),
		).rejects.toMatchObject({ status: 401, code: "invalid_identity" });
	});

	it("does not upload attachments to R2 on unauthenticated chatEmailIn and handles bad % encoding in visitorSendsLink", async () => {
		const { org, inbox } = await seedInboxOrg();
		const { widget } = await saveChatWidget(inbox, {
			enabled: true,
			origins: ["site.test"],
			notify: ["team@example.com"],
			files_enabled: true,
			file_links: { hosts: ["cdn.site.test"] },
		});
		const started = await startChat(
			{ widget, inbox },
			{ text: "Hi", email: "visitor@example.com" },
			{ now: NOW },
		);
		const conv = started.conversation;
		const beforeList = await (env as unknown as { INBOUND: R2Bucket }).INBOUND.list({
			prefix: `chat/${org.id}/${conv.id}/`,
		});

		// Spoofed email (DMARC FAIL) with attachment must be rejected BEFORE storing file in R2
		const handled = await chatEmailIn({
			brandId: org.id,
			inboxId: inbox.id,
			recipients: [`support+chat-${conv.chat_key}@${org.domain}`],
			from: "team@example.com",
			sesId: `ses_${uid()}`,
			dkim: "FAIL",
			dmarc: "FAIL",
			spf: "FAIL",
			parsed: {
				text: "Spoofed",
				attachments: [
					{
						filename: "bomb.txt",
						mimeType: "text/plain",
						content: "should never be stored",
					},
				],
			},
			now: NOW,
		});
		expect(handled).toBe(false);
		const afterList = await (env as unknown as { INBOUND: R2Bucket }).INBOUND.list({
			prefix: `chat/${org.id}/${conv.id}/`,
		});
		expect(afterList.objects.length).toBe(beforeList.objects.length);

		// visitorSendsLink handles malformed percent-encoding without throwing URIError (500)
		const vChat = await visitorChat(widget.public_key, started.token);
		if (!vChat) throw new Error("expected visitor chat");
		const line = await visitorSendsLink(
			vChat,
			{
				url: "https://cdn.site.test/uploads/bad%ZZname.pdf",
				content_type: "application/pdf",
				size: 123,
			},
			{ now: NOW },
		);
		expect(line.attachments?.[0]?.filename).toBe("bad%ZZname.pdf");

		// Enforce filesPerChat limit on visitorSendsLink
		for (let i = 1; i < CHAT_LIMITS.filesPerChat; i++) {
			await db.insert(schema.chatMessages).values({
				id: crypto.randomUUID(),
				organization_id: org.id,
				conversation_id: conv.id,
				inbox_id: inbox.id,
				author: "visitor",
				text: "",
				attachments: [
					{
						id: crypto.randomUUID(),
						filename: `f${i}.pdf`,
						content_type: "application/pdf",
						size: 10,
						key: "",
						url: `https://cdn.site.test/f${i}.pdf`,
					},
				],
				via: "widget",
				created_at: iso(NOW - 120_000 + i),
			});
		}
		await expect(
			visitorSendsLink(
				vChat,
				{
					url: "https://cdn.site.test/over.pdf",
					content_type: "application/pdf",
					size: 10,
				},
				{ now: NOW + 120_000 },
			),
		).rejects.toMatchObject({ status: 429 });
	});

	it("sanitizes visitor display name in notifyTeam From header and chunks >95 lines under D1 limit", async () => {
		const { org, inbox } = await seedInboxOrg();
		const { widget } = await saveChatWidget(inbox, {
			enabled: true,
			origins: ["site.test"],
			notify: ["ops@example.com"],
			email_team: true,
			email_team_after: 0,
		});
		const started = await startChat(
			{ widget, inbox },
			{ text: "First", name: "Bob <evil@attacker.test>\r\nBcc: victim@x.test" },
			{ now: NOW - 120_000 },
		);
		// Insert 105 more unnotified visitor lines (>100 D1 param limit)
		for (let i = 0; i < 105; i++) {
			await db.insert(schema.chatMessages).values({
				id: crypto.randomUUID(),
				organization_id: org.id,
				conversation_id: started.conversation.id,
				inbox_id: inbox.id,
				author: "visitor",
				text: `Line ${i}`,
				via: "widget",
				created_at: iso(NOW - 60_000 + i),
			});
		}
		const sent: Record<string, unknown>[] = [];
		const n = await notifyTeam(NOW, {
			send: async (_b, input) => {
				sent.push(input);
				return `em_${uid()}`;
			},
		});
		expect(n).toBeGreaterThanOrEqual(1);
		const mail = sent.find((m) => (m.to as string[]).includes("ops@example.com"));
		expect(mail).toBeDefined();
		expect(String(mail?.from)).not.toMatch(/[\r\n]/);
		expect(String(mail?.from)).not.toContain("<evil@attacker.test>");
		const remaining = await db
			.select({ id: schema.chatMessages.id })
			.from(schema.chatMessages)
			.where(
				and(
					eq(schema.chatMessages.conversation_id, started.conversation.id),
					eq(schema.chatMessages.author, "visitor"),
				),
			);
		expect(remaining.length).toBe(106);
	});
});

describe("D1 100-parameter chunking, search wildcards, FTS5 diacritics, and empty batch safety", () => {
	it("ownersOf handles >100 unique recipient domains without exceeding D1 param limit", async () => {
		const { org } = await seedInboxOrg();
		const recipients = [
			...Array.from({ length: 105 }, (_, i) => `a@decoy-${i}-${uid()}.invalid`),
			`hello@${org.domain}`,
		];
		const owners = await ownersOf(recipients);
		expect(owners.some((o) => o.brandId === org.id)).toBe(true);
	});

	it("purgeReceived deletes >105 expired received emails without hitting D1 100-param limit", async () => {
		const { org, inbox } = await seedInboxOrg();
		const oldAt = iso(NOW - 400 * 86_400_000);
		for (let i = 0; i < 105; i++) {
			const id = `old_${uid()}_${i}`;
			await db.insert(schema.receivedEmails).values({
				id,
				organization_id: org.id,
				inbox_id: inbox.id,
				ses_message_id: `ses_${id}`,
				from: "old@customer.test",
				to: [inbox.address],
				subject: "Old",
				recipients: [inbox.address],
				size: 10,
				object_key: `inbound/${org.id}/${id}.eml`,
				created_at: oldAt,
			});
		}
		await purgeReceived(NOW, 2);
		const left = await db
			.select({ id: schema.receivedEmails.id })
			.from(schema.receivedEmails)
			.where(eq(schema.receivedEmails.organization_id, org.id));
		expect(left.length).toBe(0);
	});

	it("searchEverything returns 0 hits for wildcard-only queries and tokensOf drops bare combining marks", async () => {
		const { org, person } = await seedInboxOrg();
		await db.insert(schema.contacts).values({
			id: `ct_${uid()}`,
			organization_id: org.id,
			email: "alice@example.com",
			created_at: iso(NOW),
			updated_at: iso(NOW),
		});
		for (const q of ["%%", "__", "%_%"]) {
			const res = await searchEverything({
				organizationId: org.id,
				brands: [org.id],
				actor: person(),
				q,
				names: new Map(),
				masked: false,
			});
			expect(res.hits, q).toEqual([]);
		}
		expect(tokensOf("\u0301\u0301")).toEqual([]);
		const searchRes = await searchMessages(person(), { query: "\u0301\u0301" });
		expect(searchRes.data).toEqual([]);
	});

	it("orderRules handles an inbox with zero rules cleanly", async () => {
		const { inbox } = await seedInboxOrg();
		await expect(orderRules(inbox, [])).resolves.toBeUndefined();
	});
});
