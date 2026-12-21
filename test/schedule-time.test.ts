import { describe, expect, it } from "vitest";
import { parseWhen } from "@/lib/schedule-time";

/** What scheduled_at takes, as Resend documents it. Tuesday 2026-11-10, 15:00 UTC. */
const NOW = Date.parse("2026-11-10T15:00:00.000Z");
const at = (s: string) => {
	const ms = parseWhen(s, NOW);
	return ms === null ? null : new Date(ms).toISOString();
};

describe("scheduled_at", () => {
	it("takes Resend's documented phrases", () => {
		expect(at("in 1 min")).toBe("2026-11-10T15:01:00.000Z");
		expect(at("in 1 hour")).toBe("2026-11-10T16:00:00.000Z");
		expect(at("in 2 days")).toBe("2026-11-12T15:00:00.000Z");
		expect(at("tomorrow at 9am")).toBe("2026-11-11T09:00:00.000Z");
		expect(at("Friday at 3pm ET")).toBe("2026-11-13T20:00:00.000Z");
	});

	it("takes the ways people write amounts, times and zones", () => {
		expect(at("In an hour")).toBe("2026-11-10T16:00:00.000Z");
		expect(at("in 1 hour and 30 minutes")).toBe("2026-11-10T16:30:00.000Z");
		expect(at("in 90s")).toBe("2026-11-10T15:01:30.000Z");
		expect(at("in 1.5 hours")).toBe("2026-11-10T16:30:00.000Z");
		expect(at("tomorrow at 14:30 America/Mexico_City")).toBe("2026-11-11T20:30:00.000Z");
		expect(at("9:15 pm ET tomorrow")).toBe("2026-11-12T02:15:00.000Z");
		expect(at("today at noon PST")).toBe("2026-11-10T20:00:00.000Z");
	});

	it("reads a weekday as the next time that day and hour come", () => {
		// It's Tuesday 15:00: 4pm is still ahead, 2pm is next week's.
		expect(at("tuesday at 4pm")).toBe("2026-11-10T16:00:00.000Z");
		expect(at("tuesday at 2pm")).toBe("2026-11-17T14:00:00.000Z");
		expect(at("next tuesday at 4pm")).toBe("2026-11-17T16:00:00.000Z");
		expect(at("monday at 9am")).toBe("2026-11-16T09:00:00.000Z");
	});

	it("follows daylight saving for ET, and takes EST and EDT as written", () => {
		const july = Date.parse("2026-07-07T12:00:00.000Z");
		expect(parseWhen("tomorrow at 9am ET", july)).toBe(Date.parse("2026-07-08T13:00:00Z"));
		expect(parseWhen("tomorrow at 9am EST", july)).toBe(Date.parse("2026-07-08T14:00:00Z"));
	});

	it("still takes ISO 8601, and refuses what it can't read instead of guessing", () => {
		expect(at("2026-12-01T10:00:00-06:00")).toBe("2026-12-01T16:00:00.000Z");
		for (const bad of [
			"soon",
			"in a while",
			"in 5",
			"hello 5",
			"friday",
			"tomorrow at 25:00",
			"tomorrow at 13pm",
			"tomorrow at 9am XYZ",
			"in 5 months",
			"",
		])
			expect(at(bad), bad).toBeNull();
	});
});
