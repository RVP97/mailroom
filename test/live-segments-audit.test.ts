import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createAutomation } from "@/server/automations";
import {
	addToSegment,
	createProperty,
	createSegment,
	getContact,
	importContacts,
	renameSegment,
	upsertContact,
} from "@/server/contacts";
import { db, schema } from "@/server/db";
import { checkRules, matching, refreshSegment } from "@/server/live-segments";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

const PINNED_NOW = Date.parse("2026-06-15T12:00:00Z");

const members = async (segment: string) =>
	(
		await db
			.select({ id: schema.contactSegments.contact_id })
			.from(schema.contactSegments)
			.where(eq(schema.contactSegments.segment_id, segment))
	)
		.map((r) => r.id)
		.sort();

describe("live segments audit regressions", () => {
	it("evaluates engagement rules past D1's 100-parameter limit without crashing (120 contacts)", async () => {
		fakeOutside();
		const org = await seedOrg();
		const count = 120;
		await importContacts(
			org.id,
			Array.from({ length: count }, (_, i) => ({
				email: `eng-${i}-${uid()}@example.com`,
			})),
		);
		const seg = await createSegment(org.id, {
			name: "New engagement >100",
			rules: {
				match: "all",
				conditions: [{ type: "engagement", levels: ["new"] }],
			},
		});
		expect(await members(seg.id)).toHaveLength(count);
	});

	it("does not coerce empty or non-numeric strings to 0 in property gt/lt rules and validates numeric values in checkRules", async () => {
		fakeOutside();
		const org = await seedOrg();
		await createProperty(org.id, { key: "score", type: "string" });
		const add = async (name: string, score?: string | number | boolean) => {
			const email = `${name}-${uid()}@example.com`;
			await upsertContact(org.id, { email }, PINNED_NOW);
			const c = await getContact(org.id, email);
			if (score !== undefined)
				await db
					.update(schema.contacts)
					.set({ properties: { score } as Record<string, string | number> })
					.where(eq(schema.contacts.id, c.id));
			return c;
		};

		const lowNum = await add("lownum", 5);
		const lowStr = await add("lowstr", "8.5");
		const highNum = await add("highnum", 50);
		await add("empty", "");
		await add("text", "unknown");
		await add("mixed", "12abc");
		await add("bool", true);
		await add("missing");

		const ltIds = await matching(
			org.id,
			{
				match: "all",
				conditions: [{ type: "property", key: "score", op: "lt", value: "10" }],
			},
			PINNED_NOW,
		);
		expect(ltIds.sort()).toEqual([lowNum.id, lowStr.id].sort());

		const gtIds = await matching(
			org.id,
			{
				match: "all",
				conditions: [{ type: "property", key: "score", op: "gt", value: "-5" }],
			},
			PINNED_NOW,
		);
		expect(gtIds.sort()).toEqual([lowNum.id, lowStr.id, highNum.id].sort());

		// checkRules rejects blank, whitespace, or non-numeric gt/lt values upfront.
		for (const bad of [undefined, "", "   ", "abc"]) {
			await expect(
				checkRules(org.id, {
					conditions: [{ type: "property", key: "score", op: "gt", value: bad }],
				}),
			).rejects.toThrow(/isn't a number/);
		}
	});

	it("rejects cross-brand broadcast_id references in poll and email_activity live segment rules", async () => {
		fakeOutside();
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const bcA = crypto.randomUUID();
		const bcB = crypto.randomUUID();
		for (const [id, org] of [
			[bcA, orgA],
			[bcB, orgB],
		] as const) {
			await db.insert(schema.broadcasts).values({
				id,
				organization_id: org.id,
				name: "Broadcast",
				from: `Hi <hi@${org.domain}>`,
				subject: "Hello",
				status: "sent",
				created_at: iso(PINNED_NOW),
				updated_at: iso(PINNED_NOW),
			} as typeof schema.broadcasts.$inferInsert);
		}

		await expect(
			checkRules(orgA.id, {
				conditions: [{ type: "poll", broadcast_id: bcB, answer: 0 }],
			}),
		).rejects.toThrow(/broadcast/);

		await expect(
			checkRules(orgA.id, {
				conditions: [
					{
						type: "email_activity",
						action: "opened",
						did: true,
						days: 30,
						broadcast_id: bcB,
					},
				],
			}),
		).rejects.toThrow(/broadcast/);

		// Own broadcast passes.
		const ok = await checkRules(orgA.id, {
			conditions: [
				{ type: "poll", broadcast_id: bcA, answer: 1 },
				{
					type: "email_activity",
					action: "opened",
					did: true,
					days: 30,
					broadcast_id: bcA,
				},
			],
		});
		expect(ok.conditions).toHaveLength(2);
	});

	it("handles >100 joins and >100 leaves with an active segment.joined automation under D1 param limits", async () => {
		fakeOutside();
		const org = await seedOrg();
		await createProperty(org.id, { key: "cohort", type: "string" });
		const n = 105;
		await importContacts(
			org.id,
			Array.from({ length: n }, (_, i) => ({
				email: `batch-${i}-${uid()}@example.com`,
				properties: { cohort: "A" },
			})),
		);
		const seg = await createSegment(org.id, {
			name: "Cohort B",
			rules: {
				match: "all",
				conditions: [{ type: "property", key: "cohort", op: "is", value: "B" }],
			},
		});
		const auto = await createAutomation(
			org.id,
			{
				name: "Welcome Cohort B",
				status: "active",
				trigger: { type: "segment.joined", segment_id: seg.id },
				steps: [{ type: "wait", days: 1 }],
			},
			PINNED_NOW,
		);

		// Move all 105 contacts into cohort B -> >100 joins + automation enrollment.
		await db
			.update(schema.contacts)
			.set({ properties: { cohort: "B" } })
			.where(eq(schema.contacts.organization_id, org.id));
		const resJoin = await refreshSegment(seg, PINNED_NOW);
		expect(resJoin).toEqual({ joined: n, left: 0 });
		expect(await members(seg.id)).toHaveLength(n);
		const runs = await db
			.select({ id: schema.automationRuns.id })
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.automation_id, auto.id));
		expect(runs).toHaveLength(n);

		// Move all 105 contacts out of cohort B -> >100 leaves (chunked under D1's 100-param limit).
		await db
			.update(schema.contacts)
			.set({ properties: { cohort: "C" } })
			.where(eq(schema.contacts.organization_id, org.id));
		const resLeave = await refreshSegment(seg, PINNED_NOW + 60_000);
		expect(resLeave).toEqual({ joined: 0, left: n });
		expect(await members(seg.id)).toHaveLength(0);
	});

	it("does not clobber members if a live segment was converted back to a static list concurrently", async () => {
		fakeOutside();
		const org = await seedOrg();
		await createProperty(org.id, { key: "tag", type: "string" });
		const { contact } = await upsertContact(
			org.id,
			{ email: `keep-${uid()}@example.com`, properties: { tag: "no" } },
			PINNED_NOW,
		);
		const seg = await createSegment(org.id, {
			name: "Flipping",
			rules: {
				match: "all",
				conditions: [{ type: "property", key: "tag", op: "is", value: "yes" }],
			},
		});
		const staleSnapshot = { id: seg.id, organization_id: org.id, rules: seg.rules };

		// Convert to static list and manually add contact.
		await renameSegment(org.id, seg.id, { rules: null });
		await addToSegment(org.id, contact.id, seg.id, PINNED_NOW);
		expect(await members(seg.id)).toEqual([contact.id]);

		// Stale refresh must be a no-op and preserve the manual member.
		expect(await refreshSegment(staleSnapshot, PINNED_NOW + 1000)).toEqual({
			joined: 0,
			left: 0,
		});
		expect(await members(seg.id)).toEqual([contact.id]);
	});
});
