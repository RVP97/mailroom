import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { runAutomations } from "./automations";
import { runBroadcasts } from "./broadcasts";
import { batch, db, raw, schema } from "./db";
import { retrying } from "./db/retry";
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
 * From 03:00 UTC, a turn a minute until it's done: what's past its retention (contacts' app events too). At 04:17 UTC: each verified
 * domain's DNS and blocklists (src/server/deliverability.ts). Every 6 hours (05:27 UTC…): Gmail
 * Postmaster Tools (postmaster.ts). Mondays at 14:37 UTC: the weekly digest (digest.ts). Every hour
 * (minute 23): newsletters' RSS feeds, whose new posts become issues (newsletters.ts).
 * Every minute too: older messages into the Inbox's search, until all are (message-index.ts).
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
	// The Inbox's search: what a write missed, and older messages until all are in it.
	jobs.push(import("./message-index").then((m) => m.indexTurn(scheduledTime)));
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
	if (at.getUTCHours() >= PURGE_HOURS[0] && at.getUTCHours() < PURGE_HOURS[1])
		jobs.push(purgeTurn(scheduledTime));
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
	if (!(await db.get(dueQuery(now)))) return false;
	if (kick) await kick();
	else {
		const { kickDispatcher } = await import("./dispatcher");
		await kickDispatcher();
	}
	return true;
}

/** One due email, if any: queued or scheduled, or left claimed by a dead run (each by its index). */
export const dueQuery = (now: number) =>
	sql`SELECT * FROM (SELECT id FROM emails WHERE status IN ('queued', 'scheduled') AND send_at <= ${iso(now)} LIMIT 1) UNION ALL SELECT * FROM (SELECT id FROM emails WHERE status = 'sending' AND locked_until < ${iso(now)} AND send_at IS NOT NULL LIMIT 1) LIMIT 1`;

/**
 * A send (not queued) whose Worker died between recording it and hearing back from SES: it can't
 * be known whether SES took it, so it's marked failed rather than sent twice; SES's Send event,
 * if it comes, still moves it on.
 */
async function settleInterrupted(now: number) {
	await retrying(() => settleQuery(now));
}

export function settleQuery(now: number) {
	const e = schema.emails;
	return db
		.update(e)
		.set({ status: "failed", error: "Interrupted before SES answered; check the events" })
		.where(
			and(
				// Read by the index of claims under way (few rows): the status is written out so SQLite
				// can use it, and the + keeps it off message_id's, where the whole queue is NULL.
				sql`${e.status} = 'sending'`,
				isNull(e.send_at),
				sql`+${e.message_id} IS NULL`,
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
	for (const r of rows) {
		try {
			await refresh(r.id);
		} catch (error) {
			console.error("cron: tenant refresh failed", r.id, error);
		}
	}
}

/** Rows a statement deletes at most (one touching a huge number goes over D1's limits). */
const PER_DELETE = 2000;
/** How long one cron run spends on cleanup: the rest of its minute is for sending. */
const PURGE_BUDGET_MS = 15_000;
/** The hours (UTC) the night's cleanup may run in, a turn a minute until it's done. */
const PURGE_HOURS = [3, 9] as const;

/**
 * Deletes what's older than `value`, oldest first, until none is left or `until` comes. Whether
 * all went. `via` names the rows through an index when the table has one that starts with
 * something else (each webhook's, each brand's); without it they're read in the order they came.
 */
async function deleteOlder(
	table: string,
	column: string,
	value: string,
	until: number,
	o: { via?: string; also?: string } = {},
) {
	const where = `${o.via ? `${o.via} AND ` : ""}${column} < '${value.replace(/'/g, "")}'${o.also ?? ""}`;
	for (;;) {
		if (Date.now() >= until) return false;
		const res = await db.run(
			sql.raw(
				`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where}${o.via ? "" : " ORDER BY rowid"} LIMIT ${PER_DELETE})`,
			),
		);
		if ((res.meta.changes ?? 0) < PER_DELETE) return true;
	}
}

/** The night's cleanup, a turn a minute: from where the last one stopped, until it's all done. */
export async function purgeTurn(now: number) {
	const day = iso(now).slice(0, 10);
	// Read fresh: another isolate may have taken the last turn.
	const row = await db
		.select({ value: schema.appSettings.value })
		.from(schema.appSettings)
		.where(eq(schema.appSettings.key, "purge_progress"))
		.get();
	let at: { day: string; step: number | null } = { day: "", step: 0 };
	try {
		at = row ? JSON.parse(row.value) : at;
	} catch {}
	const step = at.day === day ? at.step : 0;
	if (step === null) return null;
	const next = await purge(now, { step });
	const { setSetting } = await import("./settings");
	await setSetting("purge_progress", JSON.stringify({ day, step: next }));
	return next;
}

/**
 * Deletes what's past its retention, step by step from `step`, for up to `budgetMs`: the step to
 * go on from, or null when all are done. What an organization archives goes to R2 first and stays
 * when it can't: R2 refusing, or no bucket bound (unless ARCHIVE_EMAILS=false says no archive).
 * A step that fails is reported and left for the next night; the others still run.
 */
export async function purge(
	now: number,
	o: { step?: number; budgetMs?: number } = {},
): Promise<number | null> {
	const {
		ARCHIVED_BRANDS,
		WAITING,
		archiveBodies,
		archiveBucket,
		archivedBrands,
		archiveEmails,
		archiveOff,
	} = await import("./archive");
	const until = Date.now() + (o.budgetMs ?? PURGE_BUDGET_MS);
	const bodiesBefore = iso(now - bodyRetentionDays() * 86_400_000);
	const logsBefore = iso(now - logRetentionDays() * 86_400_000);
	const bucket = archiveBucket();
	const notArchived = archiveOff()
		? sql``
		: sql`AND e.organization_id NOT IN (${archivedBrands})`;
	const notArchivedRaw = archiveOff() ? "" : ` AND organization_id NOT IN (${ARCHIVED_BRANDS})`;

	const steps: (() => Promise<unknown>)[] = [
		async () => {
			if (!bucket) {
				if (!archiveOff() && (await db.get(sql`SELECT 1 FROM (${archivedBrands}) LIMIT 1`)))
					console.error("archive: no R2 bucket is bound, so nothing archived is deleted");
				return true;
			}
			// An email's body goes to the archive no later than the email itself does.
			return archiveBodies(
				bucket,
				bodiesBefore > logsBefore ? bodiesBefore : logsBefore,
				until,
			);
		},
		// Bodies of emails still waiting to go are kept whatever their age. A body is as old as its
		// email, whose row is quicker to read than past the body's content.
		async () => {
			for (;;) {
				if (Date.now() >= until) return false;
				const res = await db.run(
					sql`DELETE FROM email_bodies WHERE rowid IN (SELECT b.rowid FROM email_bodies b CROSS JOIN emails e WHERE e.id = b.email_id AND e.created_at < ${bodiesBefore} AND e.status NOT IN (${sql.raw(WAITING)}) ${notArchived} ORDER BY b.rowid LIMIT ${PER_DELETE})`,
				);
				if ((res.meta.changes ?? 0) < PER_DELETE) return true;
			}
		},
		// Inline images no email has used since the oldest body still kept.
		() => deleteOlder("inline_images", "last_used_at", bodiesBefore, until),
		() =>
			deleteOlder("webhook_deliveries", "created_at", logsBefore, until, {
				via: "webhook_id IN (SELECT id FROM webhooks)",
			}),
		() => (bucket ? archiveEmails(bucket, logsBefore, until) : Promise.resolve(true)),
		// Emails with their events, by each brand's index; those still waiting to go stay.
		async () => {
			for (;;) {
				if (Date.now() >= until) return false;
				const old = await db.all<{ id: string }>(
					sql`SELECT id FROM emails WHERE organization_id IN (SELECT id FROM organization WHERE ${archiveOff() ? sql`1` : sql`id NOT IN (${archivedBrands})`}) AND created_at < ${logsBefore} AND status NOT IN (${sql.raw(WAITING)}) LIMIT ${PER_DELETE}`,
				);
				if (!old.length) return true;
				const ids = JSON.stringify(old.map((r) => r.id));
				await retrying(() =>
					batch([
						raw(
							"DELETE FROM email_events WHERE email_id IN (SELECT value FROM json_each(?))",
							ids,
						),
						raw("DELETE FROM emails WHERE id IN (SELECT value FROM json_each(?))", ids),
					]),
				);
				if (old.length < PER_DELETE) return true;
			}
		},
		// Events whose email is already gone.
		() => deleteOlder("email_events", "at", logsBefore, until, { also: notArchivedRaw }),
		() => deleteOlder("dmarc_rows", "begin_at", logsBefore, until),
		() => deleteOlder("dmarc_reports", "begin_at", logsBefore, until),
		() =>
			deleteOlder(
				"api_requests",
				"created_at",
				iso(now - requestLogRetentionDays() * 86_400_000),
				until,
				{ via: "organization_id IN (SELECT id FROM organization)" },
			),
		// Test keys' emails: as long as the API's logs. One still scheduled waits for its day.
		() =>
			deleteOlder(
				"test_emails",
				"created_at",
				iso(now - requestLogRetentionDays() * 86_400_000),
				until,
				{ also: " AND status NOT IN ('queued', 'scheduled')" },
			),
		() => import("./address-checks").then((m) => m.purgeMailDomains(now)),
		() => import("./mailbox-checks").then((m) => m.purgeMailboxChecks(now)),
		() => import("./inbound").then((m) => m.purgeReceived(now)),
		() => import("./message-index").then((m) => m.sweepIndex(until)),
		() => import("./inbox-workflow").then((m) => m.purgeIdempotency(now)),
		() => import("./contact-events").then((m) => m.purgeEvents(now)),
		() => import("./portal").then((m) => m.purgePortalTokens(now)),
		() => import("./webhook-receipts").then((m) => m.purgeReceipts(now)),
		() => import("./billing-connectors").then((m) => m.purgeBillingPending(now)),
	];
	for (let i = o.step ?? 0; i < steps.length; i++) {
		if (Date.now() >= until) return i;
		try {
			if ((await steps[i]?.()) === false) return i;
		} catch (error) {
			console.error("purge: step failed, left for the next night", i, error);
		}
	}
	return null;
}
