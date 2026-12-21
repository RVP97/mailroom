import { DurableObject, env } from "cloudflare:workers";
import { and, eq, inArray, sql } from "drizzle-orm";
import { bareAddress } from "./aws/mime";
import { broadcastContent } from "./broadcasts";
import { db, schema } from "./db";
import { isTransient } from "./db/retry";
import { maxSendRate } from "./env";
import { domainFor, orgContext } from "./org";
import { paceFor } from "./org-aws";
import { deliver, dropLeft, leftSince, markRefused, markSent, storedContents } from "./send";
import { iso } from "./time";

/**
 * One per deployment. It keeps the AWS account's send rate (MAX_SEND_RATE a second, across every
 * Worker) and drains the queue of batch, scheduled and retried emails with its alarm: each run
 * sends up to PER_RUN of what's due and sets the next run (at once if more is waiting, else at
 * the next scheduled email). The queue itself lives in D1 (emails with status queued/scheduled),
 * so nothing is lost if this object restarts; the cron kicks it every minute as a safety net.
 */

/**
 * Emails per alarm run. Each is one call to SES and one or two D1 queries (plus one per
 * organization), well inside Workers Paid's 1,000 of each per invocation; at the account's rate a
 * run takes a few seconds, and the next starts at once.
 */
const PER_RUN = 100;
/** A claimed email not settled in this time was left by a run that died: claimable again. */
const CLAIM_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Dispatcher extends DurableObject {
	/** When the next send may go, per SES account (each rate's token bucket, in memory). */
	private nextFree = new Map<string, number>();

	/**
	 * Milliseconds to wait before one more send at an account's rate: the deployment's
	 * ("default", MAX_SEND_RATE) or an organization's own (org-aws.ts, paceFor).
	 */
	async reserve(key = "default", perSecond = maxSendRate()): Promise<number> {
		const now = Date.now();
		const at = Math.max(now, this.nextFree.get(key) ?? 0);
		this.nextFree.set(key, at + 1000 / perSecond);
		return at - now;
	}

	/** Something is due now: run soon. */
	async kick(): Promise<void> {
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > Date.now() + 1000)
			await this.ctx.storage.setAlarm(Date.now());
	}

	async alarm(): Promise<void> {
		const now = Date.now();
		await this.settleUnrecorded();
		const claimed = await claimDue(now, PER_RUN);
		const bodies = await storedContents(claimed.map((r) => r.id));
		const stopped = await stoppedBroadcasts(claimed);
		const left = await leftSince(claimed);
		const warmupCounts = new Map<string, { sent: number; bounced: number }>();
		for (const email of claimed) {
			let row = email;
			let messageId: string | null = null;
			try {
				// A broadcast canceled (or deleted) after this email was queued: it doesn't go.
				if (row.broadcast_id && stopped.has(row.broadcast_id)) {
					await cancelClaimed(row.id, now);
					continue;
				}
				// Someone suppressed or unsubscribed since it was queued: it goes without them.
				const gone = left.get(row.id);
				if (gone) {
					const rest = await dropLeft(row, gone, now);
					if (!rest) continue;
					row = rest;
				}
				const ctx = await orgContext(row.organization_id);
				const senderDomain = domainFor(ctx, bareAddress(row.from));
				// A paused brand or domain: its queue waits, looked at again every 15 minutes.
				if (ctx.paused || senderDomain?.paused) {
					await hold(row.id, now + HOLD_MS);
					continue;
				}
				// Automated domain warm-up ramp: hold queued mail when today's cap or bounce ceiling is hit.
				let warmupKey: string | null = null;
				if (senderDomain?.warmup?.enabled) {
					const { checkDomainWarmup, countDomainSentToday } = await import("./warmup");
					warmupKey = `${row.organization_id}:${senderDomain.name.toLowerCase()}`;
					let counts = warmupCounts.get(warmupKey);
					if (!counts) {
						counts = await countDomainSentToday(
							row.organization_id,
							senderDomain.name,
							now,
						);
						warmupCounts.set(warmupKey, counts);
					}
					const check = await checkDomainWarmup(
						row.organization_id,
						senderDomain.name,
						senderDomain.warmup,
						now,
						counts,
					);
					if (!check.allowed) {
						await hold(row.id, now + 60 * 60_000);
						continue;
					}
				}
				// A broadcast's emails have no body of their own: it's the broadcast's, filled per contact.
				const fromBroadcast = bodies.has(row.id) ? null : await broadcastContent(row);
				const stored =
					bodies.get(row.id) ??
					(fromBroadcast && { content: fromBroadcast, attachments: [] });
				if (!stored) throw new Error("The email's content is gone (past its retention)");
				messageId = await deliver(ctx, row, stored.content, {
					gate: async (brandId, other) => {
						const pace = other ?? (await paceFor(brandId));
						const wait = await this.reserve(pace.key, pace.perSecond);
						if (wait > 0) await sleep(wait);
					},
				});
				await markSent(row.id, messageId);
				if (warmupKey) {
					const c = warmupCounts.get(warmupKey);
					if (c) c.sent += 1;
				}
				// Attachments were only kept to send: the dashboard needs the rest.
				if (stored.content.attachments?.length)
					await dropAttachments(row.id, stored.content).catch((error) =>
						console.error("dispatcher: attachments not dropped", row.id, error),
					);
			} catch (error) {
				// It went; what failed is writing that down. Back in the queue it would go twice.
				if (messageId) {
					console.error("dispatcher: sent but not recorded yet", row.id, error);
					await this.ctx.storage.put(`${UNRECORDED}${row.id}`, messageId);
					continue;
				}
				// Refused, and D1 won't take that either: its claim runs out and it's tried again.
				const outcome = await markRefused(row, error, now).catch((e) => {
					console.error("dispatcher: refusal not recorded", row.id, e);
					return "retry" as const;
				});
				if (outcome === "retry") {
					console.warn("dispatcher: transient send failure, retrying", row.id, error);
				} else {
					console.error("dispatcher: send failed", row.id, error);
				}
			}
		}
		const next = claimed.length === PER_RUN ? Date.now() : await nextDue();
		if (next !== null) await this.ctx.storage.setAlarm(Math.max(next, Date.now()));
	}

	/**
	 * Records the emails that went while D1 was failing, before anything is claimed: their claims
	 * run out, and a run that took them again would send them twice. Still failing: it throws, and
	 * the alarm tries again later without claiming.
	 */
	private async settleUnrecorded() {
		const waiting = await this.ctx.storage.list<string>({ prefix: UNRECORDED });
		for (const [key, messageId] of waiting) {
			const id = key.slice(UNRECORDED.length);
			await markSent(id, messageId).catch(async (error) => {
				if (isTransient(error)) throw error;
				// D1 is fine and refuses this one: sent, without the id, rather than stop the queue.
				console.error("dispatcher: sent, but its id was refused", id, messageId, error);
				await markSent(id, null);
			});
			await this.ctx.storage.delete(key);
		}
	}
}

/** In the object's own storage: emails that went while D1 couldn't record it, with SES's id. */
const UNRECORDED = "unrecorded:";

const HOLD_MS = 15 * 60_000;

/**
 * Puts a claimed email back in the queue for later, unchanged (cancel and unsend take queued
 * emails too, so one scheduled for later can still be called back while it waits here).
 */
async function hold(emailId: string, until: number) {
	const e = schema.emails;
	await db
		.update(e)
		.set({ status: "queued", send_at: iso(until), locked_until: null })
		.where(and(eq(e.id, emailId), eq(e.status, "sending")));
}

/** A claimed email of a stopped broadcast: canceled instead of sent. */
async function cancelClaimed(emailId: string, now: number) {
	const e = schema.emails;
	await db
		.update(e)
		.set({
			status: "canceled",
			send_at: null,
			locked_until: null,
			last_event: "canceled",
			last_event_at: iso(now),
		})
		.where(and(eq(e.id, emailId), eq(e.status, "sending")));
}

/** Of the claimed emails' broadcasts, those canceled or deleted since (read fresh, not cached). */
async function stoppedBroadcasts(rows: { broadcast_id: string | null }[]): Promise<Set<string>> {
	const ids = [...new Set(rows.flatMap((r) => (r.broadcast_id ? [r.broadcast_id] : [])))];
	if (!ids.length) return new Set();
	const b = schema.broadcasts;
	const live = await db.select({ id: b.id, status: b.status }).from(b).where(inArray(b.id, ids));
	const going = new Set(live.filter((x) => x.status !== "canceled").map((x) => x.id));
	return new Set(ids.filter((id) => !going.has(id)));
}

/**
 * Of each claim, what broadcasts keep even when other mail could fill it, so a long run of
 * transactional email slows a broadcast down but never stops it.
 */
const BROADCAST_SHARE = 0.2;

/**
 * The claim: due emails (queued or scheduled) and those a dead run left claimed, in one statement,
 * so two runs never take the same one. Everything but broadcasts goes first (a password reset
 * doesn't wait behind a newsletter), up to all but BROADCAST_SHARE of the claim; then claims that
 * ran out and broadcasts, oldest first; then the rest of the first lane when there's room left.
 *
 * Each part reads its own partial index in order and stops at its LIMIT. The statuses are written
 * out, not bound: SQLite only uses a partial index when it can see its condition in the query.
 */
export function claimQuery(now: number, limit: number) {
	const e = schema.emails;
	const at = iso(now);
	const kept = Math.floor(limit * BROADCAST_SHARE);
	const lane = (tier: 0 | 1 | 2, broadcasts: 0 | 1, count: number, skip = 0) =>
		sql`SELECT * FROM (SELECT id, ${sql.raw(String(tier))} AS tier, send_at FROM emails WHERE status IN ('queued', 'scheduled') AND (broadcast_id IS NOT NULL) = ${sql.raw(String(broadcasts))} AND send_at <= ${at} ORDER BY send_at LIMIT ${count} OFFSET ${skip})`;
	const left = sql`SELECT * FROM (SELECT id, 1 AS tier, send_at FROM emails WHERE status = 'sending' AND locked_until < ${at} AND send_at <= ${at} ORDER BY locked_until LIMIT ${limit})`;
	const due = sql`SELECT id FROM (${sql.join(
		[lane(0, 0, limit - kept), left, lane(1, 1, limit), lane(2, 0, kept, limit - kept)],
		sql` UNION ALL `,
	)}) ORDER BY tier, send_at LIMIT ${limit}`;
	return db
		.update(e)
		.set({
			status: "sending",
			locked_until: iso(now + CLAIM_MS),
			// A claim that ran out was a try that may have gone: Postmark is asked before another.
			attempts: sql`${e.attempts} + (${e.status} = 'sending')`,
		})
		.where(sql`${e.id} IN (${due})`)
		.returning();
}

/** Claims due emails, in the order they're to go (SQLite returns them in any). */
export async function claimDue(now: number, limit: number) {
	const rows = await claimQuery(now, limit);
	const rank = (r: (typeof rows)[number]) => `${r.broadcast_id ? 1 : 0}${r.send_at}`;
	return rows.sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
}

/** When the next scheduled email is due (null: nothing waiting). */
async function nextDue(): Promise<number | null> {
	const e = schema.emails;
	const row = await db
		.select({ at: sql<string | null>`MIN(${e.send_at})` })
		.from(e)
		.where(sql`${e.status} IN ('queued', 'scheduled')`)
		.get();
	return row?.at ? Date.parse(row.at) : null;
}

async function dropAttachments(emailId: string, content: { attachments?: unknown }) {
	const { gzipJson } = await import("./gzip");
	const { eq } = await import("drizzle-orm");
	const { attachments: _sent, ...rest } = content;
	await db
		.update(schema.emailBodies)
		.set({ content: Buffer.from(await gzipJson(rest)) })
		.where(eq(schema.emailBodies.email_id, emailId));
}

const stub = () => {
	const ns = (env as unknown as { DISPATCHER: DurableObjectNamespace<Dispatcher> }).DISPATCHER;
	return ns.get(ns.idFromName("dispatcher"));
};

/**
 * Wakes the Dispatcher (after queueing emails, and from the cron). Never throws: the emails are
 * already in the queue (D1) and the cron kicks every minute, so a refused call (the object
 * "overloaded", restarting) must not fail the request that queued them, which its caller might
 * then send again. One retry, then a warning.
 */
export async function kickDispatcher(): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			await stub().kick();
			return;
		} catch (error) {
			if (attempt >= 1) {
				console.warn("dispatcher: kick failed, the cron will pick the queue up", error);
				return;
			}
			await sleep(250);
		}
	}
}

/** Waits for one send's turn at the rate of the account the brand sends through (or `other`'s). */
export async function rateGate(brandId?: string, other?: { key: string; perSecond: number }) {
	const pace =
		other ?? (brandId ? await paceFor(brandId) : { key: "default", perSecond: maxSendRate() });
	const wait = await stub().reserve(pace.key, pace.perSecond);
	if (wait > 0) await sleep(wait);
}
