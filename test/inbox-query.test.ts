import { describe, expect, it } from "vitest";
import {
	dayFrom,
	excerpt,
	marked,
	matches,
	parseQuery,
	pieces,
	type Term,
} from "@/lib/inbox-query";

const TODAY = "2026-12-21";
const words = (q: string) => parseQuery(q, TODAY).terms;
const hits = (text: string, q: string) => matches(text, words(q)).map(([a, b]) => text.slice(a, b));

describe("what's typed in the Inbox's search", () => {
	it("reads words, phrases and operators together", () => {
		const q = parseQuery(
			'refund "late check-in" from:ana to:support@acme.com tag:VIP inbox:"Front desk" is:unread is:Open assigned:me after:2026-03-01 before:2026/4/1 has:attachment',
			TODAY,
		);
		expect(q.terms).toEqual([
			{ tokens: ["refund"], prefix: true },
			{ tokens: ["late", "check", "in"], prefix: false },
		]);
		expect(q.from).toEqual([{ tokens: ["ana"], prefix: true }]);
		expect(q.to).toEqual([{ tokens: ["support", "acme", "com"], prefix: true }]);
		expect(q).toMatchObject({
			tags: ["vip"],
			inboxes: ["Front desk"],
			is: ["unread", "open"],
			assigned: ["me"],
			after: "2026-03-01",
			before: "2026-04-01",
			attachment: true,
			problems: [],
		});
	});

	it("takes a phrase still being typed, `in:` and an operator with nothing after it yet", () => {
		expect(words('"late che')).toEqual([{ tokens: ["late", "che"], prefix: true }]);
		expect(parseQuery("in:support", TODAY).inboxes).toEqual(["support"]);
		expect(parseQuery("refund from:", TODAY)).toMatchObject({
			terms: [{ tokens: ["refund"] }],
			from: [],
			problems: [],
		});
		expect(pieces("refund from:").at(-1)).toMatchObject({ op: "from", value: "", start: 7 });
	});

	it("says what it couldn't use, and leaves links and times as text", () => {
		const q = parseQuery("is:pending before:soon has:cheese", TODAY);
		expect(q.problems).toHaveLength(3);
		expect(q.problems[0]).toContain("is:pending");
		expect(q).toMatchObject({ is: [], before: null, attachment: false });
		expect(words("https://acme.com/a?b=1")[0]?.tokens).toEqual([
			"https",
			"acme",
			"com",
			"a",
			"b",
			"1",
		]);
		expect(words("at 10:30")[1]?.tokens).toEqual(["10", "30"]);
	});

	it("only ever gives letters and digits as tokens", () => {
		for (const q of [
			'"; DROP TABLE message_search; --',
			'a" OR scope:"b',
			"NEAR(a b) ^x {scope}:y (z) +w -v * \\ \u0000",
			'from:"x" OR 1=1',
		]) {
			const p = parseQuery(q, TODAY);
			for (const t of [...p.terms, ...p.from, ...p.to])
				for (const token of t.tokens) expect(token).toMatch(/^[\p{L}\p{N}\p{M}]+$/u);
		}
	});

	it("reads dates the ways people write them", () => {
		expect(dayFrom("7d", TODAY)).toBe("2026-12-14");
		expect(dayFrom("2w", TODAY)).toBe("2026-12-07");
		expect(dayFrom("3m", TODAY)).toBe("2026-09-21");
		expect(dayFrom("yesterday", TODAY)).toBe("2026-12-20");
		expect(dayFrom("2026-03", TODAY)).toBe("2026-03-01");
		expect(dayFrom("2026", TODAY)).toBe("2026-01-01");
		expect(dayFrom("2026-02-30", TODAY)).toBeNull();
		expect(dayFrom("soon", TODAY)).toBeNull();
	});
});

describe("the words it highlights", () => {
	it("finds them without case or accents, from their beginning", () => {
		expect(hits("La REUNIÓN de mañana", "reunion manana")).toEqual(["REUNIÓN", "mañana"]);
		// The accents as marks of their own.
		expect(hits("La reunio\u0301n", "reunión")).toEqual(["reunio\u0301n"]);
		expect(hits("Refunds and a prefund", "refund")).toEqual(["Refunds"]);
		expect(hits("late check-in, late", '"late check in"')).toEqual(["late check-in"]);
		expect(hits("late checking", '"late check"')).toEqual([]);
		expect(hits("予約を変更したい", "変更")).toEqual(["変更"]);
	});

	it("shows the part of a long text with the match, cut between words", () => {
		const text = `${"before ".repeat(80)}the refund never came ${"after ".repeat(80)}`;
		const cut = excerpt(text, words("refund"));
		expect(cut.text).toMatch(/^….*refund never came.*…$/);
		expect(cut.text.length).toBeLessThan(170);
		expect(cut.highlights.map(([a, b]) => cut.text.slice(a, b))).toEqual(["refund"]);
		expect(marked("a refund here", words("refund"))).toEqual([
			{ text: "a ", hit: false },
			{ text: "refund", hit: true },
			{ text: " here", hit: false },
		]);
		expect(excerpt("Nothing like it", [] as Term[]).text).toBe("Nothing like it");
	});
});
