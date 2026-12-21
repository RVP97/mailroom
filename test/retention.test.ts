import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { readNdjson, setArchiveEnabled } from "@/server/archive";
import { purge, purgeTurn } from "@/server/cron";
import { db, schema } from "@/server/db";
import { createEmails, parseSend } from "@/server/send";
import { dayOf, lastDays } from "@/server/time";
import { fakeOutside, seedOrg } from "./helpers";

const testEnv = env as unknown as { DB: D1Database; INBOUND?: R2Bucket };
const DAY = 86_400_000;

describe("days in Mexico City", () => {
	it("puts 11:30 pm on the 31st in the 31st, and lists days across the new year", () => {
		expect(dayOf("2026-12-31T23:30:00-06:00")).toBe("2026-12-31");
		expect(dayOf("2027-01-01T05:59:59Z")).toBe("2026-12-31");
		expect(dayOf("2027-01-01T06:00:00Z")).toBe("2027-01-01");
		expect(lastDays(3, Date.parse("2027-01-01T05:30:00Z"))).toEqual([
			"2026-12-29",
			"2026-12-30",
			"2026-12-31",
		]);
	});
});

describe("retention", () => {
	it("drops old bodies and logs in chunks, but never the body of an email still waiting to go", async () => {
		fakeOutside();
		const org = await seedOrg();
		const old = Date.now() - 120 * 86_400_000;
		const inputs = Array.from({ length: 130 }, (_, i) =>
			parseSend({
				from: `a@${org.domain}`,
				to: `c${i}@cliente.test`,
				subject: "s",
				text: "t",
			}),
		);
		const sentLongAgo = await createEmails(org.id, inputs.slice(0, 120), { now: old });
		await db
			.update(schema.emails)
			.set({ status: "delivered" })
			.where(eq(schema.emails.organization_id, org.id));
		const waiting = await createEmails(
			org.id,
			[
				parseSend({
					from: `a@${org.domain}`,
					to: "w@cliente.test",
					subject: "s",
					text: "t",
					scheduled_at: new Date(Date.now() + 86_400_000).toISOString(),
				}),
			],
			{ now: Date.now() - 10 * 86_400_000 },
		);
		await purge(Date.now());
		const left = await db
			.select({ id: schema.emails.id })
			.from(schema.emails)
			.where(eq(schema.emails.organization_id, org.id));
		expect(left.map((r) => r.id)).toEqual([waiting[0]?.id]);
		const bodies = await db
			.select({ id: schema.emailBodies.email_id })
			.from(schema.emailBodies);
		expect(bodies.map((b) => b.id)).not.toEqual(expect.arrayContaining([sentLongAgo[0]?.id]));
		expect(bodies.map((b) => b.id)).toContain(waiting[0]?.id);
	});
});

/** `n` emails from 120 days ago with two events each, written straight to the database. */
async function oldEmails(organizationId: string, n: number, body = false) {
	const at = new Date(Date.now() - 120 * DAY).toISOString();
	const rows = `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i + 1 < ${n})`;
	const { DB } = testEnv;
	await DB.batch([
		DB.prepare(
			`${rows} INSERT INTO emails (id, organization_id, "from", "to", subject, status, created_at) SELECT ?1 || '-' || i, ?1, 'a@acme.test', '["b@cliente.test"]', 's', 'delivered', ?2 FROM s`,
		).bind(organizationId, at),
		...["sent", "delivered"].map((type) =>
			DB.prepare(
				`${rows} INSERT INTO email_events (id, email_id, organization_id, type, at) SELECT ?1 || '-${type}-' || i, ?1 || '-' || i, ?1, 'email.${type}', ?2 FROM s`,
			).bind(organizationId, at),
		),
	]);
	if (body)
		await db.insert(schema.emailBodies).values({
			email_id: `${organizationId}-0`,
			content: Buffer.from(
				await new Response(
					new Blob([JSON.stringify({ html: "<p>Kept</p>" })])
						.stream()
						.pipeThrough(new CompressionStream("gzip")),
				).arrayBuffer(),
			),
			created_at: at,
		});
}

const count = async (table: "emails" | "email_events", organizationId: string) =>
	(
		await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE organization_id = ?`)
			.bind(organizationId)
			.first<{ n: number }>()
	)?.n;

describe("the night's cleanup", () => {
	it("keeps up with a busy day: all of it goes, not a fixed number of rows", async () => {
		const org = await seedOrg();
		await oldEmails(org.id, 20_000);
		await purge(Date.now());
		expect(await count("emails", org.id)).toBe(0);
		expect(await count("email_events", org.id)).toBe(0);
	});

	it("stops when its time is up, goes on from there, and rests once it's done", async () => {
		const org = await seedOrg();
		await oldEmails(org.id, 10);
		const now = Date.now();
		expect(await purge(now, { budgetMs: 0 })).toBe(0);
		expect(await purge(now, { step: 4, budgetMs: 0 })).toBe(4);
		expect(await count("emails", org.id)).toBe(10);

		expect(await purgeTurn(now)).toBeNull();
		expect(await count("emails", org.id)).toBe(0);
		// Done for today: the next minutes do nothing, and tomorrow starts over.
		await oldEmails(org.id, 5);
		await purgeTurn(now);
		expect(await count("emails", org.id)).toBe(5);
		await purgeTurn(now + DAY);
		expect(await count("emails", org.id)).toBe(0);
	});

	it("never deletes an email still waiting to go, like a paused brand's", async () => {
		const org = await seedOrg();
		await oldEmails(org.id, 3);
		await db
			.update(schema.emails)
			.set({ status: "queued", send_at: new Date().toISOString() })
			.where(eq(schema.emails.id, `${org.id}-1`));
		await purge(Date.now());
		const left = await db
			.select({ id: schema.emails.id })
			.from(schema.emails)
			.where(eq(schema.emails.organization_id, org.id));
		expect(left).toEqual([{ id: `${org.id}-1` }]);
	});

	it("archives every email of a busy brand before deleting it", async () => {
		const org = await seedOrg();
		await setArchiveEnabled(org.id, true);
		await oldEmails(org.id, 1000);
		await purge(Date.now());
		expect(await count("emails", org.id)).toBe(0);
		const bucket = testEnv.INBOUND as R2Bucket;
		const { objects } = await bucket.list({ prefix: `archive/${org.id}/emails/` });
		const kept: { id: string; events: unknown[] }[] = [];
		for (const o of objects)
			kept.push(
				...(await readNdjson<{ id: string; events: unknown[] }>(
					await ((await bucket.get(o.key)) as R2ObjectBody).arrayBuffer(),
				)),
			);
		expect(new Set(kept.map((x) => x.id)).size).toBe(1000);
		expect(kept.every((x) => x.events.length === 2)).toBe(true);
	});

	it("doesn't delete an email whose body couldn't be archived (it would go with it)", async () => {
		const org = await seedOrg();
		await setArchiveEnabled(org.id, true);
		await oldEmails(org.id, 3, true);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const bucket = testEnv.INBOUND as R2Bucket;
		const put = bucket.put.bind(bucket);
		bucket.put = ((key: string, ...rest: unknown[]) =>
			key.includes("/bodies/")
				? Promise.reject(new Error("R2 down"))
				: (put as (...a: unknown[]) => unknown)(key, ...rest)) as typeof bucket.put;
		try {
			await purge(Date.now());
		} finally {
			bucket.put = put;
		}
		expect(await count("emails", org.id)).toBe(1);
		// R2 is back: the next night takes both.
		await purge(Date.now());
		expect(await count("emails", org.id)).toBe(0);
		const { objects } = await bucket.list({ prefix: `archive/${org.id}/bodies/` });
		expect(objects).toHaveLength(1);
	});

	it("keeps what should be archived when no bucket is bound", async () => {
		const [archiving, plain] = [await seedOrg(), await seedOrg()];
		await setArchiveEnabled(archiving.id, true);
		await oldEmails(archiving.id, 3, true);
		await oldEmails(plain.id, 3);
		const said = vi.spyOn(console, "error").mockImplementation(() => {});
		const bucket = testEnv.INBOUND;
		testEnv.INBOUND = undefined;
		try {
			await purge(Date.now());
		} finally {
			testEnv.INBOUND = bucket;
		}
		expect(await count("emails", archiving.id)).toBe(3);
		expect(await count("email_events", archiving.id)).toBe(6);
		expect(await count("emails", plain.id)).toBe(0);
		expect(said).toHaveBeenCalledWith(expect.stringContaining("no R2 bucket"));
	});
});
