import { describe, expect, it } from "vitest";
import { type Block, parseDoc, renderEmail } from "@/lib/email-doc";
import { importMarkupToEmailDoc } from "@/lib/email-import";
import { STARTERS, starterDoc } from "@/lib/email-templates";
import { htmlToText } from "@/lib/template-fill";

const bring = (markup: string) => {
	const r = importMarkupToEmailDoc(markup);
	// What's imported is what's saved: nothing the editor's own cleaning drops.
	expect(parseDoc(JSON.parse(JSON.stringify(r.doc)))?.blocks).toEqual(r.doc.blocks);
	return { ...r, blocks: r.doc.blocks };
};
/** Blocks without their random ids. */
const plain = (blocks: Block[]): unknown[] =>
	blocks.map(({ id: _id, ...b }) =>
		b.type === "columns" ? { ...b, columns: b.columns.map((c) => plain(c)) } : b,
	);

describe("importing HTML", () => {
	it("keeps text wherever it is: bare in a cell, in a div, between tags, in h4-h6", () => {
		const { blocks, skipped } = bring(
			`<table><tr><td>Bare in a <b>cell</b></td></tr><tr><td align="center"><div>In a div<br>on two lines</div>
			loose after it<h5>Small heading</h5></td></tr></table>tail`,
		);
		expect(plain(blocks)).toEqual([
			{ type: "text", html: "<p>Bare in a <strong>cell</strong></p>", align: "left" },
			{ type: "text", html: "<p>In a div<br>on two lines</p>", align: "center" },
			{ type: "text", html: "<p>loose after it</p>", align: "center" },
			{ type: "heading", level: 3, html: "Small heading", align: "center" },
			{ type: "text", html: "<p>tail</p>", align: "left" },
		]);
		expect(skipped).toEqual([]);
	});

	it("maps two cells to a columns block, by their widths", () => {
		const { blocks, skipped } = bring(
			`<table width="600"><tr>
				<td width="200"><img src="https://x.test/room.jpg?a=1&amp;b=2" alt="The room" width="200"></td>
				<td width="20">&nbsp;</td>
				<td width="400"><h2>Suite</h2>Sea view<br><a href="https://x.test/book" style="background:#0a7;padding:10px 20px;color:#fff">Book</a></td>
			</tr></table>`,
		);
		expect(plain(blocks)).toEqual([
			{
				type: "columns",
				ratio: "1-2",
				columns: [
					[
						{
							type: "image",
							src: "https://x.test/room.jpg?a=1&b=2",
							alt: "The room",
							href: "",
							width: 100,
							align: "left",
						},
					],
					[
						{ type: "heading", level: 2, html: "Suite", align: "left" },
						{ type: "text", html: "<p>Sea view</p>", align: "left" },
						{
							type: "button",
							label: "Book",
							url: "https://x.test/book",
							align: "left",
							full: false,
							color: "#00aa77",
						},
					],
				],
			},
		]);
		expect(skipped).toEqual([]);
	});

	it("reads columns made of divs, as compiled MJML has them", () => {
		const { blocks } = bring(
			`<div><!--[if mso]><table><tr><td><![endif]--><div class="mj-column-per-50 mj-outlook-group-fix" style="display:inline-block;width:100%">Left</div><!--[if mso]></td><td><![endif]--><div class="mj-column-per-50 mj-outlook-group-fix" style="display:inline-block;width:100%">Right</div></div>`,
		);
		expect(plain(blocks)).toEqual([
			{
				type: "columns",
				ratio: "1-1",
				columns: [
					[{ type: "text", html: "<p>Left</p>", align: "left" }],
					[{ type: "text", html: "<p>Right</p>", align: "left" }],
				],
			},
		]);
	});

	it("puts three columns, or columns in a column, one under another and says so", () => {
		const three = bring("<table><tr><td>One</td><td>Two</td><td>Three</td></tr></table>");
		expect(three.blocks.map((b) => b.type)).toEqual(["text", "text", "text"]);
		expect(three.skipped).toEqual(["A row of 3 columns went one under the other"]);
		const nested = bring(
			"<table><tr><td>A</td><td><table><tr><td>B</td><td>C</td></tr></table></td></tr></table>",
		);
		expect(nested.blocks).toHaveLength(1);
		expect(JSON.stringify(nested.blocks)).toMatch(/>A<.*>B<.*>C</);
		expect(nested.skipped).toEqual(["Columns inside a column went one under the other"]);
	});

	it("keeps a real table as HTML", () => {
		const order =
			"<table><tr><th>Item</th><th>Price</th></tr><tr><td>Breakfast</td><td>€12</td></tr></table>";
		const { blocks, skipped } = bring(`<p>Your order</p>${order}<p>Thanks</p>`);
		expect(blocks.map((b) => b.type)).toEqual(["text", "html", "text"]);
		expect(blocks[1]).toMatchObject({ html: order });
		expect(skipped).toEqual(["A table of 2 rows stays as HTML"]);
	});

	it("sees a button in a colored cell, and a plain link as text", () => {
		const { blocks } = bring(
			`<table><tr><td bgcolor="#4F46E5" style="border-radius:6px"><a href="https://x.test/go" style="padding:12px 24px;color:#ffffff">Go</a></td></tr></table>
			<p>Read <a href="https://x.test/more" style="color:#111">the rest</a>, please</p>`,
		);
		expect(plain(blocks)).toEqual([
			{
				type: "button",
				label: "Go",
				url: "https://x.test/go",
				align: "left",
				full: false,
				color: "#4f46e5",
			},
			{
				type: "text",
				html: `<p>Read <a href="https://x.test/more">the rest</a>, please</p>`,
				align: "left",
			},
		]);
	});

	it("names everything it leaves out", () => {
		const { blocks, skipped } = bring(
			`<div style="display:none">Three nights for two &#847;&zwnj;&nbsp;</div>
			<img src="https://x.test/o" width="1" height="1">
			<img src="/images/logo.png" alt="Logo">
			<video src="https://x.test/v.mp4"></video>
			<p><a href="{{ booking_url }}">Your booking</a></p>
			<a class="btn" href="{{ unsubscribe }}">Leave</a>`,
		);
		expect(plain(blocks)).toEqual([
			{ type: "text", html: "<p>Your booking</p>", align: "left" },
			{ type: "button", label: "Leave", url: "", align: "left", full: false, color: null },
		]);
		expect(skipped).toEqual([
			"Hidden text “Three nights for two”",
			"A tracking image",
			"An image without a web address “Logo” (/images/logo.png)",
			"A video",
			"The link on “Your booking” ({{ booking_url }})",
			"The link on the button “Leave” ({{ unsubscribe }})",
		]);
	});

	it("reads broken markup without losing words", () => {
		const { blocks } = bring(
			`<p>one<p>two <div>three</div></section> 5 < 6 & more <ul><li>a<li>b</ul><td alt="x" bad">four`,
		);
		const text = htmlToText(JSON.stringify(blocks));
		for (const word of ["one", "two", "three", "5 < 6 & more", "- a", "- b", "four"])
			expect(text).toContain(word);
		// Never ends a tag inside a quoted value.
		expect(plain(bring(`<p title="a > b">kept</p>`).blocks)).toEqual([
			{ type: "text", html: "<p>kept</p>", align: "left" },
		]);
		expect(bring(`${"<div>".repeat(5000)}deep`).blocks).toHaveLength(1);
	});

	it("joins paragraphs instead of dropping what's past an email's 200 blocks", () => {
		const { blocks, skipped } = bring(
			Array.from({ length: 450 }, (_, i) => `<p>line ${i}</p>`).join(""),
		);
		expect(blocks.length).toBeLessThanOrEqual(200);
		expect(JSON.stringify(blocks)).toContain("line 449");
		expect(skipped).toEqual([]);
	});

	it("brings back every word of Mailroom's own designs", () => {
		for (const s of STARTERS) {
			const html = renderEmail(
				starterDoc(
					s.id,
					{ name: "Harbor Inn", logo: null },
					{ origin: "https://a.test" },
				) as never,
			);
			const words = (h: string) =>
				htmlToText(h.replace(/<a\b[^>]*>/g, "<a>"))
					.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
					.replace(/[\s·\-\u200b\u00a0]+/g, "");
			expect(words(renderEmail(bring(html).doc))).toBe(words(html));
		}
	});
});

describe("importing MJML", () => {
	it("maps a two-column section to a columns block and stacks three", () => {
		const { blocks, skipped, format } = bring(
			`<mjml><mj-head><mj-preview>Rates inside</mj-preview><mj-style>.a{}</mj-style></mj-head><mj-body>
				<mj-section><mj-column width="66%"><mj-text><h2>Winter</h2><p>From €90</p><p>a night</p></mj-text></mj-column>
				<mj-column width="34%"><mj-image src="https://x.test/a.jpg" width="100px" /></mj-column></mj-section>
				<mj-section><mj-column><mj-text align="right">One</mj-text></mj-column><mj-column><mj-text>Two</mj-text></mj-column><mj-column><mj-button href="https://x.test">Three</mj-button></mj-column></mj-section>
			</mj-body></mjml>`,
		);
		expect(format).toBe("mjml");
		expect(plain(blocks)).toMatchObject([
			{
				type: "columns",
				ratio: "2-1",
				columns: [
					[
						{ type: "heading", level: 2, html: "Winter" },
						{ type: "text", html: "<p>From €90</p><p>a night</p>" },
					],
					[{ type: "image", src: "https://x.test/a.jpg", width: 49, align: "center" }],
				],
			},
			{ type: "text", html: "<p>One</p>", align: "right" },
			{ type: "text", html: "<p>Two</p>" },
			{ type: "button", label: "Three", align: "center" },
		]);
		expect(skipped).toEqual([
			"The preview text “Rates inside”",
			"A row of 3 columns went one under the other",
		]);
	});

	it("keeps social links, tables and raw HTML, and what's written in tags it doesn't know", () => {
		const { blocks, skipped } = bring(
			`<mjml><mj-body><mj-section><mj-column>
				<mj-social><mj-social-element name="facebook" href="https://fb.test/h">Facebook</mj-social-element><mj-social-element name="x" href="https://x.test/h" /></mj-social>
				<mj-table><tr><td>Night</td><td>€90</td></tr></mj-table>
				<mj-raw><marquee>Hi</marquee></mj-raw>
				<mj-countdown>Ends Sunday</mj-countdown>
				<mj-include path="./footer.mjml" />
			</mj-column></mj-section></mj-body></mjml>`,
		);
		expect(plain(blocks)).toMatchObject([
			{
				type: "social",
				links: [
					{ label: "Facebook", url: "https://fb.test/h" },
					{ label: "X", url: "https://x.test/h" },
				],
			},
			{ type: "html", html: expect.stringContaining("<tr><td>Night</td><td>€90</td></tr>") },
			{ type: "html", html: "<marquee>Hi</marquee>" },
			{ type: "text", html: "<p>Ends Sunday</p>" },
		]);
		expect(skipped).toEqual([
			"A table stays as HTML",
			"Raw HTML stays as HTML",
			"<mj-countdown>, except for what's written in it",
			"An included file (./footer.mjml)",
		]);
	});
});
