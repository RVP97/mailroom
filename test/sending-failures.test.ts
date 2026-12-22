import { describe, expect, it } from "vitest";
import { allSent, once, queued, statuses, type WorldOptions, worldPerTest } from "./sending-world";

/** What breaks while a broadcast goes out: everybody still gets it, and nobody twice. */

const start = worldPerTest();
const open = (o: WorldOptions) => start({ eventMs: 1500, gridMs: 10, ...o });

describe("SES's trouble", () => {
	it("no answer, whether it took the email or not", async () => {
		const n = 300;
		await queued(n);
		const w = open({
			rate: 100,
			ses: ({ n }) => (n % 40 === 3 ? "timeout" : n % 40 === 23 ? "timeout-taken" : "ok"),
		});
		expect(await w.run(allSent(n))).toBe(true);
		expect(w.refusals.length).toBeGreaterThan(5);
		await once(w, n);
	});

	it("errors of its own, and one address it always fails", async () => {
		const n = 300;
		const { org } = await queued(n);
		const w = open({
			rate: 50,
			ses: ({ to, n }) => (to === "p7@cliente.test" || n % 9 === 0 ? "error" : "ok"),
		});
		await w.run(async () => (await statuses()).failed === 1);
		// It was tried six times over half an hour; nobody else waited for it.
		expect(await statuses()).toEqual({ sent: n - 1, failed: 1 });
		expect(w.takes.some((t) => t.id === `${org.id}-7`)).toBe(false);
		expect(new Set(w.takes.map((t) => t.id)).size).toBe(w.takes.length);
	});

	it("going too fast: everyone slows to what it takes, then speeds up again", async () => {
		const n = 1300;
		await queued(n);
		// The account really takes 20 a second for the first 8 s (another app is using it).
		const taken: number[] = [];
		const w = open({
			rate: 50,
			ses: ({ at }) => {
				while (taken.length && (taken[0] as number) <= at - 1000) taken.shift();
				if (taken.length >= (at < 8000 ? 20 : 100)) return "throttled";
				taken.push(at);
				return "ok";
			},
		});
		expect(await w.run(allSent(n))).toBe(true);
		await once(w, n);
		const during = w.takes.filter((t) => t.at >= 2000 && t.at < 8000).length / 6;
		const refused = w.refusals.filter((r) => r.at >= 2000 && r.at < 8000).length / 6;
		const last = w.takes.slice(-200).map((t) => t.at);
		const after = 199 / (((last.at(-1) as number) - (last[0] as number)) / 1000);
		console.log(
			`throttled at 20/s: ${during.toFixed(1)}/s taken, ${refused.toFixed(1)}/s refused; after: ${after.toFixed(1)}/s`,
		);
		expect(during).toBeGreaterThan(12);
		expect(refused).toBeLessThan(during / 4);
		expect(after).toBeGreaterThan(45);
	});

	it("the day's quota spent: what's left waits for it, and none is given up", async () => {
		const n = 400;
		await queued(n);
		const free = 40 * 60_000;
		const w = open({
			rate: 50,
			ses: ({ at, n }) => (n >= 150 && at < free ? "quota" : "ok"),
		});
		await w.run(() => false, free);
		expect(w.takes).toHaveLength(150);
		// It asks now and then, not once per email over and over.
		expect(w.refusals.length).toBeLessThan(200);
		expect(await w.run(allSent(n))).toBe(true);
		await once(w, n);
	});
});

describe("D1's trouble", () => {
	it("out for a while, in the middle of it all", async () => {
		const n = 400;
		await queued(n);
		const w = open({
			rate: 100,
			d1: (_, at) => (at > 1500 && at < 9000 ? "before" : undefined),
		});
		expect(await w.run(allSent(n))).toBe(true);
		await once(w, n);
	});

	it("answers that never come back from what it did", async () => {
		const n = 500;
		await queued(n);
		let k = 0;
		const w = open({
			rate: 100,
			d1: (query) => (/^\s*update/i.test(query) && ++k % 4 === 0 ? "after" : undefined),
		});
		expect(await w.run(allSent(n))).toBe(true);
		await once(w, n);
	});

	it("can't record anything for longer than a claim lasts, and helpers die meanwhile", async () => {
		const n = 400;
		await queued(n);
		// SES's events don't come either: only what each object kept says that they went.
		const w = open({
			rate: 100,
			eventMs: undefined,
			d1: (query, at) =>
				/^update "emails" set "message_id"/i.test(query) && at < 8 * 60_000
					? "before"
					: undefined,
		});
		w.at(20_000, () => {
			for (const name of w.names()) w.kill(name);
		});
		await w.run(() => false, 7 * 60_000);
		expect((await statuses()).sent).toBeUndefined();
		expect(w.takes.length).toBeGreaterThan(20);
		expect(await w.run(allSent(n))).toBe(true);
		await once(w, n);
	});
});

describe("an object that dies in the middle of a batch", () => {
	it("a helper cut off with what it sent: its claims run out, and nobody retakes them", async () => {
		const n = 300;
		await queued(n);
		const cut = 8 * 60_000;
		const w = open({
			rate: 100,
			eventMs: undefined,
			// Only the helpers can't record; the Dispatcher claims and records as ever.
			d1: (query, at, object) =>
				object !== "dispatcher" &&
				/^update "emails" set "message_id"/i.test(query) &&
				at < cut
					? "before"
					: undefined,
		});
		await w.run(() => false, 7 * 60_000);
		const helped = w.takes.filter((t) => t.object !== "dispatcher").length;
		expect(helped).toBeGreaterThan(20);
		// Their claims ran out two minutes ago.
		expect(await statuses()).toEqual({ sent: n - helped, sending: helped });
		expect(await w.run(allSent(n))).toBe(true);
		await once(w, n);
	});

	for (const seed of [1, 2, 3, 4, 5, 6])
		it(`any of them, at any moment (${seed})`, async () => {
			const n = 300;
			await queued(n);
			const w = open({ rate: 100 });
			// The Dispatcher or a helper, every 700 ms or so.
			for (let i = 1; i <= 6; i++)
				w.at(i * 700 + ((seed * 137 * i) % 500), () => {
					const names = w.names();
					w.kill(names[(seed + i * 3) % names.length] as string);
				});
			expect(await w.run(allSent(n))).toBe(true);
			await once(w, n);
		});

	it("without SES's events, only what was in the air is at risk", async () => {
		const n = 300;
		await queued(n);
		const w = open({ rate: 100, eventMs: undefined });
		w.at(2000, () => w.kill("dispatcher"));
		expect(await w.run(allSent(n))).toBe(true);
		const twice = w.takes.length - new Set(w.takes.map((t) => t.id)).size;
		expect(new Set(w.takes.map((t) => t.id)).size).toBe(n);
		expect(twice).toBeLessThanOrEqual(5);
	});
});
