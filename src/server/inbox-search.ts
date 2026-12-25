import { and, inArray, or, type SQL, sql } from "drizzle-orm";
import {
	aboutMessages,
	asksNothing,
	excerpt,
	fold,
	type InboxQuery,
	parseQuery,
	type Range,
	type Term,
} from "../lib/inbox-query";
import { maskDigits } from "../lib/permissions";
import {
	type ConversationFilter,
	type ConversationPage,
	conversationConds,
	conversationRows,
	has,
	named,
	stillClaimed,
	tagged,
	visible,
} from "./conversations";
import { chunk, db, raw, schema } from "./db";
import { type InboxActor, listInboxes, need } from "./inboxes";
import {
	brandToken,
	CODE,
	FILE_TOKEN,
	idAt,
	indexProgress,
	type MessageKind,
	splitCodes,
} from "./message-index";
import { dayOf, dayRange, iso } from "./time";

/**
 * Search in the Inbox: any word anyone wrote, with operators (src/lib/inbox-query.ts), over the
 * index src/server/message-index.ts keeps. `searchMessages` finds messages, `searchConversations`
 * the conversations they're in (the Inbox's list); both answer the newest first.
 *
 * Who finds what, on every query, whoever calls:
 * - Only messages of conversations the actor may see: conversations.ts `visible`, joined in the same
 *   query, as the conversation is now (its inbox, held, deleted, merged).
 * - An agent finds internal notes only if its credential may write them, and never a held message.
 * - Someone who sees digits as dots is never searched against runs of 4+ digits, and what's shown
 *   around a match is dotted before it's cut. Addresses are shown to everyone, so they're searchable.
 * - What's typed never reaches FTS5's syntax: only letters and digits go in, inside quotes.
 */

const c = schema.conversations;

/** A message search found, for lists: which one, and its words around the match. */
export interface SearchMatch {
	/** The message's id: a received email's, a reply's, a chat line's or a note's. */
	id: string;
	kind: MessageKind;
	at: string;
	/** Who wrote it. */
	from: string;
	snippet: string;
	/** Where the matching words are in `snippet`: [start, end) pairs. */
	highlights: Range[];
}

export interface MessageHit extends SearchMatch {
	object: "message_match";
	conversation: {
		id: string;
		brand_id: string;
		inbox_id: string | null;
		subject: string;
		contact: string;
		status: "open" | "resolved";
	};
	/** The whole text, as far as it's indexed (only when asked for). */
	text?: string;
}

// ── The query, for FTS5 ────────────────────────────────────────────────────

/** Tokens as one FTS5 string: only letters, digits and Mailroom's own placeholder can be in it. */
const quoted = (tokens: string[], prefix: boolean) => {
	const safe = tokens.map((t) => (t === CODE ? t : t.replace(/[^\p{L}\p{N}\p{M}]/gu, "")));
	return `"${safe.join(" ")}"${prefix ? "*" : ""}`;
};
const inColumns = (columns: string, tokens: string[], prefix: boolean) =>
	`{${columns}} : ${quoted(tokens, prefix)}`;

const isCode = (token: string) => /\d{4,}/.test(token);

function matchTerm(t: Term, masked: boolean) {
	const { tokens, prefix } = t;
	if (!tokens.some(isCode))
		return inColumns(
			masked ? "subject sender recipients body" : "subject sender recipients body codes",
			tokens,
			prefix,
		);
	const addresses = inColumns("sender recipients", tokens, prefix);
	if (masked) return addresses;
	if (tokens.length === 1) return inColumns("sender recipients codes", tokens, prefix);
	// "order 482913 shipped": the text has a placeholder where the number was.
	const open = tokens.flatMap((w) => splitCodes(w).open.trim().split(/\s+/));
	const codes = tokens.flatMap((w, i) =>
		isCode(w) ? [inColumns("codes", [w], prefix && i === tokens.length - 1)] : [],
	);
	const text = inColumns("subject body", open, prefix && open.at(-1) !== CODE);
	return `(${addresses} OR (${[text, ...codes].join(" AND ")}))`;
}

/** The FTS5 expression for a query, or for any of its words (`any`: the closest first). */
export function matchExpression(
	q: InboxQuery,
	o: { brands: string[]; masked: boolean; any?: boolean },
) {
	const terms = q.terms.map((t) => matchTerm(t, o.masked));
	return [
		`{scope} : (${o.brands.map((b) => quoted([brandToken(b)], false)).join(" OR ")})`,
		...(q.attachment ? [inColumns("scope", [FILE_TOKEN], false)] : []),
		...q.from.map((t) => inColumns("sender", t.tokens, t.prefix)),
		...q.to.map((t) => inColumns("recipients", t.tokens, t.prefix)),
		...(o.any && terms.length ? [`(${terms.join(" OR ")})`] : terms),
	].join(" AND ");
}

// ── What it narrows to ─────────────────────────────────────────────────────

interface Plan {
	query: InboxQuery;
	/** On conversations; null: nothing can match. */
	conds: (SQL | undefined)[] | null;
	problems: string[];
}

/** Whose name or address has this (its words' beginnings), without case or accents. */
const goesBy = (names: (string | null | undefined)[], wanted: string) => {
	const w = fold(wanted.trim());
	return names.some((n) => {
		const name = fold(n ?? "");
		return name.startsWith(w) || name.split(/[\s@._-]+/).some((part) => part.startsWith(w));
	});
};

/** What's typed as conditions, with the list's own filters (its view, tag, inbox…). */
async function plan(
	actor: InboxActor,
	q: string,
	f: Omit<ConversationFilter, "search">,
): Promise<Plan> {
	const now = f.now ?? Date.now();
	const query = parseQuery(q, dayOf(now));
	const problems = [...query.problems];
	const status = query.is.findLast((x) => x !== "unread");
	const base = await conversationConds(actor, {
		...f,
		status: status ?? f.status,
		unread: f.unread || query.is.includes("unread"),
	});
	const conds = base && [...base, ...query.tags.map(tagged)];
	let none = !conds;
	for (const name of query.inboxes) {
		if (/^(none|other)$/i.test(name) && !actor.inboxIds) {
			conds?.push(sql`${c.inbox_id} IS NULL`);
			continue;
		}
		const all = await listInboxes(actor);
		const exact = all.filter(
			(i) => i.id === name || i.address === name.toLowerCase() || fold(i.name) === fold(name),
		);
		const found = exact.length ? exact : all.filter((i) => goesBy([i.name, i.address], name));
		if (found.length)
			conds?.push(
				inArray(
					c.inbox_id,
					found.slice(0, 20).map((i) => i.id),
				),
			);
		else {
			none = true;
			problems.push(`No inbox is called “${name}”`);
		}
	}
	for (const name of query.assigned) {
		const at = iso(now);
		if (/^(nobody|none|no-?one|unassigned)$/i.test(name))
			conds?.push(sql`(${c.assignee} IS NULL OR ${c.claimed_until} <= ${at})`);
		else if (/^me$/i.test(name)) {
			if (actor.reader)
				conds?.push(and(sql`${c.assignee} = ${actor.reader}`, stillClaimed(at)));
			else none = true;
		} else {
			const { assignees } = await import("./inbox-workflow");
			const people = (await assignees(actor.organizationId, null)).filter((p) =>
				goesBy([p.name], name),
			);
			const readers = people.slice(0, 20).map((p) => p.reader);
			conds?.push(
				and(
					// An agent's name is on what it has.
					sql`(${readers.length ? inArray(c.assignee, readers) : sql`0`} OR instr(lower(${c.assignee_name}), ${name.toLowerCase()}) = 1)`,
					stillClaimed(at),
				),
			);
		}
	}
	if (actor.masked && query.terms.some((t) => t.tokens.some(isCode)))
		problems.push(
			"You see codes and card numbers as dots, so numbers of 4 or more digits are only looked for in addresses",
		);
	return { query, conds: none ? null : conds, problems };
}

// ── Finding ────────────────────────────────────────────────────────────────

interface Doc {
	id: number;
	ref: string;
	kind: MessageKind;
	conversation_id: string;
}

const FIRST = Number.MAX_SAFE_INTEGER;

/** What of a conversation this actor may be shown: agents, no notes unless they write them, and
 * nothing held. */
function readable(actor: InboxActor, kinds?: readonly MessageKind[] | null) {
	const all: MessageKind[] = ["email", "reply", "chat", "note"];
	const notes = actor.type !== "agent" || actor.permissions.has("notes");
	const may = all.filter((k) => (notes || k !== "note") && (!kinds?.length || kinds.includes(k)));
	if (!may.length) return sql`0`;
	return and(
		may.length === all.length
			? undefined
			: sql`d.kind IN (${sql.join(
					may.map((k) => sql`${k}`),
					sql`, `,
				)})`,
		actor.type === "agent"
			? sql`NOT (d.kind = 'email' AND EXISTS (SELECT 1 FROM received_emails h WHERE h.id = d.ref AND h.held = 1))`
			: undefined,
	);
}

/** Matching messages, newest first (or the closest first), older than `before`. FTS5 gives its rows
 * in order of time, so a page reads as many as it takes and no more. */
export const docsQuery = (
	actor: InboxActor,
	match: string,
	where: SQL | undefined,
	o: { from: number; before: number; limit: number; closest?: boolean },
) => sql`SELECT d.id, d.ref, d.kind, d.conversation_id
	FROM message_search CROSS JOIN message_index d ON d.id = message_search.rowid
	CROSS JOIN conversations ON conversations.id = d.conversation_id
	WHERE message_search MATCH ${match} AND message_search.rowid >= ${o.from} AND message_search.rowid < ${o.before}
	AND ${and(visible(actor), where)}
	ORDER BY ${o.closest ? sql`message_search.rank` : sql`message_search.rowid DESC`} LIMIT ${o.limit}`;

const span = (q: InboxQuery) => ({
	from: q.after ? idAt(Date.parse(dayRange(q.after)[0])) : 0,
	before: q.before ? idAt(Date.parse(dayRange(q.before)[0])) : FIRST,
});

/** Where the messages' words are, by kind: who wrote it, when, and what it says. */
const TEXTS: Record<MessageKind, string> = {
	email: `SELECT s.id ref, s.created_at at, s."from" author, coalesce(t.text, '') text FROM received_emails s
		LEFT JOIN message_index i ON i.ref = s.id LEFT JOIN message_texts t ON t.id = i.id`,
	reply: "SELECT s.id ref, coalesce(s.sent_at, s.updated_at) at, s.author_name author, s.text FROM conversation_replies s",
	chat: `SELECT s.id ref, s.created_at at, coalesce(s.author_name, CASE WHEN s.author = 'visitor' THEN 'Visitor' ELSE 'Team' END) author, s.text FROM chat_messages s`,
	note: "SELECT s.id ref, s.created_at at, s.author_name author, s.text FROM conversation_notes s",
};

/** The words around the match in each message, dotted first for whoever sees digits as dots. */
async function describe(actor: InboxActor, docs: readonly Doc[], terms: Term[], whole = false) {
	const kinds = [...new Set(docs.map((d) => d.kind))];
	const rows = await Promise.all(
		kinds.map(async (kind) => {
			const ids = JSON.stringify(docs.filter((d) => d.kind === kind).map((d) => d.ref));
			const found = await raw(
				`${TEXTS[kind]} WHERE s.id IN (SELECT value FROM json_each(?1))`,
				ids,
			).all<{ ref: string; at: string; author: string; text: string }>();
			return found.results.map((r) => ({ ...r, kind }));
		}),
	);
	const out = new Map<string, SearchMatch & { text?: string }>();
	for (const r of rows.flat()) {
		const text = actor.masked ? maskDigits(r.text) : r.text;
		const cut = excerpt(text, terms);
		out.set(r.ref, {
			id: r.ref,
			kind: r.kind,
			at: r.at,
			from: r.author,
			snippet: cut.text,
			highlights: cut.highlights,
			...(whole ? { text } : {}),
		});
	}
	return out;
}

/** While older messages are still going in, conversations are also looked for as before there was
 * an index: by subject and who's in them. */
const byName = (actor: InboxActor, q: InboxQuery) => {
	const only =
		q.terms.length > 0 &&
		!q.from.length &&
		!q.to.length &&
		!q.after &&
		!q.before &&
		!q.attachment;
	return only ? named(actor, q.terms.map((t) => t.tokens.join(" ")).join(" ")) : null;
};

/** The conversations with the newest matching messages, and which message that is. */
async function conversationsWith(
	actor: InboxActor,
	p: Plan,
	limit: number,
	after: string | null | undefined,
) {
	const out = new Map<string, Doc>();
	if (!p.conds || !actor.brands.length) return out;
	const match = matchExpression(p.query, { brands: actor.brands, masked: !!actor.masked });
	const where = and(...p.conds, readable(actor));
	const { from, before } = span(p.query);
	/** The newest match of each of these, at `upto` or later. */
	const newest = async (ids: string[], upto: number) =>
		db.all<{ conversation_id: string; id: number }>(
			sql`SELECT d.conversation_id, max(d.id) id FROM message_index d
				CROSS JOIN message_search ON message_search.rowid = d.id
				CROSS JOIN conversations ON conversations.id = d.conversation_id
				WHERE d.conversation_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
				AND d.id >= ${Math.max(from, upto)} AND d.id < ${before} AND message_search MATCH ${match}
				AND ${and(visible(actor), readable(actor)) ?? sql`1`}
				GROUP BY d.conversation_id`,
		);
	let cursor = before;
	const start = after ? (await newest([after], 0))[0]?.id : null;
	if (after && !start) return out;
	if (start) cursor = start;
	for (;;) {
		const rows = await db.all<Doc>(
			docsQuery(actor, match, where, { from, before: cursor, limit: PAGE_DOCS }),
		);
		const fresh = [...new Set(rows.map((r) => r.conversation_id))].filter((id) => !out.has(id));
		// On a later page: those with a newer match were on an earlier one.
		const shown = new Set(
			start && fresh.length ? (await newest(fresh, start)).map((r) => r.conversation_id) : [],
		);
		for (const r of rows)
			if (!shown.has(r.conversation_id) && !out.has(r.conversation_id))
				out.set(r.conversation_id, r);
		if (rows.length < PAGE_DOCS || out.size >= limit) return out;
		cursor = rows.at(-1)?.id ?? 0;
	}
}
const PAGE_DOCS = 200;

/** The Inbox's list for what's typed: conversations with a message that matches, the newest match
 * first, each with that message (listConversations calls it). */
export async function searchConversations(
	actor: InboxActor,
	q: string,
	f: Omit<ConversationFilter, "search"> & { limit: number },
): Promise<ConversationPage> {
	need(actor, "read");
	const p = await plan(actor, q, f);
	const progress = await indexProgress();
	const found = {
		/** What in it couldn't be understood or done, for the person. */
		problems: p.problems,
		/** Older messages still going into search: how far that is, in percent; null once done. */
		indexing: progress.done ? null : progress.percent,
	};
	if (!p.conds) return { has_more: false, data: [], search: found };
	if (!aboutMessages(p.query)) {
		const rows = await conversationRows(actor, p.conds, {
			limit: f.limit + 1,
			after: f.after,
			now: f.now,
		});
		return {
			has_more: rows.length > f.limit,
			data: rows.slice(0, f.limit).map((r) => ({ ...r, match: null })),
			search: found,
		};
	}
	const docs = [...(await conversationsWith(actor, p, f.limit + 1, f.after)).values()];
	const page = docs.slice(0, f.limit);
	const [described, rows] = await Promise.all([
		describe(actor, page, p.query.terms),
		Promise.all(
			chunk(page.map((d) => d.conversation_id)).map((ids) =>
				conversationRows(actor, [inArray(c.id, ids)], { limit: ids.length, now: f.now }),
			),
		).then((parts) => new Map(parts.flat().map((r) => [r.id, r]))),
	]);
	const data: ConversationPage["data"] = page.flatMap((d) => {
		const row = rows.get(d.conversation_id);
		const match = described.get(d.ref) ?? null;
		return row ? [{ ...row, match }] : [];
	});
	const older = progress.done || f.after ? null : byName(actor, p.query);
	if (older && data.length < f.limit) {
		const more = await conversationRows(actor, [...p.conds, older], {
			limit: f.limit,
			now: f.now,
		});
		for (const r of more)
			if (data.length < f.limit && !data.some((x) => x.id === r.id))
				data.push({ ...r, match: null });
	}
	return { has_more: docs.length > f.limit, data, search: found };
}

export interface MessageSearch extends Omit<ConversationFilter, "search" | "after" | "limit"> {
	/** Words, "phrases" and operators (src/lib/inbox-query.ts). */
	query: string;
	/** Only these: "email" (received), "reply" (sent), "chat", "note". */
	kinds?: readonly MessageKind[] | null;
	/** Any of the words is enough, and the closest come first (a question in someone's own words,
	 * for answering from past conversations). One page only. */
	any?: boolean;
	/** With each message's whole text. */
	text?: boolean;
	/** Not from this conversation (the one being answered). */
	except?: string | null;
	/** The last message's id of the page before. */
	after?: string | null;
	limit?: number;
}

/**
 * Messages the actor may see with these words in them: received emails, replies sent, chat lines
 * and internal notes, in conversations of any status unless the query or `status` says. The
 * access rules above hold for every caller, so it's safe to give what it answers to that actor.
 */
export async function searchMessages(actor: InboxActor, f: MessageSearch) {
	need(actor, "read");
	const limit = Math.min(Math.max(f.limit ?? 25, 1), 100);
	const { query: q, kinds, any, text, except, after, ...filter } = f;
	const p = await plan(actor, q, { ...filter, status: filter.status ?? "all" });
	const progress = await indexProgress();
	const found = {
		problems: p.problems,
		indexing: progress.done ? null : progress.percent,
	};
	if (any) p.query.terms = askedWords(p.query.terms);
	if (asksNothing(p.query) || !p.conds || !actor.brands.length || (any && !p.query.terms.length))
		return { has_more: false, data: [] as MessageHit[], ...found };
	const range = span(p.query);
	if (after) {
		const last = await raw("SELECT id FROM message_index WHERE ref = ?1", after).first<{
			id: number;
		}>();
		range.before = Math.min(range.before, last?.id ?? 0);
	}
	const docs = await db.all<Doc>(
		docsQuery(
			actor,
			matchExpression(p.query, { brands: actor.brands, masked: !!actor.masked, any }),
			and(
				...p.conds,
				readable(actor, kinds),
				except ? sql`d.conversation_id <> ${except}` : undefined,
			),
			{ ...range, limit: limit + 1, closest: any },
		),
	);
	const page = docs.slice(0, limit);
	const [described, about] = await Promise.all([
		describe(actor, page, p.query.terms, text),
		Promise.all(
			chunk([...new Set(page.map((d) => d.conversation_id))]).map((ids) =>
				db
					.select({
						id: c.id,
						brand_id: c.organization_id,
						inbox_id: c.inbox_id,
						subject: c.subject,
						contact: c.contact,
						status: c.status,
					})
					.from(c)
					.where(and(inArray(c.id, ids), visible(actor))),
			),
		).then((parts) => new Map(parts.flat().map((r) => [r.id, r]))),
	]);
	const data = page.flatMap((d): MessageHit[] => {
		const m = described.get(d.ref);
		const x = about.get(d.conversation_id);
		if (!m || !x) return [];
		return [
			{
				object: "message_match",
				...m,
				conversation: {
					...x,
					subject: actor.masked ? maskDigits(x.subject) : x.subject,
					status: x.status as "open" | "resolved",
				},
			},
		];
	});
	return { has_more: !any && docs.length > limit, data, ...found };
}

/** A question's words worth looking for: the longest few, as short ones are in every message. */
const askedWords = (terms: Term[]) =>
	[...new Map(terms.map((t) => [t.tokens.map(fold).join(" "), t])).values()]
		.filter((t) => t.tokens.join("").length > 3)
		.sort((a, b) => b.tokens.join("").length - a.tokens.join("").length)
		.slice(0, 10);

/** For the list of received messages (conversations.ts listMessages): the ones that match. Who may
 * see them is that list's own condition; this one only narrows it. */
export async function receivedMatching(actor: InboxActor, q: string): Promise<SQL> {
	const p = await plan(actor, q, { status: "all" });
	if (!p.conds || !actor.brands.length) return sql`0`;
	const re = schema.receivedEmails;
	const conds = p.conds.filter((x) => x !== undefined);
	const inConversation = conds.length
		? sql`${re.conversation_id} IN (SELECT ${c.id} FROM ${c} WHERE ${and(...conds)})`
		: undefined;
	if (!aboutMessages(p.query)) return inConversation ?? sql`1`;
	const { from, before } = span(p.query);
	const match = matchExpression(p.query, { brands: actor.brands, masked: !!actor.masked });
	const inIndex = sql`${re.id} IN (SELECT d.ref FROM message_search CROSS JOIN message_index d ON d.id = message_search.rowid
		WHERE message_search MATCH ${match} AND message_search.rowid >= ${from} AND message_search.rowid < ${before})`;
	const words = p.query.terms.map((t) => t.tokens.join(" ")).join(" ");
	const older = (await indexProgress()).done || !byName(actor, p.query) ? null : words;
	if (!older) return and(inIndex, inConversation) as SQL;
	return and(
		or(
			inIndex,
			has(re.from, older),
			has(re.to, older),
			// As in `named`: no digit is looked for in what's shown with dots.
			actor.masked && /\d/.test(older) ? undefined : has(re.subject, older),
		),
		inConversation,
	) as SQL;
}
