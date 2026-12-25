/**
 * What's typed in the Inbox's search, understood: words, "phrases" and operators (from:ana,
 * is:unread, before:2026-03-01). Shared by the server (src/server/inbox-search.ts) and the browser,
 * which highlights the same words the server matched and suggests operators while typing.
 */

/** A word or phrase to find: its tokens in order, the last one maybe only started. */
export interface Term {
	tokens: string[];
	/** The last token is a beginning ("refu" finds refund). */
	prefix: boolean;
}

export const IS_VALUES = ["open", "snoozed", "resolved", "unread"] as const;
export type IsValue = (typeof IS_VALUES)[number];

export interface InboxQuery {
	terms: Term[];
	from: Term[];
	to: Term[];
	tags: string[];
	/** An inbox's name, address or id. */
	inboxes: string[];
	is: IsValue[];
	/** "me", "nobody" or part of a name. */
	assigned: string[];
	/** Days (YYYY-MM-DD), in the deployment's time zone: from `after` on, up to before `before`. */
	after: string | null;
	before: string | null;
	attachment: boolean;
	/** What couldn't be understood, said to the person. */
	problems: string[];
}

export const OPERATORS = [
	{ op: "from", hint: "Who wrote it", example: "from:ana" },
	{ op: "to", hint: "Who it went to", example: "to:support@acme.com" },
	{ op: "tag", hint: "With this tag", example: "tag:billing" },
	{ op: "inbox", hint: "In one inbox", example: 'inbox:"Support"' },
	{ op: "is", hint: "Open, snoozed, resolved or unread", example: "is:unread" },
	{ op: "assigned", hint: "Me, nobody or a name", example: "assigned:me" },
	{ op: "after", hint: "From this day on", example: "after:2026-03-01" },
	{ op: "before", hint: "Before this day", example: "before:2026-04-01" },
	{ op: "has", hint: "With a file", example: "has:attachment" },
] as const;
export type Operator = (typeof OPERATORS)[number]["op"];

/** Languages written without spaces: each character is a word, so any part is found. */
const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
/** A word's parts: each unspaced character, and what's between them. */
const PARTS = new RegExp(`${UNSPACED.source}|(?:(?!${UNSPACED.source}).)+`, "gsu");
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const spaced = (s: string) => s.replace(UNSPACED, " $& ");

/** Text as it's indexed: compatibility forms unified (full-width digits are digits). */
export const plain = (s: string) => spaced(s.normalize("NFKC"));

/** A word without case or accents. */
export const fold = (s: string) =>
	s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().normalize("NFC");

/** The words of a text, in order; only letters and digits, so none can be search syntax. */
export const tokensOf = (s: string) =>
	(plain(s).match(WORD) ?? []).filter((t) => /[\p{L}\p{N}]/u.test(t));

const term = (s: string, prefix: boolean): Term | null => {
	const tokens = tokensOf(s).slice(0, 12);
	if (!tokens.length) return null;
	// One letter alone would match a third of everything as a beginning.
	return { tokens, prefix: prefix && (tokens.length > 1 || (tokens[0]?.length ?? 0) > 1) };
};

/** One piece of the query: `op:value`, a word or a phrase, and where it is in the text. */
export interface Piece {
	op: Operator | null;
	value: string;
	quoted: boolean;
	/** The closing quote isn't typed yet. */
	open: boolean;
	start: number;
	end: number;
}

export function pieces(q: string): Piece[] {
	const out: Piece[] = [];
	for (const m of q.matchAll(/(?:([a-z]+):)?(?:["“”]([^"“”]*)(["“”]|$)|(\S+))/giu)) {
		const start = m.index ?? 0;
		const quoted = m[2] !== undefined;
		// `from:` with nothing after it yet.
		const waiting = /^([a-z]+):$/i.exec(m[4] ?? "")?.[1];
		const op = operator(m[1] ?? waiting);
		out.push({
			op,
			// What isn't an operator (https://…) is text.
			value: op ? (waiting ? "" : (m[2] ?? m[4] ?? "")) : m[0].replace(/["“”]/g, " "),
			quoted,
			open: quoted && !m[3],
			start,
			end: start + m[0].length,
		});
	}
	return out;
}

const operator = (s: string | undefined) => {
	const op = s?.toLowerCase();
	return op === "in" ? "inbox" : (OPERATORS.find((o) => o.op === op)?.op ?? null);
};

const pad = (n: number) => String(n).padStart(2, "0");
const day = (y: number, m: number, d: number) => {
	const at = new Date(Date.UTC(y, m - 1, d));
	return at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/** A day as it's typed: 2026-03-01, 2026/3/1, 2026-03, 2026, today, yesterday, or 7d, 2w, 3m, 1y ago. */
export function dayFrom(value: string, today: string): string | null {
	const v = value.trim().toLowerCase();
	const [ty, tm, td] = today.split("-").map(Number) as [number, number, number];
	const back = (days: number) =>
		new Date(Date.UTC(ty, tm - 1, td - days)).toISOString().slice(0, 10);
	if (v === "today") return today;
	if (v === "yesterday") return back(1);
	const ago = /^(\d{1,3})([dwmy])$/.exec(v);
	if (ago) {
		const n = Number(ago[1]);
		if (ago[2] === "d" || ago[2] === "w") return back(n * (ago[2] === "w" ? 7 : 1));
		return new Date(Date.UTC(ty, tm - 1 - n * (ago[2] === "y" ? 12 : 1), td))
			.toISOString()
			.slice(0, 10);
	}
	const m = /^(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?$/.exec(v);
	return m ? day(Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1)) : null;
}

export function parseQuery(q: string, today = new Date().toISOString().slice(0, 10)): InboxQuery {
	const out: InboxQuery = {
		terms: [],
		from: [],
		to: [],
		tags: [],
		inboxes: [],
		is: [],
		assigned: [],
		after: null,
		before: null,
		attachment: false,
		problems: [],
	};
	const bad = (text: string) => out.problems.push(text);
	for (const p of pieces(q.slice(0, 500))) {
		const value = p.value.trim();
		if (!p.op) {
			const t = term(value, !p.quoted || p.open);
			if (t && out.terms.length < 16) out.terms.push(t);
			continue;
		}
		// Still being typed: nothing to narrow by yet.
		if (!value) continue;
		if (p.op === "from" || p.op === "to") {
			const t = term(value, !p.quoted || p.open);
			if (t) out[p.op].push(t);
		} else if (p.op === "tag") out.tags.push(value.toLowerCase());
		else if (p.op === "inbox") out.inboxes.push(value);
		else if (p.op === "assigned") out.assigned.push(value);
		else if (p.op === "is") {
			const v = IS_VALUES.find((x) => x === value.toLowerCase());
			if (v) out.is.push(v);
			else
				bad(
					`is:${value} isn't a filter: use is:open, is:snoozed, is:resolved or is:unread`,
				);
		} else if (p.op === "has") {
			if (/^(attachments?|files?)$/i.test(value)) out.attachment = true;
			else bad(`has:${value} isn't a filter: use has:attachment`);
		} else {
			const at = dayFrom(value, today);
			if (at) out[p.op] = at;
			else bad(`${p.op}:${value} isn't a date: write it as ${p.op}:2026-03-01 or ${p.op}:7d`);
		}
	}
	return out;
}

/** Whether it asks about messages (their words, people, dates or files), not only conversations. */
export const aboutMessages = (q: InboxQuery) =>
	q.terms.length + q.from.length + q.to.length > 0 || !!q.after || !!q.before || q.attachment;

/** Nothing in it to look for: only signs, or an operator still being typed. */
export const asksNothing = (q: InboxQuery) =>
	!aboutMessages(q) && !q.tags.length && !q.inboxes.length && !q.is.length && !q.assigned.length;

// ── Highlighting ───────────────────────────────────────────────────────────

export type Range = [start: number, end: number];

/** Where the terms are in a text: ranges in order, none overlapping. */
export function matches(text: string, terms: readonly Term[]): Range[] {
	if (!text || !terms.length) return [];
	const words: { at: number; end: number; w: string }[] = [];
	for (const m of text.matchAll(WORD))
		for (const part of m[0].matchAll(PARTS)) {
			const at = (m.index ?? 0) + (part.index ?? 0);
			words.push({ at, end: at + part[0].length, w: fold(part[0]) });
		}
	const wanted = terms.map((t) => ({ prefix: t.prefix, tokens: t.tokens.map(fold) }));
	const out: Range[] = [];
	for (let i = 0; i < words.length; i++)
		for (const t of wanted) {
			const last = t.tokens.length - 1;
			const hit = t.tokens.every((w, k) => {
				const have = words[i + k]?.w;
				return (
					have !== undefined && (k === last && t.prefix ? have.startsWith(w) : have === w)
				);
			});
			if (hit) out.push([words[i]?.at ?? 0, words[i + last]?.end ?? 0]);
		}
	out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	const merged: Range[] = [];
	for (const r of out) {
		const prev = merged.at(-1);
		if (prev && r[0] < prev[1]) prev[1] = Math.max(prev[1], r[1]);
		else merged.push([...r]);
	}
	return merged;
}

/** The words around the first match, on one line, with where the matches are in them. */
export function excerpt(
	text: string,
	terms: readonly Term[],
	max = 160,
): { text: string; highlights: Range[] } {
	const line = text.replace(/\s+/g, " ").trim();
	const all = matches(line, terms);
	// The stretch with the most matches in it, the first of those.
	let best = all[0];
	let most = 0;
	for (const r of all.slice(0, 200)) {
		const n = all.filter((x) => x[0] >= r[0] && x[1] <= r[0] + max - 40).length;
		if (n > most) [best, most] = [r, n];
	}
	// Near the beginning of what's shown: a list has room for a line or two.
	let from = best && best[1] > 60 ? Math.max(0, best[0] - 32) : 0;
	if (from > 0) {
		const space = line.indexOf(" ", from);
		if (space > 0 && space < (best?.[0] ?? 0)) from = space + 1;
	}
	let to = Math.min(line.length, from + max);
	if (to < line.length) {
		const space = line.lastIndexOf(" ", to);
		if (space > (best?.[1] ?? from)) to = space;
	}
	const cut = `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
	return { text: cut, highlights: matches(cut, terms) };
}

/** A text in pieces, the matching ones marked. */
export function marked(text: string, terms: readonly Term[]): { text: string; hit: boolean }[] {
	const out: { text: string; hit: boolean }[] = [];
	let at = 0;
	for (const [start, end] of matches(text, terms)) {
		if (start > at) out.push({ text: text.slice(at, start), hit: false });
		out.push({ text: text.slice(start, end), hit: true });
		at = end;
	}
	if (at < text.length) out.push({ text: text.slice(at), hit: false });
	return out;
}
