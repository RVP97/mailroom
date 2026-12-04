import { toJSONAsync } from "seroval";
import { describe, expect, it } from "vitest";
import { isSerovalEnvelope, validateServerFnRequest } from "@/server/server-fn-guard";

function req(
	path: string,
	init?: RequestInit & { headers?: Record<string, string> },
): [Request, URL] {
	const url = new URL(`https://mailroom.test${path}`);
	return [new Request(url, init), url];
}

describe("isSerovalEnvelope", () => {
	it("accepts real seroval payloads", async () => {
		for (const sample of [
			{ data: {} },
			{ data: { id: "123", tags: ["a", "b"], at: new Date("2026-12-04T00:00:00Z") } },
			{ data: null },
			{ data: "hello" },
			{ data: 0 },
			{ data: undefined },
			{ context: { org: "acme" } },
		]) {
			const encoded = await toJSONAsync(sample);
			expect(isSerovalEnvelope(encoded)).toBe(true);
		}
	});

	it("rejects non-seroval JSON values", () => {
		for (const bad of [
			null,
			undefined,
			"hello",
			42,
			[],
			{},
			{ data: {} },
			{ t: null },
			{ t: "not-a-node" },
			{ t: {} },
			{ t: { t: -1 } },
			{ t: { t: 999 } },
			{ t: { t: 10.5 } },
			{ t: { t: 10 }, f: "not-a-number" },
			{ t: { t: 10 }, m: "not-an-array" },
		]) {
			expect(isSerovalEnvelope(bad)).toBe(false);
		}
	});
});

describe("validateServerFnRequest", () => {
	it("ignores non-serverFn paths", async () => {
		const [request, url] = req("/api/emails", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(await validateServerFnRequest(request, url)).toBeNull();
	});

	it("rejects missing serverFnId with 400", async () => {
		for (const path of ["/_serverFn", "/_serverFn/"]) {
			const [request, url] = req(path, { method: "POST" });
			const res = await validateServerFnRequest(request, url);
			expect(res?.status).toBe(400);
		}
	});

	it("rejects POST JSON probes without x-tsr-serverfn or with plain JSON body (MAILROOM-W)", async () => {
		const fnPath =
			"/_serverFn/81ac151d4572146096648b030a86f278b9638bc56092b03eec17c4470a4cc174";
		// Probe without x-tsr-serverfn header
		{
			const [request, url] = req(fnPath, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			});
			expect((await validateServerFnRequest(request, url))?.status).toBe(400);
		}
		// Probe with x-tsr-serverfn header but plain JSON body
		{
			const [request, url] = req(fnPath, {
				method: "POST",
				headers: { "content-type": "application/json", "x-tsr-serverfn": "true" },
				body: JSON.stringify({ email: "probe@example.com" }),
			});
			expect((await validateServerFnRequest(request, url))?.status).toBe(400);
		}
		// Malformed JSON syntax
		{
			const [request, url] = req(fnPath, {
				method: "POST",
				headers: { "content-type": "application/json", "x-tsr-serverfn": "true" },
				body: "{not-json",
			});
			expect((await validateServerFnRequest(request, url))?.status).toBe(400);
		}
	});

	it("allows valid TanStack Start POST JSON requests and leaves the request body readable", async () => {
		const encoded = JSON.stringify(await toJSONAsync({ data: { id: "em_1" } }));
		const [request, url] = req("/_serverFn/abc123", {
			method: "POST",
			headers: { "content-type": "application/json", "x-tsr-serverfn": "true" },
			body: encoded,
		});
		expect(await validateServerFnRequest(request, url)).toBeNull();
		// Original request body must still be consumable by TanStack Start.
		expect(await request.text()).toBe(encoded);
	});

	it("allows POST requests without JSON body and FormData posts", async () => {
		{
			const [request, url] = req("/_serverFn/abc123", {
				method: "POST",
				headers: { "x-tsr-serverfn": "true" },
			});
			expect(await validateServerFnRequest(request, url)).toBeNull();
		}
		{
			const form = new FormData();
			form.set("a", "1");
			const [request, url] = req("/_serverFn/abc123", { method: "POST", body: form });
			expect(await validateServerFnRequest(request, url)).toBeNull();
		}
	});

	it("skips double-parsing large JSON uploads when x-tsr-serverfn is set", async () => {
		const bigBody = `{"t":{"t":10},"pad":"${"x".repeat(70_000)}"}`;
		const [request, url] = req("/_serverFn/abc123", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-tsr-serverfn": "true",
				"content-length": String(bigBody.length),
			},
			body: bigBody,
		});
		expect(await validateServerFnRequest(request, url)).toBeNull();
	});

	it("validates GET payload query params", async () => {
		// No payload
		{
			const [request, url] = req("/_serverFn/abc123", { method: "GET" });
			expect(await validateServerFnRequest(request, url)).toBeNull();
		}
		// Valid seroval payload
		{
			const encoded = JSON.stringify(await toJSONAsync({ data: { page: 1 } }));
			const [request, url] = req(`/_serverFn/abc123?payload=${encodeURIComponent(encoded)}`, {
				method: "GET",
			});
			expect(await validateServerFnRequest(request, url)).toBeNull();
		}
		// Plain JSON payload
		{
			const [request, url] = req(`/_serverFn/abc123?payload=${encodeURIComponent("{}")}`, {
				method: "GET",
			});
			expect((await validateServerFnRequest(request, url))?.status).toBe(400);
		}
		// Invalid JSON payload
		{
			const [request, url] = req("/_serverFn/abc123?payload=%7Bbad", { method: "GET" });
			expect((await validateServerFnRequest(request, url))?.status).toBe(400);
		}
		// Oversized payload
		{
			const [request, url] = req(`/_serverFn/abc123?payload=${"a".repeat(1_000_001)}`, {
				method: "GET",
			});
			expect((await validateServerFnRequest(request, url))?.status).toBe(413);
		}
	});
});
