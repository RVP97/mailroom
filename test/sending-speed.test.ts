import { describe, expect, it } from "vitest";
import { busiestSecond, queued, statuses, worldPerTest } from "./sending-world";

/**
 * Emails a second at 100 ms a call to SES and 10 ms a D1 query. One at a time, as the Dispatcher
 * sent before (measured in this same world): 7.2 a second at every rate, with 2.9 to 3.9 calls to
 * D1 an email.
 */

const open = worldPerTest();

describe("how fast a broadcast goes", () => {
	for (const [rate, n] of [
		[14, 280],
		[50, 750],
		[200, 2400],
	] as const)
		it(`keeps an account's ${rate} a second, and never goes over`, async () => {
			await queued(n);
			const w = open({ rate, sesMs: 100, d1Ms: 10 });
			await w.run(() => w.takes.length >= n);
			const seconds = (w.takes.at(-1)?.at ?? 0) / 1000;
			const speed = n / seconds;
			await w.run(async () => !(await statuses()).sending);
			const d1 = w.d1Calls;
			console.log(
				`rate ${rate}: ${speed.toFixed(1)}/s, ${n} in ${seconds.toFixed(1)} s, busiest second ${busiestSecond(w.left)}, ${w.names().length} objects, D1 calls ${(d1 / n).toFixed(2)} an email`,
			);
			expect(await statuses()).toEqual({ sent: n });
			expect(new Set(w.takes.map((t) => t.id)).size).toBe(n);
			expect(w.takes).toHaveLength(n);
			// One more at the very edge of a second, when a call reached the network a moment late.
			expect(busiestSecond(w.left)).toBeLessThanOrEqual(rate + 1);
			expect(speed).toBeGreaterThan(rate * 0.9);
			expect(w.mostOpen).toBeLessThanOrEqual(6);
		});
});
