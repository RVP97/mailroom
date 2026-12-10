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

	it("leaves arithmetic, lone asterisks and non-http links alone", () => {
		for (const s of ["2*3*4", "a * b * c", "5 * 6", "[x](javascript:alert(1))", "<b>hi</b>"])
			expect(replyParts(s)).toEqual([{ kind: "text", text: s }]);
	});

	it("the widget parses with the same rules", () => {
		expect(widgetSource).toContain(`/${REPLY_PARTS.source}/gm;`);
	});
});

describe("reply Markdown in emails", () => {
	it("is nothing without Markdown, and escaped HTML with it", () => {
		expect(replyMarkdownBlocks("Plain\n\ntext")).toBeUndefined();
		expect(replyMarkdownBlocks("**Hi** <script>\n\n- a\n- b")).toBe(
			'<p style="margin:0 0 12px"><strong>Hi</strong> &lt;script&gt;</p><ul style="margin:0;padding-left:20px"><li>a</li><li>b</li></ul>',
		);
	});
});
