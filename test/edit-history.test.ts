import { describe, expect, it } from "vitest";
import {
	changeKey,
	type EditHistory,
	MAX_STEPS,
	newHistory,
	record,
	redo,
	undo,
} from "@/lib/edit-history";

/** An editor of a string: each change goes in at a time, under a key. */
function editor(start = "") {
	let doc = start;
	let h: EditHistory<string> = newHistory();
	return {
		change(next: string, key: string | null, at: number) {
			h = record(h, doc, key, at);
			doc = next;
		},
		type(text: string, key: string, from: number, every = 100) {
			[...text].forEach((c, i) => {
				this.change(doc + c, key, from + i * every);
			});
			return from + text.length * every;
		},
		step(go: typeof undo) {
			const r = go(h, doc);
			if (r) {
				h = r.history;
				doc = r.doc;
			}
			return doc;
		},
		get doc() {
			return doc;
		},
		get steps() {
			return h.past.length;
		},
	};
}

describe("the editor's undo", () => {
	it("takes back what was typed between pauses, not a letter at a time", () => {
		const e = editor();
		const t = e.type("Hello", "a:html", 0);
		e.type(" there", "a:html", t + 2_000);
		expect(e.steps).toBe(2);
		expect(e.step(undo)).toBe("Hello");
		expect(e.step(undo)).toBe("");
		expect(e.step(undo)).toBe("");
		expect(e.step(redo)).toBe("Hello");
		expect(e.step(redo)).toBe("Hello there");
	});

	it("starts a step when the typing moves to another block or field", () => {
		const e = editor();
		const t = e.type("One", "a:html", 0);
		const u = e.type("Two", "b:html", t);
		e.type("x", "b:url", u);
		expect(e.steps).toBe(3);
		expect(e.step(undo)).toBe("OneTwo");
		expect(e.step(undo)).toBe("One");
	});

	it("breaks up a long run without pauses", () => {
		const e = editor();
		e.type("w".repeat(300), "a:html", 0);
		expect(e.steps).toBe(4);
	});

	it("keeps a pick, a move or a deletion as its own step, however fast", () => {
		expect(changeKey("a", { align: "center" })).toBeNull();
		expect(changeKey("theme", { accent: "#111111", text: "#222222" })).toBeNull();
		expect(changeKey("a", { html: "x" })).toBe("a:html");
		const e = editor("0");
		for (let i = 1; i <= 3; i++) e.change(String(i), null, i);
		expect(e.steps).toBe(3);
		// Typing after one doesn't join it.
		e.type("4", "a:html", 4);
		expect(e.step(undo)).toBe("3");
	});

	it("keeps 200 steps after thousands of letters, and a new change drops what was undone", () => {
		const e = editor();
		let t = 0;
		for (let i = 0; i < 250; i++) t = e.type("letters ", "a:html", t + 5_000);
		expect(e.steps).toBe(MAX_STEPS);
		for (let i = 0; i < 150; i++) e.step(undo);
		expect(e.doc).toBe("letters ".repeat(100));
		e.type("x", "a:html", t + 60_000);
		expect(e.step(redo)).toBe(`${"letters ".repeat(100)}x`);
	});

	it("doesn't join typing after an undo to the step before it", () => {
		const e = editor();
		e.type("ab", "a:html", 0);
		e.step(undo);
		e.type("c", "a:html", 300);
		expect(e.doc).toBe("c");
		expect(e.step(undo)).toBe("");
	});
});
