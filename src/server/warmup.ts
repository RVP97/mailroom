import { and, eq, gte, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { brandIds } from "./brands";
import { db, schema } from "./db";
import { retrying } from "./db/retry";
import type { DomainWarmupConfig } from "./db/schema";
import { notFound } from "./errors";
import { forgetOrg } from "./org";
import { dayOf, dayRange } from "./time";

/**
 * Automated Domain Warm-Up Ramp:
 * Gradually scales daily sending volume for newly-onboarded SES domains (e.g. 100 -> 25,000/day
 * over 14 days) and auto-holds excess queued emails until the next day (or if bounce rate exceeds
 * the safety ceiling) so fresh domains build sender reputation cleanly.
 */

const warmupInput = z.object({
	enabled: z.boolean(),
	start_date: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "start_date: YYYY-MM-DD")
		.optional(),
	daily_start: z.number().int().min(10).max(50_000).default(100),
	daily_max: z.number().int().min(50).max(5_000_000).default(25_000),
	ramp_days: z.number().int().min(3).max(90).default(14),
	pause_bounce_rate: z.number().min(0.005).max(0.2).default(0.03),
});

function parseYmdUtc(ymd: string): number {
	const [y, m, d] = ymd.split("-").map(Number);
	if (!y || !m || !d) return Number.NaN;
	return Date.UTC(y, m - 1, d);
}

/** Exponential warm-up limit for a given day number (1-indexed, using deployment TIMEZONE). */
export function warmupDayLimit(
	cfg: DomainWarmupConfig,
	now = Date.now(),
): {
	day: number;
	limit: number;
	completed: boolean;
} {
	const startUtc = parseYmdUtc(cfg.start_date);
	const todayUtc = parseYmdUtc(dayOf(now));
	const elapsedDays =
		Number.isFinite(startUtc) && Number.isFinite(todayUtc)
			? Math.max(0, Math.floor((todayUtc - startUtc) / 86_400_000))
			: 0;
	const day = elapsedDays + 1;
	const dailyStart =
		Number.isFinite(cfg.daily_start) && cfg.daily_start > 0 ? cfg.daily_start : 1;
	const dailyMax =
		Number.isFinite(cfg.daily_max) && cfg.daily_max >= dailyStart ? cfg.daily_max : dailyStart;
	if (day >= cfg.ramp_days) {
		return { day, limit: dailyMax, completed: true };
	}
	const ratio = dailyMax / dailyStart;
	const progress = (day - 1) / Math.max(cfg.ramp_days - 1, 1);
	const raw = dailyStart * ratio ** progress;
	const limit = Math.min(dailyMax, Math.max(dailyStart, Math.round(raw / 10) * 10));
	return { day, limit, completed: false };
}

/** Preview the full day-by-day ramp schedule for the UI. */
export function warmupSchedulePreview(cfg: DomainWarmupConfig) {
	const startUtc = parseYmdUtc(cfg.start_date) || parseYmdUtc(dayOf(Date.now()));
	return Array.from({ length: Math.min(cfg.ramp_days, 30) }, (_, i) => {
		// Use noon UTC so dayOf(ts) lands on the exact calendar day across timezones.
		const ts = startUtc + i * 86_400_000 + 12 * 3_600_000;
		return { day: i + 1, date: dayOf(ts), limit: warmupDayLimit(cfg, ts).limit };
	});
}

/** `going`: claimed and on their way, not in `sent` yet. They take the day's room too. */
export type WarmupDailyCounts = { sent: number; bounced: number; going?: number };

/** Count emails actually sent today (by `sent_at`) for a sender domain (including its subdomains). */
export async function countDomainSentToday(
	organizationId: string,
	domainName: string,
	now = Date.now(),
): Promise<WarmupDailyCounts> {
	const row = await sentTodayQuery(organizationId, domainName, now).get();
	return { sent: Number(row?.sent ?? 0), bounced: Number(row?.bounced ?? 0) };
}

/**
 * The same with the emails on their way (claimed, not `except`), read at one moment: an email
 * being recorded as sent is counted once, never missed.
 */
export async function countDomainToday(
	organizationId: string,
	domainName: string,
	now: number,
	except: string[],
): Promise<Required<WarmupDailyCounts>> {
	const e = schema.emails;
	const [sent, going] = await retrying(() =>
		db.batch([
			sentTodayQuery(organizationId, domainName, now),
			db
				.select({ n: sql<number>`count(*)` })
				.from(e)
				.where(
					and(
						// Written out so SQLite reads the small index of claims under way.
						sql`${e.status} = 'sending'`,
						eq(e.organization_id, organizationId),
						isNull(e.sent_at),
						fromDomain(domainName),
						sql`${e.id} NOT IN (SELECT value FROM json_each(${JSON.stringify(except)}))`,
					),
				),
		]),
	);
	return {
		sent: Number(sent[0]?.sent ?? 0),
		bounced: Number(sent[0]?.bounced ?? 0),
		going: Number(going[0]?.n ?? 0),
	};
}

/**
 * Sent from the domain or a subdomain of it, unless that subdomain is a sending domain of its own
 * (the one `domainFor` picks). By suffix, not LIKE: D1 refuses patterns over 50 bytes.
 */
const fromDomain = (domainName: string) => {
	const sender = sql`rtrim(trim(lower(${schema.emails.from})), '> ')`;
	const under = (name: SQL) =>
		sql`substr(${sender}, -length(${name}) - 1) IN ('@' || ${name}, '.' || ${name})`;
	const dom = sql`${domainName.trim().toLowerCase()}`;
	return and(
		under(dom),
		sql`NOT EXISTS (SELECT 1 FROM domains own WHERE own.organization_id = ${schema.emails.organization_id} AND own.sending = 1 AND length(own.name) > length(${dom}) AND ${under(sql`own.name`)})`,
	);
};

function sentTodayQuery(organizationId: string, domainName: string, now: number) {
	const [dayStart, dayEnd] = dayRange(dayOf(now));
	return db
		.select({
			sent: sql<number>`count(*)`,
			bounced: sql<number>`sum(CASE WHEN ${schema.emails.status} = 'bounced' THEN 1 ELSE 0 END)`,
		})
		.from(schema.emails)
		.where(
			and(
				eq(schema.emails.organization_id, organizationId),
				isNotNull(schema.emails.sent_at),
				gte(schema.emails.sent_at, dayStart),
				lt(schema.emails.sent_at, dayEnd),
				fromDomain(domainName),
			),
		);
}

/** Check if a domain can send another email right now under its warm-up schedule. */
export async function checkDomainWarmup(
	organizationId: string,
	domainName: string,
	cfg: DomainWarmupConfig | null | undefined,
	now = Date.now(),
	counts?: WarmupDailyCounts,
) {
	if (!cfg?.enabled) {
		return {
			allowed: true,
			limited: false,
			sent_today: 0,
			daily_limit: null,
			day: 0,
			reason: null,
		};
	}
	const { day, limit, completed } = warmupDayLimit(cfg, now);
	if (completed) {
		return {
			allowed: true,
			limited: false,
			sent_today: 0,
			daily_limit: limit,
			day,
			reason: null,
		};
	}
	const {
		sent: sentToday,
		bounced: bouncedToday,
		going = 0,
	} = counts ?? (await countDomainSentToday(organizationId, domainName, now));
	const ceiling = cfg.pause_bounce_rate ?? 0.03;
	if (sentToday >= 20 && bouncedToday / sentToday > ceiling) {
		return {
			allowed: false,
			limited: true,
			sent_today: sentToday,
			daily_limit: limit,
			day,
			reason: `Warm-up paused: today's bounce rate (${Math.round((bouncedToday / sentToday) * 100)}%) exceeded ${Math.round(ceiling * 100)}%`,
		};
	}
	if (sentToday + going >= limit) {
		return {
			allowed: false,
			limited: true,
			sent_today: sentToday,
			daily_limit: limit,
			day,
			reason: `Warm-up day ${day}/${cfg.ramp_days} cap reached (${sentToday}/${limit} sent today)`,
		};
	}
	return {
		allowed: true,
		limited: false,
		sent_today: sentToday,
		daily_limit: limit,
		day,
		reason: null,
	};
}

export async function saveDomainWarmup(
	organizationId: string,
	domainId: string,
	raw: unknown,
	now = Date.now(),
) {
	const v = warmupInput.parse(raw ?? {});
	const dom = await db.select().from(schema.domains).where(eq(schema.domains.id, domainId)).get();
	if (!dom || !(await brandIds(organizationId)).includes(dom.organization_id))
		throw notFound("Domain");

	const cfg: DomainWarmupConfig = {
		enabled: v.enabled,
		start_date: v.start_date ?? dom.warmup?.start_date ?? dayOf(now),
		daily_start: v.daily_start,
		daily_max: Math.max(v.daily_max, v.daily_start),
		ramp_days: v.ramp_days,
		pause_bounce_rate: v.pause_bounce_rate,
	};
	await db.update(schema.domains).set({ warmup: cfg }).where(eq(schema.domains.id, dom.id));
	forgetOrg(dom.organization_id);
	return { domain_id: dom.id, warmup: cfg, schedule: warmupSchedulePreview(cfg) };
}
