import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { kickDispatcherIfDue, refreshTenants } from "@/server/cron";
import { db, schema } from "@/server/db";
import { iso } from "@/server/time";
import { seedOrg, uid } from "./helpers";

const NOW = Date.parse("2026-12-17T18:00:00.000Z");

describe("cron optimizations", () => {
	it("skips kicking the Dispatcher DO when no email is due, and kicks once one is due", async () => {
		const org = await seedOrg();
		// Clear any queued/scheduled/stuck rows left by earlier tests in this worker pool.
		await db.delete(schema.emails);
		const kick = vi.fn().mockResolvedValue(undefined);

		expect(await kickDispatcherIfDue(NOW, kick)).toBe(false);
		expect(kick).not.toHaveBeenCalled();

		// Future scheduled email is not due yet.
		await db.insert(schema.emails).values({
			id: uid(),
			organization_id: org.id,
			from: `a@${org.domain}`,
			to: ["future@cliente.test"],
			subject: "future",
			status: "scheduled",
			source: "api",
			send_at: iso(NOW + 10 * 60_000),
			created_at: iso(NOW - 60_000),
		});
		expect(await kickDispatcherIfDue(NOW, kick)).toBe(false);
		expect(kick).not.toHaveBeenCalled();

		// Due queued email triggers a kick.
		await db.insert(schema.emails).values({
			id: uid(),
			organization_id: org.id,
			from: `a@${org.domain}`,
			to: ["due@cliente.test"],
			subject: "due",
			status: "queued",
			source: "api",
			send_at: iso(NOW - 5_000),
			created_at: iso(NOW - 60_000),
		});
		expect(await kickDispatcherIfDue(NOW, kick)).toBe(true);
		expect(kick).toHaveBeenCalledOnce();
	});

	it("only refreshes tenants whose tenant_checked_at is null or older than 45 minutes", async () => {
		const fresh = await seedOrg();
		const stale = await seedOrg();
		const never = await seedOrg();

		await db
			.update(schema.orgSending)
			.set({ tenant_checked_at: iso(NOW - 10 * 60_000) })
			.where(eq(schema.orgSending.organization_id, fresh.id));
		await db
			.update(schema.orgSending)
			.set({ tenant_checked_at: iso(NOW - 50 * 60_000) })
			.where(eq(schema.orgSending.organization_id, stale.id));
		await db
			.update(schema.orgSending)
			.set({ tenant_checked_at: null })
			.where(eq(schema.orgSending.organization_id, never.id));

		const refreshed: string[] = [];
		await refreshTenants(NOW, async (id) => {
			refreshed.push(id);
		});

		expect(refreshed).not.toContain(fresh.id);
		expect(refreshed).toContain(stale.id);
		expect(refreshed).toContain(never.id);
	});
});
