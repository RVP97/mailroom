import type { Conflict } from "@/functions/call";

/**
 * A draft being edited, and what of it is saved. It saves a moment after the last change, one
 * save at a time, and each save says which version it was made on. When someone else saved since,
 * it stops and waits for the person to pick one. Letters typed while a save is on its way stay.
 */

export type DraftState =
	/** Everything is saved. */
	| "saved"
	/** A save is on its way, or about to be. */
	| "saving"
	/** Changes only a save by hand keeps. */
	| "unsaved"
	/** The last save didn't work (`error` says why). */
	| "failed"
	/** Someone saved another version since (`conflict` says who). */
	| "conflict";

export type DraftView = {
	state: DraftState;
	/** Something here isn't saved yet. */
	dirty: boolean;
	error: string | null;
	conflict: Conflict | null;
	/** The updated_at of the version last saved or loaded. */
	at: string;
};

export type DraftSave<F> = {
	id: string;
	fields: F;
	/** The updated_at of the version it was edited from. */
	seen: string;
	/** Saved by itself, not by the person. */
	auto: boolean;
	publish: boolean;
};

export type DraftAnswer = { saved: { updated_at: string } } | { conflict: Conflict };

type Options<F> = {
	send: (save: DraftSave<F>) => Promise<DraftAnswer>;
	/** What a save by itself may keep: the rest waits for the person's own save. */
	auto?: (now: F, saved: F) => F;
	/** What went wrong, and whether it was only the network (then it tries again by itself). */
	why: (error: unknown) => Promise<{ message: string; network: boolean }>;
	onSaved?: (save: DraftSave<F>) => void;
	later?: (run: () => void, ms: number) => () => void;
	clock?: () => number;
};

/** How long a pause in the changes saves them. */
export const SAVE_AFTER = 1500;
/** The longest changes wait while someone keeps typing. */
const SAVE_WITHIN = 10_000;
const TRY_AGAIN = 5000;

type How = { auto: boolean; publish: boolean };

export class Draft<F> {
	private saved: { json: string; fields: F; at: string };
	private json: string;
	private cancel: (() => void) | null = null;
	/** When the oldest change that isn't saved was made. */
	private since: number | null = null;
	private flight: Promise<boolean> | null = null;
	/** A save whose answer never came: it may be in, so it goes again as it was. */
	private lost: { fields: F; auto: boolean } | null = null;
	private error: string | null = null;
	/** What the server wouldn't take: it goes again by itself only once it's changed. */
	private refused: string | null = null;
	private clash: { conflict: Conflict; how: How } | null = null;
	private automatic = false;
	private closed = false;
	private listeners = new Set<() => void>();
	private view: DraftView;
	private readonly later: (run: () => void, ms: number) => () => void;
	private readonly clock: () => number;

	constructor(
		private id: string,
		private now: F,
		at: string,
		private readonly o: Options<F>,
	) {
		this.json = JSON.stringify(now);
		this.saved = { json: this.json, fields: now, at };
		this.later =
			o.later ??
			((run, ms) => {
				const t = setTimeout(run, ms);
				return () => clearTimeout(t);
			});
		this.clock = o.clock ?? Date.now;
		this.view = this.look();
	}

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	get = () => this.view;

	get dirty() {
		return !this.closed && this.json !== this.saved.json;
	}

	/** What the version last saved says. */
	get base() {
		return this.saved.fields;
	}

	/** Changes are saved by themselves from now on, or wait for the person's own save. */
	setAutomatic(on: boolean) {
		if (this.automatic === on) return;
		this.automatic = on;
		// It can be saved again (unscheduled): what was refused goes too.
		if (on) this.refused = null;
		this.schedule();
		this.tell();
	}

	edit(fields: F) {
		const json = JSON.stringify(fields);
		if (json === this.json) return;
		this.now = fields;
		this.json = json;
		if (json === this.saved.json) this.error = null;
		this.schedule();
		this.tell();
	}

	/**
	 * What the page loaded. Taken when it's newer and nothing here is waiting to be saved (or when
	 * `instead`: the person asked for it); true when it was, and the form should show it.
	 */
	loaded(id: string, fields: F, at: string, instead = false) {
		if (id === this.id) {
			if (at < this.saved.at) return false;
			if (at === this.saved.at && !(instead && this.dirty)) return false;
			if (!instead && (this.dirty || this.flight || this.lost)) {
				// Newer, but it says the same (it was planned, or unscheduled): mine still goes on it.
				if (
					!this.flight &&
					!this.lost &&
					!this.clash &&
					JSON.stringify(fields) === this.saved.json
				) {
					this.saved = { ...this.saved, at };
					this.tell();
				}
				return false;
			}
		}
		this.id = id;
		this.now = fields;
		this.json = JSON.stringify(fields);
		this.saved = { json: this.json, fields, at };
		this.lost = null;
		this.error = null;
		this.refused = null;
		this.clash = null;
		this.stop();
		this.tell();
		return true;
	}

	/** The person's own save: all of it. True when everything they had is saved. */
	save(publish = false) {
		return this.send({ auto: false, publish });
	}

	/** Saves what a save by itself may, now instead of in a moment. */
	flush() {
		return this.automatic ? this.send({ auto: true, publish: false }) : Promise.resolve(false);
	}

	/** Theirs is replaced by what's here. */
	keepMine() {
		const clash = this.clash;
		if (!clash) return Promise.resolve(false);
		this.clash = null;
		this.saved = { ...this.saved, at: clash.conflict.updated_at };
		return this.send(clash.how, true);
	}

	open() {
		this.closed = false;
		this.schedule();
	}

	/** Nothing is saved from here on (the page closed, or the draft was deleted). */
	close() {
		this.closed = true;
		this.stop();
	}

	private automaticFields() {
		return this.o.auto ? this.o.auto(this.now, this.saved.fields) : this.now;
	}

	private waiting() {
		if (this.lost) return true;
		if (!this.dirty) return false;
		const json = JSON.stringify(this.automaticFields());
		return json !== this.saved.json && json !== this.refused;
	}

	private stop() {
		this.cancel?.();
		this.cancel = null;
		this.since = null;
	}

	private schedule(wait = SAVE_AFTER) {
		this.cancel?.();
		this.cancel = null;
		if (!this.automatic || this.closed || this.clash || !this.waiting()) {
			this.since = null;
			return;
		}
		const now = this.clock();
		this.since ??= now;
		const ms = Math.min(wait, Math.max(0, this.since + SAVE_WITHIN - now));
		this.cancel = this.later(() => {
			this.cancel = null;
			void this.flush();
		}, ms);
	}

	/** `anyway`: even when it says what was last saved here (theirs is saved over it now). */
	private async send(how: How, anyway = false): Promise<boolean> {
		while (this.flight) await this.flight;
		if (this.closed || this.clash) return false;
		const { lost } = this;
		const fields = lost?.fields ?? (how.auto ? this.automaticFields() : this.now);
		const json = JSON.stringify(fields);
		if (!lost && !how.publish && !anyway && json === this.saved.json) {
			this.schedule();
			this.tell();
			return !this.dirty;
		}
		this.stop();
		const { id } = this;
		const save: DraftSave<F> = {
			id,
			fields,
			seen: this.saved.at,
			auto: lost?.auto ?? how.auto,
			publish: !lost && how.publish,
		};
		const flight = (async () => {
			let again: number | undefined;
			try {
				const answer = await this.o.send(save);
				if (this.id !== id || this.closed) return false;
				this.lost = null;
				this.error = null;
				this.refused = null;
				if ("conflict" in answer) {
					this.clash = { conflict: answer.conflict, how };
					return false;
				}
				this.saved = { json, fields, at: answer.saved.updated_at };
				this.o.onSaved?.(save);
				return true;
			} catch (error) {
				const { message, network } = await this.o.why(error);
				if (this.id !== id || this.closed) return false;
				this.error = message;
				this.lost = network ? { fields, auto: save.auto } : null;
				if (network) again = TRY_AGAIN;
				else this.refused = json;
				return false;
			} finally {
				this.flight = null;
				this.schedule(again);
				this.tell();
			}
		})();
		this.flight = flight;
		this.tell();
		if (!(await flight)) return false;
		// The one before was sent first: now what was asked for.
		if (lost) return this.send(how);
		return !this.dirty;
	}

	private look(): DraftView {
		const { dirty, clash } = this;
		const error = this.error;
		return {
			state: clash
				? "conflict"
				: this.flight
					? "saving"
					: error && (dirty || this.lost)
						? "failed"
						: this.cancel
							? "saving"
							: dirty
								? "unsaved"
								: "saved",
			dirty: dirty || !!clash,
			error,
			conflict: clash?.conflict ?? null,
			at: this.saved.at,
		};
	}

	private tell() {
		this.view = this.look();
		for (const listener of this.listeners) listener();
	}
}
