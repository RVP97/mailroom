/**
 * The light Markdown people (and the AI) write in replies: **bold**, *italic*, [label](url) and
 * "- " bullet lists. Everything else stays text; all HTML in the input is escaped first.
 */

const MARKDOWN = /(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\(https?:\/\/[^)]+\)|^\s*-\s)/m;

const esc = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const inline = (line: string) =>
	esc(line)
		.replace(
			/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
			'<a href="$2" style="color:#2563eb">$1</a>',
		)
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/\*([^*]+)\*/g, "<em>$1</em>");

/** The reply's blocks as HTML (paragraphs and lists, no wrapper), or undefined without Markdown. */
export function replyMarkdownBlocks(raw: string): string | undefined {
	if (!MARKDOWN.test(raw)) return undefined;
	const blocks = raw
		.trim()
		.split(/\n\s*\n/)
		.filter((b) => b.trim());
	return blocks
		.map((block, i) => {
			const gap = i === blocks.length - 1 ? "0" : "0 0 12px";
			const lines = block.split("\n");
			if (lines.every((l) => /^-\s+/.test(l.trim()))) {
				const items = lines
					.map((l) => `<li>${inline(l.trim().replace(/^-\s+/, ""))}</li>`)
					.join("");
				return `<ul style="margin:${gap};padding-left:20px">${items}</ul>`;
			}
			return `<p style="margin:${gap}">${lines.map(inline).join("<br>")}</p>`;
		})
		.join("");
}

/** An email reply's HTML body from its Markdown, or undefined when it has none. */
export function markdownToEmailHtml(raw: string): string | undefined {
	const blocks = replyMarkdownBlocks(raw);
	if (!blocks) return undefined;
	return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#18181b">${blocks}</div>`;
}
