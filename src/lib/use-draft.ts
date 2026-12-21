import { useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Draft, type DraftAnswer, type DraftSave } from "@/lib/draft";
import { errorMessage } from "@/lib/errors";
import { isNetworkError } from "@/lib/network-error";
import { useSketching } from "@/lib/sketch";

/**
 * A page's form over a saved draft (`src/lib/draft.ts`): it saves itself while `automatic`, takes
 * newer versions the page loads, and answers with what to show about it (DraftStatus, DraftGuard).
 */
export function useDraft<Form extends object, Fields>(o: {
	id: string;
	/** The updated_at of what the page loaded. */
	at: string;
	/** The form of what the page loaded. */
	form: () => Form;
	toFields: (form: Form) => Fields;
	/** The person can save it. */
	editable: boolean;
	/** It saves by itself; otherwise only when the person says. */
	automatic: boolean;
	/** What a save by itself may keep. */
	auto?: (now: Fields, saved: Fields) => Fields;
	send: (save: DraftSave<Fields>) => Promise<DraftAnswer>;
	/** Whether the page loads again after it saved by itself (its facts follow what's saved). */
	reload: boolean;
}) {
	const router = useRouter();
	const sketching = useSketching();
	const latest = useRef(o);
	latest.current = o;
	const [form, setForm] = useState(o.form);
	const fields = useMemo(() => o.toFields(form), [form, o.toFields]);
	const [draft] = useState(
		() =>
			new Draft<Fields>(o.id, fields, o.at, {
				send: (save) => latest.current.send(save),
				auto: (now, saved) => latest.current.auto?.(now, saved) ?? now,
				why: async (error) => ({
					message: isNetworkError(error)
						? "Mailroom couldn't be reached"
						: await errorMessage(error),
					network: isNetworkError(error),
				}),
				onSaved: (save) => {
					if (save.auto && latest.current.reload) void router.invalidate();
				},
			}),
	);
	const view = useSyncExternalStore(draft.subscribe, draft.get, draft.get);
	/** The page's next version is taken whatever is here (they asked for it). */
	const instead = useRef(false);
	const [asked, setAsked] = useState(0);

	useEffect(() => draft.edit(fields), [draft, fields]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: when the page loads another version, or theirs was asked for
	useEffect(() => {
		if (sketching) return;
		const now = latest.current.form();
		if (!draft.loaded(o.id, latest.current.toFields(now), o.at, instead.current)) return;
		instead.current = false;
		setForm(now);
	}, [draft, o.id, o.at, asked, sketching]);
	useEffect(() => {
		draft.setAutomatic(o.automatic && !sketching);
	}, [draft, o.automatic, sketching]);
	useEffect(() => {
		draft.open();
		// Another tab or app: what's here goes now.
		const hidden = () => {
			if (document.visibilityState === "hidden") void draft.flush();
		};
		const online = () => void draft.flush();
		document.addEventListener("visibilitychange", hidden);
		window.addEventListener("online", online);
		return () => {
			document.removeEventListener("visibilitychange", hidden);
			window.removeEventListener("online", online);
			draft.close();
		};
	}, [draft]);

	/** Whose version stays is being asked. Each clash asks once; the status asks again. */
	const [clashing, setClashing] = useState(false);
	const clash = view.conflict?.updated_at;
	useEffect(() => setClashing(!!clash), [clash]);

	const [busy, setBusy] = useState<"save" | "publish" | null>(null);
	const during = async (what: "save" | "publish", save: () => Promise<boolean>) => {
		setBusy(what);
		try {
			const ok = await save();
			const { error, conflict } = draft.get();
			if (conflict) setClashing(true);
			else if (!ok && error) toast.error(error);
			if (ok) await router.invalidate();
			return ok;
		} finally {
			setBusy(null);
		}
	};
	const save = (publish = false) =>
		during(publish ? "publish" : "save", () => draft.save(publish));

	/** The page behind shows what was saved while it didn't load again. */
	const catchUp = async () => {
		if (latest.current.at < draft.get().at) await router.invalidate();
	};

	return {
		form,
		setForm,
		set: <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v })),
		view,
		dirty: o.editable && view.dirty,
		/** What the version last saved says. */
		base: draft.base,
		busy,
		clashing,
		setClashing,
		/** Saves all of it now. False when it isn't saved (why was said). */
		save,
		/**
		 * Saves what isn't, and brings the page up to what's saved, before something uses it. False
		 * when it couldn't be saved (why was said).
		 */
		settle: async () => {
			if (o.editable && draft.get().dirty) {
				if (!latest.current.automatic) return save();
				// What only the person's own save keeps (a template's alias) may wait.
				return during(
					"save",
					async () => (await draft.flush()) || draft.get().state === "unsaved",
				);
			}
			await catchUp();
			return true;
		},
		/** The builder closed: saves what saves by itself, and the page shows it. */
		rest: async () => {
			await draft.flush();
			await catchUp();
		},
		/** Saves what a save by itself may, on the way out of the page. */
		flush: draft.flush.bind(draft),
		keepMine: () => during("save", () => draft.keepMine()),
		/** The saved version, over what's here. */
		takeTheirs: async () => {
			instead.current = true;
			await router.invalidate();
			setAsked((n) => n + 1);
		},
		/** It's gone (deleted): nothing more to save. */
		drop: () => draft.close(),
	};
}

/** What a page passes on to show about its draft. */
export type DraftHandle = Pick<
	ReturnType<typeof useDraft>,
	"view" | "save" | "clashing" | "setClashing" | "takeTheirs" | "keepMine" | "flush" | "dirty"
>;
