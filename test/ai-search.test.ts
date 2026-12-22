import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	addKnowledgeSource,
	deleteKnowledgeSource,
	refreshKnowledgeSource,
} from "@/server/ai-knowledge";
import {
	piecesOf,
	readKnowledge,
	searchKnowledge,
	searchWords,
	sectionsOfHtml,
	sectionsOfMarkdown,
} from "@/server/ai-search";
import { db, schema } from "@/server/db";
import { createArticle, saveHelpCenter, updateArticle } from "@/server/help-center";
import { createInbox } from "@/server/inboxes";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid } from "./helpers";

async function org() {
	const o = await seedOrg();
	await db
		.update(schema.domains)
		.set({ receiving: true, receiving_status: "active", receiving_host: o.domain })
		.where(eq(schema.domains.id, o.domainId));
	await saveHelpCenter(o.id, { title: "Help", slug: o.slug, enabled: true }, "u");
	return o;
}
const article = (brand: string, title: string, html: string, status = "published") =>
	createArticle(brand, { title, html, status }, "u");
const titles = async (brand: string, q: string, o = {}) =>
	(await searchKnowledge(brand, q, o)).map((h) => h.title);

describe("cutting text into pieces", () => {
	it("keeps each heading with its words, and leaves menus out", () => {
		expect(
			sectionsOfHtml(
				"<nav>Menu</nav><p>Intro</p><h2>Refunds &amp; returns</h2><p>5 days</p><ul><li>By card</li></ul><script>x()</script>",
			),
		).toEqual([
			{ heading: null, text: "Intro" },
			{ heading: "Refunds & returns", text: "5 days\n\n- By card" },
		]);
		expect(sectionsOfMarkdown("a\n# One\nb\n```\n# not a heading\n```")).toEqual([
			{ heading: null, text: "a" },
			{ heading: "One", text: "b\n```\n# not a heading\n```" },
		]);
	});

	it("cuts long text between sentences and joins short sections", () => {
		const long = piecesOf([{ heading: "H", text: "A sentence of words. ".repeat(200) }]);
		expect(long.length).toBeGreaterThan(3);
		for (const p of long) {
			expect(p.text.length).toBeLessThanOrEqual(1100);
			expect(p.text.endsWith(".")).toBe(true);
		}
		expect(
			piecesOf([
				{ heading: "A", text: "one" },
				{ heading: "B", text: "two" },
			]),
		).toEqual([{ heading: "A", text: "one\n\nB\ntwo" }]);
	});

	it("finds words without accents, plurals or little words, in any script", () => {
		expect(searchWords("¿Cuándo llegan mis pedidos?")).toEqual(["llegan", "pedido"]);
		expect(searchWords("What are the refund policies?")).toEqual(["refund", "policy"]);
		expect(searchWords("返金方法")).toEqual(["返金", "金方", "方法"]);
	});
});

describe("ranking", () => {
	it("puts the article about it first, and reads its live text", async () => {
		const o = await org();
		await article(o.id, "Shipping", "<p>We ship on Mondays. A refund isn't shipping.</p>");
		const a = await article(o.id, "Refunds", "<p>Refunds take five days.</p>");
		await article(o.id, "Refund drafts", "<p>refund refund refund</p>", "draft");
		const [first, second] = await searchKnowledge(o.id, "How long does a refund take?");
		expect(first).toMatchObject({ title: "Refunds", kind: "article", public: true });
		expect(first?.url).toContain("/refunds");
		expect(second?.title).toBe("Shipping");
		expect(await readKnowledge(o.id, first as NonNullable<typeof first>)).toContain(
			"five days",
		);

		await updateArticle(o.id, a.id, { html: "<p>Money back in a week.</p>" });
		await db
			.update(schema.helpArticles)
			.set({ updated_at: iso(Date.now() + 5000) })
			.where(eq(schema.helpArticles.id, a.id));
		expect((await searchKnowledge(o.id, "refunds"))[0]?.text).toContain("in a week");
		await updateArticle(o.id, a.id, { status: "draft" });
		expect(await titles(o.id, "refunds")).toEqual(["Shipping"]);
	});

	it("never crosses organizations or inboxes", async () => {
		const [a, b] = [await org(), await org()];
		await article(a.id, "Zebra crossing", "<p>zebra</p>");
		await addKnowledgeSource(a.id, {
			kind: "markdown",
			title: "Zebra guide",
			content: "zebra",
		});
		const inbox = await createInbox(a.id, {
			name: "S",
			local_part: `s${uid()}`,
			domain: a.domain,
		});
		await db.insert(schema.savedReplies).values({
			id: `sr_${uid()}`,
			organization_id: a.id,
			inbox_id: inbox.id,
			name: "Zebra reply",
			text: "zebra",
			created_at: iso(),
			updated_at: iso(),
		});
		expect(await titles(b.id, "zebra")).toEqual([]);
		expect((await titles(a.id, "zebra")).sort()).toEqual(["Zebra crossing", "Zebra guide"]);
		expect(await titles(a.id, "zebra", { inboxId: inbox.id })).toContain("Zebra reply");
		// What people type is never the search's own syntax.
		expect(await titles(a.id, '"zebra* OR NEAR(title:x) AND')).toHaveLength(2);
	});

	it("shows a crawled page's address, and a pasted guide's to nobody", async () => {
		const o = await org();
		let page = "<title>Prices</title><h1>Prices</h1><p>The walrus costs 20.</p>";
		fakeOutside({
			extra: async (url) =>
				url.host === "docs.example.com"
					? new Response(page, { headers: { "content-type": "text/html" } })
					: undefined,
		});
		const crawled = await addKnowledgeSource(o.id, {
			kind: "url",
			title: "Docs",
			url: "https://docs.example.com/prices",
		});
		await addKnowledgeSource(o.id, {
			kind: "markdown",
			title: "Internal",
			url: "https://intranet.example.com/x",
			content: "The walrus is sold out.",
		});
		const hits = await searchKnowledge(o.id, "walrus");
		expect(hits.map((h) => [h.url, h.public]).sort()).toEqual([
			["https://docs.example.com/prices", true],
			["https://intranet.example.com/x", false],
		]);

		page = "<title>Prices</title><p>The walrus costs 30.</p>";
		const id = crawled?.id as string;
		await refreshKnowledgeSource(o.id, id, Date.now() + 5000);
		const again = await searchKnowledge(o.id, "walrus costs");
		expect(again[0]?.text).toContain("30");
		expect(again.some((h) => h.text.includes("costs 20"))).toBe(false);
		await deleteKnowledgeSource(o.id, id);
		expect(await titles(o.id, "walrus")).toEqual(["Internal"]);
	});
});
