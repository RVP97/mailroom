import { describe, expect, it } from "vitest";
import guides from "@/components/developers/guides.tsx?raw";
import { API_GROUPS } from "@/lib/api-operations";
import type { DocField } from "@/lib/api-reference";
import { GUIDES } from "@/lib/developer-guides";
import { referenceGroup } from "@/server/api-reference";

const groups = API_GROUPS.map((g) => {
	const doc = referenceGroup(g.slug);
	if (!doc) throw new Error(`no page for ${g.slug}`);
	return doc;
});

describe("the public developer docs", () => {
	it("have every operation, with a type for every field", () => {
		expect(referenceGroup("nope")).toBeNull();
		const fields = (list: DocField[]): DocField[] =>
			list.flatMap((f) => [f, ...fields(f.fields ?? [])]);
		for (const [i, g] of groups.entries()) {
			expect(g.operations.map((o) => o.id)).toEqual(
				API_GROUPS[i]?.operations.map((o) => o.id),
			);
			for (const o of g.operations) {
				expect(o.answer.status, o.id).toBeGreaterThanOrEqual(200);
				for (const f of fields([
					...o.parameters,
					...(o.body?.fields ?? []),
					...o.answer.fields,
				]))
					expect(f.type, `${o.id}: ${f.name}`).toBeTruthy();
			}
		}
	});

	it("show what a request takes and what comes back", () => {
		const send = groups[0]?.operations.find((o) => o.id === "sendEmail");
		expect(send?.body?.fields.find((f) => f.name === "to")).toMatchObject({ required: true });
		expect(JSON.parse(send?.body?.example ?? "null")).toMatchObject({
			subject: "Your receipt",
		});
		expect(JSON.parse(send?.answer.example ?? "null")).toEqual({ id: expect.any(String) });
		const list = groups[0]?.operations.find((o) => o.id === "listEmails");
		expect(JSON.parse(list?.answer.example ?? "null")).toMatchObject({
			object: "list",
			data: [{ status: "delivered" }],
		});
		expect(list?.answer.fields.some((f) => f.required)).toBe(false);
	});

	it("link only to operations and guides that exist", () => {
		const ops = new Set(
			API_GROUPS.flatMap((g) => g.operations.map((o) => `${g.slug} ${o.id}`)),
		);
		const slugs = new Set(API_GROUPS.map((g) => g.slug));
		const links = [...guides.matchAll(/<Api\s+group="([^"]+)"(?:\s+op="([^"]+)")?/g)];
		expect(links.length).toBeGreaterThan(5);
		for (const [, group, op] of links) {
			expect(slugs.has(group as string), group).toBe(true);
			if (op) expect(ops.has(`${group} ${op}`), op).toBe(true);
		}
		const pages = new Set<string>(GUIDES.map((g) => g.slug));
		for (const [, page] of guides.matchAll(/<To\s+page="([^"]+)"/g))
			expect(pages.has(page as string), page).toBe(true);
	});

	it("name no deployment", () => {
		const text = JSON.stringify(groups) + guides;
		for (const secret of ["arn:aws", "us-east-1", "123456789012", "mailroom.test"])
			expect(text).not.toContain(secret);
	});
});
