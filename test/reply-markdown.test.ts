import { describe, expect, it } from "vitest";
import { REPLY_PARTS, replyMarkdownBlocks, replyParts } from "../src/lib/reply-markdown";
import widgetSource from "../src/server/chat-widget.js?raw";

describe("reply Markdown in chat bubbles", () => {
	it("shows bold, italics, links and bullets, and leaves the rest as text", () => {
		expect(replyParts("Add **Accounting**, *now*:\n- see [plans](https://x.test/p)")).toEqual([
			{ kind: "text", text: "Add " },
			{ kind: "bold", text: "Accounting" },
			{ kind: "text", text: ", " },
			{ kind: "italic", text: "now" },
			{ kind: "text", text: ":\n• see " },
			{ kind: "link", text: "plans", href: "https://x.test/p" },
		]);
	});

	it("finds italics and bare links at any line's start", () => {
		expect(replyParts("one\n*two*\nhttps://x.test/a.")).toEqual([
			{ kind: "text", text: "one\n" },
			{ kind: "italic", text: "two" },
			{ kind: "text", text: "\n" },
			{ kind: "link", text: "https://x.test/a", href: "https://x.test/a" },
			{ kind: "text", text: "." },
		]);
	});

	it("renders inline code, bold inline code, headings and fenced code blocks without mangling code", () => {
		const msg = [
			"### 1. Aplicar anticipo",
			"",
			"- Enviar **`amount`** en `POST /v1/advances/{id}/apply`",
			"",
			"```python",
			"# *not italic* and **not bold**",
			"x = 2 * 3",
			"",
			'payload = {"amount": 4}',
			"```",
			"",
			"Listo: https://fiscalisto.com/docs",
		].join("\n");

		expect(replyParts(msg)).toEqual([
			{ kind: "heading", level: 3, text: "1. Aplicar anticipo" },
			{ kind: "text", text: "• Enviar " },
			{ kind: "code", text: "amount", bold: true },
			{ kind: "text", text: " en " },
			{ kind: "code", text: "POST /v1/advances/{id}/apply" },
			{
				kind: "codeblock",
				lang: "python",
				text: '# *not italic* and **not bold**\nx = 2 * 3\n\npayload = {"amount": 4}',
			},
			{ kind: "text", text: "Listo: " },
			{
				kind: "link",
				text: "https://fiscalisto.com/docs",
				href: "https://fiscalisto.com/docs",
			},
		]);
	});

	it("leaves arithmetic, lone asterisks and non-http links alone", () => {
		for (const s of ["2*3*4", "a * b * c", "5 * 6", "[x](javascript:alert(1))", "<b>hi</b>"])
			expect(replyParts(s)).toEqual([{ kind: "text", text: s }]);
	});

	it("the widget parses with the same rules", () => {
		expect(widgetSource).toContain(`/${REPLY_PARTS.source}/gm;`);
	});

	it("translates every T(...) label in the widget to Spanish", () => {
		const esBlock = widgetSource.slice(
			widgetSource.indexOf("var ES = {"),
			widgetSource.indexOf("var ES_ERRORS = {"),
		);
		const keys = [...new Set([...widgetSource.matchAll(/\bT\("([^"]+)"\)/g)].map((m) => m[1]))];
		const missing = keys.filter(
			(k) => !esBlock.includes(`${JSON.stringify(k)}:`) && !esBlock.includes(`\t\t${k}:`),
		);
		expect(missing).toEqual([]);
	});
});

describe("reply Markdown in emails", () => {
	it("is nothing without Markdown, and escaped HTML with it", () => {
		expect(replyMarkdownBlocks("Plain\n\ntext")).toBeUndefined();
		expect(replyMarkdownBlocks("**Hi** <script>\n\n- a\n- b")).toBe(
			'<p style="margin:0 0 12px"><strong>Hi</strong> &lt;script&gt;</p><ul style="margin:0;padding-left:20px"><li>a</li><li>b</li></ul>',
		);
	});

	it("renders headings, inline code, fenced code blocks and ordered lists safely", () => {
		const html = replyMarkdownBlocks(
			[
				"### 1. Ejemplo",
				"",
				"Use **`amount`** con `POST /v1/advances`:",
				"",
				"```json",
				'{"a": "<script>"}',
				"```",
				"",
				"1. Primero",
				"2. Segundo",
			].join("\n"),
		);
		expect(html).toContain("<h3 ");
		expect(html).toContain("1. Ejemplo</h3>");
		expect(html).toContain("<strong><code ");
		expect(html).toContain(">amount</code></strong>");
		expect(html).toContain(">POST /v1/advances</code>");
		expect(html).toContain("<pre ");
		expect(html).toContain("<code>{&quot;a&quot;: &quot;&lt;script&gt;&quot;}</code></pre>");
		expect(html).toContain("<ol ");
		expect(html).toContain("<li>Primero</li><li>Segundo</li></ol>");
	});
});
