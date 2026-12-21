import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	cancelBroadcast,
	createBroadcast,
	runBroadcasts,
	sendBroadcast,
} from "@/server/broadcasts";
import { createSegment } from "@/server/contacts";
import { dueQuery, settleQuery } from "@/server/cron";
import { db, schema } from "@/server/db";
import { claimDue, claimQuery } from "@/server/dispatcher";
import { listEmails, listQuery } from "@/server/queries";
import { iso } from "@/server/time";
import { fakeOutside, seedOrg, uid } from "./helpers";

const DB = (env as unknown as { DB: D1Database }).DB;
const NOW = Date.parse("2026-12-10T12:00:00.000Z");

/** How SQLite would run a statement, one line a step. */
async function planOf(query: { sql: string; params: unknown[] }) {
	const { results } = await DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
		.bind(...query.params)
		.all<{ detail: string }>();
	return results.map((r) => r.detail);
}

type Row = typeof schema.emails.$inferInsert;
async function put(organization_id: string, rows: Partial<Row>[]) {
	const ids: string[] = [];
	for (const r of rows) {
		const id = `e-${uid()}`;
		ids.push(id);
		await db.insert(schema.emails).values({
			id,
			organization_id,
			from: "a@acme.test",
			to: ["b@cliente.test"],
			subject: "s",
			status: "queued",
			send_at: iso(NOW - 60_000),
			created_at: iso(NOW - 60_000),
			...r,
		});
	}
	return ids;
}

beforeEach(async () => {
	await db.delete(schema.emails);
});

describe("the queue's statements read indexes, never the whole table", () => {
	it("claims through the lanes' index and the claims' index", async () => {
		const plan = await planOf(claimQuery(NOW, 100).toSQL());
		expect(plan.filter((l) => /SCAN emails/.test(l))).toEqual([]);
		expect(plan.filter((l) => /USING.*INDEX emails_lane_idx/.test(l))).toHaveLength(3);
		expect(plan.filter((l) => /USING.*INDEX emails_sending_idx/.test(l))).toHaveLength(1);
		// The one sort left is of the few emails those reads kept, not of the queue.
		expect(plan.filter((l) => /TEMP B-TREE/.test(l))).toHaveLength(1);
	});

	it("looks for due and interrupted emails the same way every minute", async () => {
		const due = await planOf(new SQLiteSyncDialect().sqlToQuery(dueQuery(NOW)));
		expect(due.filter((l) => /SCAN emails/.test(l))).toEqual([]);
		const settle = await planOf(settleQuery(NOW).toSQL());
		expect(settle).toEqual([expect.stringContaining("emails_sending_idx")]);
	});

	it("lists an organization's emails from each brand's own index", async () => {
		const { query } = await listQuery({ org: "org_x" }, { limit: 50 });
		const plan = await planOf(query.toSQL());
		expect(plan.filter((l) => /SCAN (emails|x)\b/.test(l))).toEqual([]);
		expect(plan).toContainEqual(
			expect.stringMatching(/SEARCH emails USING.*INDEX emails_org_created_idx/),
		);
	});
});

describe("the queue's order", () => {
	it("sends other mail before a broadcast's, and still moves the broadcast along", async () => {
		const org = await seedOrg();
		const broadcast = await put(
			org.id,
			Array.from({ length: 30 }, () => ({
				broadcast_id: "bc-1",
				source: "broadcast",
				send_at: iso(NOW - 3_600_000),
			})),
		);
		// A sign-in code and a retry, both due after the whole broadcast.
		const [code, retry] = await put(org.id, [
			{ send_at: iso(NOW - 1000) },
			{ send_at: iso(NOW - 500), attempts: 2 },
		]);
		const first = await claimDue(NOW, 10);
		expect(first).toHaveLength(10);
		expect(first.slice(0, 2).map((r) => r.id)).toEqual([code, retry]);
		expect(first.slice(2).every((r) => broadcast.includes(r.id))).toBe(true);

		// More transactional mail than fits: the broadcast keeps its share of every claim.
		await put(
			org.id,
			Array.from({ length: 25 }, () => ({ send_at: iso(NOW - 100) })),
		);
		const second = await claimDue(NOW, 10);
		expect(second.filter((r) => r.broadcast_id)).toHaveLength(2);
		expect(second.filter((r) => !r.broadcast_id)).toHaveLength(8);
	});

	it("fills the claim with whichever lane has mail", async () => {
		const org = await seedOrg();
		await put(
			org.id,
			Array.from({ length: 12 }, () => ({})),
		);
		expect(await claimDue(NOW, 10)).toHaveLength(10);
		expect(await claimDue(NOW, 10)).toHaveLength(2);
		await put(
			org.id,
			Array.from({ length: 12 }, () => ({ broadcast_id: "bc-2" })),
		);
		expect(await claimDue(NOW, 10)).toHaveLength(10);
		expect(await claimDue(NOW, 10)).toHaveLength(2);
		// Nothing is due twice until its claim runs out; then a dead run's emails come back.
		expect(await claimDue(NOW, 100)).toHaveLength(0);
		expect(await claimDue(NOW + 6 * 60_000, 100)).toHaveLength(24);
	});

	it("leaves alone what isn't due and single sends under way", async () => {
		const org = await seedOrg();
		await put(org.id, [
			{ status: "scheduled", send_at: iso(NOW + 60_000) },
			{ status: "sending", send_at: null, locked_until: null },
			{ status: "sent", send_at: iso(NOW - 60_000) },
			{ status: "canceled", send_at: null },
		]);
		expect(await claimDue(NOW, 100)).toEqual([]);
	});
});

describe("an organization's Emails list", () => {
	it("pages through every brand's emails, newest first, with filters and ties", async () => {
		const org = await seedOrg();
		const brand = await seedOrg();
		const other = await seedOrg();
		await db
			.insert(schema.brands)
			.values({ id: brand.id, parent_id: org.id, created_at: iso(NOW) });
		const all: { id: string; created_at: string; status: string }[] = [];
		for (let i = 0; i < 23; i++) {
			// Every third email shares its moment with the one before.
			const created_at = iso(NOW - (i - (i % 3 === 2 ? 1 : 0)) * 1000);
			const status = i % 4 === 0 ? ("failed" as const) : ("sent" as const);
			const [id] = await put(i % 2 ? org.id : brand.id, [
				{ created_at, status, send_at: null },
			]);
			all.push({ id: id as string, created_at, status });
		}
		await put(other.id, [{ created_at: iso(NOW) }]);
		const order = (xs: typeof all) =>
			[...xs]
				.sort((a, b) =>
					a.created_at === b.created_at
						? a.id < b.id
							? 1
							: -1
						: a.created_at < b.created_at
							? 1
							: -1,
				)
				.map((x) => x.id);
		const pages = async (f: Parameters<typeof listEmails>[1]) => {
			const ids: string[] = [];
			for (let after: string | null = null, more = true; more; ) {
				const page = await listEmails({ org: org.id }, { ...f, after, limit: 5 });
				ids.push(...page.data.map((r) => r.id));
				after = ids.at(-1) ?? null;
				more = page.has_more;
			}
			return ids;
		};
		expect(await pages({})).toEqual(order(all));
		expect(await pages({ status: "failed" })).toEqual(
			order(all.filter((x) => x.status === "failed")),
		);
	});
});

/** A broadcast to `n` contacts, scheduled for NOW. */
async function broadcastTo(n: number, subject = "News") {
	fakeOutside();
	const org = await seedOrg();
	const seg = await createSegment(org.id, { name: "All" });
	await DB.batch([
		DB.prepare(
			`WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i + 1 < ?2)
			INSERT INTO contacts (id, organization_id, email, first_name, created_at, updated_at)
			SELECT lower(hex(randomblob(16))), ?1, 'p' || i || '@cliente.test', 'P' || i, ?3, ?3 FROM s`,
		).bind(org.id, n, iso(NOW)),
		DB.prepare(
			"INSERT INTO contact_segments (contact_id, segment_id, created_at) SELECT id, ?2, ?3 FROM contacts WHERE organization_id = ?1",
		).bind(org.id, seg.id, iso(NOW)),
	]);
	const b = await createBroadcast(org.id, org.id, {
		name: "News",
		segment_id: seg.id,
		from: `Hotel <news@${org.domain}>`,
		subject,
		html: "<p>Hi</p>",
		reply_to: "desk@hotel.test",
	});
	await sendBroadcast(org.id, b.id, null, NOW);
	return { org, seg, b };
}

const queuedFor = (id: string) =>
	db.select().from(schema.emails).where(eq(schema.emails.broadcast_id, id));
const broadcastRow = (id: string) =>
	db.select().from(schema.broadcasts).where(eq(schema.broadcasts.id, id)).get();

describe("queueing a broadcast", () => {
	it("queues every chunk that fits in one run, each contact once", async () => {
		const { org, b } = await broadcastTo(2600, "Hi {{{FIRST_NAME}}}");
		expect(await runBroadcasts(NOW)).toBe(2600);
		const rows = await queuedFor(b.id);
		expect(new Set(rows.map((r) => r.recipient)).size).toBe(2600);
		expect(rows).toHaveLength(2600);
		expect(await broadcastRow(b.id)).toMatchObject({
			status: "sent",
			queued: 2600,
			error: null,
		});
		// Each row is what the Dispatcher and the lists read.
		const one = rows.find((r) => r.recipient === "p7@cliente.test");
		expect(one).toMatchObject({
			organization_id: org.id,
			from: `Hotel <news@${org.domain}>`,
			to: ["p7@cliente.test"],
			reply_to: ["desk@hotel.test"],
			subject: "Hi P7",
			tags: [{ name: "broadcast", value: b.id }],
			status: "queued",
			source: "broadcast",
			send_at: iso(NOW),
			created_at: iso(NOW),
			unsubscribe_group: "broadcasts",
			attempts: 0,
			open_count: 0,
			variant: null,
		});
	});

	it("queues one chunk when a send asks for its first", async () => {
		const { b } = await broadcastTo(1500);
		expect(await runBroadcasts(NOW, b.id)).toBe(1000);
		expect(await broadcastRow(b.id)).toMatchObject({ status: "sending", queued: 1000 });
		expect(await runBroadcasts(NOW)).toBe(500);
		expect(await queuedFor(b.id)).toHaveLength(1500);
	});

	it("never queues a contact twice when runs overlap", async () => {
		const { b } = await broadcastTo(2300);
		await Promise.all([runBroadcasts(NOW), runBroadcasts(NOW), runBroadcasts(NOW)]);
		await runBroadcasts(NOW);
		const rows = await queuedFor(b.id);
		expect(rows).toHaveLength(2300);
		expect(new Set(rows.map((r) => r.recipient)).size).toBe(2300);
		expect((await broadcastRow(b.id))?.queued).toBe(2300);
	});

	it("loses nobody when a chunk fails half way: the next run queues it whole", async () => {
		const { b } = await broadcastTo(1200);
		vi.spyOn(console, "error").mockImplementation(() => {});
		// The last statement of the chunk (the cursor) refuses, after the emails went in.
		await DB.prepare(
			"CREATE TRIGGER test_no_cursor BEFORE UPDATE OF cursor ON broadcasts BEGIN SELECT RAISE(ABORT, 'worker died'); END",
		).run();
		try {
			expect(await runBroadcasts(NOW)).toBe(0);
		} finally {
			await DB.prepare("DROP TRIGGER test_no_cursor").run();
		}
		expect(await queuedFor(b.id)).toHaveLength(0);
		const stopped = await broadcastRow(b.id);
		expect(stopped).toMatchObject({ cursor: null, queued: 0 });
		expect(stopped?.error).toMatch(/worker died/);
		expect(await runBroadcasts(NOW + 60_000)).toBe(1200);
		expect(await queuedFor(b.id)).toHaveLength(1200);
		expect((await broadcastRow(b.id))?.error).toBeNull();
	});

	it("leaves nothing waiting when it's canceled between chunks or while one goes in", async () => {
		const waiting = async (id: string) =>
			(await queuedFor(id)).filter((r) => r.status === "queued" || r.status === "scheduled");
		const { org, b } = await broadcastTo(1500);
		await runBroadcasts(NOW, b.id);
		await cancelBroadcast(org.id, b.id, NOW);
		expect(await runBroadcasts(NOW)).toBe(0);
		expect(await queuedFor(b.id)).toHaveLength(1000);
		expect(await waiting(b.id)).toEqual([]);

		const two = await broadcastTo(2500);
		await runBroadcasts(NOW, two.b.id);
		await Promise.all([runBroadcasts(NOW), cancelBroadcast(two.org.id, two.b.id, NOW)]);
		expect((await broadcastRow(two.b.id))?.status).toBe("canceled");
		expect(await waiting(two.b.id)).toEqual([]);
	});

	it("gives every broadcast due a chunk before any gets its second", async () => {
		const one = await broadcastTo(1100);
		const two = await broadcastTo(3);
		await runBroadcasts(NOW, undefined, 0);
		expect(await queuedFor(one.b.id)).toHaveLength(1000);
		expect(await queuedFor(two.b.id)).toHaveLength(3);
	});
});
