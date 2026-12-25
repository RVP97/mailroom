import { DurableObject, env } from "cloudflare:workers";
import { and, eq, inArray, sql } from "drizzle-orm";
import { bareAddress } from "./aws/mime";
import { SesError } from "./aws/ses";
import { broadcastContent, broadcastReaders, type Reader } from "./broadcasts";
import { db, schema } from "./db";
import { isTransient, retrying } from "./db/retry";
import { maxSendRate } from "./env";
import { domainFor, orgContext } from "./org";
import { type Pace, paceFor } from "./org-aws";
import { Pacer } from "./pacer";
import {
	deliver,
	dropLeft,
	type Gate,
	leftSince,
	markRefused,
	markSent,
	markSentMany,
	type StoredContent,
	storedContents,
} from "./send";
import { dayOf, iso } from "./time";
import { type ActiveTransport, externalTransport } from "./transports";
import { checkDomainWarmup, countDomainToday, type WarmupDailyCounts } from "./warmup";

/**
 * Sends the queue of batch, scheduled, broadcast and retried emails, as fast as each account's
 * rate allows. The queue itself lives in D1 (emails with status queued/scheduled), so nothing is
 * lost if an object restarts; the cron kicks the Dispatcher every minute as a safety net.
 *
 * One object, "dispatcher", decides: it keeps every account's rate (MAX_SEND_RATE, or an
 * organization's own; `reserve`), claims what's due and settles who may still get it (`plan`: one
 * at a time, so warm-up caps are counted without races). It sends too, SLOTS emails at once, from
 * its alarm. When that isn't enough for the rate, or another account has mail waiting, it wakes
 * helpers: more objects of this class, each for one account ("<account>#<n>"), that ask it for a
 * batch (`next`), send it and ask again until there's none. So a slow account only ever holds its
 * own helpers.
 *
 * ── Cloudflare's limits (Workers Paid, developers.cloudflare.com, December 2026) ──
 * - 6 connections waiting for an answer per invocation, SES's and D1's alike (workers/platform/
 *   limits, d1/platform/limits). At 100 ms a send, one object stops near 60 a second: hence the
 *   helpers, each run by its own alarm, so an invocation (and six connections) of its own.
 * - 10,000 subrequests and, by D1's page, 1,000 D1 queries per invocation: PER_RUN emails, each one
 *   call to SES (4 when it's throttled), one to the Dispatcher for its turn and well under one
 *   query, stay far below. 15 minutes for an alarm; a run stops taking more after RUN_MS.
 *
 * ── What a crash can do ──
 * SES has no idempotency key, so an email is only at risk from the moment SES takes it until that's
 * written somewhere that survives. That somewhere is this object's own storage (UNRECORDED): one
 * local write as soon as SES answers, before D1 hears of it. Before, it was the D1 update, a round
 * trip away, so the risk per email got shorter; and D1's updates can now go many at a time, since
 * what they'd lose is already kept. By where an object dies:
 * - Before SES is called: nothing went. The claim runs out (CLAIM_MS) and the email is claimed again.
 * - SES took it, its answer not kept: as ever, the one case nobody can tell from here. SES's Send
 *   event does, within seconds: it moves the row to sent, so when the claim runs out there's
 *   nothing to claim. Up to SLOTS emails an object are in it at once instead of one, for a send that
 *   takes that many times less: per broadcast, as many are at risk as before.
 * - Kept here, not in D1: recorded by this object's next run before it asks for anything.
 * - Recorded in D1, still kept here: recorded again, which changes nothing.
 * Two rules keep other objects from sending what a dead one had sent and kept. A claim that ran out
 * is only taken again once every helper has recorded what it kept (`recover`). And no email starts
 * within CLAIM_MARGIN_MS of its claim's end, so none is under way when that happens.
 */

/** A claimed email not settled in this time was left by a run that died: claimable again. */
const CLAIM_MS = 5 * 60_000;
/** No send starts this close to its claim's end (one call to SES gives up after 20 s). */
const CLAIM_MARGIN_MS = 45_000;
/** Emails an object sends at once: of its six connections, one stays free for D1. */
export const SLOTS = 5;
/** How long a send may take before the helpers are too few to keep the rate. */
const ROUND_TRIP_S = 0.25;
/** Objects on one account at most (at 100 ms a send, 1,000 emails a second). */
const MAX_OBJECTS = 20;
/** How much of an object's sending a batch is: what still goes after a broadcast is canceled. */
const BATCH_S = 2;
const BATCH = { min: 10, max: 50 };
/** Emails and time per alarm run; the next starts at once. */
const PER_RUN = 300;
const RUN_MS = 30_000;
/** Emails recorded in D1 together, or as many as there are after this long. */
const RECORD_AT = 25;
const RECORD_MS = 500;
/** How long what's due by account is remembered (a kick forgets it). */
const FOUND_MS = 2000;
/** A helper that hasn't asked for this long is taken for gone. */
const HELPER_MS = 2 * 60_000;
/** A day's warm-up count is read again after this long (and always before it stops anything). */
const WARMUP_MS = 10_000;
/** An account whose day's quota is spent is left alone for this long. */
const QUOTA_MS = 5 * 60_000;

/** Objects needed to send `perSecond`, when each send takes ROUND_TRIP_S. */
export const objectsFor = (perSecond: number) =>
	Math.min(MAX_OBJECTS, Math.max(1, Math.ceil((perSecond * ROUND_TRIP_S) / SLOTS)));
const batchSize = (perSecond: number) =>
	Math.min(
		BATCH.max,
		Math.max(BATCH.min, Math.ceil((perSecond / objectsFor(perSecond)) * BATCH_S)),
	);

/** Whole milliseconds, rounded up: a timer cuts the rest off, and a send would leave early. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.ceil(ms)));

type EmailRow = typeof schema.emails.$inferSelect;

/** Claimed emails to send, and when their claim runs out. */
export interface Batch {
	rows: EmailRow[];
	until: number;
}

/** A sending account with mail due, and the brands it's from. */
interface Account extends Pace {
	brands: string[];
}

/** A helper's own name and the account it sends for. */
interface Helper {
	name: string;
	key: string;
}

/** A claimed email with what sending it takes. */
interface Job {
	row: EmailRow;
	until: number;
	stored: StoredContent | null;
	reader?: Reader;
	transport: ActiveTransport | null;
}

/** One alarm's work. */
interface Run {
	taken: number;
	until: number;
	/** There may be more: it stopped for its own limits. */
	more: boolean;
}
const newRun = (): Run => ({ taken: 0, until: Date.now() + RUN_MS, more: false });

/** The email didn't start: back in the queue as it was. */
class NotNow extends Error {}

/** In the object's own storage: emails that went and D1 hasn't recorded yet, with SES's id. */
const UNRECORDED = "unrecorded:";
/** In a helper's storage: who it is. In the Dispatcher's: each helper that may have kept some. */
const ME = "me";
const HELPER = "helper:";
const MAIN = "dispatcher";

export class Dispatcher extends DurableObject {
	private me: Helper | null = null;
	private running = 0;
	/** Emails that went, kept in storage, on their way to D1. */
	private sent: { id: string; messageId: string; at: number; content: StoredContent }[] = [];
	private recording: Promise<void> = Promise.resolve();
	/** D1 refused to record some: nothing more is asked for until it does. */
	private stuck = false;
	/** Accounts whose day's quota SES told this object is spent, until when it leaves them alone. */
	private spentQuota = new Map<string, number>();
	/** One turn at a time per account, so an object never holds more than one slot ahead. */
	private turns = new Map<string, Promise<unknown>>();

	// ── The Dispatcher's alone ──
	private pacer = new Pacer();
	private planning: Promise<unknown> = Promise.resolve();
	private found: { at: number; accounts: Account[] } | null = null;
	/** More than one account had mail waiting when it last looked. */
	private several = false;
	/** The account it's sending for itself. */
	private mine: string | null = null;
	/** Helpers at work, by when they last asked for a batch. */
	private helpers = new Map<string, number>();
	/** Claims that ran out before this may be taken again (`recover`). */
	private recovered: number | null = null;
	private closed = new Map<string, number>();
	private warmups = new Map<string, Required<WarmupDailyCounts> & { at: number }>();
	private kicked = false;

	/**
	 * Milliseconds to wait before one more send at an account's rate: the deployment's
	 * ("default", MAX_SEND_RATE) or an organization's own (org-aws.ts, paceFor). `throttled`: SES
	 * just refused one for going too fast, so everyone slows down for a while (pacer.ts).
	 */
	async reserve(key = "default", perSecond = maxSendRate(), throttled = false): Promise<number> {
		return this.pacer.reserve(key, perSecond, throttled, Date.now());
	}

	/** Something is due now: run soon. */
	async kick(): Promise<void> {
		this.found = null;
		this.kicked = true;
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > Date.now() + 1000)
			await this.ctx.storage.setAlarm(Date.now());
		// Mid-run, another account's mail doesn't wait for this one's.
		if (this.running && this.several) await this.vacant(new Set(), true);
	}

	async alarm(): Promise<void> {
		this.me = (await this.ctx.storage.get<Helper>(ME)) ?? null;
		await (this.me ? this.assist(this.me) : this.lead());
	}

	/** The Dispatcher's run: accounts one after another, those no helper is on. */
	private async lead() {
		this.found = null;
		this.kicked = false;
		await this.settleUnrecorded();
		await this.recover();
		const run = newRun();
		this.running++;
		try {
			const done = new Set<string>();
			for (;;) {
				const account = await this.vacant(done);
				if (!account || this.spent(run)) break;
				done.add(account.key);
				this.mine = account.key;
				try {
					await this.work(account.key, () => this.next(account.key), run);
				} finally {
					this.mine = null;
				}
			}
		} finally {
			this.running--;
		}
		const now = Date.now();
		for (const [name, at] of this.helpers) if (at < now - HELPER_MS) this.helpers.delete(name);
		let next = run.more || this.kicked ? now : await nextDue();
		// What's due is being sent by helpers, or waits for its account's quota.
		if (next !== null && next <= now && !run.more && !this.kicked)
			if (this.helpers.size || this.running) next = now + 5000;
			else if (this.closed.size) next = Math.min(...this.closed.values());
		if (next !== null) await this.ctx.storage.setAlarm(Math.max(next, now));
	}

	// ── What to send: only in the Dispatcher ──────────────────────────────────

	/**
	 * The next emails of an account to send now (null: none). `helper`: who asks. Batches are made
	 * one after another, so each sees what the one before it let through.
	 */
	async next(key: string, helper?: string): Promise<Batch | null> {
		if (helper) this.helpers.set(helper, Date.now());
		const turn = this.planning.then(() => this.plan(key));
		this.planning = turn.catch(() => {});
		const batch = await turn;
		if (helper && !batch) this.helpers.delete(helper);
		return batch;
	}

	/** The day's quota of an account is spent: it's left alone for a while. */
	async close(key: string): Promise<void> {
		this.closed.set(key, Date.now() + QUOTA_MS);
		this.found = null;
	}

	/** Claims an account's next emails and leaves out those that don't go, or not now. */
	private async plan(key: string): Promise<Batch | null> {
		const now = Date.now();
		const accounts = await this.accounts();
		const account = accounts.find((a) => a.key === key);
		if (!account) return null;
		const size = batchSize(account.perSecond);
		const claimed = await claimDue(now, size, {
			brands: this.several ? account.brands : undefined,
			ranOutBefore: this.recovered,
		});
		if (!claimed.length) return null;
		const claimUntil = iso(now + CLAIM_MS);
		try {
			// More is waiting than one batch: one more pair of hands, if the rate has use for them.
			if (claimed.length === size) await this.recruit(account);
			const [stopped, left] = await Promise.all([
				stoppedBroadcasts(claimed),
				leftSince(claimed),
			]);
			const canceled: string[] = [];
			const paused: string[] = [];
			const warming: string[] = [];
			const rows: EmailRow[] = [];
			const notGoing = new Set(claimed.map((r) => r.id));
			const counted = new Set<string>();
			for (const email of claimed) {
				let row = email;
				// A broadcast canceled (or deleted) after this email was queued: it doesn't go.
				if (row.broadcast_id && stopped.has(row.broadcast_id)) {
					canceled.push(row.id);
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
				const domain = domainFor(ctx, bareAddress(row.from));
				if (ctx.paused || domain?.paused) paused.push(row.id);
				else if (
					domain?.warmup?.enabled &&
					!(await this.warmupTakes(row.organization_id, domain, now, notGoing, counted))
				)
					warming.push(row.id);
				else {
					rows.push(row);
					notGoing.delete(row.id);
				}
			}
			await cancelClaimed(canceled, now, claimUntil);
			// A paused brand or domain: its queue waits, looked at again every 15 minutes.
			await hold(paused, now + HOLD_MS, claimUntil);
			// Over the day's warm-up cap, or its bounce ceiling.
			await hold(warming, now + WARMUP_HOLD_MS, claimUntil);
			return { rows, until: now + CLAIM_MS };
		} catch (error) {
			// A D1 blip: back in the queue now, not once the claim runs out. Any other error would
			// happen again, and this same batch would come first for ever, ahead of everyone else's.
			if (isTransient(error))
				await releaseMany(
					claimed.map((r) => r.id),
					claimUntil,
				).catch((e) =>
					console.warn("dispatcher: claimed batch not released after plan error", e),
				);
			throw error;
		}
	}

	/**
	 * Whether a domain's warm-up lets one more go today, and counts it. What's on its way counts as
	 * sent (every claimed email but this batch's `notGoing` ones), so however many objects are
	 * sending, together they stop at the cap. One that then fails leaves its place at the next count.
	 */
	private async warmupTakes(
		organizationId: string,
		domain: { name: string; warmup: Parameters<typeof checkDomainWarmup>[2] },
		now: number,
		notGoing: Set<string>,
		counted: Set<string>,
	) {
		const key = `${organizationId}:${domain.name.toLowerCase()}:${dayOf(now)}`;
		const check = async () => {
			const counts = this.warmups.get(key);
			if (!counts || counts.at < now - WARMUP_MS) return null;
			return (
				await checkDomainWarmup(organizationId, domain.name, domain.warmup, now, counts)
			).allowed;
		};
		let allowed = await check();
		if (!allowed && !counted.has(key)) {
			for (const [k, v] of this.warmups) if (v.at < now - WARMUP_MS) this.warmups.delete(k);
			const counts = await countDomainToday(organizationId, domain.name, now, [...notGoing]);
			this.warmups.set(key, { ...counts, at: now });
			counted.add(key);
			allowed = await check();
		}
		const counts = this.warmups.get(key);
		if (allowed && counts) counts.going++;
		return !!allowed;
	}

	/** The accounts with mail due now, the deployment's own first. */
	private async accounts(): Promise<Account[]> {
		const now = Date.now();
		for (const [key, until] of this.closed) if (until <= now) this.closed.delete(key);
		if (!this.found || this.found.at < now - FOUND_MS) {
			const byKey = new Map<string, Account>();
			for (const { id } of await dueBrands(now)) {
				const pace = (await externalTransport(id))?.pace ?? (await paceFor(id));
				const account = byKey.get(pace.key) ?? { ...pace, brands: [] };
				account.brands.push(id);
				byKey.set(pace.key, account);
			}
			const accounts = [...byKey.values()].sort(
				(a, b) => Number(b.key === "default") - Number(a.key === "default"),
			);
			this.found = { at: now, accounts };
			this.several = accounts.length > 1;
		}
		return this.found.accounts.filter((a) => !this.closed.has(a.key));
	}

	/**
	 * An account with mail due that nobody is on, for the Dispatcher itself, and a helper on each of
	 * the rest. `all`: a helper on every one (it's busy with another).
	 */
	private async vacant(done: Set<string>, all = false): Promise<Account | null> {
		const waiting = (await this.accounts()).filter(
			(a) => !done.has(a.key) && a.key !== this.mine && !this.helpersOn(a.key),
		);
		const [first, ...rest] = waiting;
		await Promise.all((all ? waiting : rest).slice(0, 50).map((a) => this.recruit(a)));
		return all ? null : (first ?? null);
	}

	private helpersOn(key: string) {
		const now = Date.now();
		let n = 0;
		for (const [name, at] of this.helpers)
			if (at < now - HELPER_MS) this.helpers.delete(name);
			else if (name.startsWith(`${key}#`)) n++;
		return n;
	}

	/** One more helper on an account, unless its rate has no use for it. */
	private async recruit({ key, perSecond }: Pace) {
		const most = objectsFor(perSecond) - (this.mine === key ? 1 : 0);
		if (this.helpersOn(key) >= most) return;
		for (let i = 1; i <= MAX_OBJECTS; i++) {
			const name = `${key}#${i}`;
			if (this.helpers.has(name)) continue;
			this.helpers.set(name, Date.now());
			try {
				// First where to look for what it keeps, then the helper.
				await this.ctx.storage.put(HELPER + name, true);
				if (await ask(name, (d) => d.help({ name, key }))) return;
			} catch (error) {
				console.warn("dispatcher: helper not reached, going on without it", name, error);
			}
			this.helpers.delete(name);
			return;
		}
	}

	/**
	 * Before claims that ran out are taken again: what each helper sent and D1 doesn't know yet is
	 * recorded, or those emails would go twice. One that can't (or doesn't answer) puts it off.
	 */
	private async recover() {
		const now = Date.now();
		const names = [...(await this.ctx.storage.list({ prefix: HELPER })).keys()];
		const answers = await Promise.allSettled(
			names.map(async (key) => {
				const idle = await ask(key.slice(HELPER.length), (d) => d.settle());
				if (idle && !this.helpers.has(key.slice(HELPER.length)))
					await this.ctx.storage.delete(key);
			}),
		);
		const failed = answers.find((a) => a.status === "rejected");
		if (failed)
			console.warn("dispatcher: claims that ran out wait for a helper", failed.reason);
		else this.recovered = now;
	}

	// ── A helper ──────────────────────────────────────────────────────────────

	/** Wakes this object as a helper: it asks the Dispatcher for that account's emails. */
	async help(me: Helper): Promise<boolean> {
		await this.ctx.storage.put(ME, me);
		await this.ctx.storage.setAlarm(Date.now());
		return true;
	}

	/** Records what this helper kept; whether it's doing nothing else. */
	async settle(): Promise<boolean> {
		await this.settleUnrecorded();
		return !this.running && (await this.ctx.storage.getAlarm()) === null;
	}

	private async assist(me: Helper) {
		const run = newRun();
		this.running++;
		try {
			await this.settleUnrecorded();
			await this.work(me.key, () => ask(MAIN, (d) => d.next(me.key, me.name)), run);
			if (run.more) await this.ctx.storage.setAlarm(Date.now());
		} catch (error) {
			// D1 or the Dispatcher: soon again (an alarm that throws is only retried six times).
			console.error("dispatcher: helper stopped", me.name, error);
			await this.ctx.storage.setAlarm(Date.now() + 15_000);
		} finally {
			this.running--;
		}
	}

	// ── Sending: both ─────────────────────────────────────────────────────────

	private outOfQuota = (key: string) => (this.spentQuota.get(key) ?? 0) > Date.now();

	private spent(run: Run) {
		if (run.taken < PER_RUN && Date.now() < run.until && !this.stuck) return false;
		run.more = true;
		return true;
	}

	/** Sends batch after batch, SLOTS emails at once, until there's none or the run is spent. */
	private async work(key: string, next: () => Promise<Batch | null>, run: Run) {
		const queue: Job[] = [];
		let dry = false;
		let failure: unknown;
		let pulling: Promise<void> | null = null;
		const pull = async () => {
			let batch: Batch | null = null;
			try {
				batch = this.outOfQuota(key) || this.spent(run) ? null : await next();
				if (!batch) dry = true;
				else {
					const jobs = await load(batch);
					run.taken += batch.rows.length;
					queue.push(...jobs);
				}
			} catch (error) {
				if (batch?.rows.length && isTransient(error)) {
					const claim = batch.rows[0]?.locked_until ?? iso(batch.until);
					await releaseMany(
						batch.rows.map((r) => r.id),
						claim,
					).catch((e) =>
						console.warn("dispatcher: claimed batch not released after load error", e),
					);
				}
				failure = error;
				dry = true;
			}
			pulling = null;
		};
		const hand = async () => {
			for (;;) {
				while (!queue.length) {
					if (dry) return;
					pulling ??= pull();
					await pulling;
				}
				const job = queue.shift() as Job;
				// The next batch is on its way before this one runs out.
				if (queue.length <= SLOTS && !dry) pulling ??= pull();
				await this.send(job);
			}
		};
		await Promise.all(Array.from({ length: SLOTS }, hand));
		await this.record();
		if (failure) throw failure;
	}

	private async send({ row, until, stored, reader, transport }: Job) {
		let messageId: string;
		let content: StoredContent | null = null;
		try {
			const ctx = await orgContext(row.organization_id);
			// Paused since it was claimed.
			if (ctx.paused || domainFor(ctx, bareAddress(row.from))?.paused) {
				await hold([row.id], Date.now() + HOLD_MS, row.locked_until);
				return;
			}
			// A broadcast's emails have no body of their own: it's the broadcast's, filled per contact.
			content = stored ?? (await broadcastContent(row, reader));
			if (!content) throw new Error("The email's content is gone (past its retention)");
			const gate: Gate = async (brandId, other, throttled) => {
				const pace = other ?? (await paceFor(brandId));
				await this.turn(pace, throttled);
				if (Date.now() > until - CLAIM_MARGIN_MS)
					throw new NotNow("Its claim is about to run out");
				if (this.outOfQuota(pace.key))
					throw new NotNow("The account's quota for the day is spent");
			};
			messageId = await deliver(ctx, row, content, { gate, transport });
		} catch (error) {
			await this.refused(row, transport, error);
			return;
		}
		await this.went(row.id, messageId, content);
	}

	/** Waits for this object's turn at the account's rate. */
	private async turn({ key, perSecond }: Pace, throttled = false) {
		const slot = async () => {
			const wait = this.me
				? await ask(MAIN, (d) => d.reserve(key, perSecond, throttled)).catch((error) => {
						throw new NotNow(`The Dispatcher didn't answer: ${error}`);
					})
				: await this.reserve(key, perSecond, throttled);
			if (wait > 0) await sleep(wait);
		};
		// SES said it's too fast: the others should hear at once.
		if (throttled) return slot();
		const mine = (this.turns.get(key) ?? Promise.resolve()).then(slot);
		this.turns.set(
			key,
			mine.catch(() => {}),
		);
		await mine;
	}

	private async refused(row: EmailRow, transport: ActiveTransport | null, error: unknown) {
		if (error instanceof NotNow) {
			console.warn("dispatcher: back in the queue", row.id, error.message);
			await release(row).catch((e) =>
				console.error("dispatcher: not released, its claim runs out", row.id, e),
			);
			return;
		}
		if (error instanceof SesError && error.quota && !transport) {
			try {
				const { key } = await paceFor(row.organization_id);
				this.spentQuota.set(key, Date.now() + QUOTA_MS);
				await (this.me ? ask(MAIN, (d) => d.close(key)) : this.close(key)).catch((e) =>
					console.warn("dispatcher: spent quota not passed on", key, e),
				);
			} catch (e) {
				console.warn(
					"dispatcher: spent quota account lookup failed",
					row.organization_id,
					e,
				);
			}
		}
		// Refused, and D1 won't take that either: its claim runs out and it's tried again.
		const outcome = await markRefused(row, error, Date.now()).catch((e) => {
			console.error("dispatcher: refusal not recorded", row.id, e);
			return "retry" as const;
		});
		if (outcome === "retry")
			console.warn("dispatcher: transient send failure, retrying", row.id, error);
		else console.error("dispatcher: send failed", row.id, error);
	}

	/** SES took it: kept here first, then to D1 with others. Never back to the queue. */
	private async went(id: string, messageId: string, content: StoredContent) {
		const at = Date.now();
		try {
			await this.ctx.storage.put(UNRECORDED + id, messageId);
		} catch (error) {
			// Not even here: straight to D1.
			console.error("dispatcher: sent, but not kept", id, error);
			await markSent(id, messageId, at).catch((e) =>
				console.error("dispatcher: sent, but recorded nowhere", id, messageId, e),
			);
			return;
		}
		this.sent.push({ id, messageId, at, content });
		if (this.sent.length >= RECORD_AT || (this.sent[0]?.at ?? at) <= at - RECORD_MS)
			void this.record();
	}

	/** Records in D1 the emails that went, all in one statement. */
	private record(): Promise<void> {
		this.recording = this.recording.then(async () => {
			const batch = this.sent.splice(0);
			if (!batch.length) return;
			try {
				await markSentMany(batch);
				await this.forget(batch.map((s) => UNRECORDED + s.id));
			} catch (error) {
				// They stay kept: the next run records them before it asks for more.
				this.stuck = true;
				console.error(
					"dispatcher: sent but not recorded yet",
					batch.map((s) => s.id),
					error,
				);
				return;
			}
			// Attachments were only kept to send: the dashboard needs the rest.
			for (const { id, content } of batch)
				if (content.attachments?.length)
					await dropAttachments(id, content).catch((error) =>
						console.error("dispatcher: attachments not dropped", id, error),
					);
		});
		return this.recording;
	}

	/** Storage deletes up to 128 keys at a time. */
	private async forget(keys: string[]) {
		for (let i = 0; i < keys.length; i += 128)
			await this.ctx.storage.delete(keys.slice(i, i + 128));
	}

	/**
	 * Records the emails that went while D1 was failing (or as this object died), before anything
	 * is asked for: their claims run out, and a run that took them again would send them twice.
	 * Still failing: it throws, and the alarm tries again later without claiming.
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
		this.stuck = false;
	}
}

/** What sending a batch takes, read together: bodies, contacts, transports and brands. */
async function load({ rows, until }: Batch): Promise<Job[]> {
	if (!rows.length) return [];
	const bodies = await storedContents(rows.map((r) => r.id));
	const readers = await broadcastReaders(rows.filter((r) => r.broadcast_id && !bodies.has(r.id)));
	const transports = new Map<string, ActiveTransport | null>();
	for (const brand of new Set(rows.map((r) => r.organization_id))) {
		transports.set(brand, await externalTransport(brand));
		await orgContext(brand);
	}
	return rows.map((row) => ({
		row,
		until,
		stored: bodies.get(row.id)?.content ?? null,
		reader: readers.get(row.id),
		transport: transports.get(row.organization_id) ?? null,
	}));
}

const HOLD_MS = 15 * 60_000;
const WARMUP_HOLD_MS = 60 * 60_000;

/**
 * Of those claimed emails, the ones still claimed (one JSON parameter, however many). `claim`: only
 * by this very claim (its locked_until). An email that waited longer for its turn than its claim
 * lasted may be another object's by now, and back in the queue a third would send it too.
 */
const stillClaimed = (ids: string[], claim?: string | null) =>
	and(
		sql`${schema.emails.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
		eq(schema.emails.status, "sending"),
		claim ? eq(schema.emails.locked_until, claim) : undefined,
	);

/**
 * Puts claimed emails back in the queue for later, unchanged (cancel and unsend take queued
 * emails too, so one scheduled for later can still be called back while it waits here).
 */
async function hold(ids: string[], until: number, claim?: string | null) {
	if (!ids.length) return;
	await retrying(() =>
		db
			.update(schema.emails)
			.set({ status: "queued", send_at: iso(until), locked_until: null })
			.where(stillClaimed(ids, claim)),
	);
}

/** Claimed emails that didn't start: queued again where they were, only if still holding `claim`. */
async function releaseMany(ids: string[], claim?: string | null) {
	if (!ids.length) return;
	await retrying(() =>
		db
			.update(schema.emails)
			.set({ status: "queued", locked_until: null })
			.where(stillClaimed(ids, claim)),
	);
}

/** A claimed email that didn't start: queued again where it was. */
export async function release(row: { id: string; locked_until: string | null }) {
	await releaseMany([row.id], row.locked_until);
}

/** Claimed emails of a stopped broadcast: canceled instead of sent. */
async function cancelClaimed(ids: string[], now: number, claim?: string | null) {
	if (!ids.length) return;
	await retrying(() =>
		db
			.update(schema.emails)
			.set({
				status: "canceled",
				send_at: null,
				locked_until: null,
				last_event: "canceled",
				last_event_at: iso(now),
			})
			.where(stillClaimed(ids, claim)),
	);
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
 *
 * `brands`: only theirs (one sending account's), each brand's lanes read from its own index.
 * `ranOutBefore`: only claims that ran out before then (null: none).
 */
export function claimQuery(
	now: number,
	limit: number,
	o: { brands?: string[]; ranOutBefore?: number | null } = {},
) {
	const e = schema.emails;
	const at = iso(now);
	const kept = Math.floor(limit * BROADCAST_SHARE);
	const brands = o.brands && JSON.stringify(o.brands);
	const waiting = (broadcasts: 0 | 1) =>
		sql`status IN ('queued', 'scheduled') AND (broadcast_id IS NOT NULL) = ${sql.raw(String(broadcasts))} AND send_at <= ${at}`;
	const lane = (tier: 0 | 1 | 2, broadcasts: 0 | 1, count: number, skip = 0) =>
		brands
			? sql`SELECT * FROM (SELECT x.id, ${sql.raw(String(tier))} AS tier, x.send_at FROM json_each(${brands}) AS k CROSS JOIN emails AS x WHERE x.rowid IN (SELECT rowid FROM emails WHERE organization_id = k.value AND ${waiting(broadcasts)} ORDER BY send_at LIMIT ${count + skip}) ORDER BY x.send_at LIMIT ${count} OFFSET ${skip})`
			: sql`SELECT * FROM (SELECT id, ${sql.raw(String(tier))} AS tier, send_at FROM emails WHERE ${waiting(broadcasts)} ORDER BY send_at LIMIT ${count} OFFSET ${skip})`;
	const ranOut = o.ranOutBefore === undefined ? at : iso(o.ranOutBefore ?? 0);
	const theirs = brands
		? sql` AND organization_id IN (SELECT value FROM json_each(${brands}))`
		: sql``;
	const left = sql`SELECT * FROM (SELECT id, 1 AS tier, send_at FROM emails WHERE status = 'sending' AND locked_until < ${ranOut} AND send_at <= ${at}${theirs} ORDER BY locked_until LIMIT ${limit})`;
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
export async function claimDue(now: number, limit: number, o?: Parameters<typeof claimQuery>[2]) {
	const rows = await claimQuery(now, limit, o);
	const rank = (r: (typeof rows)[number]) => `${r.broadcast_id ? 1 : 0}${r.send_at}`;
	return rows.sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
}

/**
 * The brands with an email due, or a claim that ran out. It steps from brand to brand through their
 * index (emails_brand_lane_idx), a few rows each, however long their queues are.
 */
export const dueBrandsQuery = (now: number) => {
	const at = iso(now);
	const first = (after: ReturnType<typeof sql>) =>
		sql`SELECT MIN(organization_id) FROM emails WHERE status IN ('queued', 'scheduled')${after}`;
	const due = (broadcasts: 0 | 1) =>
		sql`EXISTS (SELECT 1 FROM emails WHERE organization_id = b.id AND status IN ('queued', 'scheduled') AND (broadcast_id IS NOT NULL) = ${sql.raw(String(broadcasts))} AND send_at <= ${at})`;
	return sql`WITH RECURSIVE b(id) AS (${first(sql``)} UNION ALL SELECT (${first(sql` AND organization_id > b.id`)}) FROM b WHERE b.id IS NOT NULL) SELECT id FROM b WHERE id IS NOT NULL AND (${due(0)} OR ${due(1)}) UNION SELECT organization_id FROM emails WHERE status = 'sending' AND locked_until < ${at} AND send_at <= ${at}`;
};
const dueBrands = (now: number) => db.all<{ id: string }>(dueBrandsQuery(now));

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
	const { attachments: _sent, ...rest } = content;
	const compressed = Buffer.from(await gzipJson(rest));
	await retrying(() =>
		db
			.update(schema.emailBodies)
			.set({ content: compressed })
			.where(eq(schema.emailBodies.email_id, emailId)),
	);
}

const objectNamed = (name: string) => {
	const ns = (env as unknown as { DISPATCHER: DurableObjectNamespace<Dispatcher> }).DISPATCHER;
	return ns.get(ns.idFromName(name));
};

/** Calls one of the objects; a refused call (overloaded, restarting) once more, on a new stub. */
async function ask<T>(
	name: string,
	run: (object: DurableObjectStub<Dispatcher>) => Promise<T>,
): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await run(objectNamed(name));
		} catch (error) {
			if (attempt >= 1) throw error;
			await sleep(250);
		}
	}
}

/**
 * Wakes the Dispatcher (after queueing emails, and from the cron). Never throws: the emails are
 * already in the queue (D1) and the cron kicks every minute, so a refused call must not fail the
 * request that queued them, which its caller might then send again. One retry, then a warning.
 */
export async function kickDispatcher(): Promise<void> {
	await ask(MAIN, (d) => d.kick()).catch((error) =>
		console.warn("dispatcher: kick failed, the cron will pick the queue up", error),
	);
}

/** Waits for one send's turn at the rate of the account the brand sends through (or `other`'s). */
export async function rateGate(brandId?: string, other?: Pace, throttled = false) {
	const pace =
		other ?? (brandId ? await paceFor(brandId) : { key: "default", perSecond: maxSendRate() });
	const wait = await ask(MAIN, (d) => d.reserve(pace.key, pace.perSecond, throttled)).catch(
		(error) => {
			console.warn("dispatcher: rateGate failed, continuing without pacer wait", error);
			return 0;
		},
	);
	if (wait > 0) await sleep(wait);
}
