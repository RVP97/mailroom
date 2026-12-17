/**
 * The Markdown people (and the AI) write in replies: fenced ```code``` blocks, ### headings,
 * `inline code`, **bold**, *italic*, [label](url), bare links, and "- " / "1. " lists.
 * Everything else stays text; all HTML in the input is escaped first.
 */

const MARKDOWN =
	/(```[\s\S]*?```|^#{1,4}\s+\S|`[^`\n]+`|\*\*[^*\n]+\*\*|(^|[^\w*])\*[^*\s][^*\n]*\*(?![\w*])|\[[^\]]+\]\(https?:\/\/[^)]+\)|^\s*(?:-|\d+\.)\s+\S)/m;

const esc = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const CODE_STYLE =
	"font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:0.88em;background:#f3f4f6;padding:1px 5px;border-radius:4px";

const PRE_STYLE =
	"padding:12px 14px;background:#f4f5f7;border:1px solid #e5e7eb;border-radius:8px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:1.45;white-space:pre;color:#111827";

/** A piece of a chat line or block: text, inline formatting, heading, or fenced code block. */
export type ReplyPart =
	| { kind: "text" | "bold" | "italic"; text: string }
	| { kind: "code"; text: string; bold?: boolean }
	| { kind: "link"; text: string; href: string }
	| { kind: "heading"; level: number; text: string }
	| { kind: "codeblock"; text: string; lang?: string };

/**
 * One regex for a line's inline formatting: `code`, [label](url), **bold**, *italic* (not inside
 * words, like 2*3*4) and bare http(s) links. No lookbehind: the chat widget's copy runs in old
 * Safari.
 */
export const REPLY_PARTS =
	/`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|(^|[^\w*])\*([^*\s][^*\n]*)\*(?![\w*])|(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/gm;

const FENCE_RE = /^```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?:\r?\n|$)/gm;
const HEADING_RE = /^(#{1,4})\s+(.+?)\s*$/;

function pushBoldParts(raw: string, out: ReplyPart[], push: (p: ReplyPart) => void) {
	const codeRe = /`([^`\n]+)`/g;
	let last = 0;
	for (const m of raw.matchAll(codeRe)) {
		const at = m.index ?? 0;
		if (at > last) push({ kind: "bold", text: raw.slice(last, at) });
		if (m[1]) out.push({ kind: "code", text: m[1], bold: true });
		last = at + m[0].length;
	}
	if (last < raw.length) push({ kind: "bold", text: raw.slice(last) });
}

/** Inline parts only (no block-level fences or headings): used inside headings and paragraphs. */
export function inlineReplyParts(raw: string): ReplyPart[] {
	const out: ReplyPart[] = [];
	const push = (p: ReplyPart) => {
		const prev = out.at(-1);
		if (p.kind === "text" && prev?.kind === "text") prev.text += p.text;
		else if (p.text) out.push(p);
	};
	let last = 0;
	for (const m of raw.matchAll(REPLY_PARTS)) {
		const at = m.index ?? 0;
		push({ kind: "text", text: raw.slice(last, at) });
		if (m[1]) out.push({ kind: "code", text: m[1] });
		else if (m[2] && m[3]) push({ kind: "link", text: m[2], href: m[3] });
		else if (m[4]) pushBoldParts(m[4], out, push);
		else if (m[6]) {
			push({ kind: "text", text: m[5] ?? "" });
			push({ kind: "italic", text: m[6] });
		} else if (m[7]) push({ kind: "link", text: m[7], href: m[7] });
		last = at + m[0].length;
	}
	push({ kind: "text", text: raw.slice(last) });
	return out;
}

function inlineToHtml(raw: string): string {
	return inlineReplyParts(raw)
		.map((p) => {
			if (p.kind === "code") {
				const inner = `<code style="${CODE_STYLE}">${esc(p.text)}</code>`;
				return p.bold ? `<strong>${inner}</strong>` : inner;
			}
			if (p.kind === "bold") return `<strong>${esc(p.text)}</strong>`;
			if (p.kind === "italic") return `<em>${esc(p.text)}</em>`;
			if (p.kind === "link")
				return `<a href="${esc(p.href)}" style="color:#2563eb">${esc(p.text)}</a>`;
			return esc(p.text);
		})
		.join("");
}

type Block =
	| { kind: "codeblock"; text: string; lang?: string }
	| { kind: "heading"; level: number; text: string }
	| { kind: "ul"; items: string[] }
	| { kind: "ol"; items: string[] }
	| { kind: "p"; lines: string[] };

function parseBlocks(raw: string): Block[] {
	const out: Block[] = [];
	const lines = raw.replace(/\r\n/g, "\n").split("\n");
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] ?? "";
		if (!line.trim()) {
			i++;
			continue;
		}
		const fence = /^```([a-zA-Z0-9_+-]*)[ \t]*$/.exec(line);
		if (fence) {
			let end = -1;
			for (let j = i + 1; j < lines.length; j++) {
				if (/^```[ \t]*$/.test(lines[j] ?? "")) {
					end = j;
					break;
				}
			}
			if (end !== -1) {
				out.push({
					kind: "codeblock",
					text: lines.slice(i + 1, end).join("\n"),
					...(fence[1] ? { lang: fence[1] } : {}),
				});
				i = end + 1;
				continue;
			}
		}
		const heading = HEADING_RE.exec(line);
		if (heading?.[1] && heading[2]) {
			out.push({ kind: "heading", level: heading[1].length, text: heading[2] });
			i++;
			continue;
		}
		if (/^-\s+/.test(line.trim())) {
			const items: string[] = [];
			while (i < lines.length && /^-\s+/.test((lines[i] ?? "").trim())) {
				items.push((lines[i] ?? "").trim().replace(/^-\s+/, ""));
				i++;
			}
			out.push({ kind: "ul", items });
			continue;
		}
		if (/^\d+\.\s+/.test(line.trim())) {
			const items: string[] = [];
			while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
				items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
				i++;
			}
			out.push({ kind: "ol", items });
			continue;
		}
		const para: string[] = [];
		while (i < lines.length) {
			const cur = lines[i] ?? "";
			if (
				!cur.trim() ||
				/^```[a-zA-Z0-9_+-]*[ \t]*$/.test(cur) ||
				HEADING_RE.test(cur) ||
				/^-\s+/.test(cur.trim()) ||
				/^\d+\.\s+/.test(cur.trim())
			)
				break;
			para.push(cur);
			i++;
		}
		if (para.length) out.push({ kind: "p", lines: para });
		else i++;
	}
	return out;
}

/** The reply's blocks as HTML (paragraphs, headings, lists and code blocks), or undefined without Markdown. */
export function replyMarkdownBlocks(raw: string): string | undefined {
	if (!MARKDOWN.test(raw)) return undefined;
	const blocks = parseBlocks(raw);
	return blocks
		.map((block, i) => {
			const gap = i === blocks.length - 1 ? "0" : "0 0 12px";
			if (block.kind === "codeblock")
				return `<pre style="margin:${gap};${PRE_STYLE}"><code>${esc(block.text)}</code></pre>`;
			if (block.kind === "heading") {
				const size = block.level <= 2 ? 17 : 15;
				const top = i === 0 ? "0" : "14px";
				return `<h3 style="margin:${top} 0 6px;font-size:${size}px;font-weight:600;line-height:1.35;color:#111827">${inlineToHtml(block.text)}</h3>`;
			}
			if (block.kind === "ul") {
				const items = block.items.map((l) => `<li>${inlineToHtml(l)}</li>`).join("");
				return `<ul style="margin:${gap};padding-left:20px">${items}</ul>`;
			}
			if (block.kind === "ol") {
				const items = block.items.map((l) => `<li>${inlineToHtml(l)}</li>`).join("");
				return `<ol style="margin:${gap};padding-left:20px">${items}</ol>`;
			}
			return `<p style="margin:${gap}">${block.lines.map(inlineToHtml).join("<br>")}</p>`;
		})
		.join("");
}

/** An email reply's HTML body from its Markdown, or undefined when it has none. */
export function markdownToEmailHtml(raw: string): string | undefined {
	const blocks = replyMarkdownBlocks(raw);
	if (!blocks) return undefined;
	return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#18181b">${blocks}</div>`;
}

function appendTextSection(
	raw: string,
	out: ReplyPart[],
	trimLeading: boolean,
	trimTrailing: boolean,
) {
	let text = raw;
	if (trimLeading) text = text.replace(/^\r?\n+/, "");
	if (trimTrailing) text = text.replace(/\r?\n+$/, "");
	if (!text) return;

	const lines = text.split("\n");
	let buf: string[] = [];
	const flush = (stripTrail: boolean, stripLead: boolean) => {
		let chunk = buf.join("\n");
		buf = [];
		if (stripLead) chunk = chunk.replace(/^\r?\n+/, "");
		if (stripTrail) chunk = chunk.replace(/\r?\n+$/, "");
		if (!chunk) return;
		const bulleted = chunk.replace(/^(\s*)-\s+/gm, "$1• ");
		for (const p of inlineReplyParts(bulleted)) {
			const prev = out.at(-1);
			if (p.kind === "text" && prev?.kind === "text") prev.text += p.text;
			else out.push(p);
		}
	};

	let afterHeading = false;
	for (const line of lines) {
		const h = HEADING_RE.exec(line);
		if (h?.[1] && h[2]) {
			flush(true, afterHeading);
			out.push({ kind: "heading", level: h[1].length, text: h[2] });
			afterHeading = true;
		} else {
			buf.push(line);
		}
	}
	flush(false, afterHeading);
}

/** A chat message as parts to show in a pre-wrap bubble; fences, headings, inline code and "- " bullets included. */
export function replyParts(raw: string): ReplyPart[] {
	const normalized = raw.replace(/\r\n/g, "\n");
	const out: ReplyPart[] = [];
	FENCE_RE.lastIndex = 0;
	let last = 0;
	let hasFence = false;
	for (const m of normalized.matchAll(FENCE_RE)) {
		hasFence = true;
		const at = m.index ?? 0;
		if (at > last) {
			appendTextSection(normalized.slice(last, at), out, last > 0, true);
		}
		out.push({
			kind: "codeblock",
			text: m[2] ?? "",
			...(m[1] ? { lang: m[1] } : {}),
		});
		last = at + m[0].length;
	}
	if (last < normalized.length) {
		appendTextSection(normalized.slice(last), out, hasFence, false);
	}
	return out;
}
