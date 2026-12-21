/**
 * Undo and redo for the email editor. Documents are never changed in place, so a step is just the
 * document before it, sharing whatever didn't change with its neighbors.
 *
 * Typing is one step per pause: changes with the same `key` (the block and the field) join the last
 * step while they keep coming, and a run of them that goes on starts a new step every so often, so
 * undo never takes back minutes of writing at once.
 */

/** Steps kept. */
export const MAX_STEPS = 200;
/** A pause this long ends a step. */
const PAUSE_MS = 1_000;
/** The longest a step without pauses gets. */
const RUN_MS = 8_000;

export type EditHistory<T> = {
	past: T[];
	future: T[];
	/** The step still taking changes: what's being changed, since when, and the last change. */
	open: { key: string; from: number; at: number } | null;
};

export const newHistory = <T>(): EditHistory<T> => ({ past: [], future: [], open: null });

/** Before a change: `before` becomes a step to go back to, unless the change joins the last one. */
export function record<T>(
	h: EditHistory<T>,
	before: T,
	key: string | null,
	now = Date.now(),
): EditHistory<T> {
	const { open } = h;
	if (
		key &&
		open?.key === key &&
		h.past.length &&
		now - open.at < PAUSE_MS &&
		now - open.from < RUN_MS
	)
		return { ...h, future: [], open: { ...open, at: now } };
	return {
		past: [...h.past.slice(1 - MAX_STEPS), before],
		future: [],
		open: key ? { key, from: now, at: now } : null,
	};
}

/** One step back: the history after it and the document to show, or null with none left. */
export function undo<T>(h: EditHistory<T>, current: T): { history: EditHistory<T>; doc: T } | null {
	if (!h.past.length) return null;
	return {
		history: { past: h.past.slice(0, -1), future: [...h.future, current], open: null },
		doc: h.past[h.past.length - 1] as T,
	};
}

/** One step forward again. */
export function redo<T>(h: EditHistory<T>, current: T): { history: EditHistory<T>; doc: T } | null {
	if (!h.future.length) return null;
	return {
		history: { past: [...h.past, current], future: h.future.slice(0, -1), open: null },
		doc: h.future[h.future.length - 1] as T,
	};
}

/** Settings picked, not typed or dragged: each pick is its own step (as a palette, many at once, is). */
const PICKED = new Set([
	"align",
	"level",
	"size",
	"full",
	"ratio",
	"shape",
	"font",
	"heading_font",
]);

/** The key of a change to a block (or the email's style): what it changes, if it can go on. */
export function changeKey(id: string, patch: object) {
	const [field, ...more] = Object.keys(patch);
	return !field || more.length || PICKED.has(field) ? null : `${id}:${field}`;
}
