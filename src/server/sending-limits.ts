import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { getSetting, setSetting } from "./settings";
import { lastDays } from "./time";

/**
 * The deployment's sending limits (Admin › Sending limits): the bounce, complaint and soft-bounce
 * rates at which Mailroom warns an organization, and the rates at which it acts, judged over the
 * last WINDOW_DAYS once a stream sent `min_sent` emails. Each brand's transactional and marketing
 * domains are judged apart (they're separate SES tenants), and each kind has a default action at
 * the "act" level: alert only, or alert and pause those domains (marketing pauses by default,
 * transactional only alerts). An organization can override the action (organization_settings). Mailroom's defaults sit under SES's own review (5% bounces,
 * 0.1% complaints) and pause (10%, 0.5%) levels, so it acts before SES does.
 */

export const WINDOW_DAYS = 7;
export type Stream = "transactional" | "marketing";
export type LimitAction = "alert" | "pause";

const rate = z.number().min(0).max(1);
const pair = z
	.object({ warning: rate, danger: rate })
	.refine((p) => p.warning <= p.danger, "the warning level can't be above the act level");

export const limitsInput = z.object({
	min_sent: z.number().int().min(1).max(1_000_000),
	bounce: pair,
	complaint: pair,
	/** Soft bounces (full inboxes, a server down) only ever warn: SES doesn't count them. */
	soft_bounce_warning: rate,
	actions: z.object({
		transactional: z.enum(["alert", "pause"]),
		marketing: z.enum(["alert", "pause"]),
	}),
});
export type SendingLimits = z.infer<typeof limitsInput>;

export const DEFAULT_LIMITS: SendingLimits = {
	min_sent: 100,
	bounce: { warning: 0.03, danger: 0.08 },
	complaint: { warning: 0.0008, danger: 0.003 },
	soft_bounce_warning: 0.1,
	// Marketing pauses: a list gone bad there shouldn't get SES to pause the brand's receipts.
	actions: { transactional: "alert", marketing: "pause" },
};

export async function getSendingLimits(): Promise<SendingLimits> {
	const raw = await getSetting("sending_limits");
	if (!raw) return DEFAULT_LIMITS;
	try {
		const parsed = limitsInput.safeParse({ ...DEFAULT_LIMITS, ...JSON.parse(raw) });
		return parsed.success ? parsed.data : DEFAULT_LIMITS;
	} catch {
		return DEFAULT_LIMITS;
	}
}

export async function setSendingLimits(raw: unknown) {
	const v = limitsInput.parse(raw);
	await setSetting("sending_limits", JSON.stringify(v));
	return v;
}

/** An organization's own actions (null: the deployment's default). */
export async function organizationActions(organizationId: string) {
	const row = await db
		.select({
			transactional: schema.organizationSettings.transactional_action,
			marketing: schema.organizationSettings.marketing_action,
		})
		.from(schema.organizationSettings)
		.where(eq(schema.organizationSettings.organization_id, organizationId))
		.get();
	const ok = (v: string | null | undefined) => (v === "alert" || v === "pause" ? v : null);
	return { transactional: ok(row?.transactional), marketing: ok(row?.marketing) };
}

export async function setOrganizationActions(
	organizationId: string,
	actions: { transactional?: LimitAction | null; marketing?: LimitAction | null },
	now = new Date().toISOString(),
) {
	const t = schema.organizationSettings;
	const set = {
		...(actions.transactional !== undefined
			? { transactional_action: actions.transactional }
			: {}),
		...(actions.marketing !== undefined ? { marketing_action: actions.marketing } : {}),
		updated_at: now,
	};
	await db
		.insert(t)
		.values({ organization_id: organizationId, ...set })
		.onConflictDoUpdate({ target: t.organization_id, set });
	return organizationActions(organizationId);
}

export interface StreamStats {
	sent: number;
	bounced: number;
	softBounced: number;
	complained: number;
	bounceRate: number;
	softBounceRate: number;
	complaintRate: number;
}

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

/**
 * Each brand's last WINDOW_DAYS by kind of domain (from the per-domain counters, matching
 * subdomains to their longest-suffix verified domain just like `domainFor`; a domain that's gone
 * counts as transactional). Keyed `<brand>:<stream>`.
 */
export async function streamStats(now = Date.now()) {
	const days = lastDays(WINDOW_DAYS, now);
	const from = days[0] as string;
	const today = days[days.length - 1] as string;
	const rows = await db.all<{
		organization_id: string;
		domain: string;
		sent: number;
		bounced: number;
		soft_bounced: number;
		complained: number;
	}>(sql`
		SELECT organization_id, domain,
			SUM(sent) AS sent, SUM(bounced) AS bounced,
			SUM(soft_bounced) AS soft_bounced, SUM(complained) AS complained
		FROM domain_stats
		WHERE day >= ${from} AND day <= ${today}
		GROUP BY 1, 2`);
	const orgIds = [...new Set(rows.map((r) => r.organization_id))];
	const domainsByOrg = new Map<string, { name: string; purpose: string }[]>();
	for (let i = 0; i < orgIds.length; i += 90) {
		const chunk = orgIds.slice(i, i + 90);
		const doms = await db
			.select({
				organization_id: schema.domains.organization_id,
				name: schema.domains.name,
				purpose: schema.domains.purpose,
			})
			.from(schema.domains)
			.where(inArray(schema.domains.organization_id, chunk));
		for (const d of doms) {
			const list = domainsByOrg.get(d.organization_id) ?? [];
			list.push({ name: d.name.toLowerCase(), purpose: d.purpose });
			domainsByOrg.set(d.organization_id, list);
		}
	}
	const out = new Map<string, StreamStats>();
	for (const r of rows) {
		const host = r.domain.trim().toLowerCase();
		const matched = (domainsByOrg.get(r.organization_id) ?? [])
			.filter((d) => host === d.name || host.endsWith(`.${d.name}`))
			.sort((a, b) => b.name.length - a.name.length)[0];
		const stream: Stream = matched?.purpose === "marketing" ? "marketing" : "transactional";
		const key = `${r.organization_id}:${stream}`;
		const prev = out.get(key);
		const sent = (prev?.sent ?? 0) + (Number(r.sent) || 0);
		const bounced = (prev?.bounced ?? 0) + (Number(r.bounced) || 0);
		const softBounced = (prev?.softBounced ?? 0) + (Number(r.soft_bounced) || 0);
		const complained = (prev?.complained ?? 0) + (Number(r.complained) || 0);
		out.set(key, {
			sent,
			bounced,
			softBounced,
			complained,
			bounceRate: ratio(bounced, sent),
			softBounceRate: ratio(softBounced, sent),
			complaintRate: ratio(complained, sent),
		});
	}
	return out;
}

export const EMPTY_STATS: StreamStats = {
	sent: 0,
	bounced: 0,
	softBounced: 0,
	complained: 0,
	bounceRate: 0,
	softBounceRate: 0,
	complaintRate: 0,
};
