import { afterEach, describe, expect, it, vi } from "vitest";
import { steady } from "@/lib/steady";

const offline = () => new TypeError("Failed to fetch");

describe("a page loaded again without network", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("goes on with what it had, for the same record only", async () => {
		vi.stubGlobal("document", {});
		const answers: (() => string)[] = [];
		const load = steady(async (_id: string) => (answers.shift() as () => string)());
		const fail = (e: unknown) => () => {
			throw e;
		};
		answers.push(fail(offline()), () => "first", fail(offline()), fail(offline()));
		await expect(load("a")).rejects.toThrow("Failed to fetch");
		expect(await load("a")).toBe("first");
		expect(await load("a")).toBe("first");
		await expect(load("b")).rejects.toThrow("Failed to fetch");
		// Anything else (it's gone, no access) still shows.
		answers.push(fail(new Error("Not found")));
		await expect(load("a")).rejects.toThrow("Not found");
	});

	it("keeps nothing on the server", async () => {
		vi.stubGlobal("document", undefined);
		let up = true;
		const load = steady(async () => {
			if (!up) throw offline();
			return "someone's";
		});
		await load("a");
		up = false;
		await expect(load("a")).rejects.toThrow("Failed to fetch");
	});
});
