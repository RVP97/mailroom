import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { shownStatus } from "@/lib/email-status";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { runAutomations } from "@/server/automations";
import { broadcastReport } from "@/server/broadcast-report";
import { createBroadcast, runBroadcasts, sendBroadcast, variantStats } from "@/server/broadcasts";
import { createSegment, upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { coldContacts, engagementStats, scoreOf } from "@/server/engagement";
import { applySesEvent } from "@/server/events";
import {
	CLICKED_BY_PERSON,
	classify,
	clickedByPerson,
	OPENED_BY_PERSON,
	openedByPerson,
	personTimes,
} from "@/server/human";
import { previewRules } from "@/server/live-segments";
import { dailyStats, listEmails, statsByProvider } from "@/server/queries";
import { creditFor } from "@/server/revenue";
import { iso } from "@/server/time";
import { clickUrl, handleTracking, openUrl } from "@/server/tracking";
import { forgetHooks } from "@/server/webhooks";
import { fakeOutside, seedOrg, uid } from "./helpers";

const DB = env.DB as D1Database;
const SENT = Date.parse("2026-12-10T15:00:00.000Z");
const at = (seconds: number) => iso(SENT + seconds * 1000);

const APPLE = "Mozilla/5.0";
const GMAIL =
	"Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)";
const PREFETCH =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/42.0.2311.135 Safari/537.36 Edge/12.246 Mozilla/5.0";
const CHROME =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const IPHONE =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

type Row = typeof schema.emails.$inferInsert;

/** An email delivered at SENT. */
async function email(org: { id: string; domain: string }, more: Partial<Row> = {}) {
	const id = crypto.randomUUID();
	await db.insert(schema.emails).values({
		id,
		organization_id: org.id,
		from: `a@${org.domain}`,
		to: ["ana@gmail.com"],
		recipient: "ana@gmail.com",
		subject: "s",
		status: "delivered",
		source: "broadcast",
		created_at: at(0),
		sent_at: at(0),
		delivered_at: at(0),
		...more,
	});
	return id;
}

const row = async (id: string) => {
	const r = await db.select().from(schema.emails).where(eq(schema.emails.id, id)).get();
	if (!r) throw new Error("no email");
	return r;
};
const actors = async (id: string) =>
	(
		await db
			.select()
			.from(schema.emailEvents)
			.where(eq(schema.emailEvents.email_id, id))
			.orderBy(schema.emailEvents.at)
	).map((e) => [e.actor, e.actor_reason]);

const open = (id: string, seconds: number, userAgent: string | undefined, more = {}) =>
	applySesEvent(
		{
			eventType: "Open",
			mail: { tags: { mailroom_id: [id] } },
			open: { timestamp: at(seconds), userAgent, ...more },
		},
		`t-${uid()}`,
		SENT + seconds * 1000,
	);
const click = (id: string, seconds: number, link: string, userAgent = CHROME, more = {}) =>
	applySesEvent(
		{
			eventType: "Click",
			mail: { tags: { mailroom_id: [id] } },
			click: { timestamp: at(seconds), userAgent, link, ...more },
		},
		`t-${uid()}`,
		SENT + seconds * 1000,
	);

const NOW = Date.parse("2026-12-14T12:00:00.000Z");
const totals = async (org: string) => (await dailyStats(org, 10, NOW)).totals;

describe("who opened or clicked", () => {
	const delivered = { delivered_at: at(0), sent_at: at(-2) };
	const o = (seconds: number, userAgent: string | null, more = {}) => {
		const v = classify({ kind: "open", at: at(seconds), userAgent, ...more }, delivered);
		return `${v.actor} ${v.reason}`;
	};
	const c = (seconds: number, userAgent: string | null, more = {}) => {
		const v = classify({ kind: "click", at: at(seconds), userAgent, ...more }, delivered);
		return `${v.actor} ${v.reason}`;
	};

	it("tells the proxies that load ahead from the ones that load when it's read", () => {
		expect(o(600, APPLE)).toBe("automatic apple_privacy");
		expect(o(600, PREFETCH)).toBe("automatic gmail_prefetch");
		expect(o(600, GMAIL)).toBe("person gmail_proxy");
		expect(o(600, IPHONE)).toBe("person mail_app");
		expect(o(600, "YahooMailProxy; https://help.yahoo.com/kb/")).toBe("unknown mail_proxy");
		expect(o(600, CHROME)).toBe("person browser");
		expect(o(600, null)).toBe("unknown no_agent");
		expect(o(600, "SomethingNew/2")).toBe("unknown unrecognized");
	});

	it("takes SES's word for a bot, not for a person", () => {
		expect(o(600, CHROME, { bot: "Likely" })).toBe("automatic ses_bot");
		expect(o(600, APPLE, { bot: "Unlikely" })).toBe("automatic apple_privacy");
		expect(c(600, CHROME, { bot: "Unlikely" })).toBe("person browser");
	});

	it("goes by the time after delivery, and only calls a fast open unknown", () => {
		expect(c(-1, CHROME)).toBe("automatic before_delivery");
		expect(o(-1, CHROME)).toBe("automatic before_delivery");
		expect(c(2, CHROME)).toBe("automatic too_fast");
		expect(o(2, CHROME)).toBe("unknown soon");
		expect(c(8, CHROME)).toBe("unknown soon");
		expect(c(11, CHROME)).toBe("person browser");
		// No delivery event yet: from when it was sent, and nothing at all without that.
		const v = (email: { delivered_at: string | null; sent_at: string | null }) =>
			classify({ kind: "click", at: at(1), userAgent: CHROME }, email).reason;
		expect(v({ delivered_at: null, sent_at: at(0) })).toBe("too_fast");
		expect(v({ delivered_at: null, sent_at: null })).toBe("browser");
	});

	it("knows scripts by their name, and a phone called bot isn't one", () => {
		expect(c(600, "python-requests/2.32")).toBe("automatic scanner");
		expect(c(600, "facebookexternalhit/1.1")).toBe("automatic scanner");
		expect(c(600, CHROME, { prefetch: true })).toBe("automatic prefetch");
		expect(
			c(
				600,
				"Mozilla/5.0 (Linux; Android 11; CUBOT NOTE 20) AppleWebKit/537.36 Chrome/120.0",
			),
		).toBe("person browser");
	});
});

describe("an event's writes", () => {
	it("counts both numbers, and a person's open after a machine's on its own day", async () => {
		const org = await seedOrg();
		const id = await email(org);
		await open(id, 1, APPLE);
		expect(await row(id)).toMatchObject({
			opened_at: at(1),
			open_count: 1,
			auto_open_count: 1,
			human_opened_at: null,
		});
		expect(await totals(org.id)).toMatchObject({ opened: 1, human_opened: 0 });
		// The next day the person opens it, then again.
		const next = 26 * 3600;
		await open(id, next, GMAIL);
		await open(id, next + 60, GMAIL);
		expect(await row(id)).toMatchObject({
			opened_at: at(1),
			open_count: 3,
			auto_open_count: 1,
			human_opened_at: at(next),
		});
		const s = await dailyStats(org.id, 10, NOW);
		expect(s.totals).toMatchObject({ opened: 1, human_opened: 1 });
		const days = s.series.filter((d) => d.opened || d.human_opened);
		expect(days.map((d) => [d.opened, d.human_opened])).toEqual([
			[1, 0],
			[0, 1],
		]);
		const domain = await dailyStats(org.id, 10, NOW, { domain: org.domain });
		expect(domain.totals).toMatchObject({ opened: 1, human_opened: 1 });
		expect((await statsByProvider(org.id, 10, NOW))[0]).toMatchObject({
			provider: "gmail",
			opened: 1,
			human_opened: 1,
		});
	});

	it("an email opened before the split stays opened when a machine opens it after", async () => {
		const org = await seedOrg();
		const old = await email(org, { opened_at: at(100), open_count: 1 });
		expect(personTimes(await row(old)).human_opened_at).toBe(at(100));
		await open(old, 5000, APPLE);
		expect(personTimes(await row(old)).human_opened_at).toBe(at(100));
		expect(await totals(org.id)).toMatchObject({ opened: 0, human_opened: 0 });
	});

	it("a sweep of links takes back the clicks it already had, in the counters too", async () => {
		const org = await seedOrg();
		const id = await email(org);
		await click(id, 60, "https://a.test/1");
		expect(await totals(org.id)).toMatchObject({ clicked: 1, human_clicked: 1 });
		await click(id, 61, "https://a.test/2");
		await click(id, 62, "https://a.test/3");
		expect(await actors(id)).toEqual(Array(3).fill(["automatic", "link_sweep"]));
		expect(await row(id)).toMatchObject({
			click_count: 3,
			auto_click_count: 3,
			human_clicked_at: null,
		});
		expect(await totals(org.id)).toMatchObject({ clicked: 1, human_clicked: 0 });
		// Later the person clicks one.
		await click(id, 4000, "https://a.test/2");
		expect(personTimes(await row(id)).human_clicked_at).toBe(at(4000));
		expect(await totals(org.id)).toMatchObject({ clicked: 1, human_clicked: 1 });
	});

	it("a sweep whose clicks arrive together ends the same", async () => {
		const org = await seedOrg();
		const id = await email(org);
		await Promise.all([1, 2, 3, 4, 5].map((n) => click(id, 60, `https://a.test/${n}`)));
		expect(await row(id)).toMatchObject({
			click_count: 5,
			auto_click_count: 5,
			human_clicked_at: null,
		});
		expect(await totals(org.id)).toMatchObject({ clicked: 1, human_clicked: 0 });
	});

	it("one link clicked many times isn't a sweep", async () => {
		const org = await seedOrg();
		const id = await email(org);
		for (const s of [60, 61, 62, 63]) await click(id, s, "https://a.test/1");
		expect(await row(id)).toMatchObject({ click_count: 4, auto_click_count: 0 });
		expect(await totals(org.id)).toMatchObject({ clicked: 1, human_clicked: 1 });
	});

	it("an event delivered twice counts once, and one dropped by D1 is retried whole", async () => {
		const org = await seedOrg();
		const id = await email(org);
		const event = {
			eventType: "Open",
			mail: { tags: { mailroom_id: [id] } },
			open: { timestamp: at(30), userAgent: APPLE },
		};
		const real = DB.batch.bind(DB);
		let dropped = 0;
		const spy = vi.spyOn(DB, "batch").mockImplementation(async (s) => {
			if (dropped++ === 0) throw new Error("D1_ERROR: Network connection lost.");
			return real(s) as never;
		});
		try {
			expect(await applySesEvent(event, "twice-1", SENT)).toBe("applied");
			expect(dropped).toBe(2);
			expect(await applySesEvent(event, "twice-1", SENT)).toBe("duplicate");
			// One batch each time: the split adds no write of its own.
			expect(dropped).toBe(3);
		} finally {
			spy.mockRestore();
		}
		expect(await row(id)).toMatchObject({ open_count: 1, auto_open_count: 1 });
		expect(await totals(org.id)).toMatchObject({ opened: 1, human_opened: 0 });
	});

	it("webhooks say who made it, and why", async () => {
		const org = await seedOrg();
		const now = iso();
		await db.insert(schema.webhooks).values({
			id: `wh-${uid()}`,
			organization_id: org.id,
			url: "https://hooks.test/x",
			secret: "whsec_c2VjcmV0",
			events: ["email.opened"],
			enabled: true,
			created_at: now,
		} as never);
		forgetHooks(org.id);
		const bodies: { data: { open: Record<string, unknown> } }[] = [];
		vi.mocked(globalThis.fetch).mockImplementation(async (_u, init) => {
			bodies.push(JSON.parse(String(init?.body)));
			return new Response("ok");
		});
		await open(await email(org), 60, APPLE, { ipAddress: "192.0.2.1" });
		await vi.waitFor(() => expect(bodies).toHaveLength(1));
		expect(bodies[0]?.data.open).toEqual({
			ipAddress: "192.0.2.1",
			timestamp: at(60),
			userAgent: APPLE,
			actor: "automatic",
			reason: "apple_privacy",
		});
	});

	it("Mailroom's own links and image carry the evidence through", async () => {
		const org = await seedOrg();
		const id = await email(org);
		const get = (url: string, headers: Record<string, string>) =>
			handleTracking(new Request(url, { headers }));
		await get(await openUrl("https://m.test", id), { "user-agent": APPLE });
		await get(await clickUrl("https://m.test", id, "https://a.test/1"), {
			"user-agent": CHROME,
			"sec-purpose": "prefetch;prerender",
		});
		await get(await clickUrl("https://m.test", id, "https://a.test/1"), {
			"user-agent": CHROME,
		});
		expect(await actors(id)).toEqual([
			["automatic", "apple_privacy"],
			["automatic", "prefetch"],
			["person", "browser"],
		]);
	});
});

describe("what reads them", () => {
	it("an A/B test and a broadcast's report go by people", async () => {
		const org = await seedOrg();
		const broadcast_id = `b-${uid()}`;
		const a = await email(org, { broadcast_id, variant: 0 });
		const b = await email(org, { broadcast_id, variant: 1 });
		await open(a, 60, APPLE);
		await open(b, 90, GMAIL);
		await click(b, 120, "https://a.test/1");
		const variants = await variantStats(broadcast_id);
		expect(variants.map((v) => [v.opened, v.human_opened])).toEqual([
			[1, 0],
			[1, 1],
		]);
		const report = await broadcastReport(broadcast_id, at(0), NOW);
		expect(report.automatic).toEqual({ opens: 1, clicks: 0 });
		expect(report.apps).toEqual([{ name: "Gmail", opens: 1 }]);
		expect(report.timeline[0]).toMatchObject({ opens: 1, clicks: 1 });
	});

	it("a sale isn't credited to an email only a machine opened", async () => {
		const org = await seedOrg();
		const read = await email(org, { broadcast_id: "read" });
		const machine = await email(org, { broadcast_id: "machine" });
		await open(read, 60, GMAIL);
		await open(machine, 3600, APPLE);
		expect(await creditFor(org.id, "ana@gmail.com", NOW)).toMatchObject({ id: "read" });
	});

	it("someone behind Apple's proxy isn't scored cold, nor cleaned up", async () => {
		const org = await seedOrg();
		await db.insert(schema.contacts).values({
			id: uid(),
			organization_id: org.id,
			email: "ana@gmail.com",
			created_at: "2026-01-01T00:00:00.000Z",
			updated_at: "2026-01-01T00:00:00.000Z",
		});
		for (let i = 0; i < 6; i++)
			await open(await email(org, { broadcast_id: `b${i}` }), 60, APPLE);
		const s = (await engagementStats(org.id, { now: NOW })).get("ana@gmail.com");
		expect(s).toMatchObject({ sent: 6, opened: 6, human_opened: 0, unclear: 6 });
		expect(s?.last_engaged_at).toBeNull();
		expect(scoreOf(s, NOW)).toMatchObject({ score: null, level: "new" });
		expect(await coldContacts(org.id, {}, NOW)).toEqual([]);
		// A click tells: they're there.
		await click(await email(org, { broadcast_id: "b6" }), 600, "https://a.test/1");
		const after = (await engagementStats(org.id, { now: NOW })).get("ana@gmail.com");
		expect(scoreOf(after, NOW).level).toBe("engaged");
	});

	it("the Emails list finds each kind, and shows a machine's alone as delivered", async () => {
		const org = await seedOrg();
		const machine = await email(org);
		const person = await email(org);
		await open(machine, 60, APPLE);
		await open(person, 60, GMAIL);
		const found = async (status: "opened" | "human_opened" | "auto_opened") =>
			(await listEmails(org.id, { status })).data.map((e) => e.id).sort();
		expect(await found("opened")).toEqual([machine, person].sort());
		expect(await found("human_opened")).toEqual([person]);
		expect(await found("auto_opened")).toEqual([machine]);
		const list = (await listEmails(org.id)).data;
		const shown = (id: string) => shownStatus(list.find((e) => e.id === id) as never);
		expect(shown(machine)).toBe("delivered");
		expect(shown(person)).toBe("opened");
	});
});

describe("what acts on them", () => {
	const call = async (token: string, method: string, path: string, body?: unknown) => {
		const res = await handleApi(
			new Request(`https://mailroom.test/api${path}`, {
				method,
				headers: {
					authorization: `Bearer ${token}`,
					...(body ? { "content-type": "application/json" } : {}),
				},
				body: body ? JSON.stringify(body) : undefined,
			}),
		);
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};
	const withKey = async () => {
		fakeOutside();
		const org = await seedOrg();
		const { token } = await createKey({
			organizationId: org.id,
			name: "test",
			permission: "full",
		});
		return { ...org, token };
	};

	it("the A/B winner is the one people opened, whatever Apple's proxy opened", async () => {
		fakeOutside();
		const org = await seedOrg();
		const seg = await createSegment(org.id, { name: "All" });
		for (let i = 0; i < 40; i++)
			await upsertContact(org.id, { email: `ab${i}@guest.test`, segments: [seg.id] });
		const b = await createBroadcast(org.id, org.id, {
			name: "News",
			segment_id: seg.id,
			from: `Hotel <news@${org.domain}>`,
			subject: "Subject A",
			html: "<p>Hi</p>",
		});
		await sendBroadcast(org.id, b.id, null, SENT, {
			ab_test: { subjects: ["Subject B"], metric: "opens", size: 50, wait_minutes: 60 },
		});
		await runBroadcasts(SENT, b.id);
		const mine = eq(schema.emails.broadcast_id, b.id);
		await db
			.update(schema.emails)
			.set({ sent_at: at(0), delivered_at: at(0) })
			.where(mine);
		// Machines open all of A; a person opens one of B.
		const test = await db.select().from(schema.emails).where(mine);
		for (const e of test.filter((e) => e.variant === 0)) await open(e.id, 60, APPLE);
		await open(test.find((e) => e.variant === 1)?.id as string, 90, GMAIL);
		await runBroadcasts(SENT + 61 * 60_000);
		const row = await db
			.select()
			.from(schema.broadcasts)
			.where(eq(schema.broadcasts.id, b.id))
			.get();
		expect(row?.ab_test).toMatchObject({ winner: 1 });
	});

	it("an automation starts on a person's open, and its condition asks for one", async () => {
		const { token, ...org } = await withKey();
		await call(token, "POST", "/templates", {
			name: "Welcome",
			alias: "welcome",
			from: `Hotel <hola@${org.domain}>`,
			subject: "Welcome",
			html: "<p>Hi. <a href='{{{UNSUBSCRIBE_URL}}}'>Leave</a></p>",
			publish: true,
		});
		const b = await call(token, "POST", "/broadcasts", {
			name: "Launch",
			from: `Hotel <hola@${org.domain}>`,
			subject: "Hi",
			html: "<p>Hi</p>",
		});
		const broadcast_id = b.body.id as string;
		const made = await call(token, "POST", "/automations", {
			name: "Opened launch",
			trigger: { type: "email.opened", broadcast_id },
			steps: [
				{ type: "send", template_id: "welcome", subject: "First" },
				{ type: "wait", days: 1 },
				{ type: "condition", engaged: "opened" },
				{ type: "send", template_id: "welcome", subject: "Second" },
			],
			status: "active",
		});
		expect(made.status).toBe(201);
		const got = async (to: string) =>
			(
				await db.select().from(schema.emails).where(eq(schema.emails.source, "automation"))
			).filter((e) => e.organization_id === org.id && e.to.includes(to));
		for (const to of ["ana@guest.test", "eva@guest.test"]) {
			await call(token, "POST", "/contacts", { email: to });
			const id = await email(org, { broadcast_id, to: [to], recipient: to });
			await open(id, 60, APPLE);
			await runAutomations(SENT + 61_000);
			expect(await got(to)).toHaveLength(0);
			await open(id, 120, GMAIL);
			await runAutomations(SENT + 121_000);
			expect((await got(to)).map((e) => e.subject)).toEqual(["First"]);
		}
		// Ana's first one is opened by Apple's proxy alone; Eva reads hers.
		const [ana] = await got("ana@guest.test");
		const [eva] = await got("eva@guest.test");
		await open(ana?.id as string, 600, APPLE);
		await open(eva?.id as string, 600, GMAIL);
		await runAutomations(SENT + 26 * 3_600_000);
		expect(await got("ana@guest.test")).toHaveLength(1);
		expect((await got("eva@guest.test")).map((e) => e.subject).sort()).toEqual([
			"First",
			"Second",
		]);
	});

	it("a segment's «opened» takes people's opens, and «didn't open» leaves out the unsure", async () => {
		fakeOutside();
		const org = await seedOrg();
		for (const [to, agent] of [
			["read@guest.test", GMAIL],
			["apple@guest.test", APPLE],
			["quiet@guest.test", null],
		] as const) {
			await upsertContact(org.id, { email: to });
			const id = await email(org, { to: [to], recipient: to, broadcast_id: "b" });
			if (agent) await open(id, 60, agent);
		}
		const who = async (did: boolean) =>
			(
				await previewRules(
					org.id,
					{
						match: "all",
						conditions: [{ type: "email_activity", action: "opened", did, days: 30 }],
					},
					NOW,
				)
			).sample.map((c) => c.email);
		expect(await who(true)).toEqual(["read@guest.test"]);
		expect(await who(false)).toEqual(["quiet@guest.test"]);
	});

	it("the API says both, on the email and on each event", async () => {
		const { token, ...org } = await withKey();
		const id = await email(org);
		await open(id, 60, APPLE);
		const before = (await call(token, "GET", `/emails/${id}`)).body;
		expect(before).toMatchObject({ opened_at: at(60), human_opened_at: null });
		await open(id, 90, GMAIL);
		const after = (await call(token, "GET", `/emails/${id}`)).body;
		expect(after).toMatchObject({ opened_at: at(60), human_opened_at: at(90) });
		expect(
			(after.events as { type: string; actor: string; actor_reason: string }[])
				.filter((e) => e.type === "email.opened")
				.map((e) => [e.actor, e.actor_reason]),
		).toEqual([
			["automatic", "apple_privacy"],
			["person", "gmail_proxy"],
		]);
	});
});

describe("the split's queries", () => {
	const plan = async (query: string, ...params: unknown[]) =>
		(
			await DB.prepare(`EXPLAIN QUERY PLAN ${query}`)
				.bind(...params)
				.all<{ detail: string }>()
		).results
			.map((r) => r.detail)
			.join("\n");

	it("stay on the indexes emails and events already have", async () => {
		const batches: string[] = [];
		const real = DB.prepare.bind(DB);
		const org = await seedOrg();
		const id = await email(org);
		const spy = vi.spyOn(DB, "prepare").mockImplementation((q: string) => {
			batches.push(q);
			return real(q);
		});
		try {
			await click(id, 60, "https://a.test/1");
			await open(id, 60, GMAIL);
		} finally {
			spy.mockRestore();
		}
		// Every statement of an event about emails or their events finds its rows by key or index.
		const touching = batches.filter((q) => /\b"?(emails|email_events)"?\b/.test(q));
		expect(touching.length).toBeGreaterThan(8);
		for (const q of touching) {
			const n = Math.max(
				0,
				...[...q.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])),
				[...q.matchAll(/\?(?!\d)/g)].length,
			);
			expect(await plan(q, ...Array(n).fill("x")), q).not.toMatch(
				/SCAN (emails|email_events|e)\b/,
			);
		}

		const person = db
			.select({ n: openedByPerson, c: clickedByPerson })
			.from(schema.emails)
			.where(eq(schema.emails.broadcast_id, "b"))
			.toSQL();
		expect(await plan(person.sql, ...person.params)).toContain("emails_broadcast_idx");
		expect(
			await plan(
				`SELECT COUNT(*) FROM emails WHERE organization_id = ? AND recipient = ? AND created_at >= ?
				AND ${OPENED_BY_PERSON} IS NOT NULL AND ${CLICKED_BY_PERSON} IS NOT NULL`,
				"o",
				"r",
				"t",
			),
		).toContain("emails_recipient_idx (organization_id=? AND recipient=? AND created_at>?)");
	});
});
