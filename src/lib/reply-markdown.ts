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

/** A piece of a chat line: text, **bold**, *italic*, or a link. */
export type ReplyPart =
	| { kind: "text" | "bold" | "italic"; text: string }
	| { kind: "link"; text: string; href: string };

/**
 * One regex for a line's inline formatting: [label](url), **bold**, *italic* (not inside words,
 * like 2*3*4) and bare http(s) links. No lookbehind: the chat widget's copy runs in old Safari.
 */
export const REPLY_PARTS =
	/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|(^|[^\w*])\*([^*\s][^*\n]*)\*(?![\w*])|(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/gm;

/** A chat line as parts to show in a pre-wrap bubble; "- " at a line's start becomes "• ". */
export function replyParts(raw: string): ReplyPart[] {
	const text = raw.replace(/^(\s*)-\s+/gm, "$1• ");
	const out: ReplyPart[] = [];
	const push = (p: ReplyPart) => {
		const prev = out.at(-1);
		if (p.kind === "text" && prev?.kind === "text") prev.text += p.text;
		else if (p.text) out.push(p);
	};
	let last = 0;
	for (const m of text.matchAll(REPLY_PARTS)) {
		const at = m.index ?? 0;
		push({ kind: "text", text: text.slice(last, at) });
		if (m[1] && m[2]) push({ kind: "link", text: m[1], href: m[2] });
		else if (m[3]) push({ kind: "bold", text: m[3] });
		else if (m[5]) {
			push({ kind: "text", text: m[4] ?? "" });
			push({ kind: "italic", text: m[5] });
		} else if (m[6]) push({ kind: "link", text: m[6], href: m[6] });
		last = at + m[0].length;
	}
	push({ kind: "text", text: text.slice(last) });
	return out;
}
