import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAutomation, recordEvent, runAutomations } from "@/server/automations";
import { encodeAddress } from "@/server/aws/mime";
import { verifySns } from "@/server/aws/sns";
import { createBrand } from "@/server/brands";
import { createBroadcast } from "@/server/broadcasts";
import { createProperty, importContacts, upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import type { Dispatcher } from "@/server/dispatcher";
import { parseAggregateReport } from "@/server/dmarc-reports";
import { compile, matching, type SegmentCondition } from "@/server/live-segments";
import { buildServer } from "@/server/mcp/server";
import { memberships } from "@/server/mcp/tools";
import { createNewsletter, updateNewsletter } from "@/server/newsletters";
import { orgLogos } from "@/server/org-logos";
import { bimiLogo, setBimiLogo } from "@/server/provision";
import { inPublicScope } from "@/server/public-host";
import { getReputationHealth } from "@/server/reputation-health";
import { createEmails, parseSend } from "@/server/send";
import { confirmToken, createForm, handleSubscribe } from "@/server/signup-forms";
import { iso } from "@/server/time";
import { countDomainSentToday } from "@/server/warmup";
import { createWebhook } from "@/server/webhook-admin";
import { retryDueDeliveries } from "@/server/webhooks";
import { emptyQueue, fakeOutside, seedOrg, signedSns, TOPIC, uid, useTopic } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

beforeAll(useTopic);
afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-15T18:00:00.000Z");
const DB = (env as unknown as { DB: D1Database }).DB;

const planOf = async (query: string, params: unknown[]) =>
	(
		await DB.prepare(`EXPLAIN QUERY PLAN ${query}`)
			.bind(...params)
			.all<{ detail: string }>()
	).results
		.map((r) => r.detail)
		.join("\n");

describe("sending and webhooks", () => {
	it("stops a slow webhook run before its claims run out, so the next one repeats none", async () => {
		const org = await seedOrg();
		const hook = await createWebhook(org.id, {
			url: "https://hooks.public.test/slow",
			events: ["email.delivered"],
		});
		const total = 60;
		for (let i = 0; i < total; i++)
			await db.insert(schema.webhookDeliveries).values({
				id: `msg_slow_${uid()}`,
				webhook_id: hook.id,
				organization_id: org.id,
				event_type: "email.delivered",
				payload: '{"type":"email.delivered"}',
				status: "pending",
				next_attempt_at: iso(NOW - 1000),
				created_at: iso(NOW - 1000),
			});
		// A clock each post moves on by 2 seconds.
		let clock = NOW;
		vi.spyOn(Date, "now").mockImplementation(() => clock);
		const posted: { id: string; at: number }[] = [];
		const slow = (async (_url: string, init: RequestInit) => {
			posted.push({ id: new Headers(init.headers).get("svix-id") ?? "", at: clock });
			clock += 2000;
			return new Response("ok");
		}) as unknown as typeof fetch;

		const first = await retryDueDeliveries(NOW, slow);
		expect(Math.max(...posted.map((p) => p.at - NOW))).toBeLessThan(60_000);
		expect(first.tried).toBe(posted.length);

		for (let run = 0; run < 5; run++) {
			clock += 61_000;
			await retryDueDeliveries(clock, slow);
		}
		expect(posted).toHaveLength(total);
		expect(new Set(posted.map((p) => p.id)).size).toBe(total);
	});

	it("puts off an email that can't be read, and sends the others of its batch", async () => {
		await emptyQueue();
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		fakeOutside();
		const org = await seedOrg();
		const id = `em_${uid()}`;
		await db.insert(schema.emails).values({
			id,
			organization_id: org.id,
			from: `hola@${org.domain}`,
			to: ["ana@cliente.test"],
			subject: "Hi",
			status: "queued",
			send_at: iso(Date.now() - 1000),
			created_at: iso(Date.now() - 1000),
		});
		await db.insert(schema.emailBodies).values({
			email_id: id,
			content: Buffer.from("not gzip"),
			created_at: iso(NOW),
		} as typeof schema.emailBodies.$inferInsert);
		const [good] = await createEmails(
			org.id,
			[
				parseSend({
					from: `hola@${org.domain}`,
					to: "leo@cliente.test",
					subject: "s",
					text: "t",
				}),
			],
			{ queue: true },
		);
		const ns = (env as unknown as { DISPATCHER: DurableObjectNamespace<Dispatcher> })
			.DISPATCHER;
		await runInDurableObject(
			ns.get(ns.idFromName("dispatcher")),
			async (o: Dispatcher, state) => {
				await o.alarm().catch(() => {});
				await state.storage.deleteAlarm();
			},
		);
		const row = await db.select().from(schema.emails).where(eq(schema.emails.id, id)).get();
		expect(row).toMatchObject({ status: "queued", attempts: 1 });
		expect(Date.parse(row?.send_at as string)).toBeGreaterThan(Date.now() + 10_000);
		const other = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.id, good?.id as string))
			.get();
		expect(other?.status).toBe("sent");
		await db.delete(schema.emails).where(eq(schema.emails.id, id));
		await emptyQueue();
	});

	it("counts a domain's warm-up without the subdomain that is a domain of its own, however long its name", async () => {
		const name = `${"a".repeat(40)}-${uid()}.example-hotel-group.test`;
		const org = await seedOrg({ domain: name });
		await db.insert(schema.domains).values({
			id: `dom_${uid()}`,
			organization_id: org.id,
			name: `news.${name}`,
			status: "verified",
			dkim_tokens: ["a"],
			region: "us-east-1",
			created_at: iso(NOW),
		});
		const sent = (from: string) => ({
			id: `em_${uid()}`,
			organization_id: org.id,
			from,
			to: ["a@cliente.test"],
			subject: "x",
			status: "sent" as const,
			sent_at: iso(NOW - 1000),
			created_at: iso(NOW - 1000),
		});
		await db
			.insert(schema.emails)
			.values([
				sent(`Hotel <hi@${name}>`),
				sent(`hi@other.${name}`),
				sent(`News <hi@news.${name}>`),
				sent(`hi@x.news.${name}`),
				sent(`hi@not${name}`),
			]);
		expect((await countDomainSentToday(org.id, name, NOW)).sent).toBe(2);
		expect((await countDomainSentToday(org.id, `news.${name}`, NOW)).sent).toBe(2);
	});

	it("asks SNS to deliver again when the certificate can't be read, instead of dropping a bounce", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const base = await signedSns({
			Type: "Notification",
			MessageId: `m-${uid()}`,
			TopicArn: TOPIC,
			Message: '{"eventType":"Bounce"}',
			Timestamp: iso(NOW),
		});
		const cert = () => `https://sns.us-east-1.amazonaws.com/c-${uid()}.pem`;
		for (const answer of [
			() => new Response("nope", { status: 403 }),
			() => new Response("nope", { status: 404 }),
			() => new Response("<html>a proxy's page</html>"),
		])
			expect(
				await verifySns({ ...base, SigningCertURL: cert() }, (async () =>
					answer()) as unknown as typeof fetch),
			).toBe("unchecked");
	});

	it("still takes and keeps display names with > or quotes in them", () => {
		const from = "Ventas > Hoteles <hola@hotel.test>";
		expect(parseSend({ from, to: "a@b.test", subject: "x", text: "x" }).from).toBe(from);
		expect(encodeAddress(from)).toBe('"Ventas > Hoteles" <hola@hotel.test>');
		expect(encodeAddress('Juan "Pepe" Perez <a@b.test>')).toBe('"Juan Pepe Perez" <a@b.test>');
		expect(encodeAddress('Juan "Pepe" Pérez <a@b.test>')).toMatch(
			/^=\?UTF-8\?B\?.+\?= <a@b\.test>$/,
		);
	});
});

describe("segments and automations", () => {
	it("takes 20 numeric conditions within D1's 100 parameters, and a saved rule without its number", async () => {
		const org = await seedOrg();
		await importContacts(org.id, [{ email: `n-${uid()}@guest.test` }]);
		const [c] = await db
			.select()
			.from(schema.contacts)
			.where(eq(schema.contacts.organization_id, org.id));
		await db
			.update(schema.contacts)
			.set({ properties: { stays: "7" } })
			.where(eq(schema.contacts.id, c?.id as string));
		const conditions: SegmentCondition[] = Array.from({ length: 20 }, (_, i) => ({
			type: "property",
			key: "stays",
			op: i % 2 ? "gt" : "lt",
			value: i % 2 ? "3" : "10",
		}));
		expect(await matching(org.id, { match: "all", conditions }, NOW)).toEqual([c?.id]);
		// Saved before a number was required: still zero, as it always was.
		expect(
			await matching(
				org.id,
				{
					match: "all",
					conditions: [{ type: "property", key: "stays", op: "gt", value: "" }],
				},
				NOW,
			),
		).toEqual([c?.id]);
	});

	it("looks up a contact's events by contact, not through every event of that name", async () => {
		const org = await seedOrg();
		const rule = compile(
			org.id,
			{ type: "event", name: "stay", did: true, days: 30 } as SegmentCondition,
			NOW,
		);
		const q = db
			.select({ id: schema.contacts.id })
			.from(schema.contacts)
			.where(sql`${schema.contacts.organization_id} = ${org.id} AND ${rule}`)
			.toSQL();
		const plan = await planOf(q.sql, q.params);
		expect(plan).toContain("contact_events_contact_idx");
		expect(plan).not.toContain("contact_events_name_idx");
	});

	it("goes on past an email to a suppressed contact, which isn't sent", async () => {
		const aws = fakeOutside();
		const org = await seedOrg();
		await createProperty(org.id, { key: "welcomed", type: "string" });
		const auto = await createAutomation(
			org.id,
			{
				name: "Welcome",
				status: "active",
				trigger: { type: "event", event: "joined" },
				steps: [
					{
						type: "email",
						from: `Hotel <hola@${org.domain}>`,
						subject: "Hello",
						body: "Hi",
					},
					{ type: "property", key: "welcomed", value: "yes" },
				],
			},
			NOW,
		);
		const email = `bounced-${uid()}@guest.test`;
		const { contact } = await upsertContact(org.id, { email }, NOW);
		await db.insert(schema.suppressions).values({
			organization_id: org.id,
			address: email,
			reason: "bounce",
			created_at: iso(NOW),
		});
		await recordEvent(org.id, { event: "joined", email }, NOW);
		await runAutomations(NOW);
		const run = await db
			.select()
			.from(schema.automationRuns)
			.where(eq(schema.automationRuns.automation_id, auto.id))
			.get();
		expect(run?.status).toBe("done");
		const after = await db
			.select()
			.from(schema.contacts)
			.where(eq(schema.contacts.id, contact.id))
			.get();
		expect(after?.properties).toMatchObject({ welcomed: "yes" });
		expect(aws.sends).toHaveLength(0);
	});
});

describe("newsletters and forms", () => {
	it("takes an image address with parentheses or an apostrophe", async () => {
		const org = await seedOrg();
		const n = await createNewsletter(org.id, { name: `News ${uid()}` });
		const cover = "https://cdn.test/o'hara%20(1).png";
		const saved = await updateNewsletter(org.id, n.id, { look: { cover } });
		expect(saved.look?.cover).toBe(cover);
	});

	it("doesn't say «You're subscribed» to someone who left after confirming", async () => {
		fakeOutside();
		const org = await seedOrg();
		const form = await createForm(org.id, {
			name: "Site",
			title: "News",
			from: `hi@${org.domain}`,
		});
		const email = `left-${uid()}@guest.test`;
		const token = await confirmToken({ f: form.id, e: email }, NOW);
		const press = (at: number) =>
			handleSubscribe(
				new Request("https://mailroom.test/subscribe/confirm", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({ t: token }),
				}),
				at,
			);
		expect((await press(NOW)).status).toBe(200);
		expect((await press(NOW + 1000)).status).toBe(200);
		await db
			.update(schema.contacts)
			.set({ unsubscribed: true })
			.where(eq(schema.contacts.email, email));
		const again = await press(NOW + 2000);
		expect(again.status).toBe(400);
		expect(await again.text()).not.toContain("You're subscribed");
		const c = await db
			.select()
			.from(schema.contacts)
			.where(eq(schema.contacts.email, email))
			.get();
		expect(c?.unsubscribed).toBe(true);
	});
});

describe("brands, reputation and reviews", () => {
	it("serves a sibling brand's logo on a brand's own host, never another organization's", async () => {
		fakeOutside();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const org = await seedOrg();
		const other = await seedOrg();
		const { brand } = await createBrand(org.id, { name: `Sibling ${uid()}` });
		const domainId = `dom_${uid()}`;
		const name = `sibling-${uid()}.test`;
		await db.insert(schema.domains).values({
			id: domainId,
			organization_id: brand.id,
			name,
			status: "verified",
			dkim_tokens: ["a"],
			region: "us-east-1",
			created_at: iso(NOW),
		});
		await setBimiLogo(
			brand.id,
			domainId,
			'<svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 10 10"><title>Logo</title><rect width="10" height="10"/></svg>',
		);
		// The organization has no logo of its own, so its emails show this one.
		expect((await orgLogos([org.id])).get(org.id)?.url).toContain(`/bimi/${name}.svg`);
		const on = (o: { id: string; domain: string }) => ({
			base: `https://links.${o.domain}`,
			organizationId: o.id,
			domain: o.domain,
		});
		expect(await inPublicScope(on(org), () => bimiLogo(name))).toBeTruthy();
		expect(await inPublicScope(on(other), () => bimiLogo(name))).toBeNull();
	});

	it("doesn't call a reinstated tenant paused, and measures suppressed contacts, not every address", async () => {
		const org = await seedOrg();
		await db
			.update(schema.orgSending)
			.set({ tenant_status: "REINSTATED" })
			.where(eq(schema.orgSending.organization_id, org.id));
		await importContacts(
			org.id,
			Array.from({ length: 40 }, (_, i) => ({ email: `c${i}@guest.test` })),
		);
		// 50 addresses an app wrote to, one of them a contact.
		await DB.prepare(
			`WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i < 49)
			INSERT INTO suppressions (organization_id, address, reason, created_at)
			SELECT ?1, CASE i WHEN 0 THEN 'c0@guest.test' ELSE 'app' || i || '@x.test' END, 'bounce', ?2 FROM s`,
		)
			.bind(org.id, iso(NOW))
			.run();
		const [report] = (await getReputationHealth(org.id, { now: NOW })).brands;
		expect(report?.alerts.ses_tenant_paused).toBe(false);
		expect(report?.suppressions.total).toBe(50);
		expect(report?.suppressions.active_ratio).toBe(0.025);
		expect(report?.remediations.map((r) => r.id)).not.toContain("suppression_ratio_critical");
	});

	it("keeps who made a resend, so they can't approve their own", async () => {
		const org = await seedOrg();
		const userId = `user_${uid()}`;
		const email = `${userId}@cliente.test`;
		await db.insert(schema.user).values({ id: userId, name: "Person", email });
		await db.insert(schema.member).values({
			id: `mem_${uid()}`,
			organizationId: org.id,
			userId,
			role: "owner",
			createdAt: new Date(NOW),
		});
		const b = await createBroadcast(org.id, org.id, {
			name: "News",
			from: `news@${org.domain}`,
			subject: "News",
			html: "<p>Hi</p>",
		});
		await db
			.update(schema.broadcasts)
			.set({ status: "sent" })
			.where(eq(schema.broadcasts.id, b.id));
		const server = buildServer({
			userId,
			email,
			isAdmin: false,
			organizations: await memberships(userId),
		});
		const [x, y] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "review", version: "1.0.0" });
		await Promise.all([server.connect(x), client.connect(y)]);
		const r = await client.callTool({
			name: "resend_broadcast",
			arguments: { broadcast: b.id, subject: "Again" },
		});
		expect(r.isError).toBeFalsy();
		const made = await db
			.select()
			.from(schema.broadcasts)
			.where(
				sql`${schema.broadcasts.organization_id} = ${org.id} AND ${schema.broadcasts.id} <> ${b.id}`,
			)
			.get();
		expect(made?.created_by).toBe(userId);
		expect(made?.updated_by).toBe(userId);
	});

	it("reads the & of a DMARC reporter's name", () => {
		const xml = `<?xml version="1.0"?><feedback><report_metadata><org_name>Mail &amp; Co</org_name><report_id>1</report_id><date_range><begin>1793404800</begin><end>1793491199</end></date_range></report_metadata><policy_published><domain>a.test</domain><p>none</p></policy_published><record><row><source_ip>1.2.3.4</source_ip><count>1</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row><identifiers><header_from>a.test</header_from></identifiers></record></feedback>`;
		expect(parseAggregateReport(xml)?.reporter).toBe("Mail & Co");
	});
});
