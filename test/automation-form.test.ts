import { describe, expect, it } from "vitest";
import { formOf, type SavedStep, toFields } from "@/lib/automation-form";
import { settleIds, withIds } from "@/lib/automation-steps";

describe("an automation on its page", () => {
	it("is saved as it was read, with what the page has no field for", () => {
		const steps: SavedStep[] = [
			{
				id: "a",
				type: "send",
				template_id: "t",
				subject: null,
				from: null,
				variables: { x: 1 },
			},
			{ id: "b", type: "wait", minutes: 90 },
			{
				id: "c",
				type: "condition",
				poll_broadcast_id: "bc",
				poll_id: "p",
				poll_answer: 2,
				no: [
					{ id: "d", type: "condition", survey_id: "s", survey_value: 4 },
					{ id: "e", type: "condition", segment_id: "g", engaged: "opened" },
				],
			},
			{
				id: "f",
				type: "webhook",
				url: "https://a.test/x",
				method: "PUT",
				headers: { "x-a": "1" },
				body: "{}",
			},
		];
		const x = {
			name: "N",
			trigger: { type: "event", event: "in" } as const,
			reentry: true,
			goal_event: "paid",
			steps,
		};
		const saved = toFields(formOf(x));
		const clean = (y: unknown): unknown =>
			JSON.parse(JSON.stringify(y, (_, v) => (v === null ? undefined : v)));
		expect(clean(saved)).toEqual(clean(x));
		// And again: opening and saving never changes it.
		expect(toFields(formOf(saved as typeof x))).toEqual(saved);
	});
});

describe("step ids", () => {
	const wait = (id?: string) => ({ ...(id ? { id } : {}), type: "wait", minutes: 1 });
	it("are a step's place until it's saved, then stay with it", () => {
		const old = [wait(), { type: "split", percent: 50, no: [wait(), wait()] }];
		expect(withIds(old)).toMatchObject([
			{ id: "p0" },
			{ id: "p1", no: [{ id: "p1-0" }, { id: "p1-1" }] },
		]);
		const next = settleIds([wait(), ...withIds(old)], old) as { id: string }[];
		expect(next.slice(1).map((s) => s.id)).toEqual(["p0", "p1"]);
		expect(next[0]?.id).not.toMatch(/^p\d/);
	});
	it("are never used twice, nor taken from a step of another kind", () => {
		const ids = settleIds(
			[wait("a"), wait("a"), wait()],
			[wait("a"), wait("b"), { id: "c", type: "email" }],
		).map((s) => (s as { id?: string }).id);
		expect(ids[0]).toBe("a");
		expect(new Set(ids).size).toBe(3);
		expect(ids).not.toContain("c");
	});
});
