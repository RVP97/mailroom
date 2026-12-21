import { and, eq, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { runAutomations } from "./automations";
import { runBroadcasts } from "./broadcasts";
import { db, schema } from "./db";
import { awsConfigured, bodyRetentionDays, logRetentionDays, requestLogRetentionDays } from "./env";
import { iso } from "./time";
import { retryDueDeliveries } from "./webhooks";

/**
 * Every minute: wake the Dispatcher only when due emails exist (scheduled/queued/stuck), queue
 * broadcasts' next contacts, move automations on, settle sends that died mid-way and retry
 * webhook deliveries, and website chats' emails (the team's notifications, visitors' replies).
 * Every 5 minutes: domains still being verified, SES's status of stale tenants (checked at most
 * every 45 min), tracking hosts waiting for their CNAME and, until it's done once, moving open and
 * click tracking from SES to Mailroom, and receiving domains whose MX doesn't point at SES yet.
 * Every hour (minute 7): bounce and complaint alerts, domains to pause for mailing addresses that
 * don't exist (auto-pause.ts), brands whose emails take long to arrive (slow-delivery.ts), and the
 * firewall's list of throwaway domains (at 04:07 UTC, or whenever it's empty).
 * At 03:00 UTC: what's past its retention (contacts' app events too). At 04:17 UTC: each verified
 * domain's DNS and blocklists (src/server/deliverability.ts). Every 6 hours (05:27 UTC…): Gmail
 * Postmaster Tools (postmaster.ts). Mondays at 14:37 UTC: the weekly digest (digest.ts). Every hour
 * (minute 23): newsletters' RSS feeds, whose new posts become issues (newsletters.ts).
 * Organizations' own SES accounts (org-aws-manage.ts): moves every 5 minutes, send rates hourly
 * (minute 7).
 */
export async function runCron(scheduledTime: number) {
	const at = new Date(scheduledTime);
	const minute = at.getUTCMinutes();
	const jobs: Promise<unknown>[] = [
		kickDispatcherIfDue(scheduledTime),
		settleInterrupted(scheduledTime),
		retryDueDeliveries(scheduledTime),
		runBroadcasts(scheduledTime),
		runAutomations(scheduledTime),
		// Test keys' emails that are due (src/server/test-mode.ts).
		import("./test-mode").then((m) => m.settleTestEmails(scheduledTime)),
		// Website chats: the team's email about new messages, and the team's replies to
		// visitors who left (src/server/chat.ts).
		import("./chat").then(async (m) => {
			await m.notifyTeam(scheduledTime);
			await m.emailVisitors(scheduledTime);
		}),
		// Inboxes' workflow: snoozed conversations whose time came, SLA warnings and breaches,
		// and satisfaction surveys for what was resolved (src/server/inbox-workflow.ts).
		import("./inbox-workflow").then(async (m) => {
			await m.wakeSnoozed(scheduledTime);
			await m.checkSla(scheduledTime);
			if (minute % 5 === 0) await m.sendSurveys(scheduledTime);
		}),
	];
	if (awsConfigured() && minute % 5 === 0)
		jobs.push(
			import("./provision").then((m) =>
				Promise.all([
					m.checkPendingDomains(scheduledTime),
					refreshTenants(scheduledTime, m.refreshTenantStatus),
					m.syncEventDestinations(),
				]),
			),
			import("./tracking").then((m) => m.checkPendingTrackingHosts()),
			import("./inbound").then((m) => m.checkPendingReceiving()),
		);
	// Organizations' own SES accounts: moves waiting on their domains, and each account's rate.
	if (minute % 5 === 0)
		jobs.push(import("./org-aws-manage").then((m) => m.checkMoves(scheduledTime)));
	// Live segments: who matches their rules now (src/server/live-segments.ts).
	if (minute % 5 === 2)
		jobs.push(import("./live-segments").then((m) => m.refreshLiveSegments(scheduledTime)));
	if (minute === 7) jobs.push(import("./org-aws-manage").then((m) => m.refreshOwnAccounts()));
	if (minute === 7)
		jobs.push(
			import("./alerts").then((m) => m.checkAlerts(scheduledTime)),
			import("./firewall").then((m) => m.refreshDisposableIfDue(scheduledTime)),
			import("./auto-pause").then((m) => m.checkUnknownRecipients(scheduledTime)),
			import("./slow-delivery").then((m) => m.checkSlowDelivery(scheduledTime)),
		);
	if (minute === 23) jobs.push(import("./newsletters").then((m) => m.runFeeds(scheduledTime)));
	// A newer Mailroom release that fixes a security problem: the admins are emailed once
	// (src/server/updates.ts; GitHub is asked at most once a day).
	if (minute === 41) jobs.push(import("./updates").then((m) => m.alertSecurityUpdate()));
	if (at.getUTCHours() === 3 && minute === 0) jobs.push(purge(scheduledTime));
	if (at.getUTCHours() === 4 && minute === 17)
		jobs.push(import("./deliverability").then((m) => m.runDeliverabilityWatch(scheduledTime)));
	// Automations on dates (birthdays, trials ending) and on contacts who stopped engaging: once a
	// day, in the morning in the Americas.
	if (at.getUTCHours() === 15 && minute === 13)
		jobs.push(import("./automations").then((m) => m.runDailyTriggers(scheduledTime)));
	if (at.getUTCHours() % 6 === 5 && minute === 27)
		jobs.push(import("./postmaster").then((m) => m.syncPostmaster(scheduledTime)));
	if (at.getUTCDay() === 1 && at.getUTCHours() === 14 && minute === 37)
		jobs.push(import("./digest").then((m) => m.runWeeklyDigest(scheduledTime)));
	const results = await Promise.allSettled(jobs);
	for (const r of results)
		if (r.status === "rejected") console.error("cron: job failed", r.reason);
}

/**
 * Safety net for queued/scheduled/stuck emails: only wakes the Dispatcher DO when D1 actually has
 * a due email, avoiding 1,440 idle DO alarms per day when the queue is empty.
 */
export async function kickDispatcherIfDue(now: number, kick?: () => Promise<void>) {
	const e = schema.emails;
	const due = await db
		.select({ id: e.id })
		.from(e)
		.where(
			and(
				or(
					sql`${e.status} IN ('queued', 'scheduled')`,
					sql`${e.status} = 'sending' AND ${e.locked_until} < ${iso(now)}`,
				),
				isNotNull(e.send_at),
				lte(e.send_at, iso(now)),
			),
		)
		.limit(1)
		.get();
	if (!due) return false;
	if (kick) await kick();
	else {
		const { kickDispatcher } = await import("./dispatcher");
		await kickDispatcher();
	}
	return true;
}

/**
 * A send (not queued) whose Worker died between recording it and hearing back from SES: it can't
 * be known whether SES took it, so it's marked failed rather than sent twice; SES's Send event,
 * if it comes, still moves it on.
 */
async function settleInterrupted(now: number) {
	const e = schema.emails;
	await db
		.update(e)
		.set({ status: "failed", error: "Interrupted before SES answered; check the events" })
		.where(
			and(
				eq(e.status, "sending"),
				isNull(e.send_at),
				isNull(e.message_id),
				lt(e.created_at, iso(now - 10 * 60_000)),
			),
		);
}

/** Tenants per run: each is one call to SES and one write. */
const TENANTS_PER_RUN = 100;
/**
 * How long a tenant's SES status stays fresh before re-checking (45 min leaves three 5-minute
 * retry windows before provision.ts's 60-minute stale-status alert threshold).
 */
const TENANT_REFRESH_MS = 45 * 60_000;

export async function refreshTenants(
	now: number,
	refresh: (organizationId: string) => Promise<unknown>,
) {
	const s = schema.orgSending;
	const staleBefore = iso(now - TENANT_REFRESH_MS);
	const rows = await db
		.select({ id: s.organization_id })
		.from(s)
		.where(
			and(
				eq(s.status, "ready"),
				or(isNull(s.tenant_checked_at), lt(s.tenant_checked_at, staleBefore)),
			),
		)
		.orderBy(sql`${s.tenant_checked_at} IS NOT NULL, ${s.tenant_checked_at}`)
		.limit(TENANTS_PER_RUN);
	for (const r of rows) await refresh(r.id);
}

/** Deletes in chunks (a statement touching a huge number of rows goes over D1's limits). */
async function deleteInChunks(table: string, where: string, value: string, rounds = 8, also = "") {
	for (let i = 0; i < rounds; i++) {
		const res = await db.run(
			sql.raw(
				`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} < '${value.replace(/'/g, "")}'${also} LIMIT 2000)`,
			),
		);
		if (!res.meta.changes || res.meta.changes < 2000) return;
	}
}

export async function purge(now: number) {
	const { ARCHIVED_BRANDS, archiveBodies, archiveBucket, archivedBrands, archiveEmails } =
		await import("./archive");
	const bodiesBefore = iso(now - bodyRetentionDays() * 86_400_000);
	const logsBefore = iso(now - logRetentionDays() * 86_400_000);
	// Organizations that turned the archive on: their rows go to R2 first (and stay when R2
	// fails); everyone else's are only deleted.
	const bucket = archiveBucket();
	const notArchived = bucket ? sql`AND e.organization_id NOT IN (${archivedBrands})` : sql``;
	const notArchivedRaw = bucket ? ` AND organization_id NOT IN (${ARCHIVED_BRANDS})` : "";
	if (bucket)
		await archiveBodies(bucket, bodiesBefore).catch((error) =>
			console.error("archive: bodies not archived (kept for now)", error),
		);
	// Bodies of emails still waiting to go are kept whatever their age.
	for (let i = 0; i < 25; i++) {
		const res = await db.run(
			sql`DELETE FROM email_bodies WHERE rowid IN (SELECT b.rowid FROM email_bodies b JOIN emails e ON e.id = b.email_id WHERE b.created_at < ${bodiesBefore} AND e.status NOT IN ('queued', 'scheduled', 'sending') ${notArchived} LIMIT 2000)`,
		);
		if (!res.meta.changes || res.meta.changes < 2000) break;
	}
	// Inline images no email has used since the oldest body still kept.
	await deleteInChunks("inline_images", "last_used_at", bodiesBefore);
	await deleteInChunks("webhook_deliveries", "created_at", logsBefore);
	if (bucket)
		await archiveEmails(bucket, logsBefore).catch((error) =>
			console.error("archive: emails not archived (kept for now)", error),
		);
	await deleteInChunks("email_events", "at", logsBefore, 8, notArchivedRaw);
	await deleteInChunks("emails", "created_at", logsBefore, 8, notArchivedRaw);
	// Test keys' emails: as long as the API's logs. One still scheduled waits for its day.
	await deleteInChunks(
		"test_emails",
		"created_at",
		iso(now - requestLogRetentionDays() * 86_400_000),
		8,
		" AND status NOT IN ('queued', 'scheduled')",
	);
	await deleteInChunks("dmarc_rows", "begin_at", logsBefore);
	await deleteInChunks("dmarc_reports", "begin_at", logsBefore);
	await deleteInChunks(
		"api_requests",
		"created_at",
		iso(now - requestLogRetentionDays() * 86_400_000),
	);
	await import("./address-checks").then((m) => m.purgeMailDomains(now));
	await import("./mailbox-checks").then((m) => m.purgeMailboxChecks(now));
	await import("./inbound").then((m) => m.purgeReceived(now));
	await import("./inbox-workflow").then((m) => m.purgeIdempotency(now));
	await import("./contact-events").then((m) => m.purgeEvents(now));
}
