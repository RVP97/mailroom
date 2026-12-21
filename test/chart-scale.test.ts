import { describe, expect, it } from "vitest";
import { capRow, daysThrough, niceTop, rateTop } from "@/lib/chart-scale";

describe("rateTop", () => {
	const COMPLAINTS = 0.001;
	const BOUNCES = 0.05;

	it("keeps the limit readable with nothing to show", () => {
		expect(rateTop(0, COMPLAINTS)).toBeCloseTo(0.002);
		expect(rateTop(0, BOUNCES)).toBeCloseTo(0.1);
	});

	it("keeps the limit between a fifth and two thirds of the way up, whatever the days show", () => {
		for (const limit of [COMPLAINTS, BOUNCES])
			for (const max of [0, 0.0004, 0.001, 0.0021, 0.03, 0.2, 1]) {
				const at = limit / rateTop(max, limit);
				expect(at).toBeGreaterThanOrEqual(0.2 - 1e-9);
				expect(at).toBeLessThanOrEqual(2 / 3);
			}
	});

	it("never goes over 100%", () => {
		expect(rateTop(0.97)).toBe(1);
		expect(rateTop(1)).toBe(1);
		expect(rateTop(0)).toBe(0.1);
		expect(rateTop(0.42)).toBe(0.5);
	});
});

describe("capRow", () => {
	const day = [
		{ key: "bounced", value: 0.2 },
		{ key: "soft_bounced", value: 0.1 },
	];
	it("leaves a day that fits as it is", () => {
		expect(capRow(day, 0.5)).toEqual({
			values: { bounced: 0.2, soft_bounced: 0.1 },
			cut: null,
		});
	});
	it("cuts the stack at the top and says where", () => {
		const { values, cut } = capRow(day, 0.25);
		expect(values.bounced).toBe(0.2);
		expect(values.soft_bounced).toBeCloseTo(0.05);
		expect(cut).toBe("soft_bounced");
		expect(capRow(day, 0.1)).toEqual({
			values: { bounced: 0.1, soft_bounced: 0 },
			cut: "bounced",
		});
	});
});

it("niceTop rounds up to a top whose half is round", () => {
	expect([0.0011, 7, 21, 230, 420].map(niceTop)).toEqual([0.002, 10, 25, 250, 500]);
});

describe("daysThrough", () => {
	it("fills the days with nothing, over a month's end, up to the last one", () => {
		expect(daysThrough(["2027-03-01", "2027-02-27"], "2027-03-02")).toEqual([
			"2027-02-27",
			"2027-02-28",
			"2027-03-01",
			"2027-03-02",
		]);
		expect(daysThrough([], "2027-03-02")).toEqual(["2027-03-02"]);
	});
});
