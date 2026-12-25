import { and, eq, inArray, sql } from "drizzle-orm";
import { batch, db, raw, schema } from "./db";
import { organizationOf } from "./org-aws";

/**
 * What the AI knows: published help articles, knowledge sources and saved replies, cut into pieces
 * under their headings (ai_chunks) and ranked for a question by BM25 (SQLite's FTS5,
 * ai_chunks_fts). It works the same with every AI provider.
 *
 * Nothing has to tell it that something changed: before each search, whatever was written since it
 * was last indexed is indexed again, and what was unpublished, deleted or belongs to another inbox
 * never comes back, because results are checked against the live rows.
 */

const ac = schema.aiChunks;
const ha = schema.helpArticles;
const ks = schema.aiKnowledgeSources;
const sr = schema.savedReplies;

export type KnowledgeKind = "article" | "source" | "saved";

/** One thing the AI can read: an article, a page of a source, or a saved reply. */
export type KnowledgeDoc = {
	kind: KnowledgeKind;
	/** The article's, source's or saved reply's id. */
	ref: string;
	title: string;
	/** null: nobody can open it. */
	url: string | null;
	/** Anyone can open `url`: a published article, or a page that was crawled from the web. */
	public: boolean;
	locale: string | null;
};
export type KnowledgeHit = KnowledgeDoc & { id: number; heading: string | null; text: string };

// ── Words ────────────────────────────────────────────────────────────────────

/** Little words of the languages people write in most: they'd match everything. */
const LITTLE = new Set(
	`a an and are as at be been but by can could did do does for from get had has have hello help hey hi how
	i if in into is it its just me my need no not of on or our please should so thank thanks that the their
	them then there these they this to us want was we were what when where which who why will with would you your
	al como con cual cuando de del donde el ella en es esta este gracias hay hola la las lo los me mi mis muy
	necesito o para pero por porque puedo que quiero se si sin sobre soy su sus tengo tiene un una y ya yo
	au aux avec bonjour ce cette comment dans des du est et il je le les ma mais merci mes mon ne nous ou par
	pas pour pourquoi quand que qui sur un une vos votre vous
	aber auf aus bei bitte danke das dem den der die ein eine einen er es fur hallo ich ihr ist kann mein mich
	mit nicht oder sie sind und von wann warum was wie wir wo zu zum
	ao com da das do dos e em eu meu minha na nas nao nos obrigado ola os ou pela pelo quero seu sua tem uma voce`.split(
		/\s+/,
	),
);

const CJK =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** Endings that say the same thing: orders → order, facturas → factura, policies → policy. */
function stem(w: string) {
	if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
	if (w.length > 5 && /(ss|sh|ch|x|z)es$/.test(w)) return w.slice(0, -2);
	if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
	return w;
}

/**
 * A text's words as they're indexed and searched: no accents, no capitals, plurals folded, and
 * languages written without spaces in pairs of letters.
 */
export function wordsIn(text: string): string[] {
	const out: string[] = [];
	for (const w of text
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		// Hangul comes apart in NFKD: put it back together.
		.normalize("NFC")
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)) {
		if (!w) continue;
		if (!CJK.test(w)) {
			out.push(stem(w));
			continue;
		}
		const letters = [...w];
		if (letters.length === 1) out.push(w);
		for (let i = 0; i + 1 < letters.length; i++) out.push(`${letters[i]}${letters[i + 1]}`);
	}
	return out;
}

/** The words of a question worth looking for, each once. */
export function searchWords(question: string, max = 32): string[] {
	const all = [...new Set(wordsIn(question))].filter((w) => w.length > 1);
	return all.filter((w) => !LITTLE.has(w)).slice(0, max);
}

// ── Pieces ───────────────────────────────────────────────────────────────────

export type Section = { heading: string | null; text: string };

const entities = (s: string) =>
	s
		.replace(/&nbsp;/gi, " ")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#0?39;|&apos;/gi, "'")
		.replace(/&amp;/gi, "&");

const plain = (html: string) =>
	entities(
		html
			.replace(/<li[^>]*>/gi, "\n- ")
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/(p|div|li|tr|section|article|table|ul|ol|blockquote|pre)>/gi, "\n")
			.replace(/<\/t[dh]>/gi, " | ")
			.replace(/<[^>]+>/g, " "),
	)
		.replace(/[ \t\u00a0]+/g, " ")
		.replace(/ ?\n ?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

/** An HTML page's words under each of its headings; what isn't the page (menus, scripts) left out. */
export function sectionsOfHtml(html: string): Section[] {
	const body = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(
			/<(script|style|noscript|svg|nav|footer|header|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi,
			" ",
		);
	const out: Section[] = [];
	let heading: string | null = null;
	let from = 0;
	for (const m of body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
		out.push({ heading, text: plain(body.slice(from, m.index)) });
		heading = plain(m[2] ?? "").replace(/\s+/g, " ") || null;
		from = (m.index ?? 0) + m[0].length;
	}
	out.push({ heading, text: plain(body.slice(from)) });
	return out.filter((s) => s.text);
}

/** Markdown's (or plain text's) words under each of its # headings. */
export function sectionsOfMarkdown(text: string): Section[] {
	const out: Section[] = [];
	let heading: string | null = null;
	let lines: string[] = [];
	let fenced = false;
	const close = () => {
		const body = lines.join("\n").trim();
		if (body) out.push({ heading, text: body });
		lines = [];
	};
	for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		const m = fenced ? null : /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
		if (m) {
			close();
			heading = m[1] ?? null;
		} else lines.push(line);
	}
	close();
	return out;
}

const PIECE = 1100;
const MAX_PIECES = 60;

/** Cuts long text at a paragraph, a line, a sentence or a word, whichever comes first near `max`. */
function cut(text: string, max: number): string[] {
	const out: string[] = [];
	let rest = text.trim();
	while (rest.length > max) {
		const head = rest.slice(0, max);
		const at = [
			head.lastIndexOf("\n\n"),
			head.lastIndexOf("\n"),
			Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! ")) + 1,
			head.lastIndexOf(" "),
		].find((i) => i > max * 0.5);
		const end = at ?? max;
		out.push(rest.slice(0, end).trim());
		rest = rest.slice(end).trim();
	}
	if (rest) out.push(rest);
	return out;
}

/**
 * Sections as pieces of about a thousand letters: long ones cut, and short ones that follow each
 * other joined (each keeps its heading in the text), so a piece says something on its own.
 */
export function piecesOf(sections: Section[]): Section[] {
	const out: Section[] = [];
	for (const s of sections)
		for (const text of cut(s.text, PIECE)) {
			const last = out.at(-1);
			const joined =
				s.heading && last?.heading !== s.heading ? `${s.heading}\n${text}` : text;
			if (last && last.text.length + joined.length + 2 <= PIECE * 0.7)
				last.text = `${last.text}\n\n${joined}`;
			else out.push({ heading: s.heading, text });
		}
	return out.slice(0, MAX_PIECES);
}

// ── The index ────────────────────────────────────────────────────────────────

type Doc = {
	org: string;
	kind: KnowledgeKind;
	ref: string;
	version: string;
	pieces: { title: string; locale?: string | null; url?: string | null; piece: Section }[];
};

/** An organization's id as one word of the index. */
const scopeWord = (id: string) => `o${id.toLowerCase().replace(/[^a-z0-9]/g, "")}`;

const FTS_OF = `DELETE FROM ai_chunks_fts WHERE rowid IN
	(SELECT id FROM ai_chunks WHERE organization_id = ? AND kind = ? AND ref_id = ?)`;

/** Writes one document over what was there, all or nothing: two at once leave one copy. */
async function index(d: Doc) {
	const pieces = d.pieces.length
		? d.pieces
		: [{ title: "", piece: { heading: null, text: "" }, locale: null, url: null }];
	await batch([
		raw(FTS_OF, d.org, d.kind, d.ref),
		db
			.delete(ac)
			.where(and(eq(ac.organization_id, d.org), eq(ac.kind, d.kind), eq(ac.ref_id, d.ref))),
		...pieces.flatMap((p, position) => [
			db.insert(ac).values({
				organization_id: d.org,
				kind: d.kind,
				ref_id: d.ref,
				version: d.version,
				position,
				locale: p.locale ?? null,
				title: p.title,
				heading: p.piece.heading?.slice(0, 200) ?? null,
				url: p.url ?? null,
				body: p.piece.text,
			}),
			raw(
				"INSERT INTO ai_chunks_fts (rowid, scope, title, body) VALUES (last_insert_rowid(), ?, ?, ?)",
				scopeWord(d.org),
				wordsIn(`${p.title} ${p.piece.heading ?? ""}`).join(" "),
				wordsIn(p.piece.text).join(" "),
			),
		]),
	]);
}

/** Documents looked for at a time, and at most per search: the rest are indexed by the next one. */
const PAGE = 20;
const MAX_DOCS = 200;

const notIndexed = (kind: KnowledgeKind, org: unknown, id: unknown, version: unknown) =>
	sql`NOT EXISTS (SELECT 1 FROM ${ac} WHERE ${ac.organization_id} = ${org} AND ${ac.kind} = ${kind}
		AND ${ac.ref_id} = ${id} AND ${ac.version} = ${version})`;

/** Indexes what was written since it was last indexed, and forgets what's gone. */
export async function syncKnowledge(brandId: string, orgId: string) {
	const [articles, saved, sources, gone] = await Promise.all([
		db
			.select()
			.from(ha)
			.where(
				and(
					eq(ha.organization_id, brandId),
					eq(ha.status, "published"),
					notIndexed("article", ha.organization_id, ha.id, ha.updated_at),
				),
			)
			.limit(MAX_DOCS),
		db
			.select()
			.from(sr)
			.where(
				and(
					eq(sr.organization_id, brandId),
					notIndexed("saved", sr.organization_id, sr.id, sr.updated_at),
				),
			)
			.limit(MAX_DOCS),
		db
			.select()
			.from(ks)
			.where(
				and(
					eq(ks.organization_id, orgId),
					notIndexed("source", ks.organization_id, ks.id, ks.updated_at),
				),
			)
			.limit(PAGE),
		db
			.selectDistinct({ org: ac.organization_id, kind: ac.kind, ref: ac.ref_id })
			.from(ac)
			.where(
				and(
					inArray(ac.organization_id, [...new Set([brandId, orgId])]),
					sql`NOT EXISTS (SELECT 1 FROM help_articles h WHERE h.id = ${ac.ref_id})`,
					sql`NOT EXISTS (SELECT 1 FROM ai_knowledge_sources k WHERE k.id = ${ac.ref_id})`,
					sql`NOT EXISTS (SELECT 1 FROM saved_replies s WHERE s.id = ${ac.ref_id})`,
				),
			)
			.limit(PAGE),
	]);
	const docs: Doc[] = [
		...articles.map((a) => {
			const languages = [
				{
					locale: a.locale || "en",
					title: a.title,
					about: a.description,
					html: a.html,
					text: a.text,
				},
				...Object.entries(a.translations ?? {}).map(([locale, t]) => ({
					locale,
					title: t.title || a.title,
					about: t.description ?? null,
					html: t.html,
					text: t.text,
				})),
			];
			return {
				org: brandId,
				kind: "article" as const,
				ref: a.id,
				version: a.updated_at,
				pieces: languages.flatMap((l) => {
					const sections = sectionsOfHtml(l.html);
					return piecesOf([
						...(l.about ? [{ heading: null, text: l.about }] : []),
						...(sections.length ? sections : [{ heading: null, text: l.text }]),
					]).map((piece) => ({ title: l.title, locale: l.locale, piece }));
				}),
			};
		}),
		...saved.map((s) => ({
			org: brandId,
			kind: "saved" as const,
			ref: s.id,
			version: s.updated_at,
			pieces: piecesOf([{ heading: null, text: s.text }]).map((piece) => ({
				title: s.name,
				piece,
			})),
		})),
	];
	for (const s of sources) {
		const chunks = await db
			.select()
			.from(schema.aiKnowledgeChunks)
			.where(eq(schema.aiKnowledgeChunks.source_id, s.id))
			.orderBy(sql`rowid`);
		docs.push({
			org: orgId,
			kind: "source",
			ref: s.id,
			version: s.updated_at,
			pieces: chunks.map((c) => ({
				title: c.title,
				url: c.url,
				piece: { heading: null, text: c.content },
			})),
		});
	}
	for (const g of gone)
		await batch([
			raw(FTS_OF, g.org, g.kind, g.ref),
			db
				.delete(ac)
				.where(
					and(eq(ac.organization_id, g.org), eq(ac.kind, g.kind), eq(ac.ref_id, g.ref)),
				),
		]);
	for (const d of docs) await index(d);
	return { indexed: docs.length, removed: gone.length };
}

// ── Search ───────────────────────────────────────────────────────────────────

type Row = typeof ac.$inferSelect;

/** What a brand's agent may read: its own published articles and saved replies, and the org's sources. */
const readable = (brandId: string, orgId: string, inboxId: string | null) => sql`(
	(${ac.kind} = 'article' AND ${ac.organization_id} = ${brandId} AND EXISTS (SELECT 1 FROM help_articles h JOIN help_centers c
		ON c.organization_id = h.organization_id AND c.enabled = 1
		WHERE h.id = ${ac.ref_id} AND h.organization_id = ${brandId} AND h.status = 'published'))
	OR (${ac.kind} = 'source' AND ${ac.organization_id} = ${orgId} AND EXISTS (SELECT 1 FROM ai_knowledge_sources k
		WHERE k.id = ${ac.ref_id} AND k.organization_id = ${orgId}))
	OR (${ac.kind} = 'saved' AND ${ac.organization_id} = ${brandId} AND EXISTS (SELECT 1 FROM saved_replies s
		WHERE s.id = ${ac.ref_id} AND s.organization_id = ${brandId}
		AND (s.inbox_id IS NULL OR s.inbox_id = ${inboxId})))
)`;

/** BM25 done here, for a SQLite without FTS5's own (the demo's). */
function rankHere(rows: Row[], words: string[]): Row[] {
	const docs = rows.map((r) => {
		const title = wordsIn(`${r.title} ${r.heading ?? ""}`);
		const all = [...title, ...title, ...title, ...wordsIn(r.body)];
		return { r, n: all.length, count: (w: string) => all.filter((x) => x === w).length };
	});
	const average = docs.reduce((n, d) => n + d.n, 0) / Math.max(1, docs.length);
	const rare = new Map(
		words.map((w) => {
			const n = docs.filter((d) => d.count(w)).length;
			return [w, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))];
		}),
	);
	return docs
		.map((d) => ({
			r: d.r,
			score: words.reduce((sum, w) => {
				const f = d.count(w);
				return (
					sum +
					((rare.get(w) ?? 0) * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * d.n) / average))
				);
			}, 0),
		}))
		.filter((x) => x.score > 0)
		.sort((a, b) => b.score - a.score)
		.map((x) => x.r);
}

const NO_FTS5 = /no such (function|module|table)|unable to use function/i;

async function ranked(
	scopes: string[],
	words: string[],
	where: ReturnType<typeof and>,
	limit: number,
): Promise<Row[]> {
	const any = (list: string[]) => list.map((w) => `"${w}"`).join(" OR ");
	const match = `{scope} : (${any(scopes.map(scopeWord))}) AND {title body} : (${any(words)})`;
	try {
		// The title counts most. bm25() is lower for better matches.
		return await db
			.select({
				id: ac.id,
				organization_id: ac.organization_id,
				kind: ac.kind,
				ref_id: ac.ref_id,
				version: ac.version,
				position: ac.position,
				locale: ac.locale,
				title: ac.title,
				heading: ac.heading,
				url: ac.url,
				body: ac.body,
			})
			.from(sql`ai_chunks_fts`)
			.innerJoin(ac, sql`${ac.id} = ai_chunks_fts.rowid`)
			.where(
				and(sql`ai_chunks_fts MATCH ${match}`, inArray(ac.organization_id, scopes), where),
			)
			.orderBy(sql`bm25(ai_chunks_fts, 0.0, 4.0, 1.0)`)
			.limit(limit);
	} catch (error) {
		const said = [error, (error as { cause?: unknown }).cause].map(String).join(" ");
		if (!NO_FTS5.test(said)) throw error;
		const rows = await db
			.select()
			.from(ac)
			.where(and(inArray(ac.organization_id, scopes), where))
			.limit(2000);
		return rankHere(rows, words).slice(0, limit);
	}
}

/**
 * The pieces that best answer a question, at most two of the same document. `kinds` narrows it.
 */
export async function searchKnowledge(
	brandId: string,
	question: string,
	o: { inboxId?: string | null; limit?: number; kinds?: KnowledgeKind[] } = {},
): Promise<KnowledgeHit[]> {
	const words = searchWords(question);
	if (!words.length) return [];
	const orgId = await organizationOf(brandId);
	await syncKnowledge(brandId, orgId);
	const limit = o.limit ?? 6;
	const rows = await ranked(
		[...new Set([brandId, orgId])],
		words,
		and(
			readable(brandId, orgId, o.inboxId ?? null),
			o.kinds ? inArray(ac.kind, o.kinds) : undefined,
		),
		limit * 5,
	);
	const { articleUrl, helpCenterOf } = await import("./help-center");
	const articles = [...new Set(rows.filter((r) => r.kind === "article").map((r) => r.ref_id))];
	const [center, slugs, crawled] = await Promise.all([
		articles.length ? helpCenterOf(brandId) : null,
		articles.length
			? db
					.select({ id: ha.id, slug: ha.slug, locale: ha.locale })
					.from(ha)
					.where(
						and(eq(ha.organization_id, brandId), inArray(ha.id, articles.slice(0, 90))),
					)
			: [],
		rows.some((r) => r.kind === "source")
			? db
					.select({ id: ks.id, kind: ks.kind })
					.from(ks)
					.where(
						and(
							eq(ks.organization_id, orgId),
							inArray(
								ks.id,
								[
									...new Set(
										rows
											.filter((r) => r.kind === "source")
											.map((r) => r.ref_id),
									),
								].slice(0, 90),
							),
						),
					)
			: [],
	]);
	const perDoc = new Map<string, number>();
	const out: KnowledgeHit[] = [];
	for (const r of rows) {
		const key = docKey({
			kind: r.kind as KnowledgeKind,
			ref: r.ref_id,
			url: r.url,
			locale: r.locale,
		});
		const n = perDoc.get(key) ?? 0;
		if (n >= 2) continue;
		perDoc.set(key, n + 1);
		const article = slugs.find((a) => a.id === r.ref_id);
		const url = article
			? articleUrl(center, article, r.locale === (article.locale || "en") ? null : r.locale)
			: r.url;
		out.push({
			id: r.id,
			kind: r.kind as KnowledgeKind,
			ref: r.ref_id,
			title: r.title,
			url,
			// A pasted guide's address is the team's own note: it may be an internal page.
			public:
				!!url &&
				(!!article ||
					["url", "sitemap"].includes(
						crawled.find((s) => s.id === r.ref_id)?.kind ?? "",
					)),
			locale: r.locale,
			heading: r.heading,
			text: r.body,
		});
		if (out.length >= limit) break;
	}
	return out;
}

export const docKey = (
	d: Pick<KnowledgeDoc, "kind" | "ref" | "locale"> & { url: string | null },
) =>
	d.kind === "source" ? `source:${d.ref}:${d.url ?? ""}` : `${d.kind}:${d.ref}:${d.locale ?? ""}`;

/** A document's whole text, if the brand's agent may still read it. */
export async function readKnowledge(
	brandId: string,
	d: KnowledgeDoc,
	o: { inboxId?: string | null; max?: number } = {},
): Promise<string | null> {
	const orgId = await organizationOf(brandId);
	const rows = await db
		.select({ heading: ac.heading, body: ac.body })
		.from(ac)
		.where(
			and(
				inArray(ac.organization_id, [...new Set([brandId, orgId])]),
				eq(ac.kind, d.kind),
				eq(ac.ref_id, d.ref),
				d.locale ? eq(ac.locale, d.locale) : undefined,
				d.kind === "source" ? sql`${ac.url} IS ${d.url}` : undefined,
				readable(brandId, orgId, o.inboxId ?? null),
			),
		)
		.orderBy(ac.position)
		.limit(MAX_PIECES);
	if (!rows.length) return null;
	return rows
		.map((r, i) =>
			r.heading && r.heading !== rows[i - 1]?.heading ? `## ${r.heading}\n${r.body}` : r.body,
		)
		.join("\n\n")
		.slice(0, o.max ?? 8000);
}
