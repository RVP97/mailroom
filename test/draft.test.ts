import { describe, expect, it } from "vitest";
import { Draft, type DraftAnswer, type DraftSave, SAVE_AFTER } from "@/lib/draft";

type Fields = { subject: string; alias?: string };
const at = (n: number) => `2026-01-05T10:00:${String(n).padStart(2, "0")}.000Z`;
const CLASH: DraftAnswer = { conflict: { who: "Ana", mine: false, updated_at: at(40) } };

/** A draft over a pretend server: each save waits for its answer, and time moves by hand. */
function setup(first: Fields = { subject: "A" }, auto?: (now: Fields, was: Fields) => Fields) {
	let now = 0;
	let timers: { at: number; run: () => void }[] = [];
	const sent: DraftSave<Fields>[] = [];
	const answers: { resolve: (a: DraftAnswer) => void; reject: (e: unknown) => void }[] = [];
	const draft = new Draft<Fields>("one", first, at(0), {
		send: (save) => {
			sent.push(save);
			return new Promise((resolve, reject) => answers.push({ resolve, reject }));
		},
		auto,
		why: async (e) => ({ message: String(e), network: e === "offline" }),
		clock: () => now,
		later: (run, ms) => {
			const timer = { at: now + ms, run };
			timers.push(timer);
			return () => {
				timers = timers.filter((t) => t !== timer);
			};
		},
	});
	const settled = async () => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
	};
	return {
		draft,
		sent,
		pass: async (ms: number) => {
			now += ms;
			const due = timers.filter((t) => t.at <= now);
			timers = timers.filter((t) => t.at > now);
			for (const t of due) t.run();
			await settled();
		},
		answer: async (a: DraftAnswer) => {
			answers.shift()?.resolve(a);
			await settled();
		},
		fail: async (e: unknown) => {
			answers.shift()?.reject(e);
			await settled();
		},
	};
}

describe("a draft that saves itself", () => {
	it("saves once a pause after the last change, on the version it was made on", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		expect(t.draft.get().state).toBe("saved");
		t.draft.edit({ subject: "Ab" });
		await t.pass(SAVE_AFTER - 1);
		t.draft.edit({ subject: "Abc" });
		await t.pass(SAVE_AFTER - 1);
		expect(t.sent).toEqual([]);
		expect(t.draft.get()).toMatchObject({ state: "saving", dirty: true });
		await t.pass(1);
		expect(t.sent).toEqual([
			{ id: "one", fields: { subject: "Abc" }, seen: at(0), auto: true, publish: false },
		]);
		await t.answer({ saved: { updated_at: at(1) } });
		expect(t.draft.get()).toMatchObject({ state: "saved", dirty: false, at: at(1) });
		await t.pass(60_000);
		expect(t.sent).toHaveLength(1);
	});

	it("doesn't wait forever for someone who never pauses", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		for (let i = 0; i < 11; i++) {
			t.draft.edit({ subject: `A${i}` });
			await t.pass(1000);
		}
		expect(t.sent).toHaveLength(1);
	});

	it("keeps what's typed during a save, and saves it after on the new version", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "B" });
		await t.pass(SAVE_AFTER);
		t.draft.edit({ subject: "Bc" });
		await t.pass(SAVE_AFTER);
		// One at a time.
		expect(t.sent).toHaveLength(1);
		await t.answer({ saved: { updated_at: at(1) } });
		// The page loading its own save changes nothing here.
		expect(t.draft.loaded("one", { subject: "B" }, at(1))).toBe(false);
		await t.pass(SAVE_AFTER);
		expect(t.sent[1]).toMatchObject({ fields: { subject: "Bc" }, seen: at(1) });
	});

	it("saves nothing by itself when that's the person's to do", async () => {
		const t = setup();
		t.draft.edit({ subject: "B" });
		await t.pass(60_000);
		expect(await t.draft.flush()).toBe(false);
		expect(t.sent).toEqual([]);
		expect(t.draft.get()).toMatchObject({ state: "unsaved", dirty: true });
		const saving = t.draft.save();
		await t.answer({ saved: { updated_at: at(1) } });
		expect(await saving).toBe(true);
		expect(t.sent[0]).toMatchObject({ auto: false, publish: false });
	});

	it("leaves the alias for the person's own save, and never publishes", async () => {
		const t = setup({ subject: "A", alias: "old" }, (now, was) => ({
			...now,
			alias: was.alias,
		}));
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "A", alias: "ne" });
		await t.pass(60_000);
		expect(t.sent).toEqual([]);
		expect(t.draft.get().state).toBe("unsaved");
		t.draft.edit({ subject: "B", alias: "new" });
		await t.pass(SAVE_AFTER);
		expect(t.sent[0]).toMatchObject({
			fields: { subject: "B", alias: "old" },
			publish: false,
		});
		await t.answer({ saved: { updated_at: at(1) } });
		expect(t.draft.get()).toMatchObject({ state: "unsaved", dirty: true });
		await t.pass(60_000);
		expect(t.sent).toHaveLength(1);
		void t.draft.save(true);
		expect(t.sent[1]).toMatchObject({ fields: { alias: "new" }, publish: true });
	});
});

describe("when someone else saved", () => {
	it("stops, and keeps theirs until one is picked", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "Mine" });
		await t.pass(SAVE_AFTER);
		await t.answer(CLASH);
		expect(t.draft.get()).toMatchObject({ state: "conflict", conflict: { who: "Ana" } });
		t.draft.edit({ subject: "Mine too" });
		await t.pass(60_000);
		expect(await t.draft.save()).toBe(false);
		expect(t.sent).toHaveLength(1);

		const keeping = t.draft.keepMine();
		expect(t.sent[1]).toMatchObject({ fields: { subject: "Mine too" }, seen: at(40) });
		await t.answer({ saved: { updated_at: at(41) } });
		expect(await keeping).toBe(true);
		expect(t.draft.get().state).toBe("saved");
	});

	it("takes theirs when asked", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "Mine" });
		await t.pass(SAVE_AFTER);
		await t.answer(CLASH);
		expect(t.draft.loaded("one", { subject: "Theirs" }, at(40))).toBe(false);
		expect(t.draft.loaded("one", { subject: "Theirs" }, at(40), true)).toBe(true);
		expect(t.draft.get()).toMatchObject({ state: "saved", dirty: false, at: at(40) });
		await t.pass(60_000);
		expect(t.sent).toHaveLength(1);
	});

	it("shows a newer version the page loads only over nothing unsaved", () => {
		const t = setup();
		expect(t.draft.loaded("one", { subject: "Newer" }, at(5))).toBe(true);
		t.draft.edit({ subject: "Mine" });
		expect(t.draft.loaded("one", { subject: "Newest" }, at(6))).toBe(false);
		expect(t.draft.dirty).toBe(true);
	});
});

describe("when only its schedule changed", () => {
	it("goes on from there without asking", async () => {
		const t = setup();
		t.draft.edit({ subject: "Mine" });
		expect(t.draft.loaded("one", { subject: "A" }, at(9))).toBe(false);
		t.draft.setAutomatic(true);
		await t.pass(SAVE_AFTER);
		expect(t.sent[0]).toMatchObject({ fields: { subject: "Mine" }, seen: at(9) });
	});
});

describe("when a save doesn't work", () => {
	it("tries what was refused once it can be saved again", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "B" });
		await t.pass(SAVE_AFTER);
		await t.fail("It's scheduled");
		t.draft.setAutomatic(false);
		await t.pass(60_000);
		t.draft.setAutomatic(true);
		await t.pass(SAVE_AFTER);
		expect(t.sent).toHaveLength(2);
	});

	it("tries what the server refused again only once it's changed", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "bad" });
		await t.pass(SAVE_AFTER);
		await t.fail("No such address");
		expect(t.draft.get()).toMatchObject({ state: "failed", error: "No such address" });
		await t.pass(60_000);
		expect(t.sent).toHaveLength(1);
		t.draft.edit({ subject: "good" });
		await t.pass(SAVE_AFTER);
		await t.answer({ saved: { updated_at: at(1) } });
		expect(t.draft.get()).toMatchObject({ state: "saved", error: null });
	});

	it("sends a save whose answer was lost again as it was, then the rest", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "B" });
		await t.pass(SAVE_AFTER);
		await t.fail("offline");
		t.draft.edit({ subject: "Bc" });
		await t.pass(60_000);
		expect(t.sent[1]).toMatchObject({ fields: { subject: "B" }, seen: at(0) });
		await t.answer({ saved: { updated_at: at(1) } });
		expect(t.sent[2]).toMatchObject({ fields: { subject: "Bc" }, seen: at(1) });
		await t.answer({ saved: { updated_at: at(2) } });
		expect(t.draft.get()).toMatchObject({ state: "saved", dirty: false });
	});

	it("saves nothing after it's deleted", async () => {
		const t = setup();
		t.draft.setAutomatic(true);
		t.draft.edit({ subject: "B" });
		t.draft.close();
		await t.pass(60_000);
		expect(t.sent).toEqual([]);
		expect(t.draft.dirty).toBe(false);
	});
});
