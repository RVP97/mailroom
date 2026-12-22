import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createBroadcast } from "@/server/broadcasts";
import { kickDispatcherIfDue } from "@/server/cron";
import { Dispatcher } from "@/server/dispatcher";
import { applySesEvent } from "@/server/events";
import { iso } from "@/server/time";
import { seedOrg } from "./helpers";
// What sending an email imports as it goes: loading a module is real work this clock can't see.
import "@/server/campaigns";
import "@/server/conversations";
import "@/server/gzip";
import "@/server/inbound";
import "@/server/newsletters";
import "@/server/referrals";
import "@/server/surveys";
import "@/server/system-email";
import "@/server/warmup";

/**
 * A world for the Dispatcher to send in, on a clock of its own: the real Dispatcher and the real D1
 * rows, with every wait (SES, D1's round trip, calls between objects, storage, alarms) played by
 * fake timers that only move once everything real has answered. So what it measures (emails a
 * second) comes out the same on an idle machine and on a busy one.
 *
 * It keeps Cloudflare's limits (six connections waiting per invocation; the seventh queues) and can
 * break things: SES's answers, D1's queries, and whole objects, which die as they do for real: what
 * they had asked for may have happened, but no answer ever comes and their memory is gone.
 */

const vars = env as unknown as Record<string, unknown>;
const real = {
	DB: vars.DB as D1Database,
	DISPATCHER: vars.DISPATCHER,
	RATE: vars.MAX_SEND_RATE,
	setTimeout: globalThis.setTimeout,
};

/** Workers: simultaneous connections waiting for an answer, per invocation. */
const CONNECTIONS = 6;

/** One invocation of an object: an alarm or a call to it. */
interface Invocation {
	object: SimObject;
	life: number;
	open: number;
	queue: (() => void)[];
	d1: number;
	fetches: number;
}
const invocation = new AsyncLocalStorage<Invocation>();

interface SimObject {
	name: string;
	/** Goes up when it dies: what an earlier life waits for never comes. */
	life: number;
	instance: Dispatcher | null;
	storage: Map<string, unknown>;
	alarmAt: number | null;
	alarmTimer: ReturnType<typeof setTimeout> | null;
	alarmRunning: boolean;
	died: Set<(e: Error) => void>;
}

export interface Take {
	/** The email's id in Mailroom, and who it went to. */
	id: string;
	to: string;
	at: number;
	account: string;
	object: string;
}

export type SesAnswer = "ok" | "throttled" | "quota" | "error" | "timeout" | "timeout-taken";

export interface WorldOptions {
	rate: number;
	/** SES's round trip. */
	sesMs?: number;
	d1Ms?: number;
	now?: number;
	/** What SES does with each call (default: takes it). */
	ses?: (call: { id: string; to: string; account: string; at: number; n: number }) => SesAnswer;
	/** Whether a D1 query fails: before it runs, or after (its answer lost). */
	d1?: (query: string, at: number, object: string) => "before" | "after" | undefined;
	/** What waits are rounded up to: 1 to measure, more where only the outcome matters. */
	gridMs?: number;
	/** SES's Send event for each email it took, this long after (undefined: none come). */
	eventMs?: number;
}

const never = new Promise<never>(() => {});

/** The runtime's own base class only takes the runtime's own state: these objects have this one's. */
const RuntimeBase = Object.getPrototypeOf(Dispatcher);
class SimBase {
	constructor(
		readonly ctx: unknown,
		readonly env: unknown,
	) {}
}

export class World {
	readonly takes: Take[] = [];
	readonly refusals: { at: number; answer: SesAnswer }[] = [];
	readonly alarms: { object: string; d1: number; fetches: number }[] = [];
	/** When each call to SES left. */
	readonly left: { at: number }[] = [];
	calls = 0;
	d1Calls = 0;
	mostOpen = 0;
	private objects = new Map<string, SimObject>();
	/** Real answers being waited for: the clock stands still. */
	private pending = 0;
	private failures: unknown[] = [];
	readonly start: number;

	constructor(readonly o: WorldOptions) {
		this.start = o.now ?? NOW;
		vi.useFakeTimers({
			now: this.start,
			toFake: ["setTimeout", "clearTimeout", "Date"],
		});
		Object.setPrototypeOf(Dispatcher, SimBase);
		vars.DB = this.database();
		vars.DISPATCHER = {
			idFromName: (name: string) => name,
			get: (name: string) => this.stub(name),
		};
		vars.MAX_SEND_RATE = String(o.rate);
		vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
			this.ses(input instanceof Request ? input : new Request(String(input), init)),
		);
	}

	close() {
		for (const o of this.objects.values()) this.kill(o.name, false);
		Object.setPrototypeOf(Dispatcher, RuntimeBase);
		vars.DB = real.DB;
		vars.DISPATCHER = real.DISPATCHER;
		vars.MAX_SEND_RATE = real.RATE;
		vi.useRealTimers();
		vi.restoreAllMocks();
	}

	get now() {
		return Date.now() - this.start;
	}
	names = () => [...this.objects.keys()];

	/**
	 * Moves the clock until `done` (asked every 50 ms of it), or for `ms`: whether it got there.
	 * Throws when nothing happens any more.
	 */
	async run(done: () => boolean | Promise<boolean>, ms = 3_600_000) {
		const until = Date.now() + ms;
		for (let asked = -1; ; ) {
			await this.settled();
			if (this.failures.length) throw this.failures[0];
			if (Math.floor(this.now / 50) !== asked) {
				asked = Math.floor(this.now / 50);
				if (await done()) return true;
			}
			if (Date.now() >= until) return false;
			if (!vi.getTimerCount())
				throw new Error(`Nothing left to happen after ${this.now} ms, and it isn't done`);
			vi.advanceTimersToNextTimer();
			// And everything else due at that moment.
			vi.advanceTimersByTime(0);
		}
	}

	/** Waits (for real) until every real answer has come and what follows from it has run. */
	private async settled() {
		do await new Promise<void>((r) => real.setTimeout(r, 0));
		while (this.pending);
	}

	private async reality<T>(run: () => Promise<T>): Promise<T> {
		this.pending++;
		try {
			return await run();
		} finally {
			this.pending--;
		}
	}

	/** A wait, ending on the grid: what ends together costs this machine one step. */
	private wait(ms: number) {
		const grid = this.o.gridMs ?? 1;
		const end = Math.ceil((this.now + ms) / grid) * grid;
		return new Promise<void>((r) => setTimeout(r, end - this.now));
	}

	/** An answer for the life that asked: a dead one never hears it. */
	private async heard<T>(me: Invocation | undefined, answer: Promise<T>): Promise<T> {
		try {
			const value = await answer;
			return me && me.life !== me.object.life ? await never : value;
		} catch (error) {
			if (me && me.life !== me.object.life) return never;
			throw error;
		}
	}

	/** One of the invocation's six connections, held while `run` waits for its answer. */
	private async connected<T>(run: () => Promise<T>): Promise<T> {
		const me = invocation.getStore();
		if (!me) return run();
		if (me.life !== me.object.life) return never;
		if (me.open >= CONNECTIONS) await new Promise<void>((r) => me.queue.push(r));
		else me.open++;
		this.mostOpen = Math.max(this.mostOpen, me.open);
		try {
			return await this.heard(me, run());
		} finally {
			const next = me.queue.shift();
			if (next) next();
			else me.open--;
		}
	}

	// ── D1 ──

	private query<T>(query: string, run: () => Promise<T>): Promise<T> {
		const me = invocation.getStore();
		// The test's own reads and writes: at once, and they never fail.
		if (!me) return this.reality(run);
		me.d1++;
		this.d1Calls++;
		return this.connected(async () => {
			await this.wait((this.o.d1Ms ?? 10) / 2);
			const fails = this.o.d1?.(query, this.now, me.object.name);
			const lost = new Error("D1_ERROR: Network connection lost.");
			if (fails === "before") throw lost;
			const value = await this.reality(run);
			await this.wait((this.o.d1Ms ?? 10) / 2);
			if (fails === "after") throw lost;
			return value;
		});
	}

	private database(): D1Database {
		const inner = new WeakMap<object, { query: string; stmt: D1PreparedStatement }>();
		const wrap = (query: string, stmt: D1PreparedStatement): D1PreparedStatement => {
			const run = (op: "all" | "raw" | "first" | "run") =>
				((...args: unknown[]) =>
					this.query(query, () =>
						(stmt[op] as (...a: unknown[]) => Promise<unknown>)(...args),
					)) as never;
			const out = {
				bind: (...values: unknown[]) => wrap(query, stmt.bind(...values)),
				all: run("all"),
				raw: run("raw"),
				first: run("first"),
				run: run("run"),
			} as unknown as D1PreparedStatement;
			inner.set(out, { query, stmt });
			return out;
		};
		return {
			prepare: (query: string) => wrap(query, real.DB.prepare(query)),
			batch: (list: D1PreparedStatement[]) => {
				const all = list.map(
					(s) => inner.get(s) as { query: string; stmt: D1PreparedStatement },
				);
				return this.query(all.map((s) => s.query).join(";\n"), () =>
					real.DB.batch(all.map((s) => s.stmt)),
				);
			},
		} as unknown as D1Database;
	}

	// ── SES ──

	private async ses(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/v2/email/outbound-emails")
			throw new Error(`Not in this world: ${url}`);
		const body = await this.reality(() => request.json<Record<string, never>>());
		const tags = body.EmailTags as unknown as { Name: string; Value: string }[];
		const id = tags.find((t) => t.Name === "mailroom_id")?.Value as string;
		const to = (body.Destination as unknown as { ToAddresses: string[] }).ToAddresses[0] ?? "";
		const account = url.host.split(".")[1] ?? "";
		const me = invocation.getStore();
		if (me) me.fetches++;
		return this.connected(async () => {
			const n = this.calls++;
			this.left.push({ at: this.now });
			// Not every call takes the same: from 70% to 130% of the round trip, always in one order.
			const ms = (this.o.sesMs ?? 100) * (0.7 + ((n * 7) % 13) / 20);
			await this.wait(ms / 2);
			const at = this.now;
			const answer = this.o.ses?.({ id, to, account, at, n }) ?? "ok";
			if (answer === "ok" || answer === "timeout-taken") {
				const messageId = `0100-${n}-${id}`;
				this.takes.push({ id, to, at, account, object: me?.object.name ?? "" });
				if (this.o.eventMs !== undefined) this.event(id, messageId, this.o.eventMs);
				if (answer === "ok") {
					await this.wait(ms / 2);
					return Response.json({ MessageId: messageId });
				}
			} else this.refusals.push({ at, answer });
			if (answer === "timeout" || answer === "timeout-taken") {
				await this.wait(20_000);
				throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
			}
			await this.wait(ms / 2);
			const [status, type, message] = {
				throttled: [429, "TooManyRequestsException", "Maximum sending rate exceeded."],
				quota: [429, "TooManyRequestsException", "Daily message quota exceeded."],
				error: [500, "InternalFailure", "Internal failure"],
			}[answer as "throttled" | "quota" | "error"] as [number, string, string];
			return Response.json({ message }, { status, headers: { "x-amzn-ErrorType": type } });
		});
	}

	/** SES's Send event, through the code the SNS webhook runs. */
	private event(id: string, messageId: string, ms: number) {
		setTimeout(() => {
			void invocation.exit(() =>
				applySesEvent(
					{ eventType: "Send", mail: { messageId, tags: { mailroom_id: [id] } } },
					`event-${messageId}`,
				).catch((error) => this.failures.push(error)),
			);
		}, ms);
	}

	// ── The objects ──

	private object(name: string): SimObject {
		let o = this.objects.get(name);
		if (!o) {
			o = {
				name,
				life: 0,
				instance: null,
				storage: new Map(),
				alarmAt: null,
				alarmTimer: null,
				alarmRunning: false,
				died: new Set(),
			};
			this.objects.set(name, o);
		}
		return o;
	}

	private instance(o: SimObject): Dispatcher {
		o.instance ??= new Dispatcher(
			{ storage: this.storage(o) } as unknown as DurableObjectState,
			env as never,
		);
		return o.instance;
	}

	/** The object's storage: a write is safe a moment after it's made, and lost if it dies before. */
	private storage(o: SimObject) {
		const life = o.life;
		const local = async <T>(run: () => T): Promise<T> => {
			await this.wait(1);
			return o.life === life ? run() : never;
		};
		return {
			get: (key: string) => local(() => structuredClone(o.storage.get(key))),
			list: (x?: { prefix?: string }) =>
				local(
					() =>
						new Map(
							[...o.storage].filter(([k]) => k.startsWith(x?.prefix ?? "")).sort(),
						),
				),
			put: (key: string, value: unknown) =>
				local(() => void o.storage.set(key, structuredClone(value))),
			delete: (keys: string | string[]) =>
				local(() => {
					if ([keys].flat().length > 128) throw new Error("128 keys at most");
					for (const k of [keys].flat()) o.storage.delete(k);
				}),
			getAlarm: () => local(() => o.alarmAt),
			setAlarm: (at: number) => local(() => this.setAlarm(o, Number(at))),
			deleteAlarm: () => local(() => this.setAlarm(o, null)),
		};
	}

	private setAlarm(o: SimObject, at: number | null) {
		o.alarmAt = at;
		if (o.alarmTimer) clearTimeout(o.alarmTimer);
		o.alarmTimer = null;
		// One alarm runs at a time: the next waits for it.
		if (at === null || o.alarmRunning) return;
		o.alarmTimer = setTimeout(() => void this.fire(o, 0), Math.max(0, at - Date.now()));
	}

	private async fire(o: SimObject, retry: number) {
		const life = o.life;
		o.alarmAt = null;
		o.alarmTimer = null;
		o.alarmRunning = true;
		const me: Invocation = { object: o, life, open: 0, queue: [], d1: 0, fetches: 0 };
		let failed = false;
		try {
			await invocation.run(me, () => this.instance(o).alarm());
		} catch {
			failed = true;
		}
		if (o.life !== life) return;
		this.alarms.push({ object: o.name, d1: me.d1, fetches: me.fetches });
		o.alarmRunning = false;
		if (o.alarmAt !== null) this.setAlarm(o, o.alarmAt);
		else if (failed && retry < 6) this.retry(o, retry + 1);
	}

	/** An alarm that failed (or died) runs again on its own: after 2 s, then twice as long each time. */
	private retry(o: SimObject, n: number) {
		o.alarmAt = Date.now() + 1000 * 2 ** n;
		o.alarmTimer = setTimeout(() => void this.fire(o, n), 1000 * 2 ** n);
	}

	/** The object dies now: its memory and everything it waits for are gone; its storage stays. */
	kill(name: string, comesBack = true) {
		const o = this.object(name);
		o.life++;
		o.instance = null;
		const wasRunning = o.alarmRunning;
		o.alarmRunning = false;
		for (const reject of o.died) reject(new Error("Network connection lost."));
		o.died.clear();
		if (!comesBack) this.setAlarm(o, null);
		else if (wasRunning) this.retry(o, 1);
	}

	private stub(name: string) {
		return new Proxy(
			{},
			{
				get: (_, method: string) => {
					if (method === "then") return undefined;
					return (...args: unknown[]) => this.call(name, method, args);
				},
			},
		);
	}

	private async call(name: string, method: string, args: unknown[]) {
		const caller = invocation.getStore();
		if (caller && caller.life !== caller.object.life) return never;
		// What crosses between objects has to survive the copy.
		const given = structuredClone(args);
		await this.wait(2);
		const o = this.object(name);
		const me: Invocation = { object: o, life: o.life, open: 0, queue: [], d1: 0, fetches: 0 };
		let reject = (_: Error) => {};
		const died = new Promise<never>((_, no) => {
			reject = no;
		});
		died.catch(() => {});
		o.died.add(reject);
		const instance = this.instance(o) as unknown as Record<
			string,
			(...a: unknown[]) => Promise<unknown>
		>;
		const work = invocation.run(me, async () => instance[method]?.(...given));
		return this.heard(
			caller,
			Promise.race([work, died])
				.finally(() => o.died.delete(reject))
				.then(async (value) => {
					await this.wait(2);
					return structuredClone(value);
				}),
		);
	}

	/** The cron's kick: sent, not waited for (the clock only moves in `run`). */
	kick() {
		this.call("dispatcher", "kick", []).catch(() => {});
	}

	/** The cron: a kick every minute that something is due. */
	cron() {
		setTimeout(() => {
			this.cron();
			void invocation.exit(async () => {
				if (await this.reality(() => kickDispatcherIfDue(Date.now(), async () => {})))
					this.kick();
			});
		}, 60_000);
	}

	/** Something at a moment. */
	at(ms: number, run: () => unknown) {
		setTimeout(() => void invocation.exit(run), ms);
	}
}

/** When the worlds start, unless told otherwise. */
export const NOW = Date.parse("2026-12-10T12:00:00.000Z");

/** A broadcast to `n` contacts, all of its emails queued. */
export async function queued(n: number) {
	const { DB } = real;
	const org = await seedOrg();
	const b = await createBroadcast(org.id, org.id, {
		name: "News",
		from: `Hotel <news@${org.domain}>`,
		subject: "News",
		html: "<p>Hi {{{FIRST_NAME}}}</p>",
	});
	await DB.batch([
		DB.prepare(
			`WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i + 1 < ?2)
			INSERT INTO contacts (id, organization_id, email, first_name, created_at, updated_at)
			SELECT lower(hex(randomblob(16))), ?1, 'p' || i || '@cliente.test', 'P' || i, ?3, ?3 FROM s`,
		).bind(org.id, n, iso(NOW)),
		DB.prepare(
			`WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i + 1 < ?2)
			INSERT INTO emails (id, organization_id, "from", "to", recipient, subject, status, source, send_at, created_at, broadcast_id, unsubscribe_group)
			SELECT ?1 || '-' || i, ?1, ?4, json_array('p' || i || '@cliente.test'), 'p' || i || '@cliente.test', 'News', 'queued', 'broadcast', ?3, ?3, ?5, 'broadcasts' FROM s`,
		).bind(org.id, n, iso(NOW), `Hotel <news@${org.domain}>`, b.id),
		DB.prepare("UPDATE broadcasts SET status = 'sent' WHERE id = ?").bind(b.id),
	]);
	return { org, b };
}

export const statuses = async (): Promise<Record<string, number>> =>
	Object.fromEntries(
		(
			await real.DB.prepare("SELECT status, COUNT(*) AS n FROM emails GROUP BY status").all<{
				status: string;
				n: number;
			}>()
		).results.map((r) => [r.status, r.n]),
	);

/** A new world for each test of a file, closed after it: `open` starts one, its cron running. */
export function worldPerTest() {
	let world: World | undefined;
	beforeEach(async () => {
		await real.DB.batch([
			real.DB.prepare("DELETE FROM email_events"),
			real.DB.prepare("DELETE FROM emails"),
		]);
		for (const how of ["warn", "error"] as const)
			vi.spyOn(console, how).mockImplementation(() => {});
	});
	afterEach(() => {
		world?.close();
		world = undefined;
	});
	return (o: WorldOptions) => {
		world = new World(o);
		world.cron();
		world.kick();
		return world;
	};
}

export const allSent = (n: number) => async () => (await statuses()).sent === n;

/** Everybody got it, once. */
export async function once(w: World, n: number) {
	const times = new Map<string, number>();
	for (const t of w.takes) times.set(t.id, (times.get(t.id) ?? 0) + 1);
	expect([...times].filter(([, k]) => k > 1)).toEqual([]);
	expect(times.size).toBe(n);
	expect(await statuses()).toEqual({ sent: n });
}

/** The most calls to SES in any one second. */
export function busiestSecond(takes: { at: number }[]) {
	const at = takes.map((t) => t.at).sort((a, b) => a - b);
	let most = 0;
	for (let i = 0, j = 0; i < at.length; i++) {
		while ((at[i] as number) - (at[j] as number) >= 1000) j++;
		most = Math.max(most, i - j + 1);
	}
	return most;
}
