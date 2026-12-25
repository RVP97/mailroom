import { eq, or, sql } from "drizzle-orm";
import type { Verdict } from "../lib/human";
import { providerOf } from "../lib/providers";
import { bareAddress } from "./aws/mime";
import { type SnsMessage, trustedSnsUrl, verifySns } from "./aws/sns";
import { bump, senderDomain } from "./counters";
import { batch, db, raw, schema } from "./db";
import { retrying } from "./db/retry";
import type { EmailStatus } from "./db/schema";
import { classify, humanSet, personTimes, splitCounters, sweeping, sweepStatement } from "./human";
import { markDelivered } from "./mailbox-checks";
import { brandsOfOrganization, ownAccountByTopic } from "./org-aws";
import { getSetting, setSetting } from "./settings";
import { advanceStatus } from "./status";
import { dayOf, iso } from "./time";
import { prepareEvent, type WebhookEvent } from "./webhooks";

/**
 * SES's events, through SNS to /webhooks/ses. Each one moves its email's status (never back),
 * adds to the day's counters, suppresses hard-bounced and complaining addresses and goes out to
 * the organization's webhooks. An event SNS delivers twice is applied once (its MessageId is the
 * event's id). Emails sent over SMTP (not through the API) are recorded from their first event,
 * found by their configuration set.
 */

export interface SesEvent {
	eventType?: string;
	/** Notifications set on the identity instead of a configuration set. */
	notificationType?: string;
	mail?: {
		messageId?: string;
		timestamp?: string;
		source?: string;
		destination?: string[];
		commonHeaders?: { from?: string[]; to?: string[]; cc?: string[]; subject?: string };
		tags?: Record<string, string[]>;
	};
	bounce?: {
		bounceType?: string;
		bounceSubType?: string;
		timestamp?: string;
		bouncedRecipients?: { emailAddress?: string; diagnosticCode?: string; status?: string }[];
	};
	complaint?: {
		timestamp?: string;
		complainedRecipients?: { emailAddress?: string }[];
		complaintFeedbackType?: string;
	};
	delivery?: { timestamp?: string; recipients?: string[]; smtpResponse?: string };
	/** `isBotEvent`: SES's guess ("Likely", "Unlikely"). `prefetch`: Mailroom's own tracking saw it. */
	open?: {
		timestamp?: string;
		ipAddress?: string;
		userAgent?: string;
		isBotEvent?: string;
		prefetch?: boolean;
	};
	click?: {
		timestamp?: string;
		ipAddress?: string;
		userAgent?: string;
		link?: string;
		isBotEvent?: string;
		prefetch?: boolean;
	};
	deliveryDelay?: {
		timestamp?: string;
		delayType?: string;
		delayedRecipients?: { emailAddress?: string; diagnosticCode?: string }[];
	};
	reject?: { reason?: string };
	failure?: { errorMessage?: string };
}

const TYPES: Record<string, WebhookEvent> = {
	Send: "email.sent",
	Delivery: "email.delivered",
	DeliveryDelay: "email.delivery_delayed",
	Open: "email.opened",
	Click: "email.clicked",
	Bounce: "email.bounced",
	Reject: "email.failed",
	RenderingFailure: "email.failed",
	Complaint: "email.complained",
};

const STATUS: Partial<Record<WebhookEvent, EmailStatus>> = {
	"email.sent": "sent",
	"email.delivered": "delivered",
	"email.delivery_delayed": "delivery_delayed",
	"email.bounced": "bounced",
	"email.complained": "complained",
	"email.failed": "failed",
	"email.suppressed": "suppressed",
};

export const eventKind = (e: SesEvent) => e.eventType ?? e.notificationType ?? "";

/** When the event happened (its own timestamp, else the email's). */
export function eventTime(e: SesEvent): string {
	return (
		e.bounce?.timestamp ??
		e.complaint?.timestamp ??
		e.delivery?.timestamp ??
		e.open?.timestamp ??
		e.click?.timestamp ??
		e.deliveryDelay?.timestamp ??
		e.mail?.timestamp ??
		iso()
	);
}

/** What the webhook carries beyond the email (Resend's fields). */
export function eventData(e: SesEvent): Record<string, unknown> {
	if (e.bounce) {
		const first = e.bounce.bouncedRecipients?.[0];
		return {
			bounce: {
				type: e.bounce.bounceType,
				subType: e.bounce.bounceSubType,
				message: first?.diagnosticCode ?? first?.status ?? "",
			},
			bounced_recipients: (e.bounce.bouncedRecipients ?? []).flatMap((r) =>
				r.emailAddress ? [r.emailAddress.toLowerCase()] : [],
			),
		};
	}
	if (e.click)
		return {
			click: {
				ipAddress: e.click.ipAddress,
				link: e.click.link,
				timestamp: e.click.timestamp,
				userAgent: e.click.userAgent,
			},
		};
	if (e.open)
		return {
			open: {
				ipAddress: e.open.ipAddress,
				timestamp: e.open.timestamp,
				userAgent: e.open.userAgent,
			},
		};
	if (e.reject) return { failed: { reason: e.reject.reason } };
	if (e.failure) return { failed: { reason: e.failure.errorMessage } };
	if (e.deliveryDelay)
		return {
			delay: {
				type: e.deliveryDelay.delayType,
				recipients: (e.deliveryDelay.delayedRecipients ?? []).map((r) => r.emailAddress),
			},
		};
	if (e.complaint) return { complaint: { type: e.complaint.complaintFeedbackType ?? null } };
	return {};
}

/** Who made an open or a click: a person, a machine, or nobody can tell (src/server/human.ts). */
async function madeBy(
	e: SesEvent,
	at: string,
	email: { id: string; delivered_at: string | null; sent_at: string | null },
): Promise<{ kind: "open" | "click"; verdict: Verdict } | null> {
	const it = e.click ?? e.open;
	const name = eventKind(e);
	if (!it || (name !== "Open" && name !== "Click")) return null;
	const kind = name === "Open" ? "open" : "click";
	const verdict = classify(
		{ kind, at, userAgent: it.userAgent, bot: it.isBotEvent, prefetch: it.prefetch },
		email,
	);
	if (kind === "click" && verdict.actor !== "automatic")
		if (await sweeping(email.id, e.click?.link, at))
			return { kind, verdict: { actor: "automatic", reason: "link_sweep" } };
	return { kind, verdict };
}

const firstRecipient = (e: SesEvent) =>
	e.bounce?.bouncedRecipients?.[0]?.emailAddress ??
	e.complaint?.complainedRecipients?.[0]?.emailAddress ??
	e.delivery?.recipients?.[0] ??
	e.deliveryDelay?.delayedRecipients?.[0]?.emailAddress ??
	null;

/** The email an event is about (and its organization), recording an SMTP-sent one. */
async function emailOf(e: SesEvent, now: number, brands?: string[]) {
	const messageId = e.mail?.messageId;
	const ours = e.mail?.tags?.mailroom_id?.[0];
	const em = schema.emails;
	if (ours) {
		const row = await db.select().from(em).where(eq(em.id, ours)).get();
		if (row) return row;
	}
	if (!messageId) return null;
	const known = await db.select().from(em).where(eq(em.message_id, messageId)).get();
	if (known) return known;
	// Sent over SMTP with one of our configuration sets: recorded now.
	const configurationSet = e.mail?.tags?.["ses:configuration-set"]?.[0];
	if (!configurationSet) return null;
	const owner = await db
		.select({ organization_id: schema.orgSending.organization_id })
		.from(schema.orgSending)
		.where(
			or(
				eq(schema.orgSending.configuration_set, configurationSet),
				eq(schema.orgSending.marketing_configuration_set, configurationSet),
			),
		)
		.get();
	if (!owner || (brands && !brands.includes(owner.organization_id))) return null;
	const h = e.mail?.commonHeaders ?? {};
	const id = crypto.randomUUID();
	await retrying(() =>
		db
			.insert(em)
			.values({
				id,
				organization_id: owner.organization_id,
				message_id: messageId,
				from: h.from?.[0] ?? e.mail?.source ?? "",
				to: h.to ?? e.mail?.destination ?? [],
				recipient: recipientOf(h.to ?? e.mail?.destination ?? []),
				cc: h.cc?.length ? h.cc : null,
				subject: h.subject ?? "",
				status: "sent",
				source: "smtp",
				created_at: e.mail?.timestamp ?? iso(now),
				sent_at: e.mail?.timestamp ?? iso(now),
			})
			.onConflictDoNothing(),
	);
	return (await db.select().from(em).where(eq(em.message_id, messageId)).get()) ?? null;
}

const recipientOf = (to: string[]) => (to[0] ? bareAddress(to[0]).toLowerCase() : null);

type ProviderCounter = "sent" | "delivered" | "bounced" | "complained" | "opened";

function providerCounter(
	kind: string,
	validationBlock: boolean,
	softBounce: boolean,
): ProviderCounter | null {
	if (kind === "Send") return "sent";
	if (kind === "Delivery") return "delivered";
	if (kind === "Bounce") return validationBlock || softBounce ? null : "bounced";
	if (kind === "Complaint") return "complained";
	if (kind === "Open") return "opened";
	return null;
}

/**
 * One more in the provider's counter for the day; deliveries and opens only the first time per
 * email (an email with CC/BCC or multiple recipients gets one Send event and several Delivery
 * events from SES).
 */
const bumpProvider = (
	organizationId: string,
	day: string,
	provider: string,
	counter: ProviderCounter,
	onlyIfNull?: { emailId: string; column: "delivered_at" | "opened_at" },
) =>
	onlyIfNull
		? raw(
				`INSERT INTO provider_stats (organization_id, day, provider, ${counter})
				SELECT ?1, ?2, ?3, 1 WHERE (SELECT ${onlyIfNull.column} FROM emails WHERE id = ?4) IS NULL
				ON CONFLICT (organization_id, day, provider) DO UPDATE SET ${counter} = ${counter} + 1`,
				organizationId,
				day,
				provider,
				onlyIfNull.emailId,
			)
		: raw(
				`INSERT INTO provider_stats (organization_id, day, provider, ${counter}) VALUES (?1, ?2, ?3, 1)
				ON CONFLICT (organization_id, day, provider) DO UPDATE SET ${counter} = ${counter} + 1`,
				organizationId,
				day,
				provider,
			);

export type ApplyResult = "applied" | "duplicate" | "ignored";

function isDuplicateEvent(error: unknown): boolean {
	for (let e = error, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++)
		if (e instanceof Error && /UNIQUE constraint failed: email_events\.id/i.test(e.message))
			return true;
	return false;
}

/**
 * One SES event, applied once. `brands`: the only brands it may be about (an event from an
 * organization's own account, whose owner could publish anything to its topic).
 */
export async function applySesEvent(
	e: SesEvent,
	eventId: string,
	now = Date.now(),
	o: { brands?: string[] } = {},
): Promise<ApplyResult> {
	const kind = eventKind(e);
	// Two bounces that aren't the address's fault:
	// - SES's Auto Validation held the email back (never sent; left out of SES's bounce rate);
	// - a soft bounce: SES gave up on the receiving server (full, looping, down), not the address.
	const validationBlock =
		kind === "Bounce" && e.bounce?.bounceSubType === "EmailValidationSuppressed";
	const softBounce =
		kind === "Bounce" && !validationBlock && e.bounce?.bounceType === "Transient";
	const type: WebhookEvent | undefined = validationBlock ? "email.suppressed" : TYPES[kind];
	if (!type) return "ignored";
	const email = await emailOf(e, now, o.brands);
	if (!email) return "ignored";
	if (o.brands && !o.brands.includes(email.organization_id)) return "ignored";
	const at = eventTime(e);
	const data = eventData(e);
	const made = await madeBy(e, at, email);

	const em = schema.emails;
	const org = email.organization_id;
	const day = dayOf(at);
	const from = email.from;
	// A soft bounce has its own status: never delivered, but the address isn't to blame.
	const status = softBounce ? "soft_bounced" : STATUS[type];
	const last = softBounce ? "soft_bounced" : type.slice(6);
	const set: Record<string, unknown> = {
		last_event: sql`CASE WHEN ${em.last_event_at} IS NULL OR ${at} >= ${em.last_event_at} THEN ${last} ELSE ${em.last_event} END`,
		last_event_at: sql`CASE WHEN ${em.last_event_at} IS NULL OR ${at} >= ${em.last_event_at} THEN ${at} ELSE ${em.last_event_at} END`,
	};
	if (status) set.status = advanceStatus(status);
	// SES's id for an email whose send we never heard back from (it went after all).
	if (e.mail?.messageId) set.message_id = sql`COALESCE(${em.message_id}, ${e.mail.messageId})`;
	// SES's mailbox simulator answers with made-up bounces and complaints: those tests stay out of
	// the counters, so the sending-limit alerts show what real recipients did.
	const simulated = JSON.stringify(email.to ?? "")
		.toLowerCase()
		.includes("@simulator.amazonses.com");
	const count: typeof bump = (...a) => (simulated ? [] : bump(...a));
	// The event row goes first in the batch: a duplicate id rolls back the whole transaction, so
	// counters and email state stay atomic and a transient D1 error can safely retry.
	const queries: Parameters<typeof batch>[0] = [
		db.insert(schema.emailEvents).values({
			id: eventId,
			email_id: email.id,
			organization_id: org,
			type,
			at,
			recipient: firstRecipient(e)?.toLowerCase() ?? null,
			data,
			actor: made?.verdict.actor,
			actor_reason: made?.verdict.reason,
		}),
	];
	const to = firstRecipient(e) ?? e.mail?.destination?.[0] ?? (email.to as string[])[0] ?? null;
	if (made) {
		// Clicks of the same sweep that came before it are taken back first: what follows reads them.
		if (made.kind === "click") queries.push(sweepStatement(email.id, at));
		if (!simulated)
			queries.push(
				...splitCounters(made.kind, made.verdict, {
					emailId: email.id,
					organizationId: org,
					day,
					at,
					domain: senderDomain(from),
					provider: providerOf(to),
				}),
			);
		Object.assign(set, humanSet(made.kind, made.verdict, email.id, at));
	}
	switch (kind) {
		case "Send":
			set.sent_at = sql`COALESCE(${em.sent_at}, ${at})`;
			queries.push(...count(org, day, from, "sent"));
			break;
		case "Delivery":
			queries.push(
				...count(org, day, from, "delivered", {
					emailId: email.id,
					column: "delivered_at",
				}),
			);
			set.delivered_at = sql`COALESCE(${em.delivered_at}, ${at})`;
			// The shared mailbox-check cache is everyone's: only the deployment's own SES account
			// writes to it (an organization's own account's topic is theirs to send to), and only
			// for addresses this email went to.
			if (!o.brands) {
				const sentTo = new Set(
					[email.to, email.cc, email.bcc]
						.flatMap((l) => (Array.isArray(l) ? (l as string[]) : []))
						.map((a) => (a.match(/<([^>]+)>/)?.[1] ?? a).trim().toLowerCase()),
				);
				queries.push(
					...markDelivered(
						(e.delivery?.recipients ?? []).filter((a) =>
							sentTo.has(a.trim().toLowerCase()),
						),
						at,
					),
				);
			}
			break;
		case "DeliveryDelay":
			queries.push(...count(org, day, from, "delayed"));
			break;
		case "Bounce": {
			const hard = e.bounce?.bounceType === "Permanent";
			if (hard && !validationBlock) set.bounced_at = sql`COALESCE(${em.bounced_at}, ${at})`;
			const bounceType = `${e.bounce?.bounceType ?? ""}${e.bounce?.bounceSubType ? `/${e.bounce.bounceSubType}` : ""}`;
			const bounceError =
				((data.bounce as { message?: string }).message || null)?.slice(0, 500) ?? null;
			if (hard && !validationBlock) {
				set.bounce_type = bounceType;
				set.error = bounceError;
			} else {
				// Out-of-order soft bounce or validation hold never overwrites a hard bounce's diagnostic.
				set.bounce_type = sql`CASE WHEN ${em.status} = 'bounced' THEN ${em.bounce_type} ELSE ${bounceType} END`;
				set.error = sql`CASE WHEN ${em.status} = 'bounced' THEN ${em.error} ELSE ${bounceError} END`;
			}
			queries.push(
				...count(
					org,
					day,
					from,
					validationBlock ? "suppressed" : hard ? "bounced" : "soft_bounced",
				),
			);
			if (hard)
				for (const r of e.bounce?.bouncedRecipients ?? [])
					if (r.emailAddress)
						queries.push(
							db
								.insert(schema.suppressions)
								.values({
									organization_id: org,
									address: r.emailAddress.toLowerCase(),
									reason: "bounce",
									detail: (
										r.diagnosticCode ??
										e.bounce?.bounceSubType ??
										""
									).slice(0, 300),
									email_id: email.id,
									created_at: at,
								})
								.onConflictDoNothing(),
						);
			break;
		}
		case "Complaint":
			set.complained_at = sql`COALESCE(${em.complained_at}, ${at})`;
			queries.push(...count(org, day, from, "complained"));
			for (const r of e.complaint?.complainedRecipients ?? [])
				if (r.emailAddress)
					queries.push(
						db
							.insert(schema.suppressions)
							.values({
								organization_id: org,
								address: r.emailAddress.toLowerCase(),
								reason: "complaint",
								detail: e.complaint?.complaintFeedbackType ?? null,
								email_id: email.id,
								created_at: at,
							})
							.onConflictDoNothing(),
					);
			break;
		case "Open":
			queries.push(
				...count(org, day, from, "opened", { emailId: email.id, column: "opened_at" }),
			);
			set.opened_at = sql`COALESCE(${em.opened_at}, ${at})`;
			set.open_count = sql`${em.open_count} + 1`;
			break;
		case "Click":
			queries.push(
				...count(org, day, from, "clicked", { emailId: email.id, column: "clicked_at" }),
			);
			set.clicked_at = sql`COALESCE(${em.clicked_at}, ${at})`;
			set.click_count = sql`${em.click_count} + 1`;
			break;
		case "Reject":
		case "RenderingFailure": {
			const failError = String((data.failed as { reason?: string }).reason ?? kind).slice(
				0,
				500,
			);
			set.error = sql`CASE WHEN ${em.status} IN ('bounced', 'complained') THEN ${em.error} ELSE ${failError} END`;
			queries.push(...count(org, day, from, "failed"));
			break;
		}
	}
	// By mailbox provider (Gmail, Outlook…), from the event's first recipient.
	const counter = providerCounter(kind, validationBlock, softBounce);
	if (counter && !simulated) {
		const once =
			counter === "delivered"
				? { emailId: email.id, column: "delivered_at" as const }
				: counter === "opened"
					? { emailId: email.id, column: "opened_at" as const }
					: undefined;
		queries.push(bumpProvider(org, day, providerOf(to), counter, once));
	}
	// The counters go first: the first-open/click checks read the email before it changes.
	queries.push(db.update(em).set(set).where(eq(em.id, email.id)));
	// The webhooks' deliveries are saved with the event: sent after, one that failed would be lost,
	// since SNS's next try finds the event already here.
	const told = made
		? { [made.kind]: { ...(data[made.kind] as Record<string, unknown>), ...made.verdict } }
		: data;
	const hooks = await prepareEvent(org, type, email.id, told, now, email);
	queries.push(...hooks.statements);
	try {
		await retrying(() => batch(queries));
	} catch (error) {
		if (isDuplicateEvent(error)) return "duplicate";
		throw error;
	}
	await hooks.attempt();
	// Automations that start when a person opens a broadcast (the first time) or clicks a link.
	if (
		email.broadcast_id &&
		made &&
		made.verdict.actor !== "automatic" &&
		(kind === "Click" || !personTimes(email).human_opened_at)
	) {
		const { onEngaged } = await import("./automations");
		await onEngaged(
			email as { organization_id: string; broadcast_id: string; to: string[] },
			kind === "Open" ? "opened" : "clicked",
			kind === "Click" ? (e.click?.link ?? null) : null,
			now,
		).catch((error) => console.error("automations: not started", error));
	}
	return "applied";
}

export type SnsResult = "applied" | "duplicate" | "ignored" | "confirmed" | "invalid" | "retry";

/**
 * One SNS post: its subscription's confirmation (only for our topic) or an SES event. The topic
 * is the one set up in AWS setup (app_settings.sns_topic_arn).
 */
export async function handleSns(
	m: SnsMessage,
	o: { fetcher?: typeof fetch; now?: number } = {},
): Promise<SnsResult> {
	if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.TopicArn !== "string")
		return "invalid";
	const fetcher = o.fetcher ?? fetch;
	const now = o.now ?? Date.now();
	const topic = await getSetting("sns_topic_arn");
	// Or the topic of an organization's own SES account (src/server/org-aws.ts).
	const own =
		topic && m.TopicArn === topic
			? null
			: m.TopicArn
				? ((await ownAccountByTopic(m.TopicArn)) ?? null)
				: null;
	// Or the topic of the account an organization is moving to (only its subscription, until then).
	const moving =
		!own && m.TopicArn && m.TopicArn !== topic
			? ((await db
					.select()
					.from(schema.orgAwsMoves)
					.where(eq(schema.orgAwsMoves.to_topic_arn, m.TopicArn))
					.get()) ?? null)
			: null;
	if ((!topic || m.TopicArn !== topic) && !own && !moving) return "invalid";
	const signed = await verifySns(m, fetcher);
	if (signed === "unchecked") return "retry";
	if (!signed) return "invalid";
	if (m.Type === "SubscriptionConfirmation") {
		const url = trustedSnsUrl(m.SubscribeURL);
		if (!url) return "invalid";
		let res: Response;
		try {
			res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
		} catch (error) {
			console.warn("sns: subscription confirmation failed, asking SNS to retry", error);
			return "retry";
		}
		if (!res.ok) return "retry";
		if (moving)
			await retrying(() =>
				db
					.update(schema.orgAwsMoves)
					.set({ subscription_confirmed_at: iso(now) })
					.where(eq(schema.orgAwsMoves.organization_id, moving.organization_id)),
			);
		else if (own)
			await retrying(() =>
				db
					.update(schema.orgAws)
					.set({ subscription_confirmed_at: iso(now) })
					.where(eq(schema.orgAws.organization_id, own.organization_id)),
			);
		else await setSetting("sns_subscription_confirmed_at", iso(now));
		return "confirmed";
	}
	if (m.Type !== "Notification" || moving) return "ignored";
	if (typeof m.MessageId !== "string" || !m.MessageId) return "invalid";
	let event: SesEvent & { receipt?: unknown };
	try {
		event = JSON.parse(m.Message) as SesEvent;
	} catch {
		return "ignored";
	}
	if (!event || typeof event !== "object" || Array.isArray(event)) return "ignored";
	// An organization's own account: sending events about its own brands' emails, nothing else.
	if (own) {
		if (event.notificationType === "Received") {
			const { receiveSes } = await import("./inbound");
			return receiveSes(event as never, now, { own });
		}
		if (!own.last_event_at || Date.parse(own.last_event_at) < now - 10 * 60_000)
			await retrying(() =>
				db
					.update(schema.orgAws)
					.set({ last_event_at: iso(now) })
					.where(eq(schema.orgAws.organization_id, own.organization_id)),
			);
		return applySesEvent(event, `sns:${m.MessageId}`, now, {
			brands: await brandsOfOrganization(own.organization_id),
		});
	}
	// A message SES received for one of our domains (src/server/inbound.ts).
	if (event.notificationType === "Received") {
		const { receiveSes } = await import("./inbound");
		return receiveSes(event as never, now);
	}
	const last = await getSetting("sns_last_event_at");
	if (!last || Date.parse(last) < now - 10 * 60_000)
		await setSetting("sns_last_event_at", iso(now));
	return applySesEvent(event, `sns:${m.MessageId}`, now);
}
