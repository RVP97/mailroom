import { describe, expect, it } from "vitest";
import { packShape, restOfMine, todaySections, unpackShape } from "@/lib/today";

const NOW = Date.parse("2027-02-10T18:00:00.000Z");
const HOUR = 3_600_000;
const iso = (t: number) => new Date(t).toISOString();

const nothing = {
	approvals: [] as unknown[],
	sent_back: [] as unknown[],
	sla: [] as { id: string; breached: boolean; due_at: string | null }[],
	mine: { count: 0, conversations: [] as { id: string }[] },
	unassigned: 0,
	mentions: [] as unknown[],
	follow_ups: [] as { overdue: boolean }[],
	going_out: [] as unknown[],
	unhappy: [] as unknown[],
	deliverability: [] as { level: string }[],
};
const soon = { id: "soon", breached: false, due_at: iso(NOW + HOUR) };
const late = { id: "late", breached: false, due_at: iso(NOW - HOUR) };

describe("Today's sections", () => {
	it("shows nothing and names everything on a clear day", () => {
		const { show, clear } = todaySections(nothing, NOW);
		expect(show).toEqual([]);
		expect(clear).toHaveLength(9);
	});

	it("puts what's most urgent first", () => {
		const day = {
			...nothing,
			approvals: [{}],
			going_out: [{}],
			sla: [soon],
			deliverability: [{ level: "warning" }],
			follow_ups: [{ overdue: false }],
			mentions: [{}],
		};
		expect(todaySections(day, NOW).show).toEqual([
			"sla",
			"delivery",
			"approvals",
			"mentions",
			"follow_ups",
			"going_out",
		]);
		expect(
			todaySections(
				{
					...day,
					sla: [late],
					deliverability: [{ level: "danger" }],
					follow_ups: [{ overdue: true }],
				},
				NOW,
			).show,
		).toEqual(["delivery", "sla", "approvals", "follow_ups", "mentions", "going_out"]);
	});

	it("lists a conversation once, and doesn't call yours clear when it's under reply times", () => {
		const day = {
			...nothing,
			sla: [late],
			mine: { count: 1, conversations: [{ id: "late" }] },
		};
		expect(restOfMine(day)).toEqual({ conversations: [], count: 0 });
		const { show, clear } = todaySections(day, NOW);
		expect(show).toEqual(["sla"]);
		expect(clear).not.toContain("your conversations");
	});

	it("keeps the page's shape in one number for its skeleton", () => {
		const day = {
			...nothing,
			approvals: [{}, {}],
			sla: [late],
			unassigned: 6,
			going_out: Array.from({ length: 10 }, () => ({})),
			deliverability: Array.from({ length: 14 }, () => ({ level: "danger" })),
		};
		const n = packShape(day, NOW);
		expect(Number.isSafeInteger(n)).toBe(true);
		expect(unpackShape(n)).toEqual({
			rows: {
				delivery: 10,
				sla: 1,
				approvals: 2,
				sentBack: 0,
				followUps: 0,
				mentions: 0,
				unhappy: 0,
				mine: 0,
				goingOut: 10,
			},
			danger: true,
			late: true,
			overdue: false,
			unassigned: true,
		});
	});
});
