import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { API_GROUPS } from "@/lib/api-operations";
import { apiRoutes, handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { bodySchemas, buildOpenApiSpec, type JsonSchema } from "@/server/openapi";
import { API_BODIES, BODY_OF } from "@/server/openapi-bodies";
import generated from "@/server/openapi-responses.json";
import { fakeOutside, seedOrg } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

const spec = buildOpenApiSpec("https://mailroom.test");
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
	Object.entries(methods).map(([method, op]) => ({
		key: `${method.toUpperCase()} ${path}`,
		path,
		op,
	})),
);

/** Answered before the routes are looked at (it needs no key). */
const OUTSIDE = "GET /openapi.json";

describe("the OpenAPI spec", () => {
	it("has every registered route, and no route that doesn't exist", () => {
		const registered = new Set(apiRoutes());
		const described = new Set(operations.map((o) => o.key).filter((k) => k !== OUTSIDE));
		expect([...registered].filter((r) => !described.has(r))).toEqual([]);
		expect([...described].filter((r) => !registered.has(r))).toEqual([]);
		expect(registered.size).toBeGreaterThan(170);
		// The answers taken from the handlers' types are of today's routes too.
		expect(Object.keys(generated.operations).toSorted()).toEqual([...registered].toSorted());
	});

	it("reaches a handler for every path it names", async () => {
		fakeOutside();
		const org = await seedOrg();
		const { token } = await createKey({
			organizationId: org.id,
			name: "spec",
			permission: "full",
		});
		// GETs only: they change nothing, and one that isn't there answers its own 404.
		for (const { key, path } of operations.filter((o) => o.key.startsWith("GET "))) {
			// It waits for mail.
			if (path === "/messages/wait") continue;
			const res = await handleApi(
				new Request(`https://mailroom.test/api${path.replace(/\{\w+\}/g, "x")}`, {
					headers: { authorization: `Bearer ${token}` },
				}),
			);
			expect([200, 404, 409, 422], key).toContain(res.status);
			const text = await res.text();
			expect(text, key).not.toContain("Route not found");
		}
	});

	it("resolves every reference, and names every operation once", () => {
		const names = new Set(Object.keys(spec.components.schemas));
		const answers = new Set(Object.keys(spec.components.responses));
		for (const [, kind, name] of JSON.stringify(spec).matchAll(
			/"#\/components\/(schemas|responses)\/([^"]+)"/g,
		))
			expect((kind === "schemas" ? names : answers).has(name as string), name).toBe(true);
		expect(JSON.stringify(spec)).not.toContain("#/$defs");
		const ids = operations.map((o) => o.op.operationId);
		expect(new Set(ids).size).toBe(ids.length);
		expect(API_GROUPS.flatMap((g) => g.operations)).toHaveLength(
			operations.filter((o) => !o.op.deprecated).length,
		);
	});

	it("gives every operation an answer, and every write its body", () => {
		for (const { key, op } of operations) {
			const good = Object.entries(op.responses).filter(([status]) => status.startsWith("2"));
			expect(good.length, key).toBeGreaterThan(0);
			for (const [, r] of good) expect(r.content, key).toBeDefined();
		}
		// These take no body: what they do is in the path.
		const none = operations
			.filter(
				(o) => /^(POST|PATCH|PUT) /.test(o.key) && !o.op.requestBody && !o.op.deprecated,
			)
			.map((o) => o.key);
		expect(none.toSorted()).toEqual([
			"POST /broadcasts/{id}/cancel",
			"POST /contacts/{id}/segments/{segment}",
			"POST /domains/{id}/health",
			"POST /domains/{id}/verify",
			"POST /emails/{id}/cancel",
			"POST /inboxes/{id}/credentials/{cid}/rotate",
			"POST /replies/{id}/unsend",
			"POST /templates/{id}/duplicate",
			"POST /templates/{id}/publish",
			"POST /webhooks/{id}/replay_failed",
		]);
	});

	it("shows examples the handlers' own schemas accept", () => {
		for (const [name, b] of Object.entries(API_BODIES)) {
			if (b.example === undefined) continue;
			const result = b.schema.safeParse(b.example);
			expect(result.error?.issues, name).toBeUndefined();
		}
		expect(new Set([...Object.values(BODY_OF), "AutomationStepRequest"])).toEqual(
			new Set(Object.keys(API_BODIES)),
		);
	});

	it("says nothing about the deployment but its own address", () => {
		const text = JSON.stringify(spec);
		expect(
			text.match(/https?:\/\/[a-z0-9.-]+/g)?.filter((u) => !/example\.com$/.test(u)),
		).toEqual(expect.arrayContaining(["https://mailroom.test"]));
		for (const secret of ["amazonaws", "arn:aws", "us-east-1", "123456789012"])
			expect(text).not.toContain(secret);
	});
});

/**
 * Real answers against the spec: `strict` also refuses a field the spec doesn't have, so a view
 * that grows one without `bun run api:generate` fails here.
 */
describe("the API's answers", () => {
	const schemas = spec.components.schemas as Record<string, JsonSchema>;

	function mismatch(schema: JsonSchema, value: unknown, at = "$"): string | null {
		if (schema.$ref)
			return mismatch(
				schemas[schema.$ref.split("/").at(-1) as string] as JsonSchema,
				value,
				at,
			);
		if (schema.anyOf) {
			const all = schema.anyOf.map((s) => mismatch(s, value, at));
			return all.includes(null) ? null : all.join(" | ");
		}
		const type =
			value === null ? "null" : Array.isArray(value) ? "array" : (typeof value as string);
		const types = schema.type ? [schema.type].flat() : null;
		if (types && !types.includes(type) && !(type === "number" && types.includes("integer")))
			return `${at}: ${type}, not ${types.join(" or ")}`;
		if ("const" in schema && value !== schema.const) return `${at}: not ${schema.const}`;
		if (schema.enum && !schema.enum.includes(value)) return `${at}: ${value} isn't in the enum`;
		if (Array.isArray(value) && schema.items) {
			for (const [i, v] of value.entries()) {
				const m = mismatch(schema.items, v, `${at}[${i}]`);
				if (m) return m;
			}
		}
		if (type === "object" && schema.properties) {
			const o = value as Record<string, unknown>;
			for (const r of schema.required ?? []) if (!(r in o)) return `${at}.${r}: missing`;
			for (const [k, v] of Object.entries(o)) {
				const s = schema.properties[k];
				if (!s) {
					if (schema.additionalProperties) continue;
					return `${at}.${k}: not in the spec`;
				}
				const m = mismatch(s, v, `${at}.${k}`);
				if (m) return m;
			}
		}
		return null;
	}

	it("are what the spec says", async () => {
		fakeOutside();
		const org = await seedOrg();
		const { token } = await createKey({
			organizationId: org.id,
			name: "spec",
			permission: "full",
		});
		const checked: string[] = [];
		const call = async (key: string, params: Record<string, string> = {}, body?: unknown) => {
			const [method, path] = key.split(" ") as [string, string];
			const res = await handleApi(
				new Request(
					`https://mailroom.test/api${path.replace(/\{(\w+)\}/g, (_m, n) => encodeURIComponent(params[n] as string))}`,
					{
						method,
						headers: {
							authorization: `Bearer ${token}`,
							...(body !== undefined ? { "content-type": "application/json" } : {}),
						},
						...(body !== undefined ? { body: JSON.stringify(body) } : {}),
					},
				),
			);
			const answer = (await res.json()) as Record<string, unknown> & { id: string };
			const op = spec.paths[path]?.[method.toLowerCase()];
			const schema = op?.responses[String(res.status)]?.content?.["application/json"]?.schema;
			expect(
				schema,
				`${key} answered ${res.status}: ${JSON.stringify(answer)}`,
			).toBeDefined();
			expect(mismatch(schema as JsonSchema, answer), key).toBeNull();
			checked.push(key);
			return answer;
		};
		const from = `a@${org.domain}`;

		const email = await call(
			"POST /emails",
			{},
			{ from, to: "ana@cliente.test", subject: "s", html: "<p>x</p>" },
		);
		await call(
			"POST /emails",
			{},
			{ from, to: "ana@cliente.test", subject: "s", text: "t", sandbox: true },
		);
		await call("GET /emails");
		await call("GET /emails/{id}", email);
		await call("POST /emails/check", {}, { subject: "FREE", html: "<p>x</p>" });
		const later = await call(
			"POST /emails",
			{},
			{ from, to: "ana@cliente.test", subject: "s", text: "t", scheduled_at: "in 2 hours" },
		);
		await call("PATCH /emails/{id}", later, { scheduled_at: "in 3 hours" });
		await call("POST /emails/{id}/cancel", later);

		const segment = await call("POST /segments", {}, { name: "VIP" });
		await call("GET /segments");
		await call("GET /audiences");
		await call("GET /audiences/{id}", segment);
		await call("PATCH /segments/{id}", segment, { name: "VIPs" });
		const topic = await call("POST /topics", {}, { name: "News" });
		await call("GET /topics");
		await call("PATCH /topics/{id}", topic, { name: "Product news" });
		const property = await call(
			"POST /contact-properties",
			{},
			{ key: "plan", type: "string" },
		);
		await call("GET /contact-properties/{id}", property);
		await call("PATCH /contact-properties/{id}", property, { fallback_value: "free" });
		const contact = await call(
			"POST /contacts",
			{},
			{
				email: "ana@cliente.test",
				properties: { plan: "pro" },
				segments: [segment.id],
			},
		);
		await call("POST /contacts", {}, { email: "ana@cliente.test", first_name: "Ana" });
		await call(
			"POST /contacts/import",
			{},
			{ rows: [{ email: "beto@cliente.test" }, { email: "x" }] },
		);
		await call("GET /contacts");
		await call("GET /contacts/{id}", contact);
		await call("PATCH /contacts/{id}/topics", contact, [
			{ id: topic.id, subscription: "opt_in" },
		]);
		await call("GET /contacts/{id}/topics", contact);
		await call("GET /contacts/{id}/segments", contact);
		await call("GET /segments/{segment}/contacts", { segment: segment.id });
		await call(
			"POST /events",
			{},
			{ event: "order.paid", email: "ana@cliente.test", value: 9, currency: "USD" },
		);
		await call("GET /contacts/{id}/events", contact);
		await call("GET /contacts/{id}/timeline", contact);

		const template = await call("POST /templates", {}, API_BODIES.TemplateRequest.example);
		await call("GET /templates");
		await call("GET /templates/{id}", template);
		await call("PATCH /templates/{id}", template, { subject: "Hi" });
		await call("POST /templates/{id}/publish", template);
		await call("POST /templates/{id}/duplicate", template);
		const broadcast = await call(
			"POST /broadcasts",
			{},
			{
				name: "May",
				segment_id: segment.id,
				from,
				subject: "s",
				html: "<p>x</p>",
			},
		);
		await call("GET /broadcasts");
		await call("GET /broadcasts/{id}", broadcast);
		await call("PATCH /broadcasts/{id}", broadcast, { subject: "t" });
		await call("DELETE /broadcasts/{id}", broadcast);
		const automation = await call(
			"POST /automations",
			{},
			{
				name: "Welcome",
				trigger: { type: "contact.created" },
				steps: [
					{
						type: "condition",
						property: "plan",
						equals: "pro",
						no: [{ type: "wait", days: 1 }],
					},
				],
			},
		);
		await call("GET /automations");
		await call("GET /automations/{id}", automation);
		await call("GET /automations/{id}/runs", automation);

		const company = await call("POST /companies", {}, { name: "Acme", domain: "acme.test" });
		await call("GET /companies");
		await call("GET /companies/{id}", company);
		// Without its name: only what's given changes.
		expect(await call("PATCH /companies/{id}", company, { plan: "Pro" })).toMatchObject({
			name: "Acme",
			plan: "Pro",
		});
		await call("DELETE /companies/{id}", company);
		const form = await call("POST /signup-forms", {}, { name: "Footer", from });
		await call("GET /signup-forms");
		await call("GET /signup-forms/{id}", form);

		await call("GET /domains");
		await call("GET /domains/{id}", { id: org.domainId });
		await call("GET /domains/{id}/health", { id: org.domainId });
		const webhook = await call("POST /webhooks", {}, API_BODIES.WebhookRequest.example);
		await call("GET /webhooks");
		await call("GET /webhooks/{id}", webhook);
		await call("PATCH /webhooks/{id}", webhook, { status: "disabled" });
		await call("POST /webhooks/{id}/replay_failed", webhook);
		await call("DELETE /webhooks/{id}", webhook);
		await call("POST /suppressions", {}, { email: "no@cliente.test" });
		await call("GET /suppressions");
		await call("GET /suppressions/{email}", { email: "no@cliente.test" });
		await call("DELETE /suppressions/{email}", { email: "no@cliente.test" });
		await call("POST /unsubscribes", {}, { email: "no@cliente.test", group: "news" });
		await call("GET /unsubscribes");
		await call("GET /recipients/{email}", { email: "ana@cliente.test" });
		await call("GET /firewall");
		await call("PATCH /firewall", {}, { block_disposable: true });
		const key = await call("POST /api-keys", {}, API_BODIES.ApiKeyRequest.example);
		await call("GET /api-keys");
		await call("DELETE /api-keys/{id}", key);
		await call("GET /brands");
		await call("GET /brands/{id}", { id: org.id });
		await call("GET /status");
		await call("GET /stats");
		const rule = await call("POST /inbound-rules", {}, API_BODIES.InboundRuleRequest.example);
		await call("GET /inbound-rules/{id}", rule);
		await call("GET /emails/receiving");
		await call("GET /inboxes");
		await call("GET /inboxes/report");
		await call("GET /conversations");
		await call("GET /messages");
		await call("GET /saved-replies");
		const saved = await call("POST /saved-replies", {}, API_BODIES.SavedReplyRequest.example);
		await call("PATCH /saved-replies/{id}", saved, { text: "Done." });
		await call("GET /articles");
		expect(new Set(checked).size).toBeGreaterThan(80);
	});
});

describe("request bodies", () => {
	it("are the handlers' schemas, with one name for each field", () => {
		const send = bodySchemas().SendEmailRequest as JsonSchema;
		const names = Object.keys(send.properties ?? {});
		expect(names).toContain("reply_to");
		expect(names).not.toContain("replyTo");
		expect(names).not.toContain("template_id");
		// Zod's own reading of the same schema: nothing the handler takes is missing.
		const all = z.toJSONSchema(API_BODIES.SendEmailRequest.schema, {
			io: "input",
			unrepresentable: "any",
		}) as JsonSchema;
		const hidden = Object.keys(all.properties ?? {}).filter((n) => !names.includes(n));
		expect(hidden.toSorted()).toEqual([
			"replyTo",
			"scheduledAt",
			"template_id",
			"topicId",
			"unsubscribeGroup",
		]);
	});
});
