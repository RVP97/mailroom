import type { conversationView } from "@/server/conversations";
import type { SearchMatch } from "@/server/inbox-search";

/**
 * The Inbox's list as data: what a triage action does to its rows before the server answers, how
 * the rows a live event names go into the list, and which ones the keyboard moves to or selects.
 */

export type Row = ReturnType<typeof conversationView> & {
	/** While searching: the message it was found by. */
	match?: SearchMatch | null;
};
export type Views = Record<"open" | "mine" | "unassigned" | "snoozed" | "overdue" | "held", number>;
export type ListPage = { data: Row[]; has_more: boolean; views: Views };

/** What the list is showing, of what a triage action can change (listConversations' filter). */
export type Scope = {
	status: "open" | "snoozed" | "resolved" | "all";
	assignee?: string | null;
	tag?: string | null;
	priority?: string | null;
	sla?: "due" | "breached" | null;
	held?: boolean | null;
};

/** What a person decides about a conversation (updateConversationFn's patch). */
export type Triage = {
	status?: "open" | "resolved";
	snooze_until?: string | null;
	assignee?: string | null;
	priority?: Row["priority"];
	tags?: string[];
	read?: boolean;
};

type Person = { reader: string; name: string; type: "person" | "agent" };

/**
 * Fields to change by conversation id. Taking a change back also has `insert`, rows to put back if
 * the list no longer has them, and `undoes`, what had been set on them.
 */
export type RowsChange = {
	set: Record<string, Partial<Row>>;
	insert?: Row[];
	undoes?: RowsChange["set"];
};

/** The list's page size (listConversationsFn). */
const PAGE = 50;

const asleep = (r: Row, now: number) =>
	!!r.snoozed_until && r.snoozed_until > new Date(now).toISOString();

/** The fields a triage action changes, as the server will answer them. */
export function triaged(
	row: Row,
	t: Triage,
	people: readonly Person[],
	now = Date.now(),
): Partial<Row> {
	const out: Partial<Row> = {};
	if (t.tags) out.tags = [...new Set(t.tags.map((x) => x.trim().toLowerCase()).filter(Boolean))];
	if (t.priority) out.priority = t.priority;
	if (t.read !== undefined) out.unread = !t.read;
	if (t.assignee !== undefined) {
		const who = people.find((p) => p.reader === t.assignee);
		out.assignee = t.assignee
			? {
					reader: t.assignee,
					name: who?.name ?? "Someone",
					type: who?.type ?? "person",
					until: null,
				}
			: null;
	}
	if (t.snooze_until !== undefined) {
		out.snoozed_until = t.snooze_until;
		if (t.snooze_until) Object.assign(out, { status: "open", resolved_at: null });
	}
	if (t.status && t.status !== row.status) {
		out.status = t.status;
		out.resolved_at = t.status === "resolved" ? new Date(now).toISOString() : null;
		if (t.status === "resolved") {
			out.snoozed_until = null;
			// Nothing is due once it's resolved.
			out.sla = { ...row.sla, reply_due_at: null, resolve_due_at: null };
		}
	}
	return out;
}

export function changeFor(
	rows: readonly Row[],
	t: Triage,
	people: readonly Person[],
	now = Date.now(),
): RowsChange {
	return { set: Object.fromEntries(rows.map((r) => [r.id, triaged(r, t, people, now)])) };
}

/** Back to how `rows` were before `change`. */
export function undoOf(change: RowsChange, rows: readonly Row[], listed: readonly Row[] = []) {
	const set: RowsChange["set"] = {};
	for (const r of rows)
		set[r.id] = Object.fromEntries(
			Object.keys(change.set[r.id] ?? {}).map((k) => [k, r[k as keyof Row]]),
		);
	const ids = new Set(rows.map((r) => r.id));
	return {
		set,
		insert: listed.filter((r) => ids.has(r.id)),
		undoes: change.set,
	} satisfies RowsChange;
}

/**
 * What to write to take a triage action back, in order. A resolved conversation that was snoozed is
 * reopened, then snoozed again; a snooze that has run out by now isn't set again.
 */
export function undoSteps(row: Row, t: Triage, now = Date.now()): Triage[] {
	const snooze = asleep(row, now) ? row.snoozed_until : null;
	const steps: Triage[] = [];
	if (t.status && t.status !== row.status) {
		steps.push({ status: row.status });
		if (snooze) steps.push({ snooze_until: snooze });
	} else if (t.snooze_until !== undefined) steps.push({ snooze_until: snooze });
	if (t.assignee !== undefined) steps.push({ assignee: row.assignee?.reader ?? null });
	return steps;
}

/** Whether the list's own filter still holds for a row (search, brand and inbox never change here). */
export function inScope(r: Row, s: Scope, me: string, now = Date.now()) {
	if (s.status === "open" && (r.status !== "open" || asleep(r, now))) return false;
	if (s.status === "snoozed" && !asleep(r, now)) return false;
	if (s.status === "resolved" && r.status !== "resolved") return false;
	if (s.assignee === "none" && r.assignee) return false;
	if (s.assignee && s.assignee !== "none") {
		if (!r.assignee) return false;
		const who = s.assignee === "me" ? me : s.assignee;
		if (who !== "anyone" && r.assignee.reader !== who) return false;
	}
	if (s.tag && !r.tags.includes(s.tag.trim().toLowerCase())) return false;
	if (s.priority && r.priority !== s.priority) return false;
	return true;
}

/** The views (queueCounts) a row counts in. */
const viewsOf = (r: Row, me: string, now: number): (keyof Views)[] => {
	const awake = r.status === "open" && !asleep(r, now);
	return [
		...(awake ? (["open"] as const) : []),
		...(awake && r.assignee?.reader === me ? (["mine"] as const) : []),
		...(awake && !r.assignee ? (["unassigned"] as const) : []),
		...(asleep(r, now) ? (["snoozed"] as const) : []),
		...(r.status === "open" && r.sla.breached.length ? (["overdue"] as const) : []),
		...(r.held ? (["held"] as const) : []),
	];
};

/** When a row is from: its newest message, or the one a search found. */
export const rowAt = (r: Row) => r.match?.at ?? r.last_message_at;

const newestFirst = (a: Row, b: Row) =>
	rowAt(b).localeCompare(rowAt(a)) || b.id.localeCompare(a.id);

/**
 * The list with a change on it: rows that no longer match leave it, and the views' counts move with
 * them. Applying it to data that already has the change does nothing.
 */
export function applyRows<P extends ListPage>(
	page: P,
	change: RowsChange,
	scope: Scope,
	me: string,
	now = Date.now(),
): P {
	const views = { ...page.views };
	const have = new Set(page.data.map((r) => r.id));
	const back = (change.insert ?? []).filter((r) => !have.has(r.id));
	const data: Row[] = [];
	for (const before of [...page.data, ...back.map((r) => ({ ...r, ...change.undoes?.[r.id] }))]) {
		const set = change.set[before.id];
		if (!set) {
			data.push(before);
			continue;
		}
		const after = { ...before, ...set };
		const was = viewsOf(before, me, now);
		const is = viewsOf(after, me, now);
		for (const v of was) if (!is.includes(v)) views[v] = Math.max(0, views[v] - 1);
		for (const v of is) if (!was.includes(v)) views[v]++;
		// Reading it doesn't take it off the "Unread" list while you're in it.
		if (inScope(after, scope, me, now)) data.push(after);
	}
	if (back.length) data.sort(newestFirst);
	return { ...page, data, views };
}

/**
 * The list with some of its rows as the server has them now (conversationRowsFn): changed in place,
 * new ones where they go by date, and those of `ids` it didn't answer gone.
 */
export function mergeRows<P extends ListPage>(
	page: P,
	ids: readonly string[],
	fresh: { data: readonly Row[]; views?: Views },
): P {
	const asked = new Set(ids);
	const kept = page.data.filter((r) => !asked.has(r.id));
	const end = page.data.at(-1);
	const data = [
		...kept,
		// Older than what's shown: it's on a later page.
		...fresh.data.filter((r) => !page.has_more || !end || newestFirst(r, end) <= 0),
	].sort(newestFirst);
	return {
		...page,
		data: data.slice(0, PAGE),
		has_more: page.has_more || data.length > PAGE,
		views: fresh.views ?? page.views,
	};
}

/** The conversation to show when `leaving` go: the next one down, or else the one above. */
export function nextAfter(rows: readonly Row[], id: string, leaving: ReadonlySet<string>) {
	const at = rows.findIndex((r) => r.id === id);
	const stays = (r: Row) => r.id !== id && !leaving.has(r.id);
	return (rows.slice(at + 1).find(stays) ?? rows.slice(0, Math.max(0, at)).findLast(stays))?.id;
}

/** The ones J and K go to from here: two down and one up, nearest first. */
export function neighborsOf(rows: readonly { id: string }[], id: string) {
	const at = rows.findIndex((r) => r.id === id);
	if (at < 0) return [];
	return [at + 1, at - 1, at + 2].flatMap((i) => (rows[i] ? [rows[i].id] : []));
}

/** Shift+J and Shift+K: everything from `anchor` to `to`, over what was selected before (`base`). */
export function rangeSelection(
	rows: readonly { id: string }[],
	base: ReadonlySet<string>,
	anchor: string,
	to: string,
) {
	const a = rows.findIndex((r) => r.id === anchor);
	const b = rows.findIndex((r) => r.id === to);
	const next = new Set(base);
	if (a < 0 || b < 0) return next;
	for (const r of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(r.id);
	return next;
}

/**
 * Hands over what's added in groups: `wait` ms after the last one, and never later than `max` ms
 * after the first (a busy inbox still updates).
 */
export function gather<T>(run: (items: T[]) => void, wait = 250, max = 1500) {
	let items: T[] = [];
	let since = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	return {
		add(item: T) {
			if (!items.length) since = Date.now();
			items.push(item);
			clearTimeout(timer);
			timer = setTimeout(
				() => {
					const all = items;
					items = [];
					run(all);
				},
				Math.max(0, Math.min(wait, since + max - Date.now())),
			);
		},
		cancel() {
			clearTimeout(timer);
			items = [];
		},
	};
}

const turns = new Map<string, Promise<unknown>>();

/** Writes to one conversation go one at a time, in the order they were made (resolve, then Undo). */
export function inTurn<T>(ids: readonly string[], run: () => Promise<T>): Promise<T> {
	const mine = Promise.allSettled(ids.map((id) => turns.get(id))).then(run);
	for (const id of ids) turns.set(id, mine);
	const done = () => {
		for (const id of ids) if (turns.get(id) === mine) turns.delete(id);
	};
	mine.then(done, done);
	return mine;
}
