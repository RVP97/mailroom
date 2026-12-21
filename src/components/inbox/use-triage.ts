import { useCallback, useRef } from "react";
import { toast } from "sonner";
import {
	changeFor,
	inTurn,
	type Row,
	type RowsChange,
	type Triage,
	undoOf,
	undoSteps,
} from "@/components/inbox/rows";
import { bulkUpdateConversationsFn, updateConversationFn } from "@/functions/inboxes";

/** useOptimisticState's save, over whatever shows these conversations. */
type Save = (
	change: RowsChange,
	write: () => Promise<unknown>,
	failed?: (message: string) => void,
) => Promise<boolean>;

export type TriageOptions = {
	/** Said at once; with `undo`, the toast can take it back. */
	done?: string;
	undo?: boolean;
	/** What didn't happen, if it fails: "Not resolved". */
	failed: string;
	/** Stay on it, though it leaves the list (its reply is still being sent there). */
	stay?: boolean;
};

export type RunTriage = (rows: readonly Row[], patch: Triage, o: TriageOptions) => Promise<boolean>;

const UNDO_MS = 8_000;
let toasts = 0;

const subjectOf = (rows: readonly Row[]) =>
	rows.length === 1 ? rows[0]?.subject || "(no subject)" : `${rows.length} conversations`;

/** The same write for several conversations. Those it couldn't change are an error that says how many. */
async function writeAll(ids: string[], patch: Triage) {
	if (ids.length === 1) return updateConversationFn({ data: { id: ids[0] as string, ...patch } });
	const r = await bulkUpdateConversationsFn({ data: { ids, ...bulk(patch) } });
	if (r.failed.length)
		throw new Error(`${r.failed.length} of ${ids.length}: ${r.failed[0]?.error}`);
	return null;
}

const bulk = ({ tags: _t, ...patch }: Triage) => patch;

/**
 * Resolve, snooze, assign, set priority or tags, mark read: shown at once, written behind it, put
 * back with a toast if the write fails.
 */
export function useTriage(o: {
	save: Save;
	people: readonly { reader: string; name: string; type: "person" | "agent" }[];
	/** The rows on the list now, to put back on an Undo. */
	listed?: readonly Row[];
	/** Saved (with the conversation as the server answered it), or `change` null: it failed. */
	onWritten: (ids: string[], change: RowsChange | null, saved: Row | null) => void;
	/** Shows a conversation: an undone one, or one whose change failed. */
	onOpen?: (id: string) => void;
}): RunTriage {
	const latest = useRef(o);
	latest.current = o;
	return useCallback(async (rows, patch, { done, undo, failed }) => {
		const { save, people, listed = [] } = latest.current;
		// Later than this action: whatever the page has by then.
		const onWritten: typeof o.onWritten = (...a) => latest.current.onWritten(...a);
		const open = (id: string) => latest.current.onOpen?.(id);
		if (!rows.length) return true;
		const ids = rows.map((r) => r.id);
		const one = ids.length === 1 ? ids[0] : undefined;
		const change = changeFor(rows, patch, people);
		const toastId = `triage-${++toasts}`;
		const explain = (what: string, id?: string) => (message: string) => {
			toast.error(`${what}: ${subjectOf(rows)}`, {
				id,
				description: message,
				duration: UNDO_MS,
				action:
					one && latest.current.onOpen
						? { label: "Open", onClick: () => open(one) }
						: undefined,
			});
			// Some of several may have changed: show what the server has.
			onWritten(ids, null, null);
		};

		const takeBack = () => {
			const at = Date.now();
			// The ones that go back the same way, in one write.
			const groups = new Map<string, { ids: string[]; steps: Triage[] }>();
			for (const r of rows) {
				const steps = undoSteps(r, patch, at);
				const key = JSON.stringify(steps);
				const g = groups.get(key) ?? { ids: [], steps };
				g.ids.push(r.id);
				groups.set(key, g);
			}
			const undone = undoOf(change, rows, listed);
			toast.success("Undone");
			void latest.current.save(
				undone,
				() =>
					inTurn(ids, async () => {
						let last: Row | null = null;
						for (const g of groups.values())
							for (const step of g.steps) last = await writeAll(g.ids, step);
						onWritten(ids, undone, last);
					}),
				explain("Not undone"),
			);
			if (one) open(one);
		};

		if (done)
			toast.success(done, {
				id: toastId,
				...(undo
					? { duration: UNDO_MS, action: { label: "Undo", onClick: takeBack } }
					: {}),
			});
		return save(
			change,
			() => inTurn(ids, async () => onWritten(ids, change, await writeAll(ids, patch))),
			explain(failed, done && toastId),
		);
	}, []);
}
