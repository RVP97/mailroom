import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { retrying } from "./db/retry";
import { iso } from "./time";

/**
 * Providers send the same event more than once: a slow answer, a retry, someone pressing Resend.
 * `once` handles each event's id a single time. An event that fails is let go, so the provider's
 * retry is handled; one that's still being handled is "busy" (answer 503: if the first try fails,
 * the provider must send it again).
 */

const r = schema.webhookReceipts;

/** A Worker that died left it claimed: past this, the next delivery takes it. */
const STALE_MS = 2 * 60_000;
/** Longer than any provider goes on retrying, or lets a person resend. */
const KEEP_MS = 35 * 86_400_000;

/** How far a signed webhook's timestamp may be from now: Stripe's, Slack's and Standard Webhooks'
 * (Polar) own libraries all take five minutes. */
const TOLERANCE_S = 5 * 60;

/** Whether a signed timestamp (Unix seconds) is recent; an old one is a replay. */
export function recentTimestamp(seconds: string, now = Date.now()) {
	return /^\d{1,12}$/.test(seconds) && Math.abs(now / 1000 - Number(seconds)) <= TOLERANCE_S;
}

export async function once<T>(
	key: string,
	run: () => Promise<T>,
	now = Date.now(),
): Promise<{ state: "done" | "busy" } | { state: "ran"; value: T }> {
	// Not retried here: a claim that went in before a lost answer would look like someone else's.
	// It fails the delivery instead, and the provider sends it again.
	const claimedAt = iso(now);
	const [mine] = await db
		.insert(r)
		.values({ key, claimed_at: claimedAt })
		.onConflictDoUpdate({
			target: r.key,
			set: { claimed_at: claimedAt },
			setWhere: and(isNull(r.done_at), lt(r.claimed_at, iso(now - STALE_MS))),
		})
		.returning({ key: r.key });
	if (!mine) {
		const there = await db.select({ done: r.done_at }).from(r).where(eq(r.key, key)).get();
		return { state: there?.done ? "done" : "busy" };
	}
	let value: T;
	try {
		value = await run();
	} catch (error) {
		// Only release our own claim: if STALE_MS elapsed and another Worker took over (or finished),
		// never delete its receipt.
		await retrying(async () =>
			db.delete(r).where(and(eq(r.key, key), eq(r.claimed_at, claimedAt), isNull(r.done_at))),
		).catch(() => {});
		throw error;
	}
	// It's handled: failing to write that down must not have it handled again now.
	await retrying(async () =>
		db
			.update(r)
			.set({ done_at: iso(now) })
			.where(and(eq(r.key, key), isNull(r.done_at))),
	).catch((error) => console.error("webhooks: event not marked done", key, error));
	return { state: "ran", value };
}

/** The answer to an event whose first delivery is still being handled. */
export const busyResponse = () =>
	new Response("Still handling this event", { status: 503, headers: { "retry-after": "60" } });

/** Daily (cron.ts). */
export async function purgeReceipts(now = Date.now()) {
	for (let i = 0; i < 20; i++) {
		const res = await db.run(
			sql`DELETE FROM webhook_receipts WHERE rowid IN (SELECT rowid FROM webhook_receipts WHERE claimed_at < ${iso(now - KEEP_MS)} LIMIT 2000)`,
		);
		if ((res.meta.changes ?? 0) < 2000) return;
	}
}
