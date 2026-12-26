import {
	type Align,
	type Block,
	type ColumnsBlock,
	cleanRich,
	DEFAULT_THEME,
	type EmailDoc,
	type LeafBlock,
	newId,
	safeUrl,
	type Theme,
} from "./email-doc";

/**
 * Converts pasted MJML or email HTML into editable Mailroom EmailDoc blocks. Every piece of text
 * ends up in a block, wherever the markup had it (bare in a table cell, in a div, in a link around
 * a table); two columns side by side become a columns block. What has no block to become is listed
 * in `skipped`, so nothing goes missing without a word.
 * Pure & dependency-free so it runs in both the browser builder and server/CLI tools.
 */

// ── Markup to a tree ────────────────────────────────────────────────────────

type El = { tag: string; attrs: string; children: Node[]; start: number; end: number };
type Node = El | string;

const VOID = new Set(
	"area base br col embed hr img input link meta param source track wbr".split(" "),
);
/** Opening one of these ends a <p> left open. */
const ENDS_P = new Set("p div table ul ol h1 h2 h3 h4 h5 h6 blockquote hr pre section".split(" "));
const TABLE_PART = new Set(["td", "th", "tr", "tbody", "thead", "tfoot"]);
/** Deeper than any real email: past it elements stay siblings instead of nesting. */
const MAX_DEPTH = 250;

/** Where a tag that starts at `i` ends (its ">"), reading past any ">" in a quoted value. */
function tagEnd(src: string, i: number) {
	for (let k = i; k < src.length; k++) {
		if (src[k] === ">") return k;
		if (src[k] !== "=") continue;
		let q = k + 1;
		while (/\s/.test(src[q] ?? "")) q++;
		if (src[q] !== '"' && src[q] !== "'") continue;
		const close = src.indexOf(src[q] as string, q + 1);
		if (close > 0) k = close;
	}
	return -1;
}

/** A forgiving parser: unclosed tags end where a browser would end them, stray ends are ignored. */
function parse(src: string): El {
	const root: El = { tag: "", attrs: "", children: [], start: 0, end: src.length };
	const stack = [root];
	const top = () => stack[stack.length - 1] as El;
	/** Closes the nearest open `tags`, unless one of `walls` is in between. */
	const close = (tags: Set<string>, walls: Set<string>, at: number) => {
		for (let k = stack.length - 1; k > 0; k--) {
			const tag = (stack[k] as El).tag;
			if (tags.has(tag)) {
				for (const el of stack.splice(k)) el.end = at;
				return;
			}
			if (walls.has(tag)) return;
		}
	};
	const TABLE = new Set(["table"]);
	const CELL = new Set(["table", "td", "th"]);
	let i = 0;
	while (i < src.length) {
		const lt = src.indexOf("<", i);
		if (lt < 0) break;
		if (lt > i) top().children.push(src.slice(i, lt));
		const m = /^<(\/?)([a-z][\w:-]*)/i.exec(src.slice(lt, lt + 64));
		if (!m) {
			// <!doctype>, <![if …]>, <?xml ?>; any other "<" is text.
			const end = /^<[!?]/.test(src.slice(lt, lt + 2)) ? src.indexOf(">", lt) : -1;
			if (end < 0) top().children.push("&lt;");
			i = end < 0 ? lt + 1 : end + 1;
			continue;
		}
		const end = tagEnd(src, lt + m[0].length);
		if (end < 0) {
			top().children.push(`&lt;${src.slice(lt + 1)}`);
			i = src.length;
			break;
		}
		i = end + 1;
		const tag = (m[2] as string).toLowerCase();
		if (m[1]) {
			const walls = tag === "table" ? new Set<string>() : TABLE_PART.has(tag) ? TABLE : CELL;
			close(new Set([tag]), walls, i);
			continue;
		}
		const attrs = src.slice(lt + m[0].length, end);
		if (tag === "li") close(new Set(["li"]), new Set(["ul", "ol", ...CELL]), lt);
		else if (tag === "td" || tag === "th") close(new Set(["td", "th"]), TABLE, lt);
		else if (tag === "tr") close(new Set(["tr"]), TABLE, lt);
		else if (tag === "tbody" || tag === "tfoot" || tag === "thead")
			close(new Set(["tbody", "tfoot", "thead"]), TABLE, lt);
		else if (ENDS_P.has(tag)) close(new Set(["p"]), CELL, lt);
		const el: El = { tag, attrs, children: [], start: lt, end: i };
		top().children.push(el);
		// Not on a link: <a href=https://x.test/> is an address that ends in "/".
		const closed = VOID.has(tag) || (attrs.endsWith("/") && tag !== "a");
		if (!closed && stack.length < MAX_DEPTH) stack.push(el);
	}
	if (i < src.length) top().children.push(src.slice(i));
	for (const el of stack) el.end = src.length;
	return root;
}

// ── Reading elements ────────────────────────────────────────────────────────

const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: "\u00a0",
	zwnj: "\u200c",
	zwj: "\u200d",
	shy: "\u00ad",
};
const decode = (s: string) =>
	s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
		if (name) {
			const key = name.toLowerCase();
			return Object.hasOwn(NAMED, key) ? (NAMED[key] as string) : whole;
		}
		const n = dec ? Number(dec) : Number.parseInt(hex, 16);
		return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
	});

function rawAttr(attrs: string, name: string) {
	const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(
		attrs,
	);
	return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
}
const attr = (el: El, name: string) => decode(rawAttr(el.attrs, name));

/** A property of an element's style attribute, lowercase. */
function css(el: El, name: string) {
	const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i").exec(attr(el, "style"));
	return (m?.[1] ?? "").trim().toLowerCase();
}

function hexOf(s: string): string | null {
	const m = /#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(s);
	if (m) {
		const h = (m[1] as string).toLowerCase();
		return h.length === 3 ? `#${[...h].map((c) => c + c).join("")}` : `#${h}`;
	}
	const rgb = /rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i.exec(s);
	if (!rgb) return null;
	return `#${rgb
		.slice(1)
		.map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0"))
		.join("")}`;
}

/** The color behind an element, if it has one. */
const fillOf = (el: El) =>
	hexOf(css(el, "background-color")) ??
	hexOf(css(el, "background")) ??
	hexOf(attr(el, "bgcolor"));

function alignOf(el: El, inherited: Align): Align {
	if (el.tag === "center") return "center";
	// align on a table places the table itself, not the text in it.
	const v = css(el, "text-align") || (el.tag === "table" ? "" : attr(el, "align").toLowerCase());
	return v === "center" || v === "right" || v === "left" ? v : inherited;
}

/** An element's width in pixels, of a container `of` pixels wide; null when it doesn't say. */
function widthOf(el: El, of: number): number | null {
	const per = /mj-column-per-(\d+)/.exec(attr(el, "class"));
	if (per) return (of * Number(per[1])) / 100;
	for (const v of [css(el, "width"), attr(el, "width"), css(el, "max-width")]) {
		const m = /^([\d.]+)(px|%)?$/.exec(v);
		if (m) return m[2] === "%" ? (of * Number(m[1])) / 100 : Number(m[1]);
	}
	return null;
}

/** Room some way around: "12px 20px", not "0". */
const padded = (el: El) =>
	/[1-9]/.test(
		["", "-top", "-left", "-bottom", "-right"].map((s) => css(el, `padding${s}`)).join(),
	);

const isEl = (n: Node): n is El => typeof n !== "string";
const words = (n: Node): string =>
	isEl(n) ? (n.tag === "br" ? " " : n.children.map(words).join("")) : decode(n);
/** An element's text on one line. */
const textOf = (n: Node) => words(n).replace(/\s+/g, " ").trim();
/** The characters that pad a preview text and show as nothing. */
const INVISIBLE = /\u00ad|\u034f|[\u200b-\u200f]|\u2060|\ufeff/g;
const blank = (s: string) => !s.replace(INVISIBLE, "").trim();
const some = (el: El, is: (x: El) => boolean): boolean =>
	el.children.some((c) => isEl(c) && (is(c) || some(c, is)));
const short = (s: string, max = 60) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

const INLINE = new Set(
	"a abbr b big br cite code del em font i ins kbd label mark q s small span strike strong sub sup time tt u var wbr o:p".split(
		" ",
	),
);
/** Nothing in it but words and their formatting. */
const inlineOnly = (el: El) => !some(el, (x) => !INLINE.has(x.tag));
const RICH = new Set([...INLINE, "p", "div", "ul", "ol", "li"]);

const isHidden = (el: El) =>
	css(el, "display") === "none" ||
	css(el, "visibility") === "hidden" ||
	/^0(px)?$/.test(css(el, "max-height"));

/** A 1×1 image that tells the sender the email was opened. */
function isPixel(el: El) {
	const [w, h] = [widthOf(el, 600), Number.parseInt(attr(el, "height"), 10)];
	if ((w !== null && w <= 2) || h <= 2) return true;
	return w === null && /pixel|track|open\.gif|1x1/i.test(attr(el, "src"));
}

/** Something a reader would see: words, an image, a line. */
const hasContent = (el: El): boolean =>
	!isHidden(el) &&
	(!blank(textOf(el)) ||
		some(
			el,
			(x) => (x.tag === "img" && !isPixel(x)) || x.tag === "hr" || UNSUPPORTED.has(x.tag),
		));

/** What email inboxes don't show, or blocks can't: named in `skipped`. */
const UNSUPPORTED = new Map([
	["video", "A video"],
	["audio", "An audio player"],
	["iframe", "An embedded page"],
	["object", "An embedded object"],
	["embed", "An embedded object"],
	["canvas", "A drawing"],
	["svg", "An SVG drawing"],
	["input", "A form field"],
	["select", "A form field"],
	["textarea", "A form field"],
	["mj-include", "An included file"],
]);

// ── The tree to blocks ──────────────────────────────────────────────────────

/** What an element passes on to what's in it. */
type Ctx = {
	align: Align;
	/** Pixels across, for image widths and column ratios. */
	width: number;
	/** The link around it. */
	href?: string;
	heading?: 1 | 2 | 3;
	/** In a column already: columns hold no columns. */
	column?: boolean;
	/** The color of a cell that is a button, around its link. */
	fill?: string | null;
	bg?: string | null;
};

class Importer {
	readonly notes = new Map<string, number>();
	constructor(private readonly src: string) {}

	private note(what: string) {
		this.notes.set(what, (this.notes.get(what) ?? 0) + 1);
	}

	/** An address a block can use, or "" (and a note: a relative path, a merge tag, javascript:). */
	private url(raw: string, what: string) {
		const url = safeUrl(raw);
		if (!url && raw && !raw.startsWith("#")) this.note(`${what} (${short(raw)})`);
		return url;
	}

	/** Inline markup as the editor's rich text keeps it: bold set in a style counts too. */
	private inline(n: Node): string {
		if (!isEl(n)) return n.replace(/\s+/g, " ");
		if (n.tag === "br") return "<br>";
		const inner = n.children.map((c) => this.inline(c)).join("");
		if (n.tag === "a") {
			const href = this.url(attr(n, "href"), `The link on “${short(textOf(n), 40)}”`);
			return href ? `<a href="${escapeAttr(href)}">${inner}</a>` : inner;
		}
		if (/^(p|div|ul|ol|li|b|strong|i|em|u|s|strike|del)$/.test(n.tag))
			return `<${n.tag}>${inner}</${n.tag}>`;
		const bold = /^(bold|bolder|[6-9]00)$/.test(css(n, "font-weight"));
		const italic = css(n, "font-style") === "italic";
		const styled = italic && !blank(inner) ? `<em>${inner}</em>` : inner;
		return bold && !blank(inner) ? `<strong>${styled}</strong>` : styled;
	}

	private isButton(a: El, ctx: Ctx) {
		if (a.tag !== "a" || blank(textOf(a))) return false;
		return (
			!!ctx.fill ||
			!!fillOf(a) ||
			/btn|button|cta/i.test(attr(a, "class")) ||
			(padded(a) && /[1-9]/.test(css(a, "border")))
		);
	}

	private button(el: El, ctx: Ctx): Block {
		const label = short(textOf(el), 200);
		const href = attr(el, "href");
		if (!href) this.note(`The button “${short(label, 40)}” has no link yet`);
		return {
			id: newId(),
			type: "button",
			label,
			url: this.url(href, `The link on the button “${short(label, 40)}”`),
			align: ctx.align,
			full: css(el, "width") === "100%" || attr(el, "width") === "100%",
			color: fillOf(el) ?? ctx.fill ?? null,
		};
	}

	private image(el: El, ctx: Ctx, align = ctx.align): Block | null {
		const alt = attr(el, "alt");
		if (isPixel(el)) {
			this.note("A tracking image");
			return null;
		}
		const src = safeUrl(attr(el, "src"));
		if (!src) {
			this.note(
				`An image without a web address${alt ? ` “${short(alt, 40)}”` : ""} (${short(attr(el, "src") || "none")})`,
			);
			return null;
		}
		const width = widthOf(el, ctx.width);
		const own = attr(el, "href");
		return {
			id: newId(),
			type: "image",
			src,
			alt,
			href: own ? this.url(own, "The link on an image") : (ctx.href ?? ""),
			width: width ? Math.min(100, Math.max(10, Math.round((width / ctx.width) * 100))) : 100,
			align,
		};
	}

	/** Words written so far as a text (or heading) block. */
	private words(html: string, ctx: Ctx): Block | null {
		let rich = cleanRich(html)
			.replace(/^(\s|<br>)+|(\s|<br>)+$/g, "")
			.replace(/\s*<br>\s*/g, "<br>");
		if (blank(decode(rich.replace(/<[^>]+>/g, "")))) return null;
		if (ctx.href && !/<a /.test(rich)) rich = `<a href="${escapeAttr(ctx.href)}">${rich}</a>`;
		// A saved heading holds 2,000 characters: longer ones are text.
		if (ctx.heading && rich.length <= 2000)
			return {
				id: newId(),
				type: "heading",
				level: ctx.heading,
				html: rich,
				align: ctx.align,
			};
		return {
			id: newId(),
			type: "text",
			html: /^<(p|ul|ol)\b/.test(rich) ? rich : `<p>${rich}</p>`,
			align: ctx.align,
		};
	}

	/** Everything in a list of nodes, in order. */
	flow(nodes: Node[], ctx: Ctx): Block[] {
		const els = nodes.filter(isEl).filter((e) => e.tag !== "br" && hasContent(e));
		const loose = nodes.some((n) => !isEl(n) && !blank(decode(n)));
		if (els.length > 1 && !loose && els.every((e) => this.isColumn(e, ctx)))
			return this.columns(els, ctx);
		const out: Block[] = [];
		let run = "";
		const flush = () => {
			const b = this.words(run, ctx);
			if (b) out.push(b);
			run = "";
		};
		for (const n of nodes) {
			if (!isEl(n)) run += this.inline(n);
			else if (isHidden(n)) {
				const text = textOf(n).replace(INVISIBLE, "");
				if (!blank(text)) this.note(`Hidden text “${short(text.trim())}”`);
			} else if (this.isButton(n, ctx) && inlineOnly(n)) {
				flush();
				out.push(this.button(n, ctx));
			} else if (INLINE.has(n.tag) && inlineOnly(n) && !some(n, (x) => this.isButton(x, ctx)))
				run += this.inline(n);
			else {
				flush();
				out.push(...this.block(n, ctx));
			}
		}
		flush();
		return out;
	}

	/** Side by side with its neighbors, set with divs or aligned tables instead of cells. */
	private isColumn(el: El, ctx: Ctx) {
		if (el.tag !== "div" && el.tag !== "table") return false;
		const width = widthOf(el, ctx.width);
		if (width !== null && width > ctx.width * 0.8) return false;
		return (
			/mj-column-per-/.test(attr(el, "class")) ||
			(width !== null &&
				(/^(inline-block|table-cell|inline-table)$/.test(css(el, "display")) ||
					/^(left|right)$/.test(css(el, "float")) ||
					(el.tag === "table" && /^(left|right)$/i.test(attr(el, "align")))))
		);
	}

	/** Two elements side by side as a columns block; more than two one under another. */
	private columns(els: El[], ctx: Ctx): Block[] {
		const widths = els.map((e) => widthOf(e, ctx.width));
		const inside = (el: El, width: number, column: boolean) =>
			this.flow(this.contents(el), {
				...ctx,
				...this.cell(el, ctx),
				width,
				column: column || ctx.column,
			});
		if (els.length !== 2 || ctx.column) {
			if (els.length === 2) this.note("Columns inside a column went one under the other");
			else this.note(`A row of ${els.length} columns went one under the other`);
			return els.flatMap((e, i) => inside(e, widths[i] ?? ctx.width / els.length, false));
		}
		const [a, b] = widths as [number | null, number | null];
		const share = a && b ? a / (a + b) : a ? a / ctx.width : b ? 1 - b / ctx.width : 0.5;
		const sides = els.map(
			(e, i) =>
				compact(
					inside(e, ctx.width * (i ? 1 - share : share), true),
					MAX_IN_COLUMN,
				) as LeafBlock[],
		) as ColumnsBlock["columns"];
		if (!sides[0].length || !sides[1].length) return sides.flat();
		if (sides.some((s) => s.length > MAX_IN_COLUMN)) {
			this.note("Two long columns went one under the other");
			return sides.flat();
		}
		return [
			{
				id: newId(),
				type: "columns",
				ratio: share < 0.42 ? "1-2" : share > 0.58 ? "2-1" : "1-1",
				columns: sides,
			},
		];
	}

	/** A table used as a column stands for its rows; anything else for what's in it. */
	private contents(el: El): Node[] {
		return el.tag === "table" ? [{ ...el, attrs: "" }] : el.children;
	}

	/** What a cell or a box passes on, and a note about a picture behind it. */
	private cell(el: El, ctx: Ctx): Partial<Ctx> {
		if (
			/url\(/i.test(attr(el, "style")) ||
			attr(el, "background") ||
			attr(el, "background-url")
		)
			this.note("A background image");
		const fill = fillOf(el);
		const links = fill || ctx.fill ? all(el, (x) => x.tag === "a") : [];
		const link = links.length === 1 ? (links[0] as El) : null;
		const sole = link && textOf(link) === textOf(el) && !some(el, (x) => x.tag === "img");
		const round = [el, link].some((x) => x && /[1-9]/.test(css(x, "border-radius")));
		return {
			align: alignOf(el, ctx.align),
			fill: !sole ? null : fill && (round || padded(link)) ? fill : (ctx.fill ?? null),
		};
	}

	private table(el: El, ctx: Ctx): Block[] {
		const rows: El[] = [];
		const out: Block[] = [];
		const outer: Ctx = { ...ctx, ...this.cell(el, ctx) };
		for (const c of el.children) {
			if (!isEl(c)) {
				if (!blank(decode(c))) out.push(...this.flow([c], outer));
			} else if (c.tag === "tr") rows.push(c);
			else if (/^(tbody|thead|tfoot)$/.test(c.tag))
				rows.push(...c.children.filter(isEl).filter((r) => r.tag === "tr"));
			else out.push(...this.flow([c], outer));
		}
		const cells = rows.map((r) =>
			r.children
				.filter(isEl)
				.filter((c) => (c.tag === "td" || c.tag === "th") && hasContent(c)),
		);
		if (isData(el, cells)) {
			this.note(`A table of ${rows.length} rows stays as HTML`);
			out.push({ id: newId(), type: "html", html: this.src.slice(el.start, el.end) });
			return out;
		}
		for (const [i, row] of cells.entries()) {
			if (isHidden(rows[i] as El)) {
				this.flow([{ ...(rows[i] as El), tag: "div" }], outer);
				continue;
			}
			const own: Ctx = { ...outer, ...this.cell(rows[i] as El, outer) };
			// Text a broken table has outside its cells.
			const stray = (rows[i] as El).children.filter(
				(c) => !isEl(c) || (c.tag !== "td" && c.tag !== "th"),
			);
			out.push(...this.flow(stray, own));
			// Cells only there for tracking or hidden text still get their note.
			for (const c of (rows[i] as El).children)
				if (isEl(c) && !row.includes(c)) this.flow([{ ...c, tag: "div" }], own);
			const icons = row.length > 1 ? this.icons(row) : null;
			if (icons) out.push({ id: newId(), type: "social", align: own.align, links: icons });
			else if (row.length > 1) out.push(...this.columns(row, own));
			else for (const c of row) out.push(...this.block(c, own));
		}
		return out;
	}

	/** A row of small linked pictures (social icons): links named by their descriptions. */
	private icons(row: El[]) {
		const links = row.map((c) => {
			const imgs = all(c, (x) => x.tag === "img" && !isPixel(x));
			const a = all(c, (x) => x.tag === "a")[0];
			const img = imgs[0];
			if (imgs.length !== 1 || !img || !a || !blank(textOf(c))) return null;
			const label = attr(img, "alt").trim();
			const url = safeUrl(attr(a, "href"));
			return label && url && (widthOf(img, 600) ?? 600) <= 64
				? { label: label.slice(0, 60), url }
				: null;
		});
		if (links.length > 12 || links.some((l) => !l)) return null;
		this.note("A row of icons became links with their names");
		return links as { label: string; url: string }[];
	}

	private block(el: El, ctx: Ctx): Block[] {
		const { tag } = el;
		if (tag.startsWith("mj-")) return this.mjml(el, ctx);
		const missing = UNSUPPORTED.get(tag);
		if (missing) {
			this.note(missing);
			return tag === "object" ? this.flow(el.children, ctx) : [];
		}
		if (tag === "hr") return [{ id: newId(), type: "divider" }];
		if (tag === "img") {
			const b = this.image(el, ctx);
			return b ? [b] : [];
		}
		if (tag === "table") return this.table(el, ctx);
		const inner: Ctx = { ...ctx, ...this.cell(el, ctx) };
		if (tag === "button") return blank(textOf(el)) ? [] : [this.button(el, inner)];
		const h = /^h([1-6])$/.exec(tag);
		if (h) inner.heading = Math.min(3, Number(h[1])) as 1 | 2 | 3;
		if (tag === "a") {
			const href = this.url(attr(el, "href"), "The link on an image");
			if (href) inner.href = href;
		}
		const rich = !some(el, (x) => !RICH.has(x.tag) || this.isButton(x, inner));
		if (rich && (tag === "ul" || tag === "ol" || tag === "blockquote")) {
			const b = this.words(
				tag === "blockquote"
					? el.children.map((c) => this.inline(c)).join("")
					: this.inline(el),
				{ ...inner, heading: undefined },
			);
			if (b?.type !== "text") return [];
			return tag === "blockquote" ? [{ id: b.id, type: "quote", html: b.html }] : [b];
		}
		if (tag === "pre")
			return this.flow(
				el.children.flatMap((c): Node[] =>
					isEl(c)
						? [c]
						: c.split("\n").flatMap((line, i) => (i ? [{ ...BR }, line] : [line])),
				),
				inner,
			);
		return this.flow(el.children, inner);
	}

	private mjml(el: El, ctx: Ctx): Block[] {
		const { tag } = el;
		const bg = hexOf(attr(el, "container-background-color"));
		const own = (b: Block | null) => (b ? [bg ? { ...b, bg } : b] : []);
		// MJML centers buttons, images and links unless told otherwise; text goes left.
		const centered = alignOf(el, "center");
		const missing = UNSUPPORTED.get(tag);
		if (missing) {
			this.note(`${missing} (${attr(el, "path") || tag})`);
			return [];
		}
		switch (tag) {
			case "mj-head": {
				const preview = all(el, (x) => x.tag === "mj-preview")[0];
				if (preview && !blank(textOf(preview)))
					this.note(`The preview text “${short(textOf(preview))}”`);
				return [];
			}
			case "mj-section": {
				this.cell(el, ctx);
				const columns = el.children
					.flatMap((c) => (isEl(c) && c.tag === "mj-group" ? c.children : [c]))
					.filter(isEl)
					.filter((c) => c.tag !== "mj-column" || c.children.some(isEl));
				if (columns.length > 1 && columns.every((c) => c.tag === "mj-column"))
					return this.columns(columns, ctx);
				return this.flow(el.children, ctx);
			}
			case "mj-text":
				return compact(
					this.flow(el.children, { ...ctx, align: alignOf(el, "left") }),
					1,
				).map((b) => (bg ? { ...b, bg } : b));
			case "mj-button": {
				const b = this.button(el, { ...ctx, align: centered, fill: null }) as Extract<
					Block,
					{ type: "button" }
				>;
				return own({
					...b,
					label: b.label || "Read more",
					color: hexOf(attr(el, "background-color")),
				});
			}
			case "mj-image":
			case "mj-carousel-image":
				return own(this.image(el, ctx, centered));
			case "mj-divider":
				return own({ id: newId(), type: "divider" });
			case "mj-spacer": {
				const h = Number.parseInt(attr(el, "height"), 10);
				return own({
					id: newId(),
					type: "spacer",
					height: Number.isFinite(h) ? Math.min(160, Math.max(4, h)) : 24,
				});
			}
			case "mj-social":
			case "mj-navbar": {
				const links = all(el, (x) => /^mj-(social-element|navbar-link)$/.test(x.tag)).map(
					(x) => {
						const name = attr(x, "name").replace(/-noshare$/, "");
						const label =
							textOf(x) ||
							attr(x, "alt") ||
							name.replace(/^./, (c) => c.toUpperCase());
						return {
							label: label.slice(0, 60),
							url: this.url(attr(x, "href"), `The link on “${short(label, 40)}”`),
						};
					},
				);
				const named = links.filter((l) => l.label);
				return named.length
					? own({
							id: newId(),
							type: "social",
							align: centered,
							links: named.slice(0, 12),
						})
					: [];
			}
			case "mj-table":
			case "mj-raw": {
				const first = el.children[0];
				const last = el.children.at(-1);
				if (first === undefined || last === undefined || !hasContent(el)) return [];
				const inner = this.src
					.slice(el.start, el.end)
					.replace(/^<[^>]*>/, "")
					.replace(/<\/mj-(table|raw)\s*>\s*$/i, "")
					.trim();
				this.note(tag === "mj-table" ? "A table stays as HTML" : "Raw HTML stays as HTML");
				return own({
					id: newId(),
					type: "html",
					html:
						tag === "mj-table"
							? `<table width="100%" cellpadding="0" cellspacing="0" border="0">${inner}</table>`
							: inner,
				});
			}
			case "mj-accordion-title":
				return this.flow(el.children, { ...ctx, heading: 3 });
			case "mj-body":
			case "mj-wrapper":
			case "mj-hero":
			case "mj-group":
			case "mj-column":
			case "mj-accordion":
			case "mj-accordion-element":
			case "mj-accordion-text":
			case "mj-carousel":
				if (tag === "mj-accordion") this.note("An accordion shows open");
				if (tag === "mj-carousel") this.note("A carousel became its images");
				this.cell(el, ctx);
				return this.flow(el.children, ctx);
			default:
				this.note(`<${tag}>, except for what's written in it`);
				return this.flow(el.children, ctx);
		}
	}
}

const BR: El = { tag: "br", attrs: "", children: [], start: 0, end: 0 };
const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** Every element in one that `is` says yes to. */
function all(el: El, is: (x: El) => boolean): El[] {
	return el.children.filter(isEl).flatMap((c) => [...(is(c) ? [c] : []), ...all(c, is)]);
}

/**
 * A table that is one (an order's lines, a schedule), not the email's layout: a header, three or
 * more columns of words, or short pairs ("Total", "€120").
 */
function isData(el: El, cells: El[][]) {
	const rows = cells.filter((r) => r.length);
	if (rows.length < 2 || some(el, (x) => x.tag === "table" || x.tag === "img")) return false;
	if (rows.some((r) => r.some((c) => !inlineOnly(c) || some(c, (x) => padded(x) && !!fillOf(x)))))
		return false;
	return (
		some(el, (x) => x.tag === "th") ||
		rows.filter((r) => r.length > 2).length > 1 ||
		(rows.length > 2 &&
			rows.every((r) => r.length === 2 && r.every((c) => textOf(c).length <= 40)))
	);
}

/** As many blocks as a design (or one of its columns) keeps when it's saved. */
const MAX_BLOCKS = 200;
const MAX_IN_COLUMN = 20;

/** Past `max` blocks, text blocks next to each other become one. */
function compact(blocks: Block[], max: number): Block[] {
	if (blocks.length <= max) return blocks;
	const out: Block[] = [];
	for (const b of blocks) {
		const last = out.at(-1);
		if (
			last?.type === "text" &&
			b.type === "text" &&
			last.align === b.align &&
			last.bg === b.bg
		)
			out[out.length - 1] = { ...last, html: last.html + b.html };
		else out.push(b);
	}
	return out;
}

/**
 * Import MJML or HTML into a clean EmailDoc. Falls back to a single raw HTML block
 * if the markup has nothing a block can hold. `skipped` says what was left out or changed.
 */
export function importMarkupToEmailDoc(
	markup: string,
	baseTheme: Theme = DEFAULT_THEME,
): { doc: EmailDoc; format: "mjml" | "html"; count: number; skipped: string[] } {
	const isMjml = /<mj-(?:body|section|column|text|button|image|divider|spacer)\b/i.test(markup);
	const source = markup
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<(script|style|head|title|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
	const importer = new Importer(source);
	const blocks = compact(
		importer.flow(parse(source).children, {
			align: "left",
			width: baseTheme.width,
		}),
		MAX_BLOCKS,
	);
	const skipped = [...importer.notes].map(([what, n]) => (n > 1 ? `${what} (${n} times)` : what));
	if (blocks.length > MAX_BLOCKS)
		skipped.push(`The last ${blocks.length - MAX_BLOCKS} blocks: an email holds ${MAX_BLOCKS}`);
	const kept: Block[] = blocks.length
		? blocks.slice(0, MAX_BLOCKS)
		: markup.trim()
			? [{ id: newId(), type: "html", html: markup.trim().slice(0, 200_000) }]
			: [];
	return {
		doc: { version: 1, theme: baseTheme, blocks: kept },
		format: isMjml ? "mjml" : "html",
		count: kept.length,
		skipped,
	};
}
