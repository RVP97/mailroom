import { describe, expect, it } from "vitest";
import { Pacer } from "@/server/pacer";

/** When `n` sends asked for at `at` go, from now on. */
const slots = (p: Pacer, n: number, rate: number, at: number, key = "a") =>
	Array.from({ length: n }, () => at + p.reserve(key, rate, false, at));

describe("an account's rate", () => {
	it("gives each send its own slot, never more a second than the rate", () => {
		for (const rate of [1, 14, 50, 200]) {
			const at = slots(new Pacer(), rate * 3, rate, 5000);
			expect(at[0]).toBe(5000);
			for (let i = rate; i < at.length; i++)
				expect((at[i] as number) - (at[i - rate] as number)).toBeCloseTo(1000, 6);
		}
	});

	it("keeps accounts apart, and an idle one saves nothing up", () => {
		const p = new Pacer();
		slots(p, 100, 10, 0);
		expect(p.reserve("b", 10, false, 0)).toBe(0);
		// A minute later the backlog is gone; what wasn't used isn't owed.
		expect(slots(p, 3, 10, 60_000)).toEqual([60_000, 60_100, 60_200]);
	});

	it("halves when SES refuses, once for all that were under way, and climbs back", () => {
		const p = new Pacer();
		slots(p, 1, 100, 0);
		expect(p.reserve("a", 100, true, 1000)).toBe(500);
		// Four more refused in the same moment: the same throttling.
		for (let i = 0; i < 4; i++) p.reserve("a", 100, true, 1010 + i);
		expect(p.share("a", 1000)).toBe(0.5);
		expect(p.share("a", 11_000)).toBeCloseTo(0.75);
		// Refused again: half of what it had climbed to.
		p.reserve("a", 100, true, 11_000);
		expect(p.share("a", 11_000)).toBeCloseTo(0.375);
		expect(p.share("a", 36_000)).toBe(1);
		expect(p.share("b", 1000)).toBe(1);
	});

	it("never stops an account: one a second at least, or its own rate if that's less", () => {
		const fast = new Pacer();
		const slow = new Pacer();
		for (let at = 0; at < 60_000; at += 1000) {
			fast.reserve("a", 50, true, at);
			slow.reserve("a", 1, true, at);
		}
		expect(fast.share("a", 59_000)).toBeGreaterThanOrEqual(1 / 50);
		expect(slow.share("a", 59_000)).toBe(1);
	});
});
