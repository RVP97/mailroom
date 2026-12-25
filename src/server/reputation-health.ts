import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
	type BrandReputationReport,
	buildOrgReputationReport,
	type DomainDmarcSnapshot,
	type DomainPostmasterSnapshot,
	type DomainReputationInput,
	type DomainWarmupSnapshot,
	emptyVolume,
	evaluateBrandReputation,
	type OrgReputationReport,
	type VolumeCounters,
} from "../lib/reputation-health";
import { brandIds, brandIn } from "./brands";
import { chunk, db, schema } from "./db";
import { notFound } from "./errors";
import { iso, lastDays } from "./time";
import { countDomainSentToday, warmupDayLimit } from "./warmup";

/**
 * 100% D1-grounded Domain & Sending Reputation Health query engine.
 * Reads strictly from real stored tables (org_sending, domains, domain_health, daily_stats,
 * domain_stats, suppressions, contacts, dmarc_reports/dmarc_rows, postmaster_domains/stats)
 * with chunked D1 queries (<= 90 params per inArray) and strict organization/brand/domain scoping.
 */

export interface ReputationHealthOptions {
	/** Optional brand ref (id, slug, or external_id) within the organization. */
	brand?: string;
	/** Optional domain ref (id or name) within the organization (and brand if given). */
	domain?: string;
	/** Whether to keep "ok" diagnostic entries in the returned remediation lists (default true). */
	includeOk?: boolean;
	/** Pinned timestamp (ms) for deterministic evaluation/testing. */
	now?: number;
}

const num = (v: unknown) => Number(v ?? 0) || 0;

function addCounters(target: VolumeCounters, row: Partial<Record<keyof VolumeCounters, unknown>>) {
	target.sent += num(row.sent);
	target.delivered += num(row.delivered);
	target.bounced += num(row.bounced);
	target.soft_bounced += num(row.soft_bounced);
	target.complained += num(row.complained);
	target.failed += num(row.failed);
	target.delayed += num(row.delayed);
	target.suppressed += num(row.suppressed);
	target.opened += num(row.opened);
	target.auto_opened += num(row.auto_opened);
	target.clicked += num(row.clicked);
	target.auto_clicked += num(row.auto_clicked);
}

async function queryByChunks<T>(
	ids: readonly string[],
	fn: (part: string[]) => Promise<T[]>,
): Promise<T[]> {
	if (!ids.length) return [];
	const out: T[] = [];
	for (const part of chunk(ids, 80)) {
		out.push(...(await fn(part)));
	}
	return out;
}

export async function getReputationHealth(
	organizationId: string,
	options: ReputationHealthOptions = {},
): Promise<OrgReputationReport> {
	const now = options.now ?? Date.now();
	const includeOk = options.includeOk ?? true;

	const orgRow = await db
		.select({
			id: schema.organization.id,
			name: schema.organization.name,
			slug: schema.organization.slug,
		})
		.from(schema.organization)
		.where(eq(schema.organization.id, organizationId))
		.get();
	if (!orgRow) throw notFound("Organization");

	let targetBrandIds = options.brand?.trim()
		? [await brandIn(organizationId, options.brand.trim())]
		: await brandIds(organizationId);
	if (!targetBrandIds.length) targetBrandIds = [organizationId];

	// Load all domains in scope first so an optional domain filter strictly enforces membership.
	const allDomains = await queryByChunks(targetBrandIds, (part) =>
		db.select().from(schema.domains).where(inArray(schema.domains.organization_id, part)),
	);

	let filteredDomains = allDomains;
	if (options.domain?.trim()) {
		const ref = options.domain.trim();
		const lower = ref.toLowerCase();
		const matched = allDomains.find((d) => d.id === ref || d.name.toLowerCase() === lower);
		if (!matched) throw notFound("Domain");
		filteredDomains = [matched];
		targetBrandIds = [matched.organization_id];
	}

	const days30 = lastDays(30, now);
	const day30Start = days30[0] ?? "";
	const day7Start = days30[days30.length - 7] ?? day30Start;
	const dmarcSince = iso(now - 30 * 86_400_000);

	const domainIds = filteredDomains.map((d) => d.id);
	const domainNames = [...new Set(filteredDomains.map((d) => d.name.toLowerCase()))];

	const [
		brandRows,
		sendingRows,
		healthRows,
		dailyRows,
		domainStatRows,
		suppressionRows,
		contactCounts,
		suppressedContacts,
		dmarcReportRows,
		dmarcRowStats,
		pmDomainRows,
		pmStatRows,
	] = await Promise.all([
		queryByChunks(targetBrandIds, (part) =>
			db
				.select({
					id: schema.organization.id,
					name: schema.organization.name,
					slug: schema.organization.slug,
				})
				.from(schema.organization)
				.where(inArray(schema.organization.id, part)),
		),
		queryByChunks(targetBrandIds, (part) =>
			db
				.select()
				.from(schema.orgSending)
				.where(inArray(schema.orgSending.organization_id, part)),
		),
		queryByChunks(domainIds, (part) =>
			db
				.select()
				.from(schema.domainHealth)
				.where(inArray(schema.domainHealth.domain_id, part)),
		),
		queryByChunks(targetBrandIds, (part) =>
			db
				.select()
				.from(schema.dailyStats)
				.where(
					and(
						inArray(schema.dailyStats.organization_id, part),
						gte(schema.dailyStats.day, day30Start),
					),
				),
		),
		queryByChunks(targetBrandIds, (part) =>
			db
				.select()
				.from(schema.domainStats)
				.where(
					and(
						inArray(schema.domainStats.organization_id, part),
						gte(schema.domainStats.day, day30Start),
					),
				),
		),
		queryByChunks(targetBrandIds, (part) =>
			db
				.select({
					organization_id: schema.suppressions.organization_id,
					reason: schema.suppressions.reason,
					n: sql<number>`COUNT(*)`,
				})
				.from(schema.suppressions)
				.where(inArray(schema.suppressions.organization_id, part))
				.groupBy(schema.suppressions.organization_id, schema.suppressions.reason),
		),
		queryByChunks(targetBrandIds, (part) =>
			db
				.select({
					organization_id: schema.contacts.organization_id,
					n: sql<number>`COUNT(*)`,
				})
				.from(schema.contacts)
				.where(inArray(schema.contacts.organization_id, part))
				.groupBy(schema.contacts.organization_id),
		),
		queryByChunks(targetBrandIds, (part) =>
			db
				.select({
					organization_id: schema.suppressions.organization_id,
					n: sql<number>`COUNT(*)`,
				})
				.from(schema.suppressions)
				.innerJoin(
					schema.contacts,
					and(
						eq(schema.contacts.organization_id, schema.suppressions.organization_id),
						eq(schema.contacts.email, schema.suppressions.address),
					),
				)
				.where(inArray(schema.suppressions.organization_id, part))
				.groupBy(schema.suppressions.organization_id),
		),
		queryByChunks(domainNames, (part) =>
			db
				.select({
					domain: schema.dmarcReports.domain,
					policy: schema.dmarcReports.policy,
					received_at: schema.dmarcReports.received_at,
				})
				.from(schema.dmarcReports)
				.where(
					and(
						inArray(schema.dmarcReports.domain, part),
						gte(schema.dmarcReports.begin_at, dmarcSince),
					),
				)
				.orderBy(desc(schema.dmarcReports.received_at)),
		),
		queryByChunks(domainNames, (part) =>
			db
				.select({
					header_from: schema.dmarcRows.header_from,
					total: sql<number>`SUM(${schema.dmarcRows.count})`,
					passed: sql<number>`SUM(CASE WHEN ${schema.dmarcRows.dkim} = 'pass' OR ${schema.dmarcRows.spf} = 'pass' THEN ${schema.dmarcRows.count} ELSE 0 END)`,
				})
				.from(schema.dmarcRows)
				.where(
					and(
						inArray(schema.dmarcRows.header_from, part),
						gte(schema.dmarcRows.begin_at, dmarcSince),
					),
				)
				.groupBy(schema.dmarcRows.header_from),
		),
		queryByChunks(domainIds, (part) =>
			db
				.select()
				.from(schema.postmasterDomains)
				.where(inArray(schema.postmasterDomains.domain_id, part)),
		),
		queryByChunks(domainNames, (part) =>
			db
				.select()
				.from(schema.postmasterStats)
				.where(
					and(
						inArray(schema.postmasterStats.domain, part),
						gte(schema.postmasterStats.day, day7Start),
					),
				),
		),
	]);

	// Index loaded rows
	const brandMeta = new Map(brandRows.map((b) => [b.id, b]));
	const sendingByBrand = new Map(sendingRows.map((s) => [s.organization_id, s]));
	const healthByDomain = new Map(healthRows.map((h) => [h.domain_id, h]));
	const pmDomainById = new Map(pmDomainRows.map((p) => [p.domain_id, p]));

	// Aggregate daily_stats per brand (7d & 30d)
	const brandVol7 = new Map<string, VolumeCounters>();
	const brandVol30 = new Map<string, VolumeCounters>();
	for (const r of dailyRows) {
		let v30 = brandVol30.get(r.organization_id);
		if (!v30) {
			v30 = emptyVolume();
			brandVol30.set(r.organization_id, v30);
		}
		addCounters(v30, r);
		if (r.day >= day7Start) {
			let v7 = brandVol7.get(r.organization_id);
			if (!v7) {
				v7 = emptyVolume();
				brandVol7.set(r.organization_id, v7);
			}
			addCounters(v7, r);
		}
	}

	// Aggregate domain_stats per (brand, domain) (7d & 30d)
	const domVol7 = new Map<string, VolumeCounters>();
	const domVol30 = new Map<string, VolumeCounters>();
	for (const r of domainStatRows) {
		const key = `${r.organization_id}:${r.domain.toLowerCase()}`;
		let v30 = domVol30.get(key);
		if (!v30) {
			v30 = emptyVolume();
			domVol30.set(key, v30);
		}
		addCounters(v30, r);
		if (r.day >= day7Start) {
			let v7 = domVol7.get(key);
			if (!v7) {
				v7 = emptyVolume();
				domVol7.set(key, v7);
			}
			addCounters(v7, r);
		}
	}

	// Aggregate suppressions and contacts per brand
	const suppByBrand = new Map<
		string,
		{ total: number; bounce: number; complaint: number; manual: number }
	>();
	for (const r of suppressionRows) {
		const cur = suppByBrand.get(r.organization_id) ?? {
			total: 0,
			bounce: 0,
			complaint: 0,
			manual: 0,
		};
		const n = num(r.n);
		cur.total += n;
		if (r.reason === "bounce") cur.bounce += n;
		else if (r.reason === "complaint") cur.complaint += n;
		else cur.manual += n;
		suppByBrand.set(r.organization_id, cur);
	}
	const contactsByBrand = new Map(contactCounts.map((c) => [c.organization_id, num(c.n)]));
	const suppressedByBrand = new Map(suppressedContacts.map((c) => [c.organization_id, num(c.n)]));

	// Aggregate DMARC per domain name
	const dmarcPolicyByDomain = new Map<string, { count: number; policy: string | null }>();
	for (const r of dmarcReportRows) {
		const dom = r.domain.toLowerCase();
		const cur = dmarcPolicyByDomain.get(dom);
		if (!cur) {
			dmarcPolicyByDomain.set(dom, { count: 1, policy: r.policy ?? null });
		} else {
			cur.count += 1;
			if (!cur.policy && r.policy) cur.policy = r.policy;
		}
	}
	const dmarcCountsByDomain = new Map(
		dmarcRowStats.map((r) => [
			r.header_from.toLowerCase(),
			{ total: num(r.total), passed: num(r.passed) },
		]),
	);

	// Aggregate Gmail Postmaster 7d averages per domain (strictly scoped to target brands)
	const targetBrandSet = new Set(targetBrandIds);
	const pmStatsByDomain = new Map<string, typeof pmStatRows>();
	for (const r of pmStatRows) {
		if (!targetBrandSet.has(r.organization_id)) continue;
		const dom = r.domain.toLowerCase();
		const list = pmStatsByDomain.get(dom) ?? [];
		list.push(r);
		pmStatsByDomain.set(dom, list);
	}
	const avgNullable = (vals: (number | null | undefined)[]) => {
		const valid = vals.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
		if (!valid.length) return null;
		return Math.round((valid.reduce((s, x) => s + x, 0) / valid.length) * 100_000) / 100_000;
	};

	// Resolve warmup today counts only for domains with active warmup
	const warmupMap = new Map<string, DomainWarmupSnapshot>();
	await Promise.all(
		filteredDomains
			.filter((d) => d.warmup?.enabled)
			.map(async (d) => {
				const cfg = d.warmup;
				if (!cfg?.enabled) return;
				const { day, limit, completed } = warmupDayLimit(cfg, now);
				const counts = completed
					? { sent: 0, bounced: 0 }
					: await countDomainSentToday(d.organization_id, d.name, now);
				const ceiling = cfg.pause_bounce_rate ?? 0.03;
				const bouncePaused =
					!completed && counts.sent >= 20 && counts.bounced / counts.sent > ceiling;
				warmupMap.set(d.id, {
					enabled: true,
					start_date: cfg.start_date,
					day,
					ramp_days: cfg.ramp_days,
					daily_start: cfg.daily_start,
					daily_max: cfg.daily_max,
					today_limit: limit,
					sent_today: counts.sent,
					bounced_today: counts.bounced,
					completed,
					pause_bounce_rate: ceiling,
					bounce_paused: bouncePaused,
				});
			}),
	);

	// Assemble per-brand reports
	const brandReports: BrandReputationReport[] = targetBrandIds.map((bId) => {
		const meta = brandMeta.get(bId) ?? {
			id: bId,
			name: bId === orgRow.id ? orgRow.name : bId,
			slug: bId === orgRow.id ? orgRow.slug : bId,
		};
		const s = sendingByBrand.get(bId) ?? null;
		const bDomains = filteredDomains.filter((d) => d.organization_id === bId);

		const domainInputs: DomainReputationInput[] = bDomains.map((d) => {
			const lower = d.name.toLowerCase();
			const h = healthByDomain.get(d.id);
			const dmarcRep = dmarcPolicyByDomain.get(lower);
			const dmarcCnt = dmarcCountsByDomain.get(lower);
			const dmarc: DomainDmarcSnapshot | null =
				dmarcRep || dmarcCnt
					? {
							reports_30d: dmarcRep?.count ?? 0,
							policy: dmarcRep?.policy ?? null,
							messages_30d: dmarcCnt?.total ?? 0,
							passed_30d: dmarcCnt?.passed ?? 0,
							pass_rate:
								dmarcCnt && dmarcCnt.total > 0
									? Math.round((dmarcCnt.passed / dmarcCnt.total) * 100_000) /
										100_000
									: null,
						}
					: null;

			const pmDom = pmDomainById.get(d.id);
			const pmStats = pmStatsByDomain.get(lower) ?? [];
			const postmaster: DomainPostmasterSnapshot | null =
				pmDom || pmStats.length
					? {
							verified: pmDom?.status === "verified",
							spam_rate_7d: avgNullable(pmStats.map((x) => x.spam_rate)),
							dkim_rate_7d: avgNullable(pmStats.map((x) => x.dkim_rate)),
							spf_rate_7d: avgNullable(pmStats.map((x) => x.spf_rate)),
							dmarc_rate_7d: avgNullable(pmStats.map((x) => x.dmarc_rate)),
							delivery_error_rate_7d: avgNullable(
								pmStats.map((x) => x.delivery_error_rate),
							),
							deliverability_state: pmDom?.compliance?.deliverability?.state ?? null,
						}
					: null;

			const statKey = `${bId}:${lower}`;
			return {
				id: d.id,
				name: d.name,
				purpose: d.purpose,
				status: d.status,
				sending: d.sending,
				dkim_status: d.dkim_status,
				mail_from: d.mail_from,
				mail_from_status: d.mail_from_status,
				open_tracking: d.open_tracking,
				click_tracking: d.click_tracking,
				tracking_host: d.tracking_host,
				tracking_status: d.tracking_status,
				bimi_logo: Boolean(d.bimi_logo),
				paused_at: d.paused_at,
				paused_reason: d.paused_reason,
				warmup: warmupMap.get(d.id) ?? null,
				dns_health: h
					? {
							checked_at: h.checked_at,
							problems: h.problems.map((p) => ({
								record: p.record,
								name: p.name,
								level: p.level,
							})),
							listings: h.listings,
						}
					: null,
				dmarc,
				postmaster,
				volume_7d: domVol7.get(statKey) ?? emptyVolume(),
				volume_30d: domVol30.get(statKey) ?? emptyVolume(),
			};
		});

		const supp = suppByBrand.get(bId) ?? { total: 0, bounce: 0, complaint: 0, manual: 0 };
		const report = evaluateBrandReputation({
			brand: meta,
			sending: s
				? {
						status: s.status,
						tenant_status: s.tenant_status,
						marketing_tenant_status: s.marketing_tenant_status,
						alert_level: s.alert_level,
						marketing_alert_level: s.marketing_alert_level,
						alerted_at: s.alerted_at,
						slow_alerted_at: s.slow_alerted_at,
						paused_at: s.paused_at,
						paused_by: s.paused_by,
						paused_reason: s.paused_reason,
						last_error: s.last_error,
					}
				: null,
			domains: domainInputs,
			volume_7d: brandVol7.get(bId) ?? emptyVolume(),
			volume_30d: brandVol30.get(bId) ?? emptyVolume(),
			suppressions: {
				...supp,
				contacts_total: contactsByBrand.get(bId) ?? 0,
				contacts_suppressed: suppressedByBrand.get(bId) ?? 0,
			},
			now,
		});

		if (!includeOk) {
			return {
				...report,
				domains: report.domains.map((d) => ({
					...d,
					remediations: d.remediations.filter((r) => r.severity !== "ok"),
				})),
				remediations: report.remediations.filter((r) => r.severity !== "ok"),
			};
		}
		return report;
	});

	return buildOrgReputationReport(orgRow, brandReports, now);
}
