import { sql } from "drizzle-orm";
import { plain } from "../lib/inbox-query";
import { htmlToText } from "../lib/template-fill";
import { batch, db, raw } from "./db";
import { retrying } from "./db/retry";
import { newText } from "./inbox-workflow";
import { getSetting, setSetting } from "./settings";

/**
 * The index behind the Inbox's search: `message_search` (SQLite's FTS5, the words only),
 * `message_index` (which message each row is) and `message_texts` (what received emails say, whose
 * bodies are in R2). src/server/inbox-search.ts reads it, with who may see what.
 *
 * - Received emails, replies that were sent, chat lines and internal notes; not drafts, nor the
 *   chat's own lines ("Ana joined").
 * - A message is indexed when it's written (`indexMessage`), which never fails the write. What that
 *   misses, and everything from before, the cron adds (`indexTurn`): newest first, a little each
 *   minute, from where the last turn stopped.
 * - Runs of 4+ digits (codes, card and phone numbers) go in a column of their own, `codes`; in the
 *   text there's a placeholder. Whoever sees them as dots is searched without that column.
 * - What a message quotes is left out (the message it quotes has it), unless it's the first of
 *   its conversation: then it's nowhere else.
 */

export type MessageKind = "email" | "reply" | "chat" | "note";
export const MESSAGE_KINDS: MessageKind[] = ["email", "reply", "chat", "note"];

/** Characters of each message in the index: past it, mostly newsletters and pasted logs. */
export const TEXT_MAX = 8_000;

const TABLE: Record<MessageKind, string> = {
	email: "received_emails",
	reply: "conversation_replies",
	chat: "chat_messages",
	note: "conversation_notes",
};

/** What of each table is a message to find. */
const FINDABLE: Record<MessageKind, string> = {
	email: "s.conversation_id IS NOT NULL",
	reply: "s.status = 'sent'",
	chat: "s.author <> 'system'",
	note: "1",
};

// ── Row ids ────────────────────────────────────────────────────────────────

/** Ids count from here, 8 a second (2 bytes a word in the index, instead of 3 with more). */
const EPOCH = Date.UTC(2015, 0, 1);
const PER_SECOND = 8;
/** The first id a message of this moment can have: ids are in order of time, so dates are ranges. */
export const idAt = (ms: number) => Math.max(1, Math.floor((ms - EPOCH) / 1000) * PER_SECOND);

// ── What's indexed ─────────────────────────────────────────────────────────

/** Takes the place of a run of 4+ digits in the text (a private-use character: a word of its own
 * that nobody types). */
export const CODE = "\u{E000}";
const LONG_DIGITS = /\d{4,}/g;

/** A text without its codes, and the codes (whole words, and their digits alone). */
export function splitCodes(text: string): { open: string; codes: string } {
	const codes = new Set<string>();
	const open = plain(text)
		.replace(/\p{Co}/gu, " ")
		.replace(/[\p{L}\p{N}\p{M}]+/gu, (word) => {
			const runs = word.match(LONG_DIGITS);
			if (!runs) return word;
			codes.add(word);
			for (const r of runs) codes.add(r);
			return word.replace(LONG_DIGITS, ` ${CODE} `);
		});
	return { open, codes: [...codes].join(" ") };
}

/** Cut between words: half a number would be a shorter one, which isn't hidden from anyone. */
export function clip(text: string, max = TEXT_MAX) {
	if (text.length <= max) return text;
	const cut = text.slice(0, max + 1);
	const space = cut.search(/\s\S*$/);
	return space > 0 ? cut.slice(0, space) : "";
}

/** The token a brand's messages carry, so a search reads only its brands' part of the index.
 * What someone may see is decided by the conversation (inbox-search.ts), never by this. */
export const brandToken = (id: string) => `b${id.replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
export const FILE_TOKEN = "hasfile";

interface Source {
	rid: number;
	ref: string;
	brand: string;
	at: string;
	subject: string | null;
	sender: string | null;
	recipients: string | null;
	files: number;
	text: string | null;
	object_key: string | null;
	size: number | null;
	/** Nothing came before it in its conversation: what it quotes is kept. */
	first: number;
}

const COLUMNS: Record<MessageKind, string> = {
	email: `s.organization_id brand, s.created_at at, s.subject, s."from" sender,
		s."to" || ' ' || coalesce(s.cc, '') recipients,
		json_array_length(coalesce(s.attachments, '[]')) > 0 files, NULL text, s.object_key, s.size,
		s.answers_email_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM received_emails e WHERE e.conversation_id = s.conversation_id AND e.created_at < s.created_at)
			AND NOT EXISTS (SELECT 1 FROM conversation_replies r WHERE r.conversation_id = s.conversation_id AND r.status = 'sent' AND r.sent_at < s.created_at) first`,
	reply: `s.organization_id brand, coalesce(s.sent_at, s.updated_at) at, s.subject,
		s.author_name || ' ' || coalesce(s."from", '') sender,
		s."to" || ' ' || coalesce(s.cc, '') recipients,
		json_array_length(coalesce(s.attachments, '[]')) > 0 files, s.text, NULL object_key, NULL size, 1 first`,
	// The conversation's subject is its first line's: on every line, any of them would match it.
	chat: `s.organization_id brand, s.created_at at,
		CASE WHEN NOT EXISTS (SELECT 1 FROM chat_messages e WHERE e.conversation_id = s.conversation_id AND e.created_at < s.created_at)
			THEN (SELECT c.subject FROM conversations c WHERE c.id = s.conversation_id) END subject,
		CASE WHEN s.author = 'visitor'
			THEN (SELECT coalesce(s.author_name, '') || ' ' || c.contact || ' ' || coalesce(c.visitor_name, '') || ' ' || coalesce(c.visitor_email, '') FROM conversations c WHERE c.id = s.conversation_id)
			ELSE s.author_name END sender,
		CASE WHEN s.author <> 'visitor'
			THEN (SELECT c.contact || ' ' || coalesce(c.visitor_name, '') || ' ' || coalesce(c.visitor_email, '') FROM conversations c WHERE c.id = s.conversation_id) END recipients,
		json_array_length(coalesce(s.attachments, '[]')) > 0 files, s.text, NULL object_key, NULL size, 1 first`,
	note: `s.organization_id brand, s.created_at at, NULL subject, s.author_name sender, NULL recipients,
		0 files, s.text, NULL object_key, NULL size, 1 first`,
};

const select = (kind: MessageKind, where: string) =>
	`SELECT s.rowid rid, s.id ref, ${COLUMNS[kind]} FROM ${TABLE[kind]} s WHERE ${FINDABLE[kind]} AND ${where}`;

async function read(kind: MessageKind, where: string, ...params: unknown[]) {
	return (await raw(select(kind, where), ...params).all<Source>()).results;
}

/** What a received email says, as its message has it. */
export type Body = { text?: string | null; html?: string | null };

/** Its words, ready for the index: only what's new in it, unless it's the first. */
function emailText(body: Body | null, first: boolean) {
	const html = typeof body?.html === "string" ? body.html : "";
	const whole = body?.text?.trim() ? body.text : html ? htmlToText(html) : "";
	return clip((first ? whole : newText(whole).text).trim());
}

/**
 * Writes one message in the index, or again over what it had. Its conversation is read as it's
 * written, so one merged or deleted a moment ago is where it is now.
 */
function writes(kind: MessageKind, s: Source, text: string) {
	const subject = splitCodes(s.subject ?? "");
	const body = splitCodes(text);
	const scope = [brandToken(s.brand), ...(s.files ? [FILE_TOKEN] : [])].join(" ");
	const base = idAt(Date.parse(s.at) || Date.now());
	return [
		raw(
			`INSERT INTO message_index (id, ref, conversation_id, kind)
			SELECT (WITH RECURSIVE n(i) AS (SELECT ?1 UNION ALL SELECT i + 1 FROM n WHERE EXISTS (SELECT 1 FROM message_index x WHERE x.id = n.i)) SELECT max(i) FROM n),
				s.id, s.conversation_id, ?2 FROM ${TABLE[kind]} s WHERE s.id = ?3 AND ${FINDABLE[kind]}
			ON CONFLICT (ref) DO NOTHING`,
			base,
			kind,
			s.ref,
		),
		raw(
			`INSERT OR REPLACE INTO message_search (rowid, scope, subject, sender, recipients, body, codes)
			SELECT id, ?1, ?2, ?3, ?4, ?5, ?6 FROM message_index WHERE ref = ?7`,
			scope,
			subject.open,
			plain(s.sender ?? ""),
			plain(s.recipients ?? ""),
			body.open,
			[subject.codes, body.codes].filter(Boolean).join(" "),
			s.ref,
		),
		...(kind === "email"
			? [
					raw(
						"INSERT OR REPLACE INTO message_texts (id, text) SELECT id, ?1 FROM message_index WHERE ref = ?2",
						text,
						s.ref,
					),
				]
			: []),
	];
}

/**
 * A message just written, in the index with it: a received email (with its `body`, already read),
 * a reply once sent, a chat line or a note. It never throws: the message is saved, and what isn't
 * indexed here the cron adds.
 */
export async function indexMessage(kind: MessageKind, id: string, body?: Body) {
	try {
		const [s] = await read(kind, "s.id = ?1", id);
		if (!s) return;
		const text = kind === "email" ? emailText(body ?? null, !!s.first) : clip(s.text ?? "");
		await retrying(() => batch(writes(kind, s, text)));
	} catch (error) {
		console.error("search: message not indexed, the cron will", kind, id, error);
	}
}

const FORGET = {
	/** Messages, by their ids. */
	messages: "ref",
	/** Everything of these conversations. */
	conversations: "conversation_id",
} as const;

/**
 * Takes messages out of search: after they're deleted (nothing deleted is found meanwhile: search
 * reads the conversation too). It never throws; what's left the night's `sweepIndex` removes.
 */
export async function forgetMessages(by: keyof typeof FORGET, ids: string[]) {
	if (!ids.length) return;
	const list = JSON.stringify(ids);
	const where = `${FORGET[by]} IN (SELECT value FROM json_each(?1))`;
	try {
		await retrying(() => batch(removals(where, list)));
	} catch (error) {
		console.error("search: messages not removed, tonight's cleanup will", error);
	}
}

const removals = (where: string, ...params: unknown[]) => [
	raw(
		`DELETE FROM message_search WHERE rowid IN (SELECT id FROM message_index WHERE ${where})`,
		...params,
	),
	raw(
		`DELETE FROM message_texts WHERE id IN (SELECT id FROM message_index WHERE ${where})`,
		...params,
	),
	raw(`DELETE FROM message_index WHERE ${where}`, ...params),
];

// ── Everything from before, and what a write missed ────────────────────────

/** Where each table's walk is: down from `low` (0: at the oldest), and up from `high`. */
type Walk = { low: number; high: number; from: number };
interface Progress {
	walks: Record<MessageKind, Walk>;
	/** Turns in a row R2 didn't answer for the next emails. */
	stuck: number;
}

const KEY = "message_index_progress";
const parse = (value: string | null | undefined): Progress | null => {
	try {
		const p = value ? (JSON.parse(value) as Progress) : null;
		return p && MESSAGE_KINDS.every((k) => p.walks?.[k]) ? p : null;
	} catch {
		return null;
	}
};

const isDone = (p: Progress | null) => !!p && MESSAGE_KINDS.every((k) => p.walks[k].low === 0);

/** How much of what there was is searchable: `done`, and the percentage while it isn't. */
export async function indexProgress(): Promise<{ done: boolean; percent: number }> {
	const p = parse(await getSetting(KEY).catch(() => null));
	if (!p) return { done: false, percent: 0 };
	if (isDone(p)) return { done: true, percent: 100 };
	const sum = (f: (w: Walk) => number) => MESSAGE_KINDS.reduce((n, k) => n + f(p.walks[k]), 0);
	const all = sum((w) => w.from);
	return {
		done: false,
		percent: Math.min(99, Math.floor((100 * (all - sum((w) => w.low))) / Math.max(1, all))),
	};
}

/** Rows a step reads, and what one turn takes at most: the rest of its minute is for sending. */
const STEP = 25;
const TURN_MS = 8_000;
const TURN_EMAILS = 400;
/** Turns an email is tried again while R2 doesn't answer: half an hour. */
const TRIES = 30;
/** A new row waits this long before the walk up looks at it: its own write indexes it. */
const SETTLE_MS = 60_000;
/** Bodies read at a time, and the size past which one is read alone. */
const AT_ONCE = 5;
const BIG = 2_000_000;

/** Bodies from R2. A message R2 no longer has, or that can't be read, has no text; R2 not
 * answering throws. */
async function bodies(list: Source[]) {
	const { rawMessage, parseMessage } = await import("./inbound");
	const out = new Map<string, Body | null>();
	const one = async (s: Source) => {
		const bytes = s.object_key ? await rawMessage(s.object_key) : null;
		out.set(s.ref, bytes ? await parseMessage(bytes).catch(() => null) : null);
	};
	const small = list.filter((s) => (s.size ?? 0) <= BIG);
	for (let i = 0; i < small.length; i += AT_ONCE)
		await Promise.all(small.slice(i, i + AT_ONCE).map(one));
	for (const s of list) if ((s.size ?? 0) > BIG) await one(s);
	return out;
}

async function indexRows(kind: MessageKind, rows: Source[], p?: Progress) {
	if (!rows.length) return;
	let found: Map<string, Body | null> | null = null;
	if (kind === "email")
		try {
			found = await bodies(rows);
			if (p) p.stuck = 0;
		} catch (error) {
			// Given up on: in with their subject and addresses, or nothing older would ever be.
			if (!p || ++p.stuck < TRIES) throw error;
			p.stuck = 0;
		}
	const statements = rows.flatMap((s) =>
		writes(
			kind,
			s,
			kind === "email" ? emailText(found?.get(s.ref) ?? null, !!s.first) : clip(s.text ?? ""),
		),
	);
	await retrying(() => batch(statements));
}

const MISSING = "NOT EXISTS (SELECT 1 FROM message_index i WHERE i.ref = s.id)";

/**
 * Cron, every minute: what was written since and isn't in the index, then older messages, newest
 * first. A turn stops after `budgetMs`; the next one goes on from there. True once all is in.
 */
export async function indexTurn(
	now = Date.now(),
	o: { budgetMs?: number; emails?: number } = {},
): Promise<boolean> {
	const until = Date.now() + (o.budgetMs ?? TURN_MS);
	let emails = o.emails ?? TURN_EMAILS;
	// Read fresh: another isolate may have taken the last turn.
	const row = await db.get<{ value: string }>(
		sql`SELECT value FROM app_settings WHERE key = ${KEY}`,
	);
	let p = parse(row?.value);
	if (!p) {
		const tops = await Promise.all(
			MESSAGE_KINDS.map((k) =>
				raw(`SELECT coalesce(max(rowid), 0) top FROM ${TABLE[k]}`).first<{ top: number }>(),
			),
		);
		p = {
			walks: Object.fromEntries(
				MESSAGE_KINDS.map((k, i) => {
					const top = Number(tops[i]?.top ?? 0);
					return [k, { low: top, high: top, from: top }];
				}),
			) as Progress["walks"],
			stuck: 0,
		};
	}
	try {
		// What a write didn't get to (or was written by something that doesn't index).
		for (const kind of MESSAGE_KINDS) {
			const w = p.walks[kind];
			while (Date.now() < until) {
				const next = await raw(
					`SELECT rowid rid, created_at at FROM ${TABLE[kind]} WHERE rowid > ?1 ORDER BY rowid LIMIT 200`,
					w.high,
				).all<{ rid: number; at: string }>();
				const settled = [];
				for (const r of next.results) {
					if (Date.parse(r.at) > now - SETTLE_MS) break;
					settled.push(r.rid);
				}
				const top = settled.at(-1);
				if (!top) break;
				const missed = await read(
					kind,
					`s.rowid > ?1 AND s.rowid <= ?2 AND ${MISSING}`,
					w.high,
					top,
				);
				for (let i = 0; i < missed.length; i += STEP)
					await indexRows(kind, missed.slice(i, i + STEP), p);
				w.high = top;
				if (settled.length < 200) break;
			}
		}
		for (const kind of ["note", "reply", "chat", "email"] as const) {
			const w = p.walks[kind];
			while (w.low > 0 && Date.now() < until && (kind !== "email" || emails > 0)) {
				const rows = await read(
					kind,
					`s.rowid <= ?1 AND ${MISSING} ORDER BY s.rowid DESC LIMIT ${STEP}`,
					w.low,
				);
				await indexRows(kind, rows, p);
				if (kind === "email") emails -= rows.length;
				const last = rows.at(-1);
				w.low = rows.length < STEP || !last ? 0 : last.rid - 1;
			}
		}
	} catch (error) {
		console.error("search: older messages not indexed, trying again in a minute", error);
	}
	if (JSON.stringify(p) !== row?.value) await setSetting(KEY, JSON.stringify(p));
	return isDone(p);
}

/**
 * Night: messages gone without the index being told (a brand deleted with everything in it, a
 * write that failed halfway) leave it, and replies sent without being indexed get in. False when
 * `until` came first.
 */
export async function sweepIndex(until = Date.now() + 10_000) {
	const orphan = MESSAGE_KINDS.map(
		(k) => `(i.kind = '${k}' AND NOT EXISTS (SELECT 1 FROM ${TABLE[k]} s WHERE s.id = i.ref))`,
	).join(" OR ");
	for (;;) {
		if (Date.now() >= until) return false;
		const gone = await raw(
			`SELECT i.id FROM message_index i WHERE NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = i.conversation_id) OR ${orphan} LIMIT 1000`,
		).all<{ id: number }>();
		if (!gone.results.length) break;
		const ids = JSON.stringify(gone.results.map((r) => r.id));
		await retrying(() => batch(removals("id IN (SELECT value FROM json_each(?1))", ids)));
	}
	// Replies become messages when they're sent, long after their row was made: the walk up may
	// have passed them.
	if ((await indexProgress()).done)
		await indexRows("reply", await read("reply", `${MISSING} ORDER BY s.rowid DESC LIMIT 200`));
	// Removed words go from the file as its parts are merged.
	await retrying(() =>
		raw("INSERT INTO message_search (message_search, rank) VALUES ('merge', 500)").run(),
	);
	return true;
}
