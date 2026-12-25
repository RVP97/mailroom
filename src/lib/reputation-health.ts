/**
 * Pure Domain & Sending Reputation Health scoring and remediation engine.
 *
 * All inputs come strictly from stored D1 telemetry (domains, domain_health, org_sending,
 * daily_stats, domain_stats, suppressions, contacts, dmarc_reports/dmarc_rows,
 * postmaster_domains/postmaster_stats, and domain warmup config). Zero network I/O, zero
 * synthetic data, deterministic for a given `now` timestamp.
 */

export const REPUTATION_THRESHOLDS = {
	/** Hard bounce rate: 2% industry warning, 5% SES account-review critical threshold. */
	hardBounceWarning: 0.02,
	hardBounceCritical: 0.05,
	/** Soft bounce rate: 5% warning (throttling/deferral signal), 10% critical. */
	softBounceWarning: 0.05,
	softBounceCritical: 0.1,
	/** Complaint rate: Google/Yahoo bulk-sender 0.1% warning & 0.3% hard ceiling. */
	complaintWarning: 0.001,
	complaintCritical: 0.003,
	/** Delivery failure / delay rate warning & critical thresholds. */
	failureWarning: 0.02,
	failureCritical: 0.05,
	delayWarning: 0.05,
	/** Active suppression ratio against contact list or 30d attempted volume. */
	suppressionWarning: 0.05,
	suppressionCritical: 0.15,
	/** Minimum sent emails required before applying full rate-based bounce/complaint penalties. */
	minRateVolume: 20,
	/** Minimum complaint count that triggers a complaint warning/critical even below minRateVolume. */
	minComplaintsForLowVolume: 3,
	/** Minimum contacts or 30d attempts before scoring suppression ratio. */
	minSuppressionBase: 20,
	/** Slow delivery alert recency window (7 days). */
	slowAlertWindowMs: 7 * 86_400_000,
} as const;

export type HealthSeverity = "critical" | "warning" | "ok";
export type HealthStatus = "healthy" | "warning" | "critical";
export type HealthGrade = "A" | "B" | "C" | "D" | "F";
export type HealthCategory = "authentication" | "delivery" | "reputation" | "hygiene" | "warmup";

export interface VolumeCounters {
	sent: number;
	delivered: number;
	bounced: number;
	soft_bounced: number;
	complained: number;
	failed: number;
	delayed: number;
	suppressed: number;
	opened: number;
	auto_opened: number;
	clicked: number;
	auto_clicked: number;
}

export interface ComputedRates {
	delivery_rate: number | null;
	hard_bounce_rate: number | null;
	soft_bounce_rate: number | null;
	complaint_rate: number | null;
	failure_rate: number | null;
	delay_rate: number | null;
	suppression_send_rate: number | null;
}

export interface DomainWarmupSnapshot {
	enabled: boolean;
	start_date: string;
	day: number;
	ramp_days: number;
	daily_start: number;
	daily_max: number;
	today_limit: number;
	sent_today: number;
	bounced_today: number;
	completed: boolean;
	pause_bounce_rate: number;
	bounce_paused: boolean;
}

export interface DomainDmarcSnapshot {
	reports_30d: number;
	policy: string | null;
	messages_30d: number;
	passed_30d: number;
	pass_rate: number | null;
}

export interface DomainPostmasterSnapshot {
	verified: boolean;
	spam_rate_7d: number | null;
	dkim_rate_7d: number | null;
	spf_rate_7d: number | null;
	dmarc_rate_7d: number | null;
	delivery_error_rate_7d: number | null;
	deliverability_state: string | null;
}

export interface DomainDnsHealthSnapshot {
	checked_at: string | null;
	problems: {
		record: string;
		name: string;
		level: "error" | "warning";
	}[];
	listings: {
		list: string;
		status: "listed" | "clean" | "unknown";
		detail?: string;
	}[];
}

export interface DomainReputationInput {
	id: string;
	name: string;
	purpose: "transactional" | "marketing" | string;
	status: string;
	sending: boolean;
	dkim_status: string | null;
	mail_from: string | null;
	mail_from_status: string | null;
	open_tracking: boolean;
	click_tracking: boolean;
	tracking_host: string | null;
	tracking_status: string | null;
	bimi_logo: boolean;
	paused_at: string | null;
	paused_reason: string | null;
	warmup: DomainWarmupSnapshot | null;
	dns_health: DomainDnsHealthSnapshot | null;
	dmarc: DomainDmarcSnapshot | null;
	postmaster: DomainPostmasterSnapshot | null;
	volume_7d: VolumeCounters;
	volume_30d: VolumeCounters;
}

export interface BrandSendingInput {
	status: string;
	tenant_status: string | null;
	marketing_tenant_status: string | null;
	alert_level: string | null;
	marketing_alert_level: string | null;
	alerted_at: string | null;
	slow_alerted_at: string | null;
	paused_at: string | null;
	paused_by: string | null;
	paused_reason: string | null;
	last_error: string | null;
}

export interface SuppressionSummaryInput {
	total: number;
	bounce: number;
	complaint: number;
	manual: number;
	contacts_total: number;
	/** Contacts whose address is suppressed (`total` counts every address, contact or not). */
	contacts_suppressed: number;
}

export interface BrandReputationInput {
	brand: {
		id: string;
		name: string;
		slug: string;
	};
	sending: BrandSendingInput | null;
	domains: DomainReputationInput[];
	volume_7d: VolumeCounters;
	volume_30d: VolumeCounters;
	suppressions: SuppressionSummaryInput;
	now: number;
}

export interface RemediationItem {
	id: string;
	severity: HealthSeverity;
	category: HealthCategory;
	brand_id: string;
	domain: string | null;
	title: string;
	detail: string;
	action: string;
	impact_points: number;
}

export interface ScoreBreakdown {
	authentication: { score: number; max: 30 };
	delivery: { score: number; max: 30 };
	reputation: { score: number; max: 25 };
	hygiene: { score: number; max: 15 };
}

export interface DomainHealthDiagnostic {
	id: string;
	name: string;
	purpose: string;
	sending: boolean;
	status: string;
	score: number;
	grade: HealthGrade;
	health_status: HealthStatus;
	paused: { at: string; reason: string | null } | null;
	authentication: {
		verified: boolean;
		dkim: "pass" | "pending" | "fail";
		spf_mail_from: "pass" | "pending" | "fail" | "not_configured";
		dmarc: "enforced" | "monitor" | "missing" | "failing" | "unknown";
		dmarc_policy: string | null;
		dmarc_pass_rate_30d: number | null;
		custom_tracking: "active" | "pending" | "failed" | "shared" | "disabled";
		bimi: boolean;
		blocklisted: string[];
		dns_checked_at: string | null;
	};
	warmup: DomainWarmupSnapshot | null;
	postmaster: DomainPostmasterSnapshot | null;
	volume_7d: VolumeCounters;
	volume_30d: VolumeCounters;
	rates_7d: ComputedRates;
	rates_30d: ComputedRates;
	remediations: RemediationItem[];
}

export interface BrandReputationReport {
	brand: {
		id: string;
		name: string;
		slug: string;
	};
	score: number;
	grade: HealthGrade;
	status: HealthStatus;
	breakdown: ScoreBreakdown;
	alerts: {
		brand_paused: { at: string; by: string | null; reason: string | null } | null;
		ses_tenant_paused: boolean;
		marketing_tenant_paused: boolean;
		transactional_alert_level: string | null;
		marketing_alert_level: string | null;
		slow_delivery_recent: boolean;
		slow_alerted_at: string | null;
		paused_domains: string[];
	};
	volume_7d: VolumeCounters;
	volume_30d: VolumeCounters;
	rates_7d: ComputedRates;
	rates_30d: ComputedRates;
	suppressions: {
		total: number;
		bounce: number;
		complaint: number;
		manual: number;
		contacts_total: number;
		active_ratio: number | null;
		send_suppression_rate_30d: number | null;
	};
	domains: DomainHealthDiagnostic[];
	remediations: RemediationItem[];
}

export interface OrgReputationReport {
	organization: {
		id: string;
		slug: string;
		name: string;
	};
	evaluated_at: string;
	score: number;
	grade: HealthGrade;
	status: HealthStatus;
	thresholds: {
		hard_bounce_warning: number;
		hard_bounce_critical: number;
		soft_bounce_warning: number;
		soft_bounce_critical: number;
		complaint_warning: number;
		complaint_critical: number;
		suppression_warning: number;
		suppression_critical: number;
	};
	brands: BrandReputationReport[];
	remediations: RemediationItem[];
}

export function emptyVolume(): VolumeCounters {
	return {
		sent: 0,
		delivered: 0,
		bounced: 0,
		soft_bounced: 0,
		complained: 0,
		failed: 0,
		delayed: 0,
		suppressed: 0,
		opened: 0,
		auto_opened: 0,
		clicked: 0,
		auto_clicked: 0,
	};
}

export function sumVolumes(list: readonly VolumeCounters[]): VolumeCounters {
	const out = emptyVolume();
	for (const v of list) {
		out.sent += v.sent;
		out.delivered += v.delivered;
		out.bounced += v.bounced;
		out.soft_bounced += v.soft_bounced;
		out.complained += v.complained;
		out.failed += v.failed;
		out.delayed += v.delayed;
		out.suppressed += v.suppressed;
		out.opened += v.opened;
		out.auto_opened += v.auto_opened;
		out.clicked += v.clicked;
		out.auto_clicked += v.auto_clicked;
	}
	return out;
}

const roundRate = (n: number) => Math.round(n * 100_000) / 100_000;
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

export function computeRates(v: VolumeCounters): ComputedRates {
	const sent = Math.max(0, v.sent);
	const attempted = sent + Math.max(0, v.suppressed);
	return {
		delivery_rate: sent > 0 ? roundRate(Math.min(1, v.delivered / sent)) : null,
		hard_bounce_rate: sent > 0 ? roundRate(v.bounced / sent) : null,
		soft_bounce_rate: sent > 0 ? roundRate(v.soft_bounced / sent) : null,
		complaint_rate: sent > 0 ? roundRate(v.complained / sent) : null,
		failure_rate: sent > 0 ? roundRate(v.failed / sent) : null,
		delay_rate: sent > 0 ? roundRate(v.delayed / sent) : null,
		suppression_send_rate: attempted > 0 ? roundRate(v.suppressed / attempted) : null,
	};
}

export function gradeFor(score: number): HealthGrade {
	if (score >= 90) return "A";
	if (score >= 80) return "B";
	if (score >= 65) return "C";
	if (score >= 50) return "D";
	return "F";
}

const SEVERITY_ORDER: Record<HealthSeverity, number> = {
	critical: 0,
	warning: 1,
	ok: 2,
};

export function sortRemediations(items: readonly RemediationItem[]): RemediationItem[] {
	return [...items].sort(
		(a, b) =>
			SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
			b.impact_points - a.impact_points ||
			a.id.localeCompare(b.id),
	);
}

const isTenantPaused = (status: string | null | undefined) =>
	!!status && !["ENABLED", "REINSTATED", "ACTIVE", "enabled", "active"].includes(status);

const isDkimPass = (d: DomainReputationInput) => {
	const hasDnsErr = d.dns_health?.problems.some(
		(p) => p.record === "DKIM" && p.level === "error",
	);
	if (hasDnsErr) return "fail" as const;
	const s = (d.dkim_status ?? "").toUpperCase();
	if (s === "SUCCESS" || (d.status === "verified" && !s)) return "pass" as const;
	if (s === "FAILED" || s === "TEMPORARY_FAILURE" || d.status === "failed")
		return "fail" as const;
	return "pending" as const;
};

const isSpfMailFromStatus = (d: DomainReputationInput) => {
	const hasSpfErr = d.dns_health?.problems.some(
		(p) => (p.record === "SPF" || p.record === "MX") && p.level === "error",
	);
	if (hasSpfErr) return "fail" as const;
	if (!d.mail_from) return "not_configured" as const;
	const s = (d.mail_from_status ?? "").toUpperCase();
	if (s === "SUCCESS") return "pass" as const;
	if (s === "FAILED" || s === "TEMPORARY_FAILURE") return "fail" as const;
	return "pending" as const;
};

const dmarcStateOf = (
	d: DomainReputationInput,
): {
	state: "enforced" | "monitor" | "missing" | "failing" | "unknown";
	policy: string | null;
	passRate: number | null;
} => {
	const missingInDns = d.dns_health?.problems.some((p) => p.record === "DMARC") ?? false;
	const policy = d.dmarc?.policy?.toLowerCase() ?? null;
	const passRate = d.dmarc?.pass_rate ?? null;
	if (missingInDns) return { state: "missing", policy, passRate };
	if (passRate !== null && d.dmarc && d.dmarc.messages_30d >= 10 && passRate < 0.85) {
		return { state: "failing", policy, passRate };
	}
	if (policy === "reject" || policy === "quarantine") {
		return { state: "enforced", policy, passRate };
	}
	if (policy === "none") {
		return { state: "monitor", policy, passRate };
	}
	if (d.dns_health?.checked_at) {
		// Checked by deliverability watch and no DMARC problem was reported.
		return { state: "monitor", policy: null, passRate };
	}
	return { state: "unknown", policy: null, passRate };
};

const trackingStateOf = (
	d: DomainReputationInput,
): "active" | "pending" | "failed" | "shared" | "disabled" => {
	if (!d.open_tracking && !d.click_tracking) return "disabled";
	if (!d.tracking_host) return "shared";
	if (d.tracking_status === "active") return "active";
	if (d.tracking_status === "failed") return "failed";
	return "pending";
};

function clamp(n: number, min: number, max: number) {
	return Math.max(min, Math.min(max, Math.round(n)));
}

/** Evaluates a single domain's reputation, authentication, warmup, and delivery health. */
export function evaluateDomainHealth(
	brandId: string,
	d: DomainReputationInput,
): DomainHealthDiagnostic {
	const rates7d = computeRates(d.volume_7d);
	const rates30d = computeRates(d.volume_30d);
	const remediations: RemediationItem[] = [];
	const push = (item: Omit<RemediationItem, "brand_id" | "domain">) =>
		remediations.push({ ...item, brand_id: brandId, domain: d.name });

	const dkim = isDkimPass(d);
	const spf = isSpfMailFromStatus(d);
	const dmarc = dmarcStateOf(d);
	const tracking = trackingStateOf(d);
	const blocklisted = (d.dns_health?.listings ?? [])
		.filter((l) => l.status === "listed")
		.map((l) => l.list);

	// 1. Authentication (40 pts on per-domain scale)
	let authScore = 40;
	const verified = d.status === "verified";
	if (d.sending && !verified) {
		authScore -= 20;
		push({
			id: `domain_unverified:${d.id}`,
			severity: d.status === "failed" ? "critical" : "warning",
			category: "authentication",
			title: `${d.name} is not verified (${d.status})`,
			detail: `Sending domain ${d.name} has status "${d.status}" and cannot reliably deliver authenticated mail.`,
			action: "Publish the domain's DNS records and run verify_domain.",
			impact_points: 20,
		});
	}
	if (d.sending && dkim === "fail") {
		authScore -= 12;
		push({
			id: `dkim_failed:${d.id}`,
			severity: "critical",
			category: "authentication",
			title: `DKIM signing failed on ${d.name}`,
			detail: `DKIM status is "${d.dkim_status ?? "failed"}" or missing in the deliverability watch for ${d.name}.`,
			action: "Check the three DKIM CNAME records with domain_dns_help and run check_deliverability.",
			impact_points: 12,
		});
	} else if (d.sending && dkim === "pending") {
		authScore -= 6;
		push({
			id: `dkim_pending:${d.id}`,
			severity: "warning",
			category: "authentication",
			title: `DKIM verification pending on ${d.name}`,
			detail: `DKIM records for ${d.name} have not finished verifying yet.`,
			action: "Confirm all DKIM CNAME records are published in DNS and call verify_domain.",
			impact_points: 6,
		});
	}

	if (d.sending && spf === "fail") {
		authScore -= 8;
		push({
			id: `spf_mail_from_failed:${d.id}`,
			severity: "critical",
			category: "authentication",
			title: `SPF / custom MAIL FROM check failed on ${d.name}`,
			detail: `MAIL FROM (${d.mail_from ?? "bounce subdomain"}) status is "${d.mail_from_status ?? "failed"}" or SPF/MX DNS records are missing.`,
			action: "Publish the MAIL FROM MX and SPF TXT records shown in domain_dns_help.",
			impact_points: 8,
		});
	} else if (d.sending && (spf === "pending" || spf === "not_configured")) {
		authScore -= 4;
		push({
			id: `spf_mail_from_pending:${d.id}`,
			severity: "warning",
			category: "authentication",
			title: `Custom MAIL FROM / SPF not yet active on ${d.name}`,
			detail:
				spf === "not_configured"
					? `${d.name} has no custom MAIL FROM configured, reducing SPF alignment for DMARC.`
					: `MAIL FROM (${d.mail_from}) is still pending DNS verification.`,
			action: "Verify the bounce subdomain MX and SPF records so SPF aligns with the From domain.",
			impact_points: 4,
		});
	}

	if (d.sending && dmarc.state === "missing") {
		authScore -= 8;
		push({
			id: `dmarc_missing:${d.id}`,
			severity: "warning",
			category: "authentication",
			title: `DMARC record missing on ${d.name}`,
			detail: `The deliverability watch found no _dmarc TXT record for ${d.name}. Gmail and Yahoo require DMARC for bulk senders.`,
			action: "Publish the _dmarc TXT record returned by domain_dns_help (start with p=none and rua= reporting).",
			impact_points: 8,
		});
	} else if (d.sending && dmarc.state === "failing") {
		authScore -= 10;
		push({
			id: `dmarc_failing:${d.id}`,
			severity: "critical",
			category: "authentication",
			title: `Low DMARC pass rate on ${d.name} (${pct(dmarc.passRate ?? 0)})`,
			detail: `Stored 30-day DMARC aggregate reports show ${d.dmarc?.passed_30d ?? 0}/${d.dmarc?.messages_30d ?? 0} messages passing DMARC alignment.`,
			action: "Inspect failing sending IPs with dmarc_reports and align DKIM/SPF for legitimate senders.",
			impact_points: 10,
		});
	} else if (d.sending && dmarc.state === "monitor" && dmarc.policy === "none") {
		authScore -= 2;
		push({
			id: `dmarc_policy_none:${d.id}`,
			severity: "warning",
			category: "authentication",
			title: `DMARC policy is still p=none on ${d.name}`,
			detail: `${d.name} has DMARC monitoring enabled (p=none), which does not block spoofed mail or qualify for BIMI.`,
			action: "Review dmarc_reports and tighten DMARC policy to p=quarantine or p=reject once legitimate sources pass.",
			impact_points: 2,
		});
	}

	if (d.sending && tracking === "failed") {
		authScore -= 4;
		push({
			id: `tracking_domain_failed:${d.id}`,
			severity: "warning",
			category: "authentication",
			title: `Custom tracking domain failed on ${d.name}`,
			detail: `Tracking hostname ${d.tracking_host} has status "failed", which can break tracked links and hurt domain alignment.`,
			action: "Verify the tracking CNAME or re-configure it with set_tracking_domain.",
			impact_points: 4,
		});
	} else if (d.sending && tracking === "shared") {
		authScore -= 2;
		push({
			id: `tracking_domain_shared:${d.id}`,
			severity: "warning",
			category: "authentication",
			title: `Using shared tracking host on ${d.name}`,
			detail: `Open/click tracking is enabled on ${d.name} without a custom tracking domain, so links do not align with ${d.name}.`,
			action:
				"Configure a branded tracking host (e.g. links." +
				d.name +
				") via set_tracking_domain.",
			impact_points: 2,
		});
	}

	if (blocklisted.length > 0) {
		authScore -= 25;
		push({
			id: `domain_blocklisted:${d.id}`,
			severity: "critical",
			category: "reputation",
			title: `${d.name} is listed on ${blocklisted.join(", ")}`,
			detail: `The deliverability watch detected active blocklist listing(s) for ${d.name}: ${blocklisted.join(", ")}.`,
			action: "Pause marketing sends from this domain, investigate recent bounces/complaints, and request delisting.",
			impact_points: 25,
		});
	}

	authScore = clamp(authScore, 0, 40);

	// 2. Delivery, bounces, complaints & pause state (60 pts on per-domain scale)
	let perfScore = 60;
	if (d.paused_at) {
		const isAuto =
			d.paused_reason === "unknown_recipients" || d.paused_reason === "sending_limits";
		const drop = isAuto ? 30 : 15;
		perfScore -= drop;
		push({
			id: `domain_paused:${d.id}`,
			severity: isAuto ? "critical" : "warning",
			category: "reputation",
			title: `${d.name} is paused${d.paused_reason ? ` (${d.paused_reason})` : ""}`,
			detail: isAuto
				? `${d.name} was automatically paused by Mailroom at ${d.paused_at} due to ${d.paused_reason}.`
				: `${d.name} has been paused since ${d.paused_at}${d.paused_reason ? ` (${d.paused_reason})` : ""}.`,
			action: isAuto
				? "Clean bounced/unengaged recipients, verify list acquisition sources, then contact an admin to resume the domain."
				: "Resume the domain with update_domain once sending issues are resolved.",
			impact_points: drop,
		});
	}

	// Pick 7d rates when volume meets threshold, otherwise fall back to 30d rates if 30d meets threshold
	const activeVol =
		d.volume_7d.sent >= REPUTATION_THRESHOLDS.minRateVolume
			? { label: "7-day", vol: d.volume_7d, rates: rates7d }
			: d.volume_30d.sent >= REPUTATION_THRESHOLDS.minRateVolume
				? { label: "30-day", vol: d.volume_30d, rates: rates30d }
				: null;

	if (activeVol) {
		const hb = activeVol.rates.hard_bounce_rate ?? 0;
		const sb = activeVol.rates.soft_bounce_rate ?? 0;
		const cr = activeVol.rates.complaint_rate ?? 0;
		const fr = activeVol.rates.failure_rate ?? 0;

		if (hb >= REPUTATION_THRESHOLDS.hardBounceCritical) {
			perfScore -= 25;
			push({
				id: `domain_hard_bounce_critical:${d.id}`,
				severity: "critical",
				category: "delivery",
				title: `Critical hard bounce rate on ${d.name} (${pct(hb)})`,
				detail: `${activeVol.label} hard bounce rate is ${pct(hb)} (${activeVol.vol.bounced}/${activeVol.vol.sent}), exceeding the 5.00% SES review threshold.`,
				action: "Stop sending to unverified lists, audit recent bounces via list_suppressions, and clean cold contacts.",
				impact_points: 25,
			});
		} else if (hb >= REPUTATION_THRESHOLDS.hardBounceWarning) {
			perfScore -= 12;
			push({
				id: `domain_hard_bounce_warning:${d.id}`,
				severity: "warning",
				category: "delivery",
				title: `Elevated hard bounce rate on ${d.name} (${pct(hb)})`,
				detail: `${activeVol.label} hard bounce rate is ${pct(hb)} (${activeVol.vol.bounced}/${activeVol.vol.sent}), above the 2.00% healthy ceiling.`,
				action: "Review recent bounce reasons with get_suppression and enable disposable/invalid filtering via update_firewall.",
				impact_points: 12,
			});
		}

		if (sb >= REPUTATION_THRESHOLDS.softBounceCritical) {
			perfScore -= 10;
			push({
				id: `domain_soft_bounce_critical:${d.id}`,
				severity: "critical",
				category: "delivery",
				title: `High soft bounce rate on ${d.name} (${pct(sb)})`,
				detail: `${activeVol.label} soft bounce rate is ${pct(sb)} (${activeVol.vol.soft_bounced}/${activeVol.vol.sent}), signaling mailbox throttling or deferrals.`,
				action: "Slow sending cadence or enable a domain warmup ramp with save_domain_warmup.",
				impact_points: 10,
			});
		} else if (sb >= REPUTATION_THRESHOLDS.softBounceWarning) {
			perfScore -= 5;
			push({
				id: `domain_soft_bounce_warning:${d.id}`,
				severity: "warning",
				category: "delivery",
				title: `Elevated soft bounce rate on ${d.name} (${pct(sb)})`,
				detail: `${activeVol.label} soft bounce rate is ${pct(sb)} (${activeVol.vol.soft_bounced}/${activeVol.vol.sent}), above the 5.00% warning level.`,
				action: "Check provider deferrals in get_insights and pace large broadcasts.",
				impact_points: 5,
			});
		}

		if (cr >= REPUTATION_THRESHOLDS.complaintCritical) {
			perfScore -= 25;
			push({
				id: `domain_complaint_critical:${d.id}`,
				severity: "critical",
				category: "reputation",
				title: `Critical spam complaint rate on ${d.name} (${pct(cr)})`,
				detail: `${activeVol.label} complaint rate is ${pct(cr)} (${activeVol.vol.complained}/${activeVol.vol.sent}), above Google/Yahoo's 0.30% hard limit.`,
				action: "Pause non-essential campaigns immediately, verify one-click unsubscribe headers, and prune unengaged contacts.",
				impact_points: 25,
			});
		} else if (cr >= REPUTATION_THRESHOLDS.complaintWarning) {
			perfScore -= 12;
			push({
				id: `domain_complaint_warning:${d.id}`,
				severity: "warning",
				category: "reputation",
				title: `Elevated spam complaint rate on ${d.name} (${pct(cr)})`,
				detail: `${activeVol.label} complaint rate is ${pct(cr)} (${activeVol.vol.complained}/${activeVol.vol.sent}), reaching Google/Yahoo's 0.10% warning line.`,
				action: "Audit recent broadcasts, ensure clear unsubscribe links, and tighten targeting with engagement segments.",
				impact_points: 12,
			});
		}

		if (fr >= REPUTATION_THRESHOLDS.failureCritical) {
			perfScore -= 8;
			push({
				id: `domain_failure_rate:${d.id}`,
				severity: "warning",
				category: "delivery",
				title: `High send failure rate on ${d.name} (${pct(fr)})`,
				detail: `${activeVol.label} failure rate is ${pct(fr)} (${activeVol.vol.failed}/${activeVol.vol.sent} emails failed before delivery).`,
				action: "Inspect failed emails via list_emails (status: failed) and verify SES / transport credentials.",
				impact_points: 8,
			});
		}
	} else if (d.volume_30d.complained >= REPUTATION_THRESHOLDS.minComplaintsForLowVolume) {
		perfScore -= 12;
		push({
			id: `domain_complaint_low_volume:${d.id}`,
			severity: "warning",
			category: "reputation",
			title: `Multiple spam complaints on low-volume domain ${d.name}`,
			detail: `${d.volume_30d.complained} complaints recorded across ${d.volume_30d.sent} sends in the last 30 days.`,
			action: "Verify recipient opt-in consent before scaling volume on this domain.",
			impact_points: 12,
		});
	}

	// Gmail Postmaster spam rate (if stored)
	if (d.postmaster?.spam_rate_7d != null) {
		const sr = d.postmaster.spam_rate_7d;
		if (sr >= REPUTATION_THRESHOLDS.complaintCritical) {
			perfScore -= 20;
			push({
				id: `postmaster_spam_critical:${d.id}`,
				severity: "critical",
				category: "reputation",
				title: `Gmail Postmaster spam rate critical on ${d.name} (${pct(sr)})`,
				detail: `Gmail reported a 7-day spam rate of ${pct(sr)}, breaching Google's 0.30% bulk-sender ceiling.`,
				action: "Reduce Gmail marketing volume immediately and send only to recently engaged subscribers.",
				impact_points: 20,
			});
		} else if (sr >= REPUTATION_THRESHOLDS.complaintWarning) {
			perfScore -= 10;
			push({
				id: `postmaster_spam_warning:${d.id}`,
				severity: "warning",
				category: "reputation",
				title: `Gmail Postmaster spam rate elevated on ${d.name} (${pct(sr)})`,
				detail: `Gmail reported a 7-day spam rate of ${pct(sr)}, above the 0.10% target.`,
				action: "Tighten list segmentation for Gmail recipients and monitor get_insights.",
				impact_points: 10,
			});
		}
	}

	// Warmup diagnostics
	if (d.warmup?.enabled) {
		if (d.warmup.bounce_paused) {
			perfScore -= 15;
			push({
				id: `warmup_bounce_paused:${d.id}`,
				severity: "critical",
				category: "warmup",
				title: `Warmup auto-paused on ${d.name} due to today's bounces`,
				detail: `Warmup day ${d.warmup.day}/${d.warmup.ramp_days} recorded ${d.warmup.bounced_today}/${d.warmup.sent_today} bounces today, exceeding its ${pct(d.warmup.pause_bounce_rate)} safety cap.`,
				action: "Clean invalid addresses from the current send batch before tomorrow's warmup window.",
				impact_points: 15,
			});
		} else if (!d.warmup.completed) {
			push({
				id: `warmup_in_progress:${d.id}`,
				severity: "ok",
				category: "warmup",
				title: `Warmup ramp active on ${d.name} (day ${d.warmup.day}/${d.warmup.ramp_days})`,
				detail: `${d.warmup.sent_today}/${d.warmup.today_limit} sent today (ramping ${d.warmup.daily_start} -> ${d.warmup.daily_max}/day).`,
				action: "Maintain steady daily sending within the ramp limit until warmup completes.",
				impact_points: 0,
			});
		}
	}

	perfScore = clamp(perfScore, 0, 60);
	let score = clamp(authScore + perfScore, 0, 100);
	const hasCritical = remediations.some((r) => r.severity === "critical");
	const hasWarning = remediations.some((r) => r.severity === "warning");
	// A critically blocked or auto-paused domain cannot report as healthy.
	if (hasCritical && score >= 65) score = 64;
	const healthStatus: HealthStatus =
		hasCritical || score < 50 ? "critical" : hasWarning || score < 80 ? "warning" : "healthy";

	return {
		id: d.id,
		name: d.name,
		purpose: d.purpose,
		sending: d.sending,
		status: d.status,
		score,
		grade: gradeFor(score),
		health_status: healthStatus,
		paused: d.paused_at ? { at: d.paused_at, reason: d.paused_reason } : null,
		authentication: {
			verified,
			dkim,
			spf_mail_from: spf,
			dmarc: dmarc.state,
			dmarc_policy: dmarc.policy,
			dmarc_pass_rate_30d: dmarc.passRate,
			custom_tracking: tracking,
			bimi: d.bimi_logo,
			blocklisted,
			dns_checked_at: d.dns_health?.checked_at ?? null,
		},
		warmup: d.warmup,
		postmaster: d.postmaster,
		volume_7d: d.volume_7d,
		volume_30d: d.volume_30d,
		rates_7d: rates7d,
		rates_30d: rates30d,
		remediations: sortRemediations(remediations),
	};
}

/** Evaluates a brand's end-to-end Sending & Domain Reputation Health score (0–100). */
export function evaluateBrandReputation(input: BrandReputationInput): BrandReputationReport {
	const brandId = input.brand.id;
	const rates7d = computeRates(input.volume_7d);
	const rates30d = computeRates(input.volume_30d);
	const domainDiagnostics = input.domains.map((d) => evaluateDomainHealth(brandId, d));
	const remediations: RemediationItem[] = domainDiagnostics.flatMap((d) => d.remediations);
	const push = (item: Omit<RemediationItem, "brand_id" | "domain">) =>
		remediations.push({ ...item, brand_id: brandId, domain: null });

	const sendingDomains = domainDiagnostics.filter((d) => d.sending);
	const verifiedSending = sendingDomains.filter((d) => d.authentication.verified);

	// ── Pillar 1: Authentication & DNS (max 30) ──
	let authScore = 30;
	if (sendingDomains.length === 0) {
		authScore = 0;
		push({
			id: "no_sending_domains",
			severity: "critical",
			category: "authentication",
			title: "No sending domains configured",
			detail: `Brand "${input.brand.name}" has no sending domains configured in Mailroom.`,
			action: "Add a sending domain via add_domain and publish its DKIM, MAIL FROM, and DMARC records.",
			impact_points: 30,
		});
	} else if (verifiedSending.length === 0) {
		authScore = 5;
		push({
			id: "no_verified_sending_domains",
			severity: "critical",
			category: "authentication",
			title: "No verified sending domains",
			detail: `None of the ${sendingDomains.length} configured sending domain(s) are verified yet.`,
			action: "Publish the required DNS records from list_domains and call verify_domain.",
			impact_points: 25,
		});
	} else {
		// Average per-domain auth posture scaled to 30 points
		const domainAuthAvg =
			sendingDomains.reduce((sum, d) => {
				let s = 30;
				if (!d.authentication.verified) s -= 15;
				if (d.authentication.dkim === "fail") s -= 10;
				else if (d.authentication.dkim === "pending") s -= 5;
				if (d.authentication.spf_mail_from === "fail") s -= 6;
				else if (d.authentication.spf_mail_from !== "pass") s -= 3;
				if (d.authentication.dmarc === "missing") s -= 6;
				else if (d.authentication.dmarc === "failing") s -= 8;
				else if (
					d.authentication.dmarc === "monitor" &&
					d.authentication.dmarc_policy === "none"
				)
					s -= 2;
				if (d.authentication.custom_tracking === "failed") s -= 3;
				else if (d.authentication.custom_tracking === "shared") s -= 1;
				if (d.authentication.blocklisted.length > 0) s -= 20;
				return sum + clamp(s, 0, 30);
			}, 0) / sendingDomains.length;
		authScore = clamp(domainAuthAvg, 0, 30);
	}

	// ── Pillar 2: Delivery & Bounce Quality (max 30) ──
	let deliveryScore = 30;
	const activeDelivery =
		input.volume_7d.sent >= REPUTATION_THRESHOLDS.minRateVolume
			? { label: "7-day", vol: input.volume_7d, rates: rates7d }
			: input.volume_30d.sent >= REPUTATION_THRESHOLDS.minRateVolume
				? { label: "30-day", vol: input.volume_30d, rates: rates30d }
				: null;

	if (activeDelivery) {
		const hb = activeDelivery.rates.hard_bounce_rate ?? 0;
		const sb = activeDelivery.rates.soft_bounce_rate ?? 0;
		const fr = activeDelivery.rates.failure_rate ?? 0;
		const dr = activeDelivery.rates.delay_rate ?? 0;

		if (hb >= REPUTATION_THRESHOLDS.hardBounceCritical) {
			deliveryScore -= 20;
			push({
				id: "brand_hard_bounce_critical",
				severity: "critical",
				category: "delivery",
				title: `Brand hard bounce rate critical (${pct(hb)})`,
				detail: `${activeDelivery.label} hard bounce rate is ${pct(hb)} (${activeDelivery.vol.bounced}/${activeDelivery.vol.sent}), breaching the 5.00% SES review limit.`,
				action: "Pause cold outreach, review bounce diagnostics via list_suppressions, and clean unengaged contacts.",
				impact_points: 20,
			});
		} else if (hb >= REPUTATION_THRESHOLDS.hardBounceWarning) {
			deliveryScore -= 10;
			push({
				id: "brand_hard_bounce_warning",
				severity: "warning",
				category: "delivery",
				title: `Brand hard bounce rate elevated (${pct(hb)})`,
				detail: `${activeDelivery.label} hard bounce rate is ${pct(hb)} (${activeDelivery.vol.bounced}/${activeDelivery.vol.sent}), above the 2.00% target.`,
				action: "Audit list acquisition forms, turn on disposable domain blocking via update_firewall, and prune cold contacts.",
				impact_points: 10,
			});
		}

		if (sb >= REPUTATION_THRESHOLDS.softBounceCritical) {
			deliveryScore -= 8;
			push({
				id: "brand_soft_bounce_critical",
				severity: "critical",
				category: "delivery",
				title: `Brand soft bounce rate critical (${pct(sb)})`,
				detail: `${activeDelivery.label} soft bounce rate is ${pct(sb)} (${activeDelivery.vol.soft_bounced}/${activeDelivery.vol.sent}), indicating provider deferrals.`,
				action: "Check mailbox provider latencies in get_insights and enable warmup pacing via save_domain_warmup.",
				impact_points: 8,
			});
		} else if (sb >= REPUTATION_THRESHOLDS.softBounceWarning) {
			deliveryScore -= 4;
			push({
				id: "brand_soft_bounce_warning",
				severity: "warning",
				category: "delivery",
				title: `Brand soft bounce rate elevated (${pct(sb)})`,
				detail: `${activeDelivery.label} soft bounce rate is ${pct(sb)} (${activeDelivery.vol.soft_bounced}/${activeDelivery.vol.sent}), above 5.00%.`,
				action: "Monitor get_insights for provider throttling and spread out high-volume broadcasts.",
				impact_points: 4,
			});
		}

		if (fr >= REPUTATION_THRESHOLDS.failureCritical) {
			deliveryScore -= 6;
			push({
				id: "brand_failure_rate_critical",
				severity: "critical",
				category: "delivery",
				title: `High email send failure rate (${pct(fr)})`,
				detail: `${activeDelivery.label} failure rate is ${pct(fr)} (${activeDelivery.vol.failed}/${activeDelivery.vol.sent} failed before reaching SES/SMTP).`,
				action: "Inspect failed sends with list_emails (status: failed) and check sending_status.",
				impact_points: 6,
			});
		} else if (fr >= REPUTATION_THRESHOLDS.failureWarning) {
			deliveryScore -= 3;
			push({
				id: "brand_failure_rate_warning",
				severity: "warning",
				category: "delivery",
				title: `Elevated email send failure rate (${pct(fr)})`,
				detail: `${activeDelivery.label} failure rate is ${pct(fr)} (${activeDelivery.vol.failed}/${activeDelivery.vol.sent}).`,
				action: "Inspect failed sends with list_emails (status: failed).",
				impact_points: 3,
			});
		}

		if (dr >= REPUTATION_THRESHOLDS.delayWarning) {
			deliveryScore -= 3;
			push({
				id: "brand_delivery_delays",
				severity: "warning",
				category: "delivery",
				title: `Frequent delivery delays (${pct(dr)})`,
				detail: `${activeDelivery.label} delayed delivery rate is ${pct(dr)} (${activeDelivery.vol.delayed}/${activeDelivery.vol.sent}).`,
				action: "Inspect time_to_inbox per provider via get_insights.",
				impact_points: 3,
			});
		}
	}

	const slowAlertMs = input.sending?.slow_alerted_at
		? Date.parse(input.sending.slow_alerted_at)
		: Number.NaN;
	const slowDeliveryRecent =
		Number.isFinite(slowAlertMs) &&
		input.now - slowAlertMs >= 0 &&
		input.now - slowAlertMs <= REPUTATION_THRESHOLDS.slowAlertWindowMs;
	if (slowDeliveryRecent) {
		deliveryScore -= 5;
		push({
			id: "slow_delivery_alert",
			severity: "warning",
			category: "delivery",
			title: "Recent slow-delivery alert triggered",
			detail: `Mailroom flagged slow delivery for "${input.brand.name}" at ${input.sending?.slow_alerted_at}.`,
			action: "Check provider latencies in get_insights and soft bounces in list_emails.",
			impact_points: 5,
		});
	}

	if (domainDiagnostics.some((d) => d.warmup?.bounce_paused)) {
		deliveryScore -= 8;
	}

	deliveryScore = clamp(deliveryScore, 0, 30);

	// ── Pillar 3: Complaint & SES Reputation (max 25) ──
	let repScore = 25;
	const sesTenantPaused = isTenantPaused(input.sending?.tenant_status);
	const mktTenantPaused = isTenantPaused(input.sending?.marketing_tenant_status);

	if (input.sending && input.sending.status !== "ready") {
		repScore -= 10;
		push({
			id: "sending_not_ready",
			severity: "critical",
			category: "reputation",
			title: `Brand sending setup is ${input.sending.status}`,
			detail: `SES tenant setup status is "${input.sending.status}"${input.sending.last_error ? `: ${input.sending.last_error}` : ""}.`,
			action: "Run setup_status and set_up_sending to complete SES provisioning.",
			impact_points: 10,
		});
	}

	if (sesTenantPaused) {
		repScore -= 25;
		push({
			id: "ses_tenant_paused",
			severity: "critical",
			category: "reputation",
			title: "Amazon SES paused this brand's transactional tenant",
			detail: `SES tenant status is "${input.sending?.tenant_status}", blocking outbound delivery due to reputation enforcement.`,
			action: "Audit bounce and complaint causes immediately and resolve the SES reputation suspension.",
			impact_points: 25,
		});
	}
	if (mktTenantPaused) {
		repScore -= 15;
		push({
			id: "ses_marketing_tenant_paused",
			severity: "critical",
			category: "reputation",
			title: "Amazon SES paused this brand's marketing tenant",
			detail: `Marketing SES tenant status is "${input.sending?.marketing_tenant_status}".`,
			action: "Clean marketing segments and resolve the SES marketing tenant suspension before resuming broadcasts.",
			impact_points: 15,
		});
	}

	if (input.sending?.paused_at) {
		const isAuto = input.sending.paused_by === "mailroom";
		const drop = isAuto ? 20 : 10;
		repScore -= drop;
		push({
			id: "brand_paused",
			severity: isAuto ? "critical" : "warning",
			category: "reputation",
			title: `Brand sending is paused${input.sending.paused_by ? ` (by ${input.sending.paused_by})` : ""}`,
			detail: `Sending paused at ${input.sending.paused_at}${input.sending.paused_reason ? `: ${input.sending.paused_reason}` : ""}.`,
			action: isAuto
				? "Remediate the underlying bounce/complaint spike and ask a deployment admin to resume the brand."
				: "Resume sending with update_brand (paused: false) when ready.",
			impact_points: drop,
		});
	}

	for (const [stream, level] of [
		["transactional", input.sending?.alert_level],
		["marketing", input.sending?.marketing_alert_level],
	] as const) {
		if (level === "paused" || level === "danger") {
			repScore -= 12;
			push({
				id: `stream_alert_${stream}`,
				severity: "critical",
				category: "reputation",
				title: `${stream === "transactional" ? "Transactional" : "Marketing"} stream alert: ${level}`,
				detail: `Mailroom's sending-limit monitor recorded "${level}" for ${stream} traffic.`,
				action: "Inspect recent bounces and complaints in get_stats and get_insights before sending further volume.",
				impact_points: 12,
			});
		} else if (level === "warning") {
			repScore -= 5;
			push({
				id: `stream_alert_${stream}`,
				severity: "warning",
				category: "reputation",
				title: `${stream === "transactional" ? "Transactional" : "Marketing"} stream near sending limits`,
				detail: `Mailroom's sending-limit monitor recorded a warning for ${stream} traffic.`,
				action: "Review recent bounce and complaint spikes in get_insights.",
				impact_points: 5,
			});
		}
	}

	if (activeDelivery) {
		const cr = activeDelivery.rates.complaint_rate ?? 0;
		if (cr >= REPUTATION_THRESHOLDS.complaintCritical) {
			repScore -= 20;
			push({
				id: "brand_complaint_critical",
				severity: "critical",
				category: "reputation",
				title: `Brand spam complaint rate critical (${pct(cr)})`,
				detail: `${activeDelivery.label} complaint rate is ${pct(cr)} (${activeDelivery.vol.complained}/${activeDelivery.vol.sent}), exceeding Google/Yahoo's 0.30% hard limit.`,
				action: "Halt marketing broadcasts immediately, enforce double opt-in on forms, and remove cold contacts.",
				impact_points: 20,
			});
		} else if (cr >= REPUTATION_THRESHOLDS.complaintWarning) {
			repScore -= 10;
			push({
				id: "brand_complaint_warning",
				severity: "warning",
				category: "reputation",
				title: `Brand spam complaint rate elevated (${pct(cr)})`,
				detail: `${activeDelivery.label} complaint rate is ${pct(cr)} (${activeDelivery.vol.complained}/${activeDelivery.vol.sent}), at or above Google/Yahoo's 0.10% warning threshold.`,
				action: "Review recent broadcast topics and frequency cap (update_organization_settings).",
				impact_points: 10,
			});
		}
	} else if (input.volume_30d.complained >= REPUTATION_THRESHOLDS.minComplaintsForLowVolume) {
		repScore -= 10;
		push({
			id: "brand_complaint_low_volume",
			severity: "warning",
			category: "reputation",
			title: "Multiple spam complaints on low-volume traffic",
			detail: `${input.volume_30d.complained} spam complaints recorded across ${input.volume_30d.sent} sends in the last 30 days.`,
			action: "Verify recipient opt-in consent and review complained addresses in list_suppressions.",
			impact_points: 10,
		});
	}

	// Escalate domain-level blocklist / Postmaster spam into brand reputation score
	if (domainDiagnostics.some((d) => d.authentication.blocklisted.length > 0)) {
		repScore -= 15;
	}
	if (
		domainDiagnostics.some(
			(d) =>
				d.postmaster?.spam_rate_7d != null &&
				d.postmaster.spam_rate_7d >= REPUTATION_THRESHOLDS.complaintCritical,
		)
	) {
		repScore -= 12;
	} else if (
		domainDiagnostics.some(
			(d) =>
				d.postmaster?.spam_rate_7d != null &&
				d.postmaster.spam_rate_7d >= REPUTATION_THRESHOLDS.complaintWarning,
		)
	) {
		repScore -= 6;
	}

	repScore = clamp(repScore, 0, 25);

	// ── Pillar 4: List Hygiene & Suppression Ratio (max 15) ──
	let hygieneScore = 15;
	const activeSuppressionRatio =
		input.suppressions.contacts_total >= REPUTATION_THRESHOLDS.minSuppressionBase
			? roundRate(input.suppressions.contacts_suppressed / input.suppressions.contacts_total)
			: null;
	const sendSuppressionRate30d =
		input.volume_30d.sent + input.volume_30d.suppressed >=
		REPUTATION_THRESHOLDS.minSuppressionBase
			? rates30d.suppression_send_rate
			: null;
	const worstSuppRatio = Math.max(activeSuppressionRatio ?? 0, sendSuppressionRate30d ?? 0);

	if (activeSuppressionRatio !== null || sendSuppressionRate30d !== null) {
		if (worstSuppRatio >= REPUTATION_THRESHOLDS.suppressionCritical) {
			hygieneScore -= 12;
			push({
				id: "suppression_ratio_critical",
				severity: "critical",
				category: "hygiene",
				title: `Very high suppression ratio (${pct(worstSuppRatio)})`,
				detail: `Active suppressions (${input.suppressions.total}, including ${input.suppressions.bounce} bounce and ${input.suppressions.complaint} complaint) represent a high share of the audience or recent send attempts.`,
				action: "Run get_engagement and clean_up_contacts to prune stale/bouncing addresses and stop targeting suppressed contacts.",
				impact_points: 12,
			});
		} else if (worstSuppRatio >= REPUTATION_THRESHOLDS.suppressionWarning) {
			hygieneScore -= 6;
			push({
				id: "suppression_ratio_warning",
				severity: "warning",
				category: "hygiene",
				title: `Elevated suppression ratio (${pct(worstSuppRatio)})`,
				detail: `Active suppressions (${input.suppressions.total}) or 30-day send-time suppressions (${input.volume_30d.suppressed}) exceed the 5.00% hygiene target.`,
				action: "Audit list hygiene with get_engagement and enable disposable address blocking via update_firewall.",
				impact_points: 6,
			});
		}
	}

	if (input.suppressions.complaint >= 5 && input.suppressions.total > 0) {
		const compShare = input.suppressions.complaint / input.suppressions.total;
		if (compShare >= 0.2) {
			hygieneScore -= 3;
			push({
				id: "complaint_suppression_share",
				severity: "warning",
				category: "hygiene",
				title: `High share of complaint-driven suppressions (${pct(compShare)})`,
				detail: `${input.suppressions.complaint} of ${input.suppressions.total} active suppressions came from spam complaints.`,
				action: "Review opt-in messaging and unsubscribe prominence across marketing templates.",
				impact_points: 3,
			});
		}
	}

	hygieneScore = clamp(hygieneScore, 0, 15);

	// Combine score
	let score = clamp(authScore + deliveryScore + repScore + hygieneScore, 0, 100);
	const hasCritical = remediations.some((r) => r.severity === "critical");
	const hasWarning = remediations.some((r) => r.severity === "warning");

	// Hard ceilings for severe live blocks so composite score never misleads.
	if (sesTenantPaused || domainDiagnostics.some((d) => d.authentication.blocklisted.length > 0)) {
		score = Math.min(score, 40);
	} else if (hasCritical) {
		score = Math.min(score, 64);
	}

	const status: HealthStatus =
		hasCritical || score < 50 ? "critical" : hasWarning || score < 80 ? "warning" : "healthy";

	if (!hasCritical && !hasWarning) {
		push({
			id: "reputation_healthy",
			severity: "ok",
			category: "reputation",
			title: "Sending reputation and domain authentication look healthy",
			detail: `All ${verifiedSending.length} verified sending domain(s), bounce/complaint rates, and suppression ratios are within healthy thresholds.`,
			action: "Keep monitoring get_reputation_health and dmarc_reports periodically.",
			impact_points: 0,
		});
	}

	return {
		brand: input.brand,
		score,
		grade: gradeFor(score),
		status,
		breakdown: {
			authentication: { score: authScore, max: 30 },
			delivery: { score: deliveryScore, max: 30 },
			reputation: { score: repScore, max: 25 },
			hygiene: { score: hygieneScore, max: 15 },
		},
		alerts: {
			brand_paused: input.sending?.paused_at
				? {
						at: input.sending.paused_at,
						by: input.sending.paused_by,
						reason: input.sending.paused_reason,
					}
				: null,
			ses_tenant_paused: sesTenantPaused,
			marketing_tenant_paused: mktTenantPaused,
			transactional_alert_level: input.sending?.alert_level ?? null,
			marketing_alert_level: input.sending?.marketing_alert_level ?? null,
			slow_delivery_recent: slowDeliveryRecent,
			slow_alerted_at: input.sending?.slow_alerted_at ?? null,
			paused_domains: domainDiagnostics.filter((d) => d.paused !== null).map((d) => d.name),
		},
		volume_7d: input.volume_7d,
		volume_30d: input.volume_30d,
		rates_7d: rates7d,
		rates_30d: rates30d,
		suppressions: {
			total: input.suppressions.total,
			bounce: input.suppressions.bounce,
			complaint: input.suppressions.complaint,
			manual: input.suppressions.manual,
			contacts_total: input.suppressions.contacts_total,
			active_ratio: activeSuppressionRatio,
			send_suppression_rate_30d: sendSuppressionRate30d,
		},
		domains: domainDiagnostics,
		remediations: sortRemediations(remediations),
	};
}

/** Combines one or more brand reports into an organization-level reputation diagnostic. */
export function buildOrgReputationReport(
	org: { id: string; slug: string; name: string },
	brands: BrandReputationReport[],
	now: number,
): OrgReputationReport {
	const score =
		brands.length === 0
			? 0
			: clamp(
					// Weight by worst brand slightly so one broken brand isn't hidden by idle brands
					Math.round(
						0.6 * (brands.reduce((s, b) => s + b.score, 0) / brands.length) +
							0.4 * Math.min(...brands.map((b) => b.score)),
					),
					0,
					100,
				);
	const status: HealthStatus = brands.some((b) => b.status === "critical")
		? "critical"
		: brands.some((b) => b.status === "warning")
			? "warning"
			: brands.length === 0
				? "critical"
				: "healthy";

	return {
		organization: org,
		evaluated_at: new Date(now).toISOString(),
		score,
		grade: gradeFor(score),
		status,
		thresholds: {
			hard_bounce_warning: REPUTATION_THRESHOLDS.hardBounceWarning,
			hard_bounce_critical: REPUTATION_THRESHOLDS.hardBounceCritical,
			soft_bounce_warning: REPUTATION_THRESHOLDS.softBounceWarning,
			soft_bounce_critical: REPUTATION_THRESHOLDS.softBounceCritical,
			complaint_warning: REPUTATION_THRESHOLDS.complaintWarning,
			complaint_critical: REPUTATION_THRESHOLDS.complaintCritical,
			suppression_warning: REPUTATION_THRESHOLDS.suppressionWarning,
			suppression_critical: REPUTATION_THRESHOLDS.suppressionCritical,
		},
		brands,
		remediations: sortRemediations(brands.flatMap((b) => b.remediations)),
	};
}
