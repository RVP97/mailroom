import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { cancelBroadcast } from "@/server/broadcasts";
import { db, schema } from "@/server/db";
import { forgetOrg } from "@/server/org";
import { encryptSecret, forgetOwnAccounts } from "@/server/org-aws";
import { iso } from "@/server/time";
import { saveDomainWarmup } from "@/server/warmup";
import {
	busiestSecond,
	NOW,
	queued,
	statuses,
	type WorldOptions,
	worldPerTest,
} from "./sending-world";

/** The rules every send keeps, with many going at once. */

const DB = (env as unknown as { DB: D1Database }).DB;
const start = worldPerTest();
const open = (o: WorldOptions) => start({ eventMs: 1500, gridMs: 10, ...o });
afterEach(async () => {
	await db.delete(schema.orgAws);
	forgetOwnAccounts();
});

describe("what still holds with many at once", () => {
	it("a warm-up's cap, to the email", async () => {
		const { org } = await queued(1200);
		await saveDomainWarmup(
			org.id,
			org.domainId,
			{ enabled: true, start_date: "2026-12-10", daily_start: 500, daily_max: 5000 },
			NOW,
		);
		const w = open({ rate: 200, ses: ({ n }) => (n % 50 === 0 ? "error" : "ok") });
		await w.run(() => false, 2 * 3_600_000);
		expect(w.names().length).toBeGreaterThan(5);
		expect(w.takes).toHaveLength(500);
		expect(await statuses()).toEqual({ sent: 500, queued: 700 });
	});

	it("a cancel stops it within the batches under way", async () => {
		const { org, b } = await queued(2000);
		const w = open({ rate: 200 });
		await w.run(() => w.takes.length >= 600);
		const before = w.takes.length;
		let done = false;
		w.at(0, () => cancelBroadcast(org.id, b.id, Date.now()).then(() => (done = true)));
		await w.run(async () => done && !(await statuses()).sending);
		const after = w.takes.length - before;
		console.log(`canceled: ${after} more went`);
		expect(after).toBeLessThan(500);
		const now = await statuses();
		expect(now.sent).toBe(w.takes.length);
		expect(now.canceled).toBe(2000 - w.takes.length);
	});

	it("a pause stops it at once", async () => {
		const { org } = await queued(1000);
		const w = open({ rate: 100 });
		await w.run(() => w.takes.length >= 300);
		let paused = 0;
		w.at(0, async () => {
			await DB.prepare("UPDATE org_sending SET paused_at = ? WHERE organization_id = ?")
				.bind(iso(), org.id)
				.run();
			forgetOrg(org.id);
			paused = w.takes.length;
		});
		await w.run(() => false, 60_000);
		// Only those already on their way to SES, or waiting for their turn.
		expect(w.takes.length - paused).toBeLessThanOrEqual(w.names().length * 5);
		const now = await statuses();
		expect(now).toEqual({ sent: w.takes.length, queued: 1000 - w.takes.length });
	});

	it("other mail doesn't wait for the broadcast", async () => {
		const { org } = await queued(600);
		const w = open({ rate: 14 });
		await w.run(() => w.takes.length >= 50);
		const at = w.now;
		w.at(0, async () => {
			await DB.prepare(
				`INSERT INTO emails (id, organization_id, "from", "to", recipient, subject, status, source, send_at, created_at)
				VALUES ('code', ?1, ?2, '["ana@cliente.test"]', 'ana@cliente.test', 'Your code', 'queued', 'api', ?3, ?3)`,
			)
				.bind(org.id, `a@${org.domain}`, iso())
				.run();
			await DB.prepare(
				`INSERT INTO email_bodies (email_id, content, created_at) SELECT 'code', content, ?1 FROM (SELECT ?2 AS content)`,
			)
				.bind(iso(), await gzipped({ text: "123456" }))
				.run();
			w.kick();
		});
		await w.run(() => w.takes.some((t) => t.id === "code"));
		expect(w.now - at).toBeLessThan(5000);
	});

	it("an account that hangs holds nobody else's mail", async () => {
		const own = await queued(300);
		const others = await queued(300);
		await db.insert(schema.orgAws).values({
			organization_id: own.org.id,
			account_id: "999999999999",
			region: "eu-west-1",
			access_key_id: "AKIAOTHER",
			secret_encrypted: await encryptSecret("other-secret"),
			max_send_rate: 50,
			created_at: iso(NOW),
			updated_at: iso(NOW),
		});
		const w = open({
			rate: 50,
			ses: ({ account }) => (account === "eu-west-1" ? "timeout" : "ok"),
		});
		const mine = () => w.takes.filter((t) => t.id.startsWith(others.org.id)).length;
		await w.run(() => mine() === 300);
		console.log(`beside an account that hangs: 300 in ${(w.now / 1000).toFixed(1)} s`);
		expect(300 / (w.now / 1000)).toBeGreaterThan(40);
		expect(busiestSecond(w.takes)).toBeLessThanOrEqual(55);
	});
});

async function gzipped(content: unknown) {
	const { gzipJson } = await import("@/server/gzip");
	return await gzipJson(content);
}
