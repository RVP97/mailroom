import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blank, stepNeeds, waitOf } from "@/lib/automation-form";
import { withIds } from "@/lib/automation-steps";
import { checkAutomation } from "@/server/automation-check";
import { automationStats } from "@/server/automation-stats";
import {
	cancelRun,
	createAutomation,
	dayOf,
	recordEvent,
	runAutomations,
	saveDraft,
	simulateAutomation,
	updateAutomation,
} from "@/server/automations";
import {
	ALL_BROADCASTS_GROUP,
	createProperty,
	createSegment,
	getContact,
	updateContact,
	upsertContact,
} from "@/server/contacts";
import { db, schema } from "@/server/db";
import { marketingRules, setMarketingRules } from "@/server/marketing-rules";
import { storedContent } from "@/server/send";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

const PINNED_NOW = Date.parse("2026-06-15T12:00:00Z");
const DAY = 86_400_000;

beforeEach(async () => {
	await db.delete(schema.emailBodies);
	await db.delete(schema.emails);
});

async function setUp() {
	fakeOutside();
	const org = await seedOrg();
	const mail = (subject: string, body = "Hi") => ({
		type: "email" as const,
		from: `Hotel <hola@${org.domain}>`,
		subject,
		body,
	});
	return { ...org, mail };
}

describe("automations audit regressions", () => {
	it("refreshes in-memory contact state across property, score, condition, and email steps in one turn", async () => {
		const org = await setUp();
		await createProperty(org.id, { key: "tier", type: "string" });
		await createProperty(org.id, { key: "points", type: "number" });
		const auto = await createAutomation(
			org.id,
			{
				name: "Chain properties",
				status: "active",
				trigger: { type: "event", event: "level.up" },
				steps: [
					{ type: "property", key: "tier", value: "gold" },
					{ type: "score", key: "points", add: 10 },
					{ type: "score", key: "points", add: 5 },
					{
						type: "condition",
						property: "tier",
						equals: "gold",
						no: [org.mail("Wrong branch")],
					},
					org.mail(
						"Tier {{{contact.tier}}} / {{{contact.points}}}",
						"You have {{{contact.points}}} pts",
					),
				],
			},
			PINNED_NOW,
		);
		const email = `chain-${uid()}@guest.test`;
		await recordEvent(org.id, { event: "level.up", email }, PINNED_NOW);
		expect(await runAutomations(PINNED_NOW)).toBe(1);

		const contact = await getContact(org.id, email);
		expect(contact.properties).toMatchObject({ tier: "gold", points: 15 });

		const sent = await db
			.select()
			.from(schema.emails)
			.where(
				and(
					eq(schema.emails.organization_id, org.id),
					eq(schema.emails.automation_id, auto.id),
				),
			);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.subject).toBe("Tier gold / 15");
		expect((await storedContent(sent[0]?.id as string))?.content.text).toContain("15 pts");
	});

	it("never emails suppressed or unsubscribes-table contacts (in live runs and dry runs)", async () => {
		const org = await setUp();
		const auto = await createAutomation(
			org.id,
			{
				name: "Welcome",
				status: "active",
				trigger: { type: "event", event: "joined" },
				steps: [org.mail("Hello 1"), org.mail("Hello 2")],
			},
			PINNED_NOW,
		);
		const bounced = `bounced-${uid()}@guest.test`;
		const optedOut = `opted-${uid()}@guest.test`;
		await upsertContact(org.id, { email: bounced }, PINNED_NOW);
		await upsertContact(org.id, { email: optedOut }, PINNED_NOW);
		await db.insert(schema.suppressions).values({
			organization_id: org.id,
			address: bounced,
			reason: "bounce",
			created_at: iso(PINNED_NOW),
		});
		await db.insert(schema.unsubscribes).values({
			organization_id: org.id,
			group: ALL_BROADCASTS_GROUP,
			address: optedOut,
			created_at: iso(PINNED_NOW),
		});

		await recordEvent(org.id, { event: "joined", email: bounced }, PINNED_NOW);
		await recordEvent(org.id, { event: "joined", email: optedOut }, PINNED_NOW);
		await runAutomations(PINNED_NOW);

		const emails = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.automation_id, auto.id));
		// Recorded as suppressed, never sent; the unsubscribed one has none at all.
		expect(emails.map((e) => [e.to[0], e.status])).toEqual([
			[bounced, "suppressed"],
			[bounced, "suppressed"],
		]);

		const runs = await db
			.select({
				status: schema.automationRuns.status,
				error: schema.automationRuns.error,
				email: schema.contacts.email,
			})
			.from(schema.automationRuns)
			.innerJoin(schema.contacts, eq(schema.contacts.id, schema.automationRuns.contact_id))
			.where(eq(schema.automationRuns.automation_id, auto.id));
		expect(runs.find((r) => r.email === bounced)).toMatchObject({
			status: "done",
			error: null,
		});
		expect(runs.find((r) => r.email === optedOut)).toMatchObject({
			status: "exited",
			error: "The contact unsubscribed",
		});

		// Dry run agrees for both suppressed and unsubscribes-table contacts.
		const drySuppressed = await simulateAutomation(org.id, auto.id, bounced, PINNED_NOW);
		expect(drySuppressed.outcome).toBe("complete");
		expect(drySuppressed.steps[0]).toMatchObject({
			outcome: "would_skip",
			detail: "Skipped: contact is suppressed",
		});
		const dryUnsub = await simulateAutomation(org.id, auto.id, optedOut, PINNED_NOW);
		expect(dryUnsub.outcome).toBe("exited");
		expect(dryUnsub.contact.unsubscribed).toBe(true);
		expect(dryUnsub.steps[0]).toMatchObject({
			outcome: "would_exit",
			detail: "Exits: contact is unsubscribed",
		});
	});

	it("blocks cross-org conversation assignment, draft trigger hijacking, and cross-org poll broadcast checks", async () => {
		const orgA = await setUp();
		const orgB = await setUp();

		// Create a user who belongs ONLY to orgB.
		const outsiderId = `user_${uid()}`;
		await db.insert(schema.user).values({
			id: outsiderId,
			name: "Secret Outsider",
			email: `${outsiderId}@orgb.test`,
		});
		await db.insert(schema.member).values({
			id: `mem_${uid()}`,
			organizationId: orgB.id,
			userId: outsiderId,
			role: "owner",
			createdAt: new Date(PINNED_NOW),
		});

		// Create a valid member of orgA.
		const insiderId = `user_${uid()}`;
		await db.insert(schema.user).values({
			id: insiderId,
			name: "OrgA Agent",
			email: `${insiderId}@orga.test`,
		});
		await db.insert(schema.member).values({
			id: `mem_${uid()}`,
			organizationId: orgA.id,
			userId: insiderId,
			role: "member",
			createdAt: new Date(PINNED_NOW),
		});

		const inboxId = crypto.randomUUID();
		await db.insert(schema.inboxes).values({
			id: inboxId,
			organization_id: orgA.id,
			name: "Support",
			address: `support-${uid()}@${orgA.domain}`,
			created_at: iso(PINNED_NOW),
			updated_at: iso(PINNED_NOW),
		} as typeof schema.inboxes.$inferInsert);

		const email = `cust-${uid()}@guest.test`;
		await upsertContact(orgA.id, { email }, PINNED_NOW);
		const cvId = crypto.randomUUID();
		await db.insert(schema.conversations).values({
			id: cvId,
			organization_id: orgA.id,
			inbox_id: inboxId,
			subject: "Help",
			contact: email,
			contact_address: email,
			status: "open",
			last_message_at: iso(PINNED_NOW),
			created_at: iso(PINNED_NOW),
			updated_at: iso(PINNED_NOW),
		} as typeof schema.conversations.$inferInsert);

		// Simulate an active automation whose assign target is now an outsider (e.g. removed member / tampered id).
		const evilAuto = await createAutomation(
			orgA.id,
			{
				name: "Assign outsider",
				status: "draft",
				trigger: { type: "event", event: "assign.outsider" },
				steps: [{ type: "conversation", action: "assign", value: outsiderId }],
			},
			PINNED_NOW,
		);
		await db
			.update(schema.automations)
			.set({ status: "active" })
			.where(eq(schema.automations.id, evilAuto.id));

		await recordEvent(orgA.id, { event: "assign.outsider", email }, PINNED_NOW);
		await runAutomations(PINNED_NOW);

		const cvAfterOutsider = await db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, cvId))
			.get();
		expect(cvAfterOutsider?.assignee).toBeNull();
		expect(cvAfterOutsider?.assignee_name).toBeNull();

		// Assigning an actual orgA member works.
		await createAutomation(
			orgA.id,
			{
				name: "Assign insider",
				status: "active",
				trigger: { type: "event", event: "assign.insider" },
				steps: [{ type: "conversation", action: "assign", value: insiderId }],
			},
			PINNED_NOW,
		);
		await recordEvent(orgA.id, { event: "assign.insider", email }, PINNED_NOW);
		await runAutomations(PINNED_NOW);

		const cvAfterInsider = await db
			.select()
			.from(schema.conversations)
			.where(eq(schema.conversations.id, cvId))
			.get();
		expect(cvAfterInsider?.assignee).toBe(`user:${insiderId}`);
		expect(cvAfterInsider?.assignee_name).toBe("OrgA Agent");

		// Updating a draft automation with another brand's segment_id in trigger must fail.
		const segB = await createSegment(orgB.id, { name: "OrgB Seg" });
		const draftA = await createAutomation(
			orgA.id,
			{
				name: "Draft A",
				status: "draft",
				trigger: { type: "contact.created" },
				steps: [],
			},
			PINNED_NOW,
		);
		await expect(
			updateAutomation(orgA.id, draftA.id, {
				trigger: { type: "segment.joined", segment_id: segB.id },
			}),
		).rejects.toThrow();

		// checkAutomation must catch a condition referencing another brand's poll broadcast.
		const bcB = crypto.randomUUID();
		await db.insert(schema.broadcasts).values({
			id: bcB,
			organization_id: orgB.id,
			name: "OrgB Broadcast",
			from: `Hi <hi@${orgB.domain}>`,
			subject: "Poll",
			status: "sent",
			created_at: iso(PINNED_NOW),
			updated_at: iso(PINNED_NOW),
		} as typeof schema.broadcasts.$inferInsert);
		const pollCheckAuto = await createAutomation(
			orgA.id,
			{
				name: "Poll check",
				status: "draft",
				trigger: { type: "event", event: "poll.check" },
				steps: [
					{ type: "condition", poll_broadcast_id: bcB, poll_answer: 0 },
					orgA.mail("Hi"),
				],
			},
			PINNED_NOW,
		);
		const check = await checkAutomation(pollCheckAuto);
		expect(check.ok).toBe(false);
		expect(check.problems.some((p) => p.code === "broadcast_gone")).toBe(true);
	});

	it("prevents infinite self-trigger loops while still allowing cross-automation triggers", async () => {
		const org = await setUp();
		await createProperty(org.id, { key: "score", type: "number" });
		await createProperty(org.id, { key: "flagged", type: "string" });

		const selfAuto = await createAutomation(
			org.id,
			{
				name: "Self scorer",
				status: "active",
				reentry: true,
				trigger: { type: "property.changed", key: "score" },
				steps: [{ type: "score", key: "score", add: 1 }],
			},
			PINNED_NOW,
		);
		// checkAutomation warns about the self-trigger loop.
		const check = await checkAutomation(selfAuto);
		expect(check.problems.some((p) => p.code === "self_loop" && p.level === "warning")).toBe(
			true,
		);

		const downstreamAuto = await createAutomation(
			org.id,
			{
				name: "Downstream watcher",
				status: "active",
				reentry: false,
				trigger: { type: "property.changed", key: "score", equals: "2" },
				steps: [{ type: "property", key: "flagged", value: "yes" }],
			},
			PINNED_NOW,
		);

		const email = `loop-${uid()}@guest.test`;
		const { contact } = await upsertContact(
			org.id,
			{ email, properties: { score: 0 } },
			PINNED_NOW,
		);
		// External change sets score to 1 -> starts 1 run of selfAuto.
		await updateContact(org.id, contact.id, { properties: { score: 1 } }, PINNED_NOW);
		expect(await runAutomations(PINNED_NOW)).toBe(1);

		// selfAuto incremented score to 2, did NOT re-trigger itself, and DID trigger downstreamAuto!
		const selfRuns = await db
			.select()
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.automation_id, selfAuto.id));
		expect(selfRuns).toHaveLength(1);

		const downRuns = await db
			.select()
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.automation_id, downstreamAuto.id));
		expect(downRuns).toHaveLength(1);

		expect(await runAutomations(PINNED_NOW + 60_000)).toBe(1);
		const after = await getContact(org.id, email);
		expect(after.properties).toMatchObject({ score: 2, flagged: "yes" });
	});

	it("hardens webhook steps against redirects, CRLF header injection, and forbidden headers", async () => {
		const org = await setUp();
		await createProperty(org.id, { key: "note", type: "string" });

		// Schema rejects CR/LF in static webhook header values and invalid header names.
		await expect(
			createAutomation(org.id, {
				name: "Bad header",
				trigger: { type: "event", event: "hook" },
				steps: [
					{
						type: "webhook",
						url: "https://hooks.example.test/ok",
						headers: { "X-Custom": "ok\r\nX-Injected: evil" },
					},
				],
			}),
		).rejects.toThrow();

		// Runtime strips CR/LF from templated values, normalizes Content-Type, drops Host, and refuses 302 redirects.
		const captured: { url: string; headers: Record<string, string> }[] = [];
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const url =
				typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("redirect.example.test")) {
				return new Response("", {
					status: 302,
					headers: { location: "http://169.254.169.254/latest/meta-data/" },
				});
			}
			captured.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
			return new Response("ok", { status: 200 });
		});

		try {
			const okHook = await createAutomation(
				org.id,
				{
					name: "Sanitized hook",
					status: "active",
					trigger: { type: "event", event: "hook.ok" },
					steps: [
						{
							type: "webhook",
							url: "https://hooks.example.test/ok",
							headers: {
								"Content-Type": "text/plain",
								Host: "internal.local",
								"Transfer-Encoding": "chunked",
								"X-Note": "{{{contact.note}}}",
							},
						},
					],
				},
				PINNED_NOW,
			);
			const redirHook = await createAutomation(
				org.id,
				{
					name: "Redirect hook",
					status: "active",
					trigger: { type: "event", event: "hook.redir" },
					steps: [{ type: "webhook", url: "https://redirect.example.test/start" }],
				},
				PINNED_NOW,
			);
			const email = `hook-${uid()}@guest.test`;
			await upsertContact(
				org.id,
				{ email, properties: { note: "hello\r\nEvil: 1" } },
				PINNED_NOW,
			);
			await recordEvent(org.id, { event: "hook.ok", email }, PINNED_NOW);
			await recordEvent(org.id, { event: "hook.redir", email }, PINNED_NOW);
			await runAutomations(PINNED_NOW);

			expect(captured).toHaveLength(1);
			expect(captured[0]?.headers["content-type"]).toBe("text/plain");
			// Each once, whatever its case, and none of those a customer may not set.
			const names = Object.keys(captured[0]?.headers ?? {}).map((k) => k.toLowerCase());
			expect(names.sort()).toEqual(["content-type", "user-agent", "x-note"]);
			expect(new Headers(captured[0]?.headers).get("x-note")).toBe("hello Evil: 1");

			const [okRun] = await db
				.select()
				.from(schema.automationRuns)
				.where(eq(schema.automationRuns.automation_id, okHook.id));
			expect(okRun?.status).toBe("done");

			const [redirRun] = await db
				.select()
				.from(schema.automationRuns)
				.where(eq(schema.automationRuns.automation_id, redirHook.id));
			expect(redirRun?.status).toBe("failed");
			expect(redirRun?.error).toContain("Refused webhook redirect (302)");
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it("marks converted_at for active runs past 30 days on goal arrival and clears waiting_for on cancelRun", async () => {
		const org = await setUp();
		const longAuto = await createAutomation(
			org.id,
			{
				name: "Long drip",
				status: "active",
				trigger: { type: "event", event: "trial.start" },
				goal_event: "upgraded",
				steps: [{ type: "wait", days: 45 }, org.mail("Still here")],
			},
			PINNED_NOW,
		);
		const email = `long-${uid()}@guest.test`;
		await recordEvent(org.id, { event: "trial.start", email }, PINNED_NOW);
		await runAutomations(PINNED_NOW);

		// 40 days later (past 30 days, still active in the 45-day wait), goal arrives!
		await recordEvent(org.id, { event: "upgraded", email }, PINNED_NOW + 40 * DAY);

		const [run] = await db
			.select()
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.automation_id, longAuto.id));
		expect(run?.status).toBe("done");
		expect(run?.converted_at).toBe(iso(PINNED_NOW + 40 * DAY));

		const stats = await automationStats(longAuto);
		expect(stats.runs.goal).toBe(1);
		expect(stats.runs.left.goal).toBe(1);

		// cancelRun clears waiting_for, waiting_since, and locked_until.
		const waitAuto = await createAutomation(
			org.id,
			{
				name: "Wait event",
				status: "active",
				trigger: { type: "event", event: "cart" },
				steps: [{ type: "wait_event", event: "paid", days: 3, no: [org.mail("Reminder")] }],
			},
			PINNED_NOW,
		);
		const email2 = `wait-${uid()}@guest.test`;
		await recordEvent(org.id, { event: "cart", email: email2 }, PINNED_NOW);
		await runAutomations(PINNED_NOW);
		const [waitingRun] = await db
			.select()
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.automation_id, waitAuto.id));
		expect(waitingRun?.waiting_for).toBe("paid");
		await cancelRun(org.id, waitingRun?.id as string, PINNED_NOW + 1000);
		const [canceledRun] = await db
			.select()
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.id, waitingRun?.id as string));
		expect(canceledRun).toMatchObject({
			status: "canceled",
			next_at: null,
			waiting_for: null,
			waiting_since: null,
			locked_until: null,
		});
	});

	it("enforces draft tree depth/count limits, rejects invalid calendar dates, fixes wait_event+goal warning, and formats dry runs cleanly", async () => {
		const org = await setUp();
		const base = await createAutomation(
			org.id,
			{
				name: "Draft limits",
				trigger: { type: "event", event: "in" },
				steps: [],
			},
			PINNED_NOW,
		);

		// Nesting deeper than MAX_DEPTH (4) is rejected on saveDraft.
		const tooDeep = {
			type: "condition",
			engaged: "opened",
			no: [
				{
					type: "condition",
					engaged: "opened",
					no: [
						{
							type: "condition",
							engaged: "opened",
							no: [
								{
									type: "condition",
									engaged: "opened",
									no: [
										{
											type: "condition",
											engaged: "opened",
											no: [{ type: "wait", minutes: 5 }],
										},
									],
								},
							],
						},
					],
				},
			],
		};
		await expect(
			saveDraft(org.id, base.id, {
				name: "Too deep",
				trigger: { type: "event", event: "in" },
				steps: [tooDeep],
				reentry: false,
			}),
		).rejects.toThrow(/deep at most/);

		// Total nested steps > MAX_STEPS (40) is rejected on saveDraft.
		const tooMany = [
			{
				type: "condition",
				engaged: "opened",
				no: Array.from({ length: 40 }, () => ({ type: "wait", minutes: 5 })),
			},
		];
		await expect(
			saveDraft(org.id, base.id, {
				name: "Too many",
				trigger: { type: "event", event: "in" },
				steps: tooMany,
				reentry: false,
			}),
		).rejects.toThrow(/40 steps at most/);

		// Calendar date validation in dayOf and automationStats.
		expect(dayOf("2026-02-30")).toBeNull();
		expect(dayOf("2026-99-99")).toBeNull();
		expect(dayOf("2024-02-29")).toBe("2024-02-29");
		await expect(automationStats(base, { from: "2026-02-30" })).rejects.toThrow("YYYY-MM-DD");

		// wait_event as the last step with matching goal_event (Mailroom's built-in recipe shape) has no false-positive warning.
		const recipeShape = await createAutomation(
			org.id,
			{
				name: "Dunning",
				status: "draft",
				trigger: { type: "event", event: "payment.failed" },
				goal_event: "payment.succeeded",
				steps: [
					{
						type: "wait_event",
						event: "payment.succeeded",
						days: 3,
						no: [org.mail("Please update card")],
					},
				],
			},
			PINNED_NOW,
		);
		expect((await checkAutomation(recipeShape)).problems).toEqual([]);

		// simulateAutomation handles property condition without equals (no "= null") and unfinished draft waits.
		const simAuto = await createAutomation(
			org.id,
			{
				name: "Sim",
				status: "draft",
				trigger: { type: "event", event: "in" },
				steps: [{ type: "condition", property: "plan", no: [org.mail("No plan")] }],
			},
			PINNED_NOW,
		);
		await saveDraft(org.id, simAuto.id, {
			name: "Sim",
			trigger: { type: "event", event: "in" },
			steps: [
				{ type: "wait" },
				{ type: "condition", property: "plan", no: [org.mail("No plan")] },
			],
			reentry: false,
		});
		const sim = await simulateAutomation(
			org.id,
			simAuto.id,
			"someone@guest.test",
			PINNED_NOW,
			true,
		);
		expect(sim.steps[0]?.detail).toBe("Wait unfinished");
		expect(sim.steps[1]?.detail).not.toContain("= null");
	});

	it("refreshes stale live segments in condition steps, guards step ids/forms, and resolves brand org in setMarketingRules", async () => {
		const org = await setUp();
		await createProperty(org.id, { key: "vip", type: "string" });
		const liveSeg = await createSegment(org.id, {
			name: "VIPs",
			rules: {
				match: "all",
				conditions: [{ type: "property", key: "vip", op: "is", value: "yes" }],
			},
		});
		// Mark live segment stale (2 hours old).
		await db
			.update(schema.segments)
			.set({ refreshed_at: iso(PINNED_NOW - 2 * 3_600_000) })
			.where(eq(schema.segments.id, liveSeg.id));

		const auto = await createAutomation(
			org.id,
			{
				name: "VIP check",
				status: "active",
				trigger: { type: "event", event: "check.vip" },
				steps: [
					{ type: "condition", segment_id: liveSeg.id, no: [org.mail("Regular")] },
					org.mail("Welcome VIP"),
				],
			},
			PINNED_NOW,
		);
		const email = `vip-${uid()}@guest.test`;
		await upsertContact(org.id, { email, properties: { vip: "yes" } }, PINNED_NOW);
		await recordEvent(org.id, { event: "check.vip", email }, PINNED_NOW);
		await runAutomations(PINNED_NOW);

		const sent = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.automation_id, auto.id));
		expect(sent).toHaveLength(1);
		expect(sent[0]?.subject).toBe("Welcome VIP");

		// Step IDs & form helpers.
		expect(withIds([{ id: "", type: "wait", minutes: 1 }])[0]?.id).toBe("p0");
		expect(waitOf(undefined)).toEqual({ amount: "0", unit: "days" });
		expect(stepNeeds({ ...blank("wait"), amount: "0.001", unit: "minutes" })).toBe(
			"Set how long",
		);

		// setMarketingRules resolves brand -> parent org consistently with marketingRules.
		const brandId = crypto.randomUUID();
		await db.insert(schema.organization).values({
			id: brandId,
			name: "Sub Brand",
			slug: `brand-${uid()}`,
			createdAt: new Date(PINNED_NOW),
		});
		await db.insert(schema.brands).values({
			id: brandId,
			parent_id: org.id,
			created_at: iso(PINNED_NOW),
		});
		const saved = await setMarketingRules(brandId, { quiet_mode: true }, PINNED_NOW);
		expect(saved.quiet_mode).toBe(true);
		expect((await marketingRules(org.id)).quiet_mode).toBe(true);
		expect((await marketingRules(brandId)).quiet_mode).toBe(true);
	});
});
