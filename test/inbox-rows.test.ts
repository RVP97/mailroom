import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	applyRows,
	changeFor,
	gather,
	inTurn,
	type ListPage,
	mergeRows,
	neighborsOf,
	nextAfter,
	type Row,
	rangeSelection,
	type Scope,
	undoOf,
	undoSteps,
} from "@/components/inbox/rows";
import { changedIds } from "@/components/inbox/use-inbox-live";

/** The Inbox's list as data: optimistic triage, live rows, and what the keyboard selects. */

const NOW = Date.parse("2026-05-10T12:00:00.000Z");
const LATER = "2026-05-11T09:00:00.000Z";
const ME = "user:me";
const people = [
	{ reader: ME, name: "Ana", type: "person" as const },
	{ reader: "user:luis", name: "Luis", type: "person" as const },
];
const OPEN: Scope = { status: "open" };

function row(id: string, minute: number, o: Partial<Row> = {}): Row {
	const at = new Date(NOW - 3_600_000 + minute * 60_000).toISOString();
	return {
		object: "conversation",
		id,
		brand_id: "b",
		inbox_id: null,
		subject: `About ${id}`,
		contact: "guest@example.com",
		status: "open",
		unread: false,
		messages: 1,
		drafts: 0,
		snippet: null,
		last_message_at: at,
		last_inbound_at: at,
		last_reply_at: null,
		replied_by: null,
		resolved_at: null,
		created_at: at,
		assignee: null,
		tags: [],
		priority: "normal",
		snoozed_until: null,
		first_reply_at: null,
		sla: { reply_due_at: LATER, resolve_due_at: null, breached: [] },
		csat: null,
		held: false,
		held_at: null,
		channel: "email",
		...o,
	};
}

const rows = [row("a", 5), row("b", 4), row("c", 3)];
const page: ListPage = {
	data: rows,
	has_more: false,
	views: { open: 3, mine: 0, unassigned: 3, snoozed: 0, overdue: 0, held: 0 },
};
const ids = (p: ListPage) => p.data.map((r) => r.id);

describe("a triage action before the server answers", () => {
	it("takes a resolved conversation off the open list and out of its counts", () => {
		const change = changeFor([rows[1] as Row], { status: "resolved" }, people, NOW);
		const next = applyRows(page, change, OPEN, ME, NOW);
		expect(ids(next)).toEqual(["a", "c"]);
		expect(next.views).toMatchObject({ open: 2, unassigned: 2 });
		// The server's own answer already has it: nothing more to take off.
		expect(applyRows(next, change, OPEN, ME, NOW)).toEqual(next);
		// On the list of all of them it stays, resolved, with nothing due.
		const all = applyRows(page, change, { status: "all" }, ME, NOW);
		expect(all.data[1]).toMatchObject({ status: "resolved", sla: { reply_due_at: null } });
		expect(applyRows(all, change, { status: "all" }, ME, NOW).views).toEqual(all.views);
	});

	it("follows the view: snoozed, assigned, tagged and by priority", () => {
		const b = rows[1] as Row;
		const snoozed = changeFor([b], { snooze_until: LATER }, people, NOW);
		expect(applyRows(page, snoozed, OPEN, ME, NOW).views).toMatchObject({
			open: 2,
			snoozed: 1,
			unassigned: 2,
		});
		const taken = changeFor([b], { assignee: ME }, people, NOW);
		expect(ids(applyRows(page, taken, { status: "open", assignee: "none" }, ME, NOW))).toEqual([
			"a",
			"c",
		]);
		const kept = applyRows(page, taken, OPEN, ME, NOW);
		expect(kept.data[1]?.assignee).toMatchObject({ reader: ME, name: "Ana" });
		expect(kept.views).toMatchObject({ open: 3, mine: 1, unassigned: 2 });
		const tagged = changeFor([b], { tags: ["VIP "] }, people, NOW);
		expect(applyRows(page, tagged, OPEN, ME, NOW).data[1]?.tags).toEqual(["vip"]);
		const low = changeFor([b], { priority: "low" }, people, NOW);
		expect(ids(applyRows(page, low, { ...OPEN, priority: "normal" }, ME, NOW))).toEqual([
			"a",
			"c",
		]);
	});

	it("undoes it whether or not the server had already saved it", () => {
		const b = rows[1] as Row;
		const change = changeFor([b], { status: "resolved" }, people, NOW);
		const undo = undoOf(change, [b], rows);
		const gone = applyRows(page, change, OPEN, ME, NOW);
		expect(applyRows(gone, undo, OPEN, ME, NOW)).toEqual(page);
		expect(applyRows(page, undo, OPEN, ME, NOW)).toEqual(page);
	});

	it("writes back what there was", () => {
		const was = row("x", 1, {
			snoozed_until: LATER,
			assignee: { reader: "user:luis", name: "Luis", type: "person", until: null },
		});
		// Reopening clears the snooze, so it's set again after.
		expect(undoSteps(was, { status: "resolved" }, NOW)).toEqual([
			{ status: "open" },
			{ snooze_until: LATER },
		]);
		// One that has run out by now isn't: the server refuses a time in the past.
		expect(undoSteps(was, { status: "resolved" }, Date.parse(LATER) + 1)).toEqual([
			{ status: "open" },
		]);
		expect(undoSteps(was, { snooze_until: null }, NOW)).toEqual([{ snooze_until: LATER }]);
		expect(undoSteps(rows[0] as Row, { snooze_until: LATER }, NOW)).toEqual([
			{ snooze_until: null },
		]);
		expect(undoSteps(was, { assignee: ME }, NOW)).toEqual([{ assignee: "user:luis" }]);
		expect(undoSteps(rows[0] as Row, { assignee: ME }, NOW)).toEqual([{ assignee: null }]);
		// Already resolved when a selection was: nothing to undo.
		expect(undoSteps(row("y", 1, { status: "resolved" }), { status: "resolved" }, NOW)).toEqual(
			[],
		);
	});

	it("writes to one conversation in order, and others meanwhile", async () => {
		const log: string[] = [];
		let finish = () => {};
		const first = inTurn(["a"], async () => {
			await new Promise<void>((r) => {
				finish = r;
			});
			log.push("resolve");
			throw new Error("no");
		});
		const second = inTurn(["a", "b"], async () => log.push("undo"));
		await inTurn(["c"], async () => log.push("other"));
		expect(log).toEqual(["other"]);
		finish();
		await expect(first).rejects.toThrow("no");
		await second;
		expect(log).toEqual(["other", "resolve", "undo"]);
	});
});

describe("rows a live event names", () => {
	it("keeps a search's order: by the message each was found by", () => {
		const match = (day: string) => ({
			id: "m",
			kind: "note" as const,
			at: `2026-05-0${day}T00:00:00.000Z`,
			from: "Ana",
			snippet: "",
			highlights: [],
		});
		const page: ListPage = {
			data: [row("a", 1, { match: match("9") }), row("b", 9, { match: match("8") })],
			has_more: false,
			views: { open: 2, mine: 0, unassigned: 0, snoozed: 0, overdue: 0, held: 0 },
		};
		const fresh = row("b", 9, { match: match("8"), unread: true });
		const { data } = mergeRows(page, ["b"], { data: [fresh] });
		expect(data.map((r) => [r.id, r.unread])).toEqual([
			["a", false],
			["b", true],
		]);
	});

	it("changes them in place, adds new ones by date and drops those that left", () => {
		const newer = row("d", 9, { unread: true });
		const next = mergeRows(page, ["b", "c", "d"], {
			data: [{ ...(rows[2] as Row), messages: 7 }, newer],
			views: { ...page.views, open: 9 },
		});
		expect(ids(next)).toEqual(["d", "a", "c"]);
		expect(next.data[2]?.messages).toBe(7);
		// Untouched rows are the same objects.
		expect(next.data[1]).toBe(rows[0]);
		expect(next.views.open).toBe(9);
	});

	it("leaves one that belongs on a later page there", () => {
		const old = row("old", 1);
		expect(ids(mergeRows({ ...page, has_more: true }, ["old"], { data: [old] }))).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(ids(mergeRows(page, ["old"], { data: [old] }))).toEqual(["a", "b", "c", "old"]);
	});

	it("keeps the list to a page", () => {
		const full = {
			...page,
			data: Array.from({ length: 50 }, (_, i) => row(`r${i}`, 50 - i)),
		};
		const next = mergeRows(full, ["new"], { data: [row("new", 99)] });
		expect(next.data).toHaveLength(50);
		expect(next.data[0]?.id).toBe("new");
		expect(next.has_more).toBe(true);
	});

	it("reads which ones from the events", () => {
		expect(
			changedIds([
				{ kind: "updated", conversation_id: "a" },
				{ kind: "chat", conversation_id: "b" },
				{ kind: "updated", conversation_id: "a" },
				{ kind: "bulk" },
			]),
		).toEqual({ ids: ["a", "b"], all: false });
		expect(changedIds([{ kind: "merged", conversation_id: "a" }]).all).toBe(true);
		expect(changedIds([{ kind: "reconnected" }]).all).toBe(true);
	});
});

describe("gathering a burst", () => {
	beforeEach(() => void vi.useFakeTimers({ now: NOW }));
	afterEach(() => void vi.useRealTimers());

	it("hands over all of it once it goes quiet", () => {
		const got: number[][] = [];
		const g = gather((x: number[]) => got.push(x), 250, 1500);
		for (let i = 0; i < 5; i++) {
			g.add(i);
			vi.advanceTimersByTime(100);
		}
		expect(got).toEqual([]);
		vi.advanceTimersByTime(200);
		expect(got).toEqual([[0, 1, 2, 3, 4]]);
		g.add(9);
		g.cancel();
		vi.advanceTimersByTime(5000);
		expect(got).toHaveLength(1);
	});

	it("doesn't wait for quiet that never comes", () => {
		const got: number[][] = [];
		const g = gather((x: number[]) => got.push(x), 250, 1500);
		for (let i = 0; i < 40; i++) {
			g.add(i);
			vi.advanceTimersByTime(100);
		}
		expect(got.length).toBeGreaterThanOrEqual(2);
		expect(got[0]?.length).toBeLessThanOrEqual(16);
	});
});

describe("moving and selecting", () => {
	it("goes to the next conversation that stays", () => {
		expect(nextAfter(rows, "a", new Set(["a"]))).toBe("b");
		expect(nextAfter(rows, "a", new Set(["a", "b"]))).toBe("c");
		expect(nextAfter(rows, "c", new Set(["c"]))).toBe("b");
		expect(nextAfter(rows.slice(0, 1), "a", new Set(["a"]))).toBeUndefined();
	});

	it("knows the neighbors to load ahead", () => {
		expect(neighborsOf(rows, "a")).toEqual(["b", "c"]);
		expect(neighborsOf(rows, "b")).toEqual(["c", "a"]);
		expect(neighborsOf(rows, "gone")).toEqual([]);
	});

	it("extends a selection from where it started, and takes it back", () => {
		const base = new Set(["c"]);
		expect([...rangeSelection(rows, base, "a", "b")].sort()).toEqual(["a", "b", "c"]);
		expect([...rangeSelection(rows, new Set(), "b", "a")].sort()).toEqual(["a", "b"]);
		expect([...rangeSelection(rows, new Set(), "b", "b")]).toEqual(["b"]);
		expect([...rangeSelection(rows, base, "gone", "a")]).toEqual(["c"]);
	});
});
