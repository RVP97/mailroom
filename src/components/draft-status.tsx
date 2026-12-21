import { useBlocker } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Conflict } from "@/functions/call";
import { formatRelative } from "@/lib/format";
import type { DraftHandle } from "@/lib/use-draft";
import { cn } from "@/lib/utils";

/** Who saved the other version, to start a sentence. */
const whoOf = (c: Conflict) => (c.mine ? "You, in another tab," : (c.who ?? "Someone else"));

/** Whether a draft is saved, beside its buttons. A clash or a failed save can be pressed. */
export function DraftStatus({ draft, className }: { draft: DraftHandle; className?: string }) {
	const { view } = draft;
	const onRetry = () => void draft.save();
	const onConflict = () => draft.setClashing(true);
	const { state, error, conflict } = view;
	const look = cn("text-xs whitespace-nowrap text-muted-foreground", className);
	if (state === "conflict" && conflict)
		return (
			<button
				type="button"
				onClick={onConflict}
				className={cn(look, "font-medium text-destructive hover:underline")}
			>
				Not saved: changed elsewhere
			</button>
		);
	if (state === "failed")
		return (
			<button
				type="button"
				onClick={onRetry}
				title={`${error}. Press to try again.`}
				className={cn(look, "font-medium text-destructive hover:underline")}
			>
				Couldn't save
			</button>
		);
	return (
		<span className={look}>
			{state === "saving" ? "Saving…" : state === "unsaved" ? "Unsaved changes" : "Saved"}
		</span>
	);
}

/** Someone saved the draft while it was being edited here: whose version stays. */
function DraftConflict({ draft }: { draft: DraftHandle }) {
	const { conflict } = draft.view;
	const [busy, setBusy] = useState<"theirs" | "mine" | null>(null);
	const pick = async (which: "theirs" | "mine") => {
		setBusy(which);
		try {
			await (which === "mine" ? draft.keepMine() : draft.takeTheirs());
			draft.setClashing(false);
		} finally {
			setBusy(null);
		}
	};
	// What it said stays while it closes.
	const [last, setLast] = useState(conflict);
	if (conflict && conflict !== last) setLast(conflict);
	return (
		<AlertDialog
			open={draft.clashing && !!conflict}
			onOpenChange={(v) => !busy && draft.setClashing(v)}
		>
			<AlertDialogContent className="data-[size=default]:sm:max-w-md">
				<AlertDialogHeader>
					<AlertDialogTitle>
						{last?.mine
							? "You changed this in another tab"
							: `${last?.who ?? "Someone else"} changed this`}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{last && whoOf(last)} saved another version{" "}
						{last && formatRelative(last.updated_at)}, so your latest changes aren't
						saved. Reload to get {last?.mine ? "that" : "their"} version and lose those
						changes, or keep yours in its place.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={!!busy}>Decide later</AlertDialogCancel>
					<Button
						variant="outline"
						disabled={!!busy}
						onClick={() => pick("theirs")}
					>
						{busy === "theirs" && <Spinner />}
						{last?.mine ? "Reload that one" : "Reload theirs"}
					</Button>
					<Button
						disabled={!!busy}
						onClick={() => pick("mine")}
					>
						{busy === "mine" && <Spinner />}
						Keep mine
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** What a page with a draft asks: whose version stays, and before leaving it unsaved. */
export function DraftGuard({ draft }: { draft: DraftHandle }) {
	const { conflict, error } = draft.view;
	return (
		<>
			<DraftConflict draft={draft} />
			<LeaveGuard
				dirty={draft.dirty}
				flush={draft.flush}
				why={conflict ? "it was changed elsewhere" : error}
			/>
		</>
	);
}

/** How long leaving waits for a last save before it asks. */
const LAST_SAVE = 4000;

/**
 * Asks before a page with unsaved changes is left: a link, Back, closing or reloading the tab.
 * With `flush`, what can still be saved is saved first and nobody is asked.
 */
export function LeaveGuard({
	dirty,
	flush,
	why,
}: {
	dirty: boolean;
	/** Tries to save it; false when something is still unsaved. */
	flush?: () => Promise<boolean>;
	why?: string | null;
}) {
	const now = useRef({ dirty, flush });
	now.current = { dirty, flush };
	const blocked = useBlocker({
		shouldBlockFn: useCallback(async ({ current, next }) => {
			if (current.pathname === next.pathname || !now.current.dirty) return false;
			const saved = await Promise.race([
				now.current.flush?.() ?? false,
				new Promise<false>((done) => setTimeout(() => done(false), LAST_SAVE)),
			]);
			return !saved;
		}, []),
		enableBeforeUnload: useCallback(() => now.current.dirty, []),
		withResolver: true,
	});
	return (
		<AlertDialog
			open={blocked.status === "blocked"}
			onOpenChange={(open) => !open && blocked.reset?.()}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Leave without saving?</AlertDialogTitle>
					<AlertDialogDescription>
						{why
							? `Your latest changes aren't saved: ${why}. Leaving loses them.`
							: "Your latest changes aren't saved. Leaving loses them."}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Stay</AlertDialogCancel>
					<Button
						variant="destructive"
						onClick={() => blocked.proceed?.()}
					>
						Leave
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
