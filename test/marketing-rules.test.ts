import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createAutomation, recordEvent, runAutomations } from "@/server/automations";
import { createBroadcast, runBroadcasts, sendBroadcast } from "@/server/broadcasts";
import { createSegment, upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import {
	heldOutCount,
	marketingRules,
	personHolds,
	setMarketingRules,
} from "@/server/marketing-rules";
import { createTemplate } from "@/server/templates";
import { fakeOutside, seedOrg } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

describe("the frequency cap", () => {
	it("counts automation emails, holds broadcasts for them, and never holds an automation email", async () => {
		fakeOutside();
		const org = await seedOrg();
		const from = `Hotel <news@${org.domain}>`;
		const seg = await createSegment(org.id, { name: "All" });
		for (const email of ["ana@guest.test", "luis@guest.test"])
			await upsertContact(org.id, { email, segments: [seg.id] });
		await createTemplate(
			org.id,
			{ name: "Thanks", alias: "thanks", from, subject: "Thanks", html: "<p>Thanks</p>" },
			{ publish: true },
		);
		await createAutomation(org.id, {
			name: "Thanks",
			trigger: { type: "event", event: "bought" },
			steps: [{ type: "send", template_id: "thanks" }],
			reentry: true,
			status: "active",
		});
		await setMarketingRules(org.id, { cap: { count: 1, days: 7 } });
		const now = Date.now();
		const automationEmails = async () =>
			(
				await db
					.select()
					.from(schema.emails)
					.where(
						and(
							eq(schema.emails.organization_id, org.id),
							eq(schema.emails.source, "automation"),
						),
					)
			).map((e) => e.recipient);

		await recordEvent(org.id, { event: "bought", email: "ana@guest.test" }, now);
		await runAutomations(now + 1000);
		expect(await automationEmails()).toEqual(["ana@guest.test"]);
		expect(await personHolds(org.id, "ana@guest.test")).toMatchObject({
			capped: true,
			cap: { count: 1, days: 7, sent: 1 },
		});

		// Ana is at the cap from the automation: the broadcast goes to Luis only.
		expect(await heldOutCount(org.id, seg.id, await marketingRules(org.id))).toBe(1);
		const b = await createBroadcast(org.id, org.id, {
			name: "News",
			segment_id: seg.id,
			from,
			subject: "News",
			html: "<p>Hi</p>",
		});
		await sendBroadcast(org.id, b.id, null, now);
		await runBroadcasts(now, b.id);
		const sent = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.broadcast_id, b.id));
		expect(sent.map((e) => e.recipient)).toEqual(["luis@guest.test"]);

		// Over the cap, her next automation email still goes.
		await recordEvent(org.id, { event: "bought", email: "ana@guest.test" }, now + 60_000);
		await runAutomations(now + 61_000);
		expect(await automationEmails()).toEqual(["ana@guest.test", "ana@guest.test"]);
	});
});
