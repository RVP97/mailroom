import { and, desc, eq, gt, isNotNull, lt, ne, notInArray, notLike, or, sql } from "drizzle-orm";
import { explainAwsError, isSandboxRefusal } from "../lib/aws-errors";
import { sesAccountUrl } from "../lib/aws-template";
import { explainBounce } from "../lib/bounces";
import type { Permission } from "../lib/permissions";
import { SES_REGIONS } from "../lib/regions";
import {
	AWS_ITEMS,
	nextItem,
	regionLabel,
	SETUP_DETAIL,
	type SetupAction,
	type SetupItem,
	type SetupKey,
	type SetupStatus,
	type SetupVia,
	setupTitle,
	VIA_LABEL,
} from "../lib/setup";
import { type AwsConfig, getAccount, type SesAccount, SesError } from "./aws/ses";
import { AwsQueryError } from "./aws/sns";
import { defaultCredentialsError } from "./aws-health";
import { db, schema } from "./db";
import { retrying } from "./db/retry";
import { aws, awsConfigured, awsMocked, baseUrl, logRetentionDays, region } from "./env";
import { type OwnAccount, ownAccount } from "./org-aws";
import { snsEndpoint } from "./provision";
import { inScope } from "./queries";
import { reportError } from "./sentry";
import { getSetting } from "./settings";
import { iso } from "./time";
import { externalTransport } from "./transports";

/**
 * Where an organization's setup stands, from its AWS keys to its first delivered email: one list,
 * shown on Overview until that email arrives (the AWS account page keeps the AWS half) and given
 * by the MCP's setup_status. Every state is read from what's there: SES is asked, never assumed.
 */

/** Who's looking: what they may do, and whether AWS's own words are theirs to read. */
export interface SetupViewer {
	isAdmin: boolean;
	can: (p: Permission) => boolean;
}

/** AWS's error with its type, whichever API answered. */
export function awsRefusal(error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	const type =
		error instanceof SesError
			? error.type
			: error instanceof AwsQueryError
				? error.code
				: ((error as { name?: string } | null)?.name ?? "");
	return { type, message };
}

/** What went wrong with AWS and what to do, with its own words after. */
export function awsProblem(error: unknown, inRegion = region()) {
	const refusal = awsRefusal(error);
	const plain = explainAwsError(refusal, inRegion);
	return plain ? `${plain} AWS said: ${refusal.message}` : refusal.message;
}

// ── SES's own answer ──

type Answer = { ses: SesAccount | null; error: ReturnType<typeof awsRefusal> | null };
const answers = new Map<string, { value: Answer; until: number }>();
/** A page changing its range asks again within seconds; someone fixing a key, a moment later. */
const ANSWER_MS = 15_000;
/** A page never waits longer than this for SES. */
const DEADLINE_MS = 6_000;

async function askSes(a: AwsConfig): Promise<Answer> {
	const key = `${a.region}:${a.credentials.accessKeyId}`;
	const hit = answers.get(key);
	if (hit && hit.until > Date.now()) return hit.value;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let value: Answer;
	try {
		const ses = await Promise.race([
			getAccount(a),
			new Promise<never>((_, no) => {
				timer = setTimeout(() => no(new Error("Amazon SES didn't answer")), DEADLINE_MS);
			}),
		]);
		value = { ses, error: null };
	} catch (error) {
		console.error("setup: SES account not read", error);
		await reportError(error);
		value = { ses: null, error: awsRefusal(error) };
	} finally {
		clearTimeout(timer);
	}
	answers.set(key, { value, until: Date.now() + ANSWER_MS });
	return value;
}

export const forgetSesAnswers = () => answers.clear();

// ── The items ──

type Found = Pick<SetupItem, "state"> & Partial<SetupItem>;

const item = (key: SetupKey, via: SetupVia, f: Found): SetupItem => ({
	key,
	title: setupTitle(key, via),
	note: null,
	detail: null,
	error: null,
	action: null,
	ask: null,
	...f,
});

const AWS_PAGE = { kind: "page", to: "/admin" } as const;
const SENDING_SETTINGS = { kind: "page", to: "/settings", search: { tab: "sending" } } as const;

/** The AWS half: the deployment's account, or the organization's own. */
async function awsItems(own: OwnAccount | null, strayRegion: string | null) {
	const configured = own !== null || awsConfigured();
	const at = own?.region ?? region();
	const known = !!SES_REGIONS[at];
	const refusedSends = own
		? own.row.credentials_error
		: ((await defaultCredentialsError())?.message ?? null);
	const answer =
		configured && known ? await askSes(own?.aws ?? aws()) : { ses: null, error: null };
	const { ses, error } = answer;
	const keysPage: SetupAction = own
		? { ...SENDING_SETTINGS, label: "Replace the keys" }
		: { ...AWS_PAGE, hash: "aws-user", label: "See how" };

	const keys: Found = !configured
		? {
				state: "todo",
				detail: SETUP_DETAIL.keysTodo,
				action: { ...AWS_PAGE, hash: "aws-user", label: "Create the keys" },
			}
		: error
			? {
					state: "failed",
					detail:
						explainAwsError(error, at) ??
						"Amazon SES refused the call Mailroom checks its keys with.",
					error: error.message,
					action: keysPage,
				}
			: refusedSends && ses
				? {
						state: "failed",
						detail:
							explainAwsError({ type: "", message: refusedSends }, at) ??
							"The keys answer, but AWS refused them for the last email.",
						error: refusedSends,
						action: keysPage,
					}
				: ses
					? {
							state: "done",
							note: own
								? "The organization's own account"
								: await getSetting("aws_account_id"),
						}
					: { state: "blocked" };

	const regionItem: Found = !known
		? {
				state: "failed",
				note: at,
				detail: `"${at}" isn't a region with Amazon SES. Set AWS_REGION to one, like us-east-1, and deploy again.`,
				action: { kind: "page", to: "/admin", label: "See the AWS account" },
			}
		: strayRegion
			? {
					state: "failed",
					note: regionLabel(at),
					detail: `Your domain is in ${regionLabel(strayRegion)}, but AWS_REGION is ${at}. Set it back to ${strayRegion}, or remove the domain and add it again here.`,
					action: { kind: "page", to: "/domains", label: "See domains" },
				}
			: { state: ses ? "done" : "blocked", note: regionLabel(at) };

	const review = ses?.Details?.ReviewDetails?.Status;
	const access: Found = !ses
		? { state: "blocked" }
		: ses.SendingEnabled === false || ses.EnforcementStatus === "SHUTDOWN"
			? {
					state: "failed",
					detail: "AWS has paused this account's sending. Its SES page says why and how to ask for a review.",
					action: { kind: "url", url: sesAccountUrl(at), label: "Open SES" },
				}
			: ses.ProductionAccessEnabled
				? {
						state: "done",
						// -1 is SES's way to say there's no limit.
						note:
							(ses.SendQuota?.Max24HourSend ?? 0) > 0
								? `${ses.SendQuota?.Max24HourSend?.toLocaleString("en-US")} emails a day`
								: null,
					}
				: review === "PENDING"
					? {
							state: "waiting",
							detail: SETUP_DETAIL.accessWaiting,
							action: { kind: "url", url: sesAccountUrl(at), label: "Open SES" },
						}
					: review === "DENIED" || review === "FAILED"
						? {
								state: "failed",
								detail: "AWS turned down the request for production access. Reply in the support case it opened, with more about what you send and to whom.",
								action: {
									kind: "url",
									url: "https://support.console.aws.amazon.com/support/home#/case/history",
									label: "Open the case",
								},
							}
						: {
								state: "todo",
								detail: SETUP_DETAIL.accessTodo,
								action: {
									kind: "url",
									url: sesAccountUrl(at),
									label: "Request access",
								},
							};

	const topic = own ? own.topicArn : await getSetting("sns_topic_arn");
	const confirmed = own
		? own.row.subscription_confirmed_at
		: await getSetting("sns_subscription_confirmed_at");
	const url = baseUrl();
	const publicUrl = awsMocked() || /^https:\/\//.test(url);
	const run: SetupAction = own
		? { ...SENDING_SETTINGS, label: "Connect it again" }
		: { kind: "run", run: "events", label: topic ? "Set up again" : "Set up events" };
	const events: Found =
		topic && confirmed
			? { state: "done" }
			: !publicUrl
				? {
						state: "failed",
						detail: `Amazon SNS posts to this deployment's public address, but BETTER_AUTH_URL is ${url || "empty"}. Set it to the https address you open Mailroom at, then deploy again.`,
					}
				: !ses
					? { state: "blocked" }
					: topic
						? {
								state: "waiting",
								detail: SETUP_DETAIL.eventsWaiting(snsEndpoint()),
								action: run,
							}
						: {
								state: "todo",
								detail: SETUP_DETAIL.eventsTodo,
								action: run,
							};
	return { keys, region: regionItem, access, events, ses, ready: !!topic };
}

/** The AWS half alone, for the AWS account page (its viewer is the deployment's admin). */
export async function awsSetup(): Promise<SetupItem[]> {
	const found = await awsItems(null, null);
	return AWS_ITEMS.map((key) => item(key, "ses", found[key]));
}

/** An email to someone: not Mailroom's own, nor one to SES's simulator. */
const realEmail = (organizationId: string) => {
	const e = schema.emails;
	return and(
		inScope(e.organization_id, { org: organizationId }),
		ne(e.source, "system"),
		or(sql`${e.recipient} IS NULL`, notLike(e.recipient, "%@simulator.amazonses.com")),
	);
};

/** Whether a real email was ever delivered; kept once seen, since emails are deleted later. */
async function firstDelivered(organizationId: string, now: number): Promise<boolean> {
	const s = schema.orgSending;
	const row = await db
		.select({ at: s.first_delivered_at })
		.from(s)
		.where(eq(s.organization_id, organizationId))
		.get();
	if (row?.at) return true;
	const e = schema.emails;
	const email = await db
		.select({ at: e.delivered_at })
		.from(e)
		.where(and(realEmail(organizationId), isNotNull(e.delivered_at)))
		.limit(1)
		.get();
	let at = email?.at ?? null;
	if (!at) {
		// It delivered emails that were deleted since: only the day's counts are left.
		const d = schema.dailyStats;
		const before = iso(now - logRetentionDays() * 86_400_000).slice(0, 10);
		const old = await db
			.select({ day: d.day })
			.from(d)
			.where(
				and(
					inScope(d.organization_id, { org: organizationId }),
					gt(d.delivered, 0),
					lt(d.day, before),
				),
			)
			.limit(1)
			.get();
		at = old?.day ?? null;
	}
	if (!at) return false;
	const kept = { first_delivered_at: at, updated_at: iso(now) };
	// Found again next time if it isn't saved now.
	await retrying(() =>
		db
			.insert(s)
			.values({ organization_id: organizationId, ...kept })
			.onConflictDoUpdate({ target: s.organization_id, set: { first_delivered_at: at } }),
	).catch((error) => console.error("setup: first delivery not kept", error));
	return true;
}

async function domainItem(
	rows: (typeof schema.domains.$inferSelect)[],
	via: SetupVia,
	ready: boolean,
): Promise<Found> {
	const verified = rows.find((d) => d.status === "verified");
	if (verified) return { state: "done", note: verified.name };
	if (!ready) return { state: "blocked" };
	const d = rows[0];
	if (!d)
		return {
			state: "todo",
			detail: SETUP_DETAIL.domainTodo,
			action: { kind: "page", to: "/domains", label: "Add a domain" },
		};
	const action: SetupAction = {
		kind: "page",
		to: `/domains/${d.id}`,
		search: { tab: "dns" },
		label: "See the records",
	};
	if (d.status === "failed")
		return {
			state: "failed",
			note: d.name,
			detail: `SES gave up looking for ${d.name}'s DKIM records. Check them at your DNS host (some add the domain to the name on their own), then check again on its page.`,
			action,
		};
	return {
		state: "waiting",
		note: d.name,
		detail: SETUP_DETAIL.domainWaiting(d.name, via, d.in_ses),
		action,
	};
}

async function firstEmailItem(
	organizationId: string,
	domain: string | null,
	ready: boolean,
	ctx: { via: SetupVia; sandbox: boolean; eventsReady: boolean },
): Promise<Found> {
	if (!domain || !ready) return { state: "blocked" };
	const e = schema.emails;
	const last = await db
		.select({
			to: e.recipient,
			status: e.status,
			error: e.error,
			bounce_type: e.bounce_type,
			created_at: e.created_at,
		})
		.from(e)
		.where(and(realEmail(organizationId), notInArray(e.status, ["scheduled", "canceled"])))
		.orderBy(desc(e.created_at))
		.limit(1)
		.get();
	const action: SetupAction = {
		kind: "test",
		from: `test@${domain}`,
		label: last ? "Send another" : "Email me a test",
	};
	if (!last)
		return {
			state: "todo",
			detail: SETUP_DETAIL.firstEmailTodo(domain, ctx.sandbox),
			action,
		};
	if (last.status === "queued" || last.status === "sending")
		return {
			state: last.error ? "failed" : "waiting",
			detail: last.error
				? `The email to ${last.to} is waiting: sending is refused for now. It goes out by itself once that's fixed.`
				: `The email to ${last.to} is about to go out.`,
			error: last.error,
			action,
		};
	if (last.status === "sent" || last.status === "delivery_delayed")
		return {
			state: "waiting",
			detail: ctx.eventsReady
				? SETUP_DETAIL.firstEmailWaiting(last.to ?? "")
				: `The email to ${last.to} left. To hear it was delivered, Mailroom needs ${
						ctx.via === "ses" ? "the events" : `${VIA_LABEL[ctx.via]}'s webhook`
					} set up above.`,
			action,
		};
	if (last.status === "bounced" || last.status === "soft_bounced")
		return {
			state: "failed",
			detail: `The email to ${last.to} came back. ${explainBounce({ type: last.bounce_type, message: last.error, recipient: last.to }).sentence}`,
			error: last.error,
			action,
		};
	if (last.status === "suppressed")
		return {
			state: "failed",
			detail: `Nothing was sent to ${last.to}: it's on the suppression list, unsubscribed or blocked. Try another address.`,
			error: last.error,
			action,
		};
	return {
		state: "failed",
		detail:
			last.error && isSandboxRefusal(last.error)
				? `SES is in the sandbox and ${last.to} isn't verified there. Verify it in the SES console, or wait for production access.`
				: `The email to ${last.to} wasn't sent.`,
		error: last.error,
		action,
	};
}

/** The words for someone who can't do an item themselves, or null when they can. */
function askWhom(key: SetupKey, who: SetupViewer, own: boolean): string | null {
	const aws = (AWS_ITEMS as readonly string[]).includes(key);
	if (aws && !own) return who.isAdmin ? null : "This deployment's admins can do this.";
	const need: Permission =
		aws || key === "provider" || key === "webhook"
			? "settings:manage"
			: key === "first_email"
				? "broadcasts:send"
				: "domains:manage";
	return who.can(need) ? null : "Someone with more access in your organization can do this.";
}

const NOTHING = { items: [], next: null, can_skip_aws: false };

/** An organization's setup, as this person sees it. */
export async function setupStatus(
	organizationId: string,
	who: SetupViewer,
	now = Date.now(),
): Promise<SetupStatus> {
	const [done, transport, own] = await Promise.all([
		firstDelivered(organizationId, now),
		externalTransport(organizationId),
		ownAccount(organizationId),
	]);
	const via: SetupVia = transport?.provider ?? "ses";
	if (done) return { done, via, ...NOTHING };

	const [domains, brands] = await Promise.all([
		db
			.select()
			.from(schema.domains)
			.where(
				and(
					inScope(schema.domains.organization_id, { org: organizationId }),
					eq(schema.domains.sending, true),
				),
			)
			.orderBy(desc(schema.domains.created_at)),
		db
			.select({
				id: schema.orgSending.organization_id,
				status: schema.orgSending.status,
				error: schema.orgSending.last_error,
			})
			.from(schema.orgSending)
			.where(inScope(schema.orgSending.organization_id, { org: organizationId })),
	]);
	const ready = brands.some((b) => b.status === "ready");
	const found: [SetupKey, Found][] = [];
	let sandbox = false;
	let eventsReady: boolean;
	let canSetUp: boolean;
	if (transport) {
		const { row } = transport;
		const name = VIA_LABEL[via];
		eventsReady = !!row.webhook_secret_encrypted;
		canSetUp = true;
		found.push([
			"provider",
			row.error
				? {
						state: "failed",
						detail: `${name} is refusing to send. Emails wait up to 3 days and go out once it's fixed.`,
						error: row.error,
						action: {
							...SENDING_SETTINGS,
							hash: "email-transport",
							label: "Check the key",
						},
					}
				: { state: "done", note: `Key ${row.api_key_hint}` },
		]);
		found.push([
			"webhook",
			eventsReady
				? { state: "done" }
				: {
						state: "todo",
						detail: SETUP_DETAIL.webhookTodo(via),
						action: {
							...SENDING_SETTINGS,
							hash: "email-transport",
							label: "Add the webhook",
						},
					},
		]);
	} else {
		const current = own?.region ?? region();
		const stray = domains.find((d) => d.in_ses && d.region !== current)?.region ?? null;
		const a = await awsItems(own, stray);
		for (const key of AWS_ITEMS) found.push([key, a[key]]);
		sandbox = !!a.ses && !a.ses.ProductionAccessEnabled;
		eventsReady = a.events.state === "done";
		canSetUp = a.ready && !!a.ses;
	}
	const failed = brands.find((b) => b.id === organizationId && b.status === "error");
	const setUp: SetupAction = { kind: "run", run: "sending", label: "Set up sending" };
	found.push([
		"sending",
		ready
			? { state: "done" }
			: !canSetUp
				? { state: "blocked" }
				: failed?.error
					? {
							state: "failed",
							detail:
								explainAwsError(
									{ type: "", message: failed.error },
									own?.region ?? region(),
								) ?? "AWS stopped the setup halfway. It's safe to run again.",
							error: failed.error,
							action: { ...setUp, label: "Try again" },
						}
					: {
							state: "todo",
							detail: SETUP_DETAIL.sendingTodo,
							action: setUp,
						},
	]);
	found.push(["domain", await domainItem(domains, via, ready)]);
	const verified = domains.find((d) => d.status === "verified")?.name ?? null;
	found.push([
		"first_email",
		await firstEmailItem(organizationId, verified, ready, { via, sandbox, eventsReady }),
	]);

	const items = found.map(([key, f]) => {
		const i = item(key, via, f);
		if (i.state === "done" || i.state === "blocked") return hideAccount(i, who, own);
		const ask = askWhom(key, who, !!own);
		if (!ask) return i;
		// AWS's words name the account and its user: for whoever runs it.
		return { ...i, action: null, error: null, ask };
	});
	return {
		done: false,
		via,
		items,
		next: nextItem(items),
		can_skip_aws:
			!transport &&
			who.can("settings:manage") &&
			found.some(
				([k, f]) =>
					k !== "region" &&
					(AWS_ITEMS as readonly string[]).includes(k) &&
					f.state !== "done",
			),
	};
}

/** The AWS account's number is only the deployment's admins'. */
const hideAccount = (i: SetupItem, who: SetupViewer, own: OwnAccount | null): SetupItem =>
	i.key === "keys" && !who.isAdmin && !own ? { ...i, note: null } : i;
