import { describe, expect, it } from "vitest";
import {
	cleanRich,
	type EmailDoc,
	layoutOf,
	newBlock,
	parseDoc,
	renderEmail,
} from "@/lib/email-doc";
import { buildStarter, STARTERS, starterDoc } from "@/lib/email-templates";
import { htmlToText } from "@/lib/template-fill";
import { createBroadcast, updateBroadcast } from "@/server/broadcasts";
import { serveMedia, uploadMedia } from "@/server/media";
import { createTemplate, publishTemplate } from "@/server/templates";
import { fakeOutside, seedOrg } from "./helpers";

describe("email designs", () => {
	it("keeps rich text to what emails need", () => {
		expect(
			cleanRich(
				'<div>Hi <b>Ana</b><script>x()</script></div><p onclick="x()">Go <a href="javascript:alert(1)">here</a> or <a href="https://hotel.test/?a=1&amp;b=2">there</a></p><span style="color:red">ok</span>',
			),
		).toBe(
			'<p>Hi <strong>Ana</strong></p><p>Go here or <a href="https://hotel.test/?a=1&amp;b=2">there</a></p>ok',
		);
	});

	it("cleans a saved design: unknown blocks go, values stay in range", () => {
		const doc = parseDoc({
			theme: { accent: "#ABC", width: 9000, font: "comic" },
			blocks: [
				{ type: "heading", html: "<h1>Hi</h1>", level: 7 },
				{ type: "nope" },
				{ type: "button", label: "Go", url: "hotel.test/rooms" },
				{
					type: "columns",
					columns: [[{ type: "columns" }, { type: "text", html: "<p>a</p>" }], []],
				},
			],
		});
		expect(doc?.theme).toMatchObject({ accent: "#aabbcc", width: 720, font: "modern" });
		expect(doc?.blocks.map((b) => b.type)).toEqual(["heading", "button", "columns"]);
		expect(doc?.blocks[0]).toMatchObject({ level: 1, html: "Hi" });
		expect(doc?.blocks[1]).toMatchObject({ url: "https://hotel.test/rooms" });
		// Columns hold no columns.
		expect(doc?.blocks[2]).toMatchObject({ columns: [[{ type: "text" }], []] });
	});

	it("renders an email inboxes show alike, with the unsubscribe link", () => {
		const doc = starterDoc(
			"magazine",
			{ name: "Harbor Inn", logo: "https://x.test/l.png" },
			{ origin: "https://app.test" },
		) as EmailDoc;
		const html = renderEmail(doc);
		expect(html).toContain('src="https://app.test/templates/hero-night.jpg"');
		expect(html).toMatch(/^<!doctype html>/);
		expect(html).toContain('src="https://x.test/l.png"');
		expect(html).toContain("{{{UNSUBSCRIBE_URL}}}");
		expect(html).toContain('class="mr-col"');
		expect(html).toContain("@media (max-width:620px)");
		for (const t of [
			"heading",
			"text",
			"button",
			"image",
			"divider",
			"spacer",
			"quote",
			"social",
			"footer",
			"html",
			"logo",
		] as const)
			expect(renderEmail({ ...doc, blocks: [newBlock(t)] })).toContain("<table");
	});

	/** Tags still open at the end, or closed out of order (void ones aside). */
	const unbalanced = (html: string) => {
		const open: string[] = [];
		for (const m of html.matchAll(/<(\/?)([a-z][a-z0-9:]*)\b[^>]*?(\/?)>/gi)) {
			const tag = (m[2] as string).toLowerCase();
			if (m[3] || /^(meta|link|img|br|hr)$/.test(tag)) continue;
			if (!m[1]) open.push(tag);
			else if (open.pop() !== tag) return `</${tag}>`;
		}
		return open.join(" ");
	};
	const MSO = /<!--\[if mso\]>([\s\S]*?)<!\[endif\]-->/g;

	it("gives Outlook on Windows a fixed width and buttons with room, in valid HTML for the rest", () => {
		const doc = parseDoc({
			theme: { width: 640, accent: "#4f46e5" },
			blocks: [
				{ type: "button", label: "Book", url: "https://hotel.test/?a=1&b=2" },
				{ type: "button", label: "All of it", url: "https://hotel.test", full: true },
				{ type: "columns", columns: [[{ type: "button", label: "In a column" }], []] },
			],
		}) as EmailDoc;
		const html = renderEmail(doc);
		// The box sits in a table of the email's width that only Outlook reads.
		const [head, start, end] = [...html.matchAll(MSO)].map((m) => m[1]);
		expect(head).toContain("<o:PixelsPerInch>96</o:PixelsPerInch>");
		expect(start).toMatch(/^<table [^>]*width="640"[^>]*><tr><td width="640">$/);
		expect(end).toBe("</td></tr></table>");
		// Each button's room is on its cell for Outlook, and on the link (all of it) elsewhere.
		const cells = html.match(
			/<td align="center" valign="middle" bgcolor="#4f46e5" style="border-radius:12px;mso-padding-alt:14px 26px;"><a [^>]*padding:14px 26px;[^>]*mso-padding-alt:0;/g,
		);
		expect(cells).toHaveLength(3);
		// Whole on its own as every other inbox reads it, and as Outlook does; no comment is left
		// open, and none inside another.
		const others = html.replace(MSO, "");
		expect(others).not.toMatch(/<!--|-->|<!\[/);
		expect(unbalanced(others)).toBe("");
		expect(unbalanced(html.replace(MSO, "$1"))).toBe("");
		// One link per button: nothing for click tracking or the text part to count twice.
		expect(html.match(/<a\b/g)).toHaveLength(3);
		expect(htmlToText(html)).toBe(
			"Book (https://hotel.test/?a=1&b=2)\n\nAll of it (https://hotel.test)\n\nIn a column (#)",
		);
	});

	it("spends under half a KB of Gmail's 102 KB on what only Outlook reads", () => {
		const forOutlook = [...renderEmail(parseDoc({ blocks: [] }) as EmailDoc).matchAll(MSO)]
			.map((m) => m[0].length)
			.reduce((a, b) => a + b, 0);
		expect(forOutlook).toBeLessThan(512);
		for (const s of STARTERS)
			expect(
				renderEmail(buildStarter(s, { name: "Harbor Inn", logo: null })).length,
			).toBeLessThan(40 * 1024);
	});

	it("shows logos as they are, rounded or in a circle, never cut off on a tile", () => {
		const logo = (o: Record<string, unknown>) =>
			parseDoc({
				blocks: [{ type: "logo", src: "https://x.test/l.png", width: 60, ...o }],
			}) as EmailDoc;
		expect(logo({}).blocks[0]).toMatchObject({ shape: "original", background: null });
		expect(logo({ shape: "oval", background: "red" }).blocks[0]).toMatchObject({
			shape: "original",
			background: null,
		});
		const plain = renderEmail(logo({}));
		expect(plain).not.toContain("border-radius:30px");
		// Without a tile: the image itself is the circle.
		expect(renderEmail(logo({ shape: "circle" }))).toContain(
			'height="60" style="display:inline-block;width:60px;height:60px;border:0;border-radius:30px',
		);
		// On a tile: a disc of the color, the logo fitted inside with room to spare.
		const tile = renderEmail(logo({ shape: "circle", background: "#0D2B29" }));
		expect(tile).toContain('bgcolor="#0d2b29"');
		expect(tile).toContain('width="40"');
	});

	it("joins neighbors with the same band color into one band, light text on dark", () => {
		const doc = parseDoc({
			theme: { padding: 40 },
			blocks: [
				{ type: "heading", html: "Big", bg: "#111827" },
				{ type: "text", html: "<p>Under it</p>", bg: "#111827" },
				{ type: "text", html: "<p>After</p>" },
				{ type: "columns", columns: [[{ type: "text", html: "x", bg: "#ff0000" }], []] },
			],
		}) as EmailDoc;
		expect(doc.blocks[3]?.type === "columns" && doc.blocks[3].columns[0][0]?.bg).toBeFalsy();
		const l = layoutOf(doc.blocks, doc.theme);
		expect(l.map((x) => [x.top, x.bottom, x.bg])).toEqual([
			[40, 0, "#111827"],
			[16, 36, "#111827"],
			[32, 0, null],
			[24, 40, null],
		]);
		const html = renderEmail(doc);
		expect(html).toContain('bgcolor="#111827"');
		expect(html).toMatch(/color:#ffffff;text-align:left;">Big/);
	});

	it("builds every ready-made design, with the logo picked or the brand's name", () => {
		for (const s of STARTERS)
			for (const logo of ["off", "original", "rounded", "circle"] as const) {
				const brand = { name: "Harbor Inn", logo: "https://x.test/l.png" };
				const doc = buildStarter(s, brand, { logo, origin: "https://app.test" });
				// What's saved is what was built: nothing dropped on the way.
				expect(parseDoc(JSON.parse(JSON.stringify(doc)))?.blocks.length).toBe(
					doc.blocks.length,
				);
				const logos = doc.blocks.filter((b) => b.type === "logo" && b.src === brand.logo);
				expect(logos.length).toBe(logo === "off" ? 0 : 1);
				expect(renderEmail(doc)).toContain("</html>");
			}
		const noLogo = starterDoc("weekly", { name: "Harbor Inn", logo: null });
		expect(noLogo?.blocks[0]).toMatchObject({ type: "heading", html: "Harbor Inn", level: 3 });
		const kit = starterDoc("sale", { name: "x", logo: null }, { kit: { accent: "#0d9488" } });
		expect(kit?.theme.accent).toBe("#0d9488");
		expect(kit?.blocks[0]?.bg).toBe("#0d9488");
	});
});

describe("designs on broadcasts and templates", () => {
	it("makes the HTML from the design, and HTML alone leaves the design", async () => {
		fakeOutside();
		const org = await seedOrg();
		const design = starterDoc("big-news", { name: "Hotel", logo: null }) as EmailDoc;
		const b = await createBroadcast(org.id, org.id, { name: "Nov", design });
		expect(b.design?.blocks).toHaveLength(design.blocks.length);
		expect(b.html).toContain("We have some big news");
		const edited = await updateBroadcast(org.id, org.id, b.id, { html: "<p>by hand</p>" });
		expect(edited.design).toBeNull();
		expect(edited.html).toBe("<p>by hand</p>");
		await expect(updateBroadcast(org.id, org.id, b.id, { design: "junk" })).rejects.toThrow(
			/design/,
		);
	});

	it("copies a template's design into a broadcast, its variables filled", async () => {
		fakeOutside();
		const org = await seedOrg();
		const design = parseDoc({
			blocks: [{ type: "heading", html: 'Hello from {{{PLACE}}} "now"' }],
		});
		const t = await createTemplate(org.id, {
			name: "Hello",
			html: "",
			design,
			variables: [{ key: "PLACE", type: "string", fallback_value: 'the "roof"' }],
		});
		expect(t.draft.html).toContain("Hello from {{{PLACE}}}");
		await publishTemplate(org.id, t.id);
		const b = await createBroadcast(org.id, org.id, { template: { id: t.id } });
		expect(b.design?.blocks[0]).toMatchObject({ html: 'Hello from the "roof" "now"' });
		expect(b.html).toContain(`Hello from the "roof" "now"</h1>`);
	});
});

describe("email images", () => {
	it("keeps uploaded images and serves them to anyone", async () => {
		const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
		const { url } = await uploadMedia(
			"org1",
			`data:image/png;base64,${btoa(String.fromCharCode(...png))}`,
		);
		expect(url).toMatch(/^https:\/\/mailroom\.test\/media\/org1\/[a-f0-9]{32}\.png$/);
		const res = await serveMedia(new URL(url).pathname);
		expect(res.headers.get("content-type")).toBe("image/png");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
		expect((await serveMedia("/media/org1/../x.png")).status).toBe(404);
		await expect(uploadMedia("org1", "data:image/png;base64,aGVsbG8=")).rejects.toThrow(
			/isn't what its name says, so it can't be uploaded/,
		);
		// A program called .png, and a PNG header claiming 50,000 × 50,000 pixels.
		await expect(
			uploadMedia("org1", `data:image/png;base64,${btoa("MZ\x90\0")}`),
		).rejects.toThrow(/Programs/);
		const huge = new Uint8Array(24);
		huge.set([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
		]);
		new DataView(huge.buffer).setUint32(16, 50_000);
		new DataView(huge.buffer).setUint32(20, 50_000);
		await expect(
			uploadMedia("org1", `data:image/png;base64,${btoa(String.fromCharCode(...huge))}`),
		).rejects.toThrow(/too many pixels; use a smaller one/);
		await expect(
			uploadMedia("org1", `data:font/woff2;base64,${btoa("wOFF....")}`),
		).rejects.toThrow(/isn't what its name says/);
		await expect(uploadMedia("org1", "data:text/html;base64,aGVsbG8=")).rejects.toThrow(/PNG/);
	});
});
