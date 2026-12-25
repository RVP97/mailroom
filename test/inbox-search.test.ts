import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asc, eq, type SQL } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseQuery } from "@/lib/inbox-query";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { deleteConversationNow, saveChatWidget, startChat, widgetByKey } from "@/server/chat";
import {
	bulkUpdateConversations,
	chatFrom,
	listConversations,
	listMessages,
	mergeConversations,
	saveDraft,
	sendReply,
	unsendReply,
} from "@/server/conversations";
import { db, raw, schema } from "@/server/db";
import { purgeReceived, receiveMessage } from "@/server/inbound";
import { sender } from "@/server/inbox-api";
import { docsQuery, matchExpression, searchMessages } from "@/server/inbox-search";
import { addNote, deleteNote } from "@/server/inbox-workflow";
import {
	authenticateInbox,
	createCredential,
	createInbox,
	deleteInbox,
	type Inbox,
	type InboxActor,
	memberActor,
} from "@/server/inboxes";
import { buildAgentServer } from "@/server/mcp/server";
import { indexProgress, indexTurn, sweepIndex } from "@/server/message-index";
import { searchEverything } from "@/server/search";
import { setSetting } from "@/server/settings";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));
beforeEach(() => {
	fakeOutside();
});

let clock = Date.parse("2026-11-04T10:00:00Z");

/** Everything in a result but its generated ids, whose random digits can spell a code. */
const withoutIds = (value: unknown) =>
	JSON.stringify(value)
		.replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, "<id>")
		.replace(/\borg_[0-9a-z]+/g, "<org>");

async function setUp(domain?: string) {
	const org = await seedOrg({ domain });
	await db
		.update(schema.domains)
		.set({ receiving: true, receiving_status: "active", receiving_host: org.domain })
		.where(eq(schema.domains.id, org.domainId));
	await db
		.insert(schema.user)
		.values({ id: `user-${org.id}`, name: "Rosa Díaz", email: `rosa@${org.domain}` });
	await db.insert(schema.member).values({
		id: `mem-${org.id}`,
		organizationId: org.id,
		userId: `user-${org.id}`,
		role: "member",
		createdAt: new Date(clock),
	});
	const inbox = (local: string, name: string) =>
		createInbox(org.id, { name, local_part: local, domain: org.domain });
	return {
		org,
		support: await inbox("support", "Support"),
		invoices: await inbox("invoices", "Invoices"),
	};
}
type Setup = Awaited<ReturnType<typeof setUp>>;

const PASS = { spam: "PASS", virus: "PASS", spf: "PASS", dkim: "PASS", dmarc: "PASS" };

/** A received email: its id and its conversation's. */
async function arrive(
	to: Inbox,
	o: {
		text?: string;
		html?: string;
		subject?: string;
		from?: string;
		answers?: string;
		file?: boolean;
		at?: string;
	},
) {
	const id = `${uid()}@guest.test`;
	clock += 60_000;
	const head = [
		`From: ${o.from ?? "Ana Pérez <ana@guest.test>"}`,
		`To: ${to.address}`,
		`Subject: ${o.subject ?? "Hello"}`,
		`Message-ID: <${id}>`,
		...(o.answers ? [`In-Reply-To: <${o.answers}>`] : []),
		"MIME-Version: 1.0",
	];
	const body = `Content-Type: ${o.html ? "text/html" : "text/plain"}; charset=utf-8\r\n\r\n${o.html ?? o.text ?? ""}`;
	const eml = o.file
		? [
				...head,
				'Content-Type: multipart/mixed; boundary="b"',
				"",
				"--b",
				body,
				"--b",
				'Content-Type: application/pdf; name="bill.pdf"',
				'Content-Disposition: attachment; filename="bill.pdf"',
				"",
				"file",
				"--b--",
				"",
			].join("\r\n")
		: [...head, body, ""].join("\r\n");
	const r = await receiveMessage(
		{
			id: `ses-${uid()}`,
			recipients: [to.address],
			verdicts: PASS,
			at: o.at ?? iso(clock),
			read: async () => new TextEncoder().encode(eml),
		},
		clock,
	);
	expect(r).toBe("applied");
	const row = await db
		.select()
		.from(schema.receivedEmails)
		.where(eq(schema.receivedEmails.message_id, `<${id}>`))
		.get();
	return { id: row?.id ?? "", conversation: row?.conversation_id ?? "", messageId: id };
}

const person = (s: Setup, o: { masked?: boolean } = {}) =>
	memberActor({
		organizationId: s.org.id,
		brands: [s.org.id],
		userId: `user-${s.org.id}`,
		name: "Rosa Díaz",
		canReply: true,
		masked: !!o.masked,
	});

const agent = (
	s: Setup,
	inboxes: Inbox[],
	permissions: ("read" | "triage" | "notes")[] = ["read"],
): InboxActor => ({
	organizationId: s.org.id,
	brands: [s.org.id],
	inboxIds: inboxes.map((i) => i.id),
	permissions: new Set(permissions),
	sendScope: "replies",
	type: "agent",
	id: "cred-1",
	name: "Bot",
	reader: "cred:cred-1",
});

const found = async (actor: InboxActor, query: string) =>
	(await searchMessages(actor, { query })).data.map((h) => h.id);
const listed = async (actor: InboxActor, search: string, status: "open" | "all" = "all") =>
	(await listConversations(actor, { search, status })).data.map((r) => r.id);

const conversationOf = async (id: string) => {
	const x = await db
		.select()
		.from(schema.conversations)
		.where(eq(schema.conversations.id, id))
		.get();
	if (!x) throw new Error("no conversation");
	return x;
};
const linesOf = (id: string) =>
	db
		.select()
		.from(schema.chatMessages)
		.where(eq(schema.chatMessages.conversation_id, id))
		.orderBy(asc(schema.chatMessages.created_at));

/** search_inbox with a credential's token. */
async function overMcp(token: string, query: string) {
	const actor = (await authenticateInbox(`Bearer ${token}`)) as InboxActor;
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "agent", version: "1.0.0" });
	await Promise.all([buildAgentServer(actor, "support").connect(a), client.connect(b)]);
	const r = await client.callTool({ name: "search_inbox", arguments: { query } });
	const page = JSON.parse((r.content as { text: string }[])[0]?.text ?? "{}");
	return page.data.map((h: { id: string }) => h.id);
}

const get = (token: string, path: string) =>
	handleApi(
		new Request(`https://mailroom.test/api${path}`, {
			headers: { authorization: `Bearer ${token}` },
		}),
	);

async function overApi(token: string, q: string) {
	const res = await get(token, `/messages/search?q=${encodeURIComponent(q)}`);
	expect(res.status).toBe(200);
	return ((await res.json()) as { data: { id: string }[] }).data.map((h) => h.id);
}

const out = sender({ source: "dashboard", apiKeyId: null });

describe("finding what anyone wrote", () => {
	it("looks inside received emails, replies, notes and chats, without accents or case", async () => {
		const s = await setUp();
		const me = person(s);
		const a = await arrive(s.support, {
			subject: "Reservación",
			text: "Necesito cambiar la habitación panorámica",
		});
		const reply = await sendReply(
			me,
			a.conversation,
			{ text: "Movimos todo a la suite albatros", from: `hola@${s.org.domain}` },
			out,
		);
		const conversation = await conversationOf(a.conversation);
		const note = await addNote(me, conversation, { text: "Ojo: cliente quisquilloso" });

		expect(await found(me, "PANORAMICA")).toEqual([a.id]);
		expect(await found(me, "habitac")).toEqual([a.id]);
		expect(await found(me, "albatros")).toEqual([reply.id]);
		expect(await found(me, "quisquilloso")).toEqual([note.id]);
		expect(await found(me, '"suite albatros"')).toEqual([reply.id]);
		expect(await found(me, '"albatros suite"')).toEqual([]);
		// By who wrote, and to whom.
		expect(await found(me, "from:perez")).toEqual([a.id]);
		expect(await found(me, "from:rosa suite")).toEqual([reply.id]);
		expect(await found(me, "to:ana@guest.test")).toEqual([reply.id]);

		const [hit] = (await searchMessages(me, { query: "panoramica" })).data;
		expect(hit).toMatchObject({
			kind: "email",
			conversation: { id: a.conversation, subject: "Reservación", status: "open" },
		});
		expect(hit?.highlights.map(([x, y]) => hit.snippet.slice(x, y))).toEqual(["panorámica"]);

		// The list opens at that message.
		const page = await listConversations(me, { search: "albatros" });
		expect(page.data[0]).toMatchObject({ id: a.conversation, match: { id: reply.id } });
	});

	it("reads HTML-only emails, and leaves out what a reply quotes", async () => {
		const s = await setUp();
		const me = person(s);
		const a = await arrive(s.support, {
			html: "<style>.zebra{}</style><p>The <b>chimney</b> smokes</p>",
		});
		const b = await arrive(s.support, {
			answers: a.messageId,
			text: "Any news?\r\n\r\nOn Mon, Nov 2, 2026, Support wrote:\r\n> The chimney smokes",
		});
		expect(b.conversation).toBe(a.conversation);
		expect(await found(me, "chimney")).toEqual([a.id]);
		expect(await found(me, "zebra")).toEqual([]);
		// The first of a conversation keeps what it quotes: nothing else here has it.
		const fwd = await arrive(s.support, {
			text: "See below\r\n\r\nOn Mon, Nov 2, 2026, Bob wrote:\r\n> the gazebo is broken",
		});
		expect(await found(me, "gazebo")).toEqual([fwd.id]);
	});

	it("combines operators with words", async () => {
		const s = await setUp();
		const me = person(s);
		const a = await arrive(s.support, {
			text: "walnut table",
			file: true,
			at: "2026-03-10T12:00:00.000Z",
		});
		const b = await arrive(s.invoices, {
			text: "walnut chair",
			at: "2026-05-10T12:00:00.000Z",
		});
		await bulkUpdateConversations(me, [a.conversation], { add_tags: ["wood"], assignee: "me" });
		await bulkUpdateConversations(me, [b.conversation], { status: "resolved" });

		expect(await listed(me, "walnut")).toEqual([b.conversation, a.conversation]);
		expect(await listed(me, "walnut tag:wood")).toEqual([a.conversation]);
		expect(await listed(me, "walnut inbox:invoices")).toEqual([b.conversation]);
		expect(await listed(me, "walnut in:supp")).toEqual([a.conversation]);
		expect(await listed(me, "walnut is:resolved", "open")).toEqual([b.conversation]);
		expect(await listed(me, "walnut is:open")).toEqual([a.conversation]);
		expect(await listed(me, "walnut assigned:me")).toEqual([a.conversation]);
		expect(await listed(me, "walnut assigned:nobody")).toEqual([b.conversation]);
		expect(await listed(me, "walnut has:attachment")).toEqual([a.conversation]);
		expect(await listed(me, "has:attachment")).toEqual([a.conversation]);
		expect(await listed(me, "walnut after:2026-04-01")).toEqual([b.conversation]);
		expect(await listed(me, "walnut before:2026-04-01")).toEqual([a.conversation]);
		// The day starts in the deployment's time zone (Mexico City): 6 in the morning, UTC.
		expect(await listed(me, "after:2026-03-10 before:2026-03-11")).toEqual([a.conversation]);
		// Only about conversations.
		expect(await listed(me, "tag:wood")).toEqual([a.conversation]);
		expect((await listed(me, "is:unread")).sort()).toEqual(
			[a.conversation, b.conversation].sort(),
		);

		const none = await listConversations(me, { search: "walnut inbox:sales", status: "all" });
		expect(none.data).toEqual([]);
		expect(none.search?.problems).toEqual(["No inbox is called “sales”"]);
	});

	it("pages without repeating a conversation with several matches", async () => {
		const s = await setUp();
		const me = person(s);
		const first = await arrive(s.support, { text: "quartz one" });
		const others = [];
		for (let i = 0; i < 4; i++) others.push(await arrive(s.support, { text: `quartz ${i}` }));
		// The oldest conversation's newest message matches too: it goes first, once.
		await arrive(s.support, { answers: first.messageId, text: "quartz again" });
		const seen: string[] = [];
		let after: string | null = null;
		for (let i = 0; i < 10; i++) {
			const page: Awaited<ReturnType<typeof listConversations>> = await listConversations(
				me,
				{
					search: "quartz",
					limit: 2,
					after,
				},
			);
			seen.push(...page.data.map((r) => r.id));
			if (!page.has_more) break;
			after = page.data.at(-1)?.id ?? null;
		}
		expect(seen).toEqual([first.conversation, ...others.map((o) => o.conversation).reverse()]);
	});

	it("follows merges, called-back replies, deleted notes and deleted conversations", async () => {
		const s = await setUp();
		const me = person(s);
		const a = await arrive(s.support, { text: "saffron" });
		const b = await arrive(s.support, { text: "turmeric" });
		await mergeConversations(me, a.conversation, [b.conversation]);
		expect(await listed(me, "turmeric")).toEqual([a.conversation]);

		const later = await sendReply(
			me,
			a.conversation,
			{
				text: "cardamom",
				from: `hola@${s.org.domain}`,
				send_at: iso(Date.now() + 3_600_000),
			},
			out,
		);
		expect(await found(me, "cardamom")).toEqual([later.id]);
		await unsendReply(me, later.id);
		expect(await found(me, "cardamom")).toEqual([]);
		// Nor are drafts messages.
		await saveDraft(me, a.conversation, { text: "paprika" });
		expect(await found(me, "paprika")).toEqual([]);

		const x = await conversationOf(a.conversation);
		const note = await addNote(me, x, { text: "oregano" });
		await deleteNote(me, x, note.id);
		expect(await found(me, "oregano")).toEqual([]);

		await deleteConversationNow(me, a.conversation);
		expect(await found(me, "saffron")).toEqual([]);
		const left = await raw(
			"SELECT count(*) n FROM message_index WHERE conversation_id = ?1",
			a.conversation,
		).first<{ n: number }>();
		expect(left?.n).toBe(0);
		const words = await raw(
			`SELECT count(*) n FROM message_search WHERE message_search MATCH '"saffron" OR "turmeric" OR "oregano" OR "cardamom"'`,
		).first<{ n: number }>();
		expect(words?.n).toBe(0);
	});
});

describe("who finds what", () => {
	it("never crosses organizations or brands", async () => {
		const [one, two] = [await setUp(), await setUp()];
		const a = await arrive(one.support, { text: "obsidian contract" });
		const b = await arrive(two.support, { text: "obsidian contract" });
		expect(await found(person(one), "obsidian")).toEqual([a.id]);
		expect(await found(person(two), "obsidian")).toEqual([b.id]);
		expect(await listed(person(two), "obsidian")).toEqual([b.conversation]);
		// Naming the other's inbox, conversation, message or brand gives nothing.
		expect(await found(person(two), `obsidian inbox:${one.support.address}`)).toEqual([]);
		expect(await found(person(two), `obsidian inbox:${one.support.id}`)).toEqual([]);
		expect(await listed(person(two), a.conversation)).toEqual([]);
		const token = `b${one.org.id.replace(/[^a-z0-9]/gi, "")}`;
		for (const q of [
			token,
			`${token}*`,
			`scope:${token}`,
			`{scope}:"${token}"`,
			`") OR scope:("${token}`,
		])
			expect(await found(person(two), q), q).toEqual([]);
		// An actor with no brands sees nothing, not everything.
		expect(await found({ ...person(one), brands: [] }, "obsidian")).toEqual([]);
		// ⌘K, and the API with the other organization's key.
		const hits = await searchEverything({
			organizationId: two.org.id,
			brands: [two.org.id],
			actor: person(two),
			q: "obsidian",
			names: new Map(),
			masked: false,
		});
		expect(hits.hits.map((h) => h.id)).toEqual([b.conversation]);
		expect(hits.hits[0]).toMatchObject({
			path: `/received/${b.conversation}?q=obsidian&m=${b.id}`,
			match: { snippet: "obsidian contract", highlights: [[0, 8]] },
		});
		// A sentence pasted in is longer than the LIKE D1 takes for the other kinds.
		const long = await searchEverything({
			organizationId: two.org.id,
			brands: [two.org.id],
			actor: person(two),
			q: "obsidian contract and some more words that go past fifty bytes",
			names: new Map(),
			masked: false,
		});
		expect(long.hits).toEqual([]);
		const { token: key } = await createKey({
			organizationId: two.org.id,
			name: "k",
			permission: "full",
		});
		expect(await overApi(key, "obsidian")).toEqual([b.id]);
		expect((await get(key, "/messages/search")).status).toBe(422);
	});

	it("holds a credential to its inboxes, now and after they change", async () => {
		const s = await setUp();
		const a = await arrive(s.support, { text: "malachite" });
		const b = await arrive(s.invoices, { text: "malachite" });
		const bot = agent(s, [s.invoices]);
		expect(await found(bot, "malachite")).toEqual([b.id]);
		expect(await listed(bot, "malachite")).toEqual([b.conversation]);
		expect((await listMessages(bot, { query: "malachite" })).data.map((m) => m.id)).toEqual([
			b.id,
		]);
		expect(await found(bot, "malachite inbox:support")).toEqual([]);
		expect(await found(bot, "malachite inbox:none")).toEqual([]);
		await expect(
			searchMessages(bot, { query: "malachite", inbox: s.support.id }),
		).rejects.toThrow();
		expect(await found(agent(s, []), "malachite")).toEqual([]);
		// Its inbox deleted: the conversation is the brand's, no longer the agent's.
		await deleteInbox(s.invoices);
		expect(await found(bot, "malachite")).toEqual([]);
		expect((await found(person(s), "malachite")).sort()).toEqual([a.id, b.id].sort());
	});

	it("keeps held mail from agents, not from people", async () => {
		const s = await setUp();
		const a = await arrive(s.support, { text: "tourmaline" });
		const bot = agent(s, [s.support], ["read", "notes"]);
		expect(await found(bot, "tourmaline")).toEqual([a.id]);
		await db
			.update(schema.conversations)
			.set({ held_at: iso() })
			.where(eq(schema.conversations.id, a.conversation));
		expect(await found(bot, "tourmaline")).toEqual([]);
		expect(await listed(bot, "tourmaline")).toEqual([]);
		expect(await found(person(s), "tourmaline")).toEqual([a.id]);
		// One message held in a conversation that isn't.
		await db
			.update(schema.conversations)
			.set({ held_at: null })
			.where(eq(schema.conversations.id, a.conversation));
		await db
			.update(schema.receivedEmails)
			.set({ held: true })
			.where(eq(schema.receivedEmails.id, a.id));
		expect(await found(bot, "tourmaline")).toEqual([]);
		expect((await listMessages(bot, { query: "tourmaline" })).data).toEqual([]);
	});

	it("shows notes to agents only when they may write them", async () => {
		const s = await setUp();
		const me = person(s);
		const a = await arrive(s.support, { subject: "Hello", text: "good morning" });
		const x = await conversationOf(a.conversation);
		const note = await addNote(me, x, { text: "vermilion: gave them 20% off" });
		const reads = agent(s, [s.support], ["read", "triage"]);
		const writes = agent(s, [s.support], ["read", "notes"]);
		expect(await found(me, "vermilion")).toEqual([note.id]);
		expect(await found(writes, "vermilion")).toEqual([note.id]);
		expect(await found(reads, "vermilion")).toEqual([]);
		// Not through the list, by who wrote it, or by asking for notes.
		expect(await listed(reads, "vermilion")).toEqual([]);
		expect(await listed(reads, "morning vermilion")).toEqual([]);
		expect(await found(reads, "from:rosa")).toEqual([]);
		expect((await searchMessages(reads, { query: "vermilion", kinds: ["note"] })).data).toEqual(
			[],
		);
		expect(
			(await searchMessages(reads, { query: "vermilion morning", any: true })).data.map(
				(h) => h.id,
			),
		).toEqual([a.id]);
		// With the credentials themselves, over MCP and the API.
		const token = async (permissions: ("read" | "notes")[]) =>
			(await createCredential(s.support, { name: "Bot", permissions })).token;
		const [reader, writer] = [await token(["read"]), await token(["read", "notes"])];
		expect(await overMcp(reader, "vermilion")).toEqual([]);
		expect(await overMcp(writer, "vermilion")).toEqual([note.id]);
		expect(await overApi(reader, "vermilion")).toEqual([]);
		expect(await overApi(writer, "vermilion")).toEqual([note.id]);
		expect(await overApi(reader, "morning")).toEqual([a.id]);
	});

	it("doesn't let a masked member find or see codes", async () => {
		// No digit in any address: those are shown to everyone, so they're found.
		const s = await setUp("masked-hotel.test");
		const all = person(s);
		const masked = person(s, { masked: true });
		const a = await arrive(s.support, {
			subject: "Booking 771204",
			text: "Your code is 482913 and the locker AB55012, room 12. Call 321-0199.",
			from: "Luz <luz1666@guest.test>",
		});
		// Whoever may see them finds them, whole or by their beginning.
		for (const q of ["482913", "4829", "48", "ab55", "AB55012", "55012", "771204", "0199"])
			expect(await found(all, q), q).toEqual([a.id]);
		expect(await found(all, '"code is 482913 and"')).toEqual([a.id]);
		expect(await found(all, '"code is 111111 and"')).toEqual([]);

		// Every beginning of every code, alone, in a phrase and with an operator.
		const codes = ["482913", "ab55012", "55012", "771204", "0199"];
		for (const code of codes)
			for (let n = 1; n <= code.length; n++) {
				const part = code.slice(0, n);
				if (part === "a" || part === "ab") continue;
				for (const q of [
					part,
					`"${part}"`,
					`"${part}`,
					`"code is ${part}`,
					`booking ${part}`,
				])
					expect(await found(masked, q), q).toEqual([]);
				expect(await listed(masked, part), part).toEqual([]);
				expect((await listMessages(masked, { query: part })).data, part).toEqual([]);
				expect((await searchMessages(masked, { query: part, any: true })).data).toEqual([]);
			}
		// Other digits, words, and addresses (which everyone sees whole) still work.
		expect(await found(masked, "room 12")).toEqual([a.id]);
		expect(await found(masked, "locker ab")).toEqual([a.id]);
		expect(await found(masked, "from:luz1666")).toEqual([a.id]);
		const told = await searchMessages(masked, { query: "482913" });
		expect(told.problems[0]).toContain("as dots");
		// The placeholder in the index isn't a way in either.
		expect(await found(masked, "\u{E000}")).toEqual([]);

		// What's shown is dotted, wherever it's cut.
		const [hit] = (await searchMessages(masked, { query: "locker", text: true })).data;
		const row = (await listConversations(masked, { search: "locker" })).data[0];
		const shown = withoutIds([hit, row]);
		for (const code of ["4829", "5501", "7712", "0199"]) expect(shown).not.toContain(code);
		const long = await arrive(s.support, {
			text: `${"word ".repeat(30)}zircon ${"x ".repeat(2)}90817263`,
		});
		for (let pad = 0; pad < 12; pad++) {
			const at = (await searchMessages(masked, { query: `zircon ${"word ".repeat(pad)}` }))
				.data[0];
			expect(at?.id).toBe(long.id);
			expect(at?.snippet).not.toMatch(/90|81|72|63/);
		}
	});

	it("takes anything typed as text, never as FTS5 syntax", async () => {
		const s = await setUp();
		const me = person(s);
		const a = await arrive(s.support, { text: "plain and simple words" });
		for (const q of [
			'"',
			'""',
			'"""',
			"'",
			"*",
			"-",
			"^plain",
			"NOT",
			"AND",
			"OR OR",
			"NEAR(",
			"plain NEAR/2 words",
			"{scope}",
			"scope:x",
			"body:plain",
			") OR (",
			'x" OR "plain',
			"\\",
			"\u0000",
			"plain\u0000",
			"%",
			"_",
			"🙂",
			"𞤀𞤁",
			"from:*",
			'from:"',
			"to:)",
			'tag:"\'; DROP TABLE conversations; --"',
			"before:' OR 1=1",
			"a".repeat(5000),
			"x ".repeat(500),
			"rank",
			"message_search",
		]) {
			const r = await searchMessages(me, { query: q });
			expect(Array.isArray(r.data), q).toBe(true);
			const page = await listConversations(me, { search: q });
			expect(Array.isArray(page.data), q).toBe(true);
			await listMessages(me, { query: q });
		}
		// Words that FTS5 has as syntax are words.
		expect(await found(me, "plain AND simple")).toEqual([a.id]);
		expect(await found(me, "plain NOT simple")).toEqual([]);
		expect(await found(me, 'x" OR "plain')).toEqual([]);
		const expression = matchExpression(parseQuery('a" OR {scope}:"b', "2026-12-21"), {
			brands: ["org_1"],
			masked: false,
		});
		// Only whole quoted strings of letters and digits between what Mailroom writes itself.
		expect(expression.replace(/"[\p{L}\p{N}\p{M} ]*"\*?/gu, "·")).toBe(
			"{scope} : (·) AND {subject sender recipients body codes} : · AND {subject sender recipients body codes} : · AND {subject sender recipients body codes} : ·",
		);
	});
});

const at = (ms: number) => ms + 3_600_000;
const indexed = async (ref: string) =>
	(await raw("SELECT count(*) n FROM message_index WHERE ref = ?1", ref).first<{ n: number }>())
		?.n === 1;

describe("the index", () => {
	it("fills from before a few at a time, resuming where it stopped, and says so meanwhile", async () => {
		const s = await setUp();
		const me = person(s);
		const sent: Awaited<ReturnType<typeof arrive>>[] = [];
		for (let i = 0; i < 60; i++)
			sent.push(
				await arrive(s.support, { subject: `Stay ${i}`, text: `the lighthouse ${i}` }),
			);
		// As a deployment that just got search: nothing in it.
		await raw("INSERT INTO message_search (message_search) VALUES ('delete-all')").run();
		await raw("DELETE FROM message_index").run();
		await raw("DELETE FROM message_texts").run();
		await setSetting("message_index_progress", "");
		expect(await indexProgress()).toEqual({ done: false, percent: 0 });
		// Subjects are found as before there was an index, and the list says it isn't all.
		const before = await listConversations(me, { search: "stay 59" });
		expect(before.data.map((r) => r.id)).toEqual([sent[59]?.conversation]);
		expect(before).toMatchObject({ search: { indexing: 0 } });
		expect(await found(me, "lighthouse")).toEqual([]);

		// The newest first: one step of 25 emails.
		expect(await indexTurn(at(Date.now()), { emails: 25 })).toBe(false);
		expect(await indexed(sent[59]?.id ?? "")).toBe(true);
		expect(await indexed(sent[0]?.id ?? "")).toBe(false);
		const part = await searchMessages(me, { query: "lighthouse", limit: 100 });
		expect(part.data).toHaveLength(25);
		expect(part.indexing).toBeGreaterThan(0);
		expect(part.indexing).toBeLessThan(100);

		// R2 doesn't answer: that turn stops, nothing is skipped.
		const { INBOUND } = env as unknown as { INBOUND: R2Bucket };
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const down = vi.spyOn(INBOUND, "get").mockRejectedValue(new Error("down"));
		expect(await indexTurn(at(Date.now()))).toBe(false);
		down.mockRestore();
		quiet.mockRestore();
		expect(await indexTurn(at(Date.now()))).toBe(true);
		const all = await searchMessages(me, { query: "lighthouse", limit: 100 });
		expect(all.data.map((h) => h.id)).toEqual(sent.map((x) => x.id).reverse());
		expect(all.indexing).toBeNull();
		// Again changes nothing.
		expect(await indexTurn(at(Date.now()))).toBe(true);
		expect((await searchMessages(me, { query: "lighthouse", limit: 100 })).data).toHaveLength(
			60,
		);
	});

	it("adds what its own write missed, and never fails that write", async () => {
		const s = await setUp();
		const me = person(s);
		while (!(await indexTurn(at(Date.now()))));
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		// The index refuses everything.
		await raw(
			"CREATE TRIGGER broken BEFORE INSERT ON message_index BEGIN SELECT RAISE(ABORT, 'broken'); END",
		).run();
		const a = await arrive(s.support, { text: "periwinkle", at: iso() });
		const x = await conversationOf(a.conversation);
		const note = await addNote(me, x, { text: "periwinkle note" });
		await raw("DROP TRIGGER broken").run();
		quiet.mockRestore();
		expect(await found(me, "periwinkle")).toEqual([]);
		// Too new to have been missed; a minute later it was.
		await indexTurn(Date.now());
		expect(await found(me, "periwinkle")).toEqual([]);
		await indexTurn(at(Date.now()));
		expect((await found(me, "periwinkle")).sort()).toEqual([a.id, note.id].sort());
	});

	it("loses what's past its retention, and what went without telling it", async () => {
		const s = await setUp();
		const me = person(s);
		const old = await arrive(s.support, { text: "heliotrope", at: "2020-01-05T10:00:00.000Z" });
		const kept = await arrive(s.support, { text: "heliotrope" });
		const gone = await arrive(s.support, { text: "heliotrope" });
		expect(await indexed(old.id)).toBe(true);
		await purgeReceived(clock);
		expect(await indexed(old.id)).toBe(false);
		await raw("DELETE FROM conversations WHERE id = ?1", gone.conversation).run();
		// Not found from that moment; out of the index at night.
		expect(await found(me, "heliotrope")).toEqual([kept.id]);
		expect(await indexed(gone.id)).toBe(true);
		expect(await sweepIndex()).toBe(true);
		expect(await indexed(gone.id)).toBe(false);
		expect(await found(me, "heliotrope")).toEqual([kept.id]);
	});

	it("has each chat line, but not the chat's own", async () => {
		const s = await setUp();
		const me = person(s);
		const { widget } = await saveChatWidget(
			s.support,
			{ origins: ["acme.test"] },
			{ userId: null },
		);
		const w = await widgetByKey(widget.public_key);
		if (!w) throw new Error("no widget");
		const chat = await startChat(w, { text: "Is the marmalade homemade?", client_id: uid() });
		const id = chat.conversation.id;
		const [asked] = await linesOf(id);
		await sendReply(me, id, { text: "Yes, with kumquat" }, { send: async () => "never" });
		const answer = (await linesOf(id)).find((l) => l.author === "person");
		expect(await found(me, "marmalade")).toEqual([asked?.id]);
		expect(await found(me, "kumquat")).toEqual([answer?.id]);
		expect(await found(me, "from:rosa kumquat")).toEqual([answer?.id]);
		for (const l of await linesOf(id)) expect(await indexed(l.id)).toBe(l.author !== "system");
		// Opening it at a line: from there on, for whoever may see the chat, dotted if they are.
		const from = async (actor: InboxActor, line: string) =>
			(await chatFrom(actor, id, line)).map((l) => l.id);
		expect(await from(me, answer?.id ?? "")).toContain(answer?.id);
		expect(await from(me, "nothing")).toEqual([]);
		await db
			.update(schema.chatMessages)
			.set({ text: "code 482913" })
			.where(eq(schema.chatMessages.id, asked?.id ?? ""));
		const dotted = await chatFrom(person(s, { masked: true }), id, asked?.id ?? "");
		expect(withoutIds(dotted)).not.toContain("4829");
		await expect(from(person(await setUp()), asked?.id ?? "")).rejects.toThrow();
		await expect(from(agent(s, [s.invoices]), asked?.id ?? "")).rejects.toThrow();
		await deleteConversationNow(me, id);
		expect(await indexed(asked?.id ?? "")).toBe(false);
	});

	it("reads only the words asked for, in order, without sorting", async () => {
		const s = await setUp();
		const explain = async (query: SQL) => {
			const built = new SQLiteSyncDialect().sqlToQuery(query);
			const { results } = await raw(`EXPLAIN QUERY PLAN ${built.sql}`, ...built.params).all<{
				detail: string;
			}>();
			return results.map((r) => r.detail);
		};
		const match = matchExpression(parseQuery("refund from:ana", "2026-12-21"), {
			brands: [s.org.id],
			masked: false,
		});
		for (const actor of [person(s), agent(s, [s.support])]) {
			const plan = await explain(
				docsQuery(actor, match, undefined, { from: 0, before: 9e15, limit: 200 }),
			);
			expect(plan[0]).toMatch(/^SCAN message_search VIRTUAL TABLE INDEX \d+:.*M/);
			expect(plan[1]).toBe("SEARCH d USING INTEGER PRIMARY KEY (rowid=?)");
			expect(plan[2]).toMatch(
				/^SEARCH conversations USING INDEX sqlite_autoindex_conversations/,
			);
			expect(plan.join("\n")).not.toMatch(/TEMP B-TREE|SCAN (?!message_search)/);
		}
	});
});
