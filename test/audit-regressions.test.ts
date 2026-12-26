import { describe, expect, it } from "vitest";
import { lookOf } from "@/lib/newsletter-look";
import { Mailroom } from "../sdk/index";

/** What the audit's hardening must keep working. */
describe("audit hardening keeps legitimate input", () => {
	it("keeps a stored newsletter image whose URL has an apostrophe", () => {
		const url = "https://cdn.test/o'hara(1).jpg";
		expect(lookOf({ cover: url, logo: url })).toMatchObject({ cover: url, logo: url });
		expect(lookOf({ cover: "/media/o'hara.jpg" }).cover).toBe("/media/o'hara.jpg");
	});

	it("SDK: takes a key read from a file, and has no time limit unless asked for one", async () => {
		const seen: RequestInit[] = [];
		const fetcher: typeof fetch = async (_url, init) => {
			seen.push(init ?? {});
			return Response.json({ id: "1" });
		};
		const options = { url: "https://mail.test", apiKey: "mr_abc\n", fetch: fetcher };
		await new Mailroom(options).request("POST", "/emails", { body: {} });
		expect(seen[0]?.signal).toBeUndefined();
		expect(new Headers(seen[0]?.headers).get("authorization")).toBe("Bearer mr_abc");
		await new Mailroom({ ...options, timeoutMs: 5_000 }).request("GET", "/status");
		expect(seen[1]?.signal).toBeInstanceOf(AbortSignal);
	});
});
