import { and, eq, gte, lte, type SQL, sql } from "drizzle-orm";
import type { ActorReason, Verdict } from "../lib/human";
import { db, raw, schema } from "./db";
import { iso } from "./time";

/**
 * Whether a person or a machine opened or clicked.
 *
 * Where opens and clicks come from, and what each one carries:
 * - Mailroom's own links and image (src/server/tracking.ts), for every transport: the user agent,
 *   the IP, the time and the request's headers. A HEAD request is never recorded.
 * - Amazon SES's events, on deployments and accounts where SES still tracks: the user agent, the
 *   IP, the time and `isBotEvent`, SES's own guess (Likely or Unlikely).
 *   https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html
 * - Resend and Postmark: none. Mailroom turns their tracking off and ignores their events.
 *
 * The rules, in order, with what each rests on and where it stops:
 * - apple_privacy: the user agent is exactly "Mozilla/5.0", which is how Apple Mail Privacy
 *   Protection's proxy asks (Mailgun and Oracle document it; Apple doesn't). It loads the images of
 *   every email whether or not it's read, then serves the real view from its own cache. So this
 *   open is a machine's, and a real one can't be seen: never read it as "didn't open". A few other
 *   apps send the same text.
 * - gmail_prefetch: the one user agent Gmail's prefetch uses (published by SparkPost and GMass). It
 *   runs when Gmail is open as the email arrives. Google could change it at any time.
 * - gmail_proxy: GoogleImageProxy, which asks when the email is shown (SparkPost, Litmus and a 2025
 *   USENIX Security study tell it apart from the prefetch). Google keeps the image, so later views
 *   often don't reach us: it's good for "opened", not for how many times.
 * - prefetch: the browser says so (Sec-Purpose, Purpose or X-Moz). Mailroom's own tracking only.
 * - ses_bot: SES says Likely. Its "Unlikely" proves nothing here: SES doesn't say how it decides.
 * - before_delivery: before the recipient's server took the email, so nobody could have it yet.
 * - scanner: scripts and crawlers that say what they are. Most security scanners (Safe Links,
 *   Barracuda, Mimecast, Proofpoint) pass as a normal browser, so timing catches those instead.
 * - too_fast: a click within 3 seconds of delivery. An open that fast is only "unknown", since the
 *   inbox may have been on screen.
 * - link_sweep: 3 different links of one email within 10 seconds, however slow the scanner started.
 *   Clicks from the same sweep already counted as a person's are taken back.
 * What gets through: a scanner that waits and follows one or two links looks like a person.
 *
 * Not used: a hidden link only machines would follow. Hidden links are a spam signal of their own,
 * screen readers and keyboards reach them, and email apps drop the attributes that would prevent it.
 * Nor the IP's network: people behind company security products leave from the same data centers.
 */

export const TOO_FAST_MS = 3_000;
export const SOON_MS = 10_000;
export const SWEEP_LINKS = 3;
export const SWEEP_MS = 10_000;

const APPLE_PRIVACY = "Mozilla/5.0";
const GMAIL_PREFETCH =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/42.0.2311.135 Safari/537.36 Edge/12.246 Mozilla/5.0";
/** Scripts, crawlers and link previews, by the name they give ("bot" alone is also a phone brand's). */
const SCANNERS =
	/\b(curl|wget|python-requests|python-urllib|aiohttp|go-http-client|libwww-perl|java|node-fetch|axios)\/|headlesschrome|phantomjs|(google|bing|yandex|slack|twitter|telegram|discord|linkedin|apple|petal|semrush|ahrefs)bot|crawler|spider|facebookexternalhit|barracuda|proofpoint|mimecast/i;
const MAIL_APPS =
	/Microsoft Outlook|ms-office|MSOffice|Outlook-iOS|Outlook-Android|Thunderbird|\((iPhone|iPad|Macintosh)[^)]*\) AppleWebKit(?!.*(Safari|Chrome))/i;
const BROWSER = /^Mozilla\/5\.0 \([^)]+\) \S+/;

/** What an open or a click tells about itself. */
export interface Evidence {
	kind: "open" | "click";
	/** When it happened (ISO). */
	at: string;
	userAgent?: string | null;
	/** SES's isBotEvent. */
	bot?: string | null;
	/** The request said it was loading ahead of time. */
	prefetch?: boolean;
}

/** Decides from the event and its email alone; a sweep of links takes the other clicks (sweeping). */
export function classify(
	e: Evidence,
	email: { delivered_at: string | null; sent_at: string | null },
): Verdict {
	const ua = e.userAgent?.trim() ?? "";
	const automatic = (reason: ActorReason): Verdict => ({ actor: "automatic", reason });
	const person = (reason: ActorReason): Verdict => ({ actor: "person", reason });
	const unknown = (reason: ActorReason): Verdict => ({ actor: "unknown", reason });

	if (e.kind === "open" && ua === APPLE_PRIVACY) return automatic("apple_privacy");
	if (ua === GMAIL_PREFETCH) return automatic("gmail_prefetch");
	if (e.prefetch) return automatic("prefetch");
	if (e.bot?.toLowerCase() === "likely") return automatic("ses_bot");
	const at = Date.parse(e.at);
	if (email.delivered_at && at < Date.parse(email.delivered_at))
		return automatic("before_delivery");
	if (SCANNERS.test(ua)) return automatic("scanner");
	// Without the delivery's event yet, from when it was sent, which came before.
	const since = at - Date.parse(email.delivered_at ?? email.sent_at ?? "");
	if (e.kind === "click" && since <= TOO_FAST_MS) return automatic("too_fast");
	if (since <= (e.kind === "click" ? SOON_MS : TOO_FAST_MS)) return unknown("soon");
	if (!ua) return unknown("no_agent");
	if (e.kind === "click") return BROWSER.test(ua) ? person("browser") : unknown("unrecognized");
	if (/GoogleImageProxy/i.test(ua)) return person("gmail_proxy");
	if (/YahooMailProxy/i.test(ua)) return unknown("mail_proxy");
	if (MAIL_APPS.test(ua)) return person("mail_app");
	return BROWSER.test(ua) ? person("browser") : unknown("unrecognized");
}

const around = (at: string): [string, string] => [
	iso(Date.parse(at) - SWEEP_MS),
	iso(Date.parse(at) + SWEEP_MS),
];

/**
 * Whether this click is one more of a sweep, from the clicks already kept. Clicks that arrive at
 * the same instant don't see each other here; sweepStatement settles those inside the batch.
 */
export async function sweeping(emailId: string, link: string | undefined, at: string) {
	const ev = schema.emailEvents;
	const [from, to] = around(at);
	const rows = await db
		.select({ link: sql<string | null>`json_extract(${ev.data}, '$.click.link')` })
		.from(ev)
		.where(
			and(
				eq(ev.email_id, emailId),
				gte(ev.at, from),
				lte(ev.at, to),
				eq(ev.type, "email.clicked"),
			),
		)
		.limit(50);
	return new Set([...rows.map((r) => r.link), link].filter(Boolean)).size >= SWEEP_LINKS;
}

/** After the click's row is in: with enough different links around it, they were all the sweep's. */
export function sweepStatement(emailId: string, at: string) {
	const [from, to] = around(at);
	return raw(
		`UPDATE email_events SET actor = 'automatic', actor_reason = 'link_sweep'
		WHERE email_id = ?1 AND at BETWEEN ?2 AND ?3 AND type = 'email.clicked' AND actor IN ('person', 'unknown')
			AND (SELECT COUNT(DISTINCT json_extract(data, '$.click.link')) FROM email_events
				WHERE email_id = ?1 AND at BETWEEN ?2 AND ?3 AND type = 'email.clicked') >= ${SWEEP_LINKS}`,
		emailId,
		from,
		to,
	);
}

// ── Reading: which opens and clicks to count ───────────────────────────────

const e = schema.emails;

/**
 * SQL over `emails`: when a person opened it, or clicked a link in it (null: nobody did, as far as
 * anyone can tell). Emails from before the split have no automatic ones, so theirs is opened_at,
 * as always.
 *
 * Use these to say someone did open or click: rates, A/B winners, scores, revenue's credit, an
 * automation's «opened the last email». To say someone did NOT open (cold contacts, resending to
 * those who didn't open), keep opened_at: Apple's proxy hides whether a person read it.
 */
export const openedByPerson = sql<
	string | null
>`(CASE WHEN ${e.auto_open_count} = 0 THEN ${e.opened_at} ELSE ${e.human_opened_at} END)`;
export const clickedByPerson = sql<
	string | null
>`(CASE WHEN ${e.auto_click_count} = 0 THEN ${e.clicked_at} ELSE ${e.human_clicked_at} END)`;

/** The same as openedByPerson and clickedByPerson, for hand-written SQL reading only `emails`. */
export const OPENED_BY_PERSON =
	"(CASE WHEN auto_open_count = 0 THEN opened_at ELSE human_opened_at END)";
export const CLICKED_BY_PERSON =
	"(CASE WHEN auto_click_count = 0 THEN clicked_at ELSE human_clicked_at END)";

/** Of a group of emails: how many people opened and clicked, next to how many were at all. */
export const HUMAN_COUNTS = {
	human_opened: sql<number>`COUNT(${openedByPerson})`,
	human_clicked: sql<number>`COUNT(${clickedByPerson})`,
};

/** The same for a row already read. */
export const personTimes = (r: {
	opened_at: string | null;
	clicked_at: string | null;
	auto_open_count: number;
	auto_click_count: number;
	human_opened_at: string | null;
	human_clicked_at: string | null;
}) => ({
	human_opened_at: r.auto_open_count ? r.human_opened_at : r.opened_at,
	human_clicked_at: r.auto_click_count ? r.human_clicked_at : r.clicked_at,
});

// ── Writing: an event's part of the batch ──────────────────────────────────

const COLUMNS = {
	open: {
		first: "opened_at",
		human: "human_opened_at",
		auto: "auto_open_count",
		counter: "auto_opened",
		person: OPENED_BY_PERSON,
	},
	click: {
		first: "clicked_at",
		human: "human_clicked_at",
		auto: "auto_click_count",
		counter: "auto_clicked",
		person: CLICKED_BY_PERSON,
	},
} as const;

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** The email's first open or click by a person once this event is in (its row already is). */
function after(kind: "open" | "click", v: Verdict, emailId: string, when: string) {
	const c = COLUMNS[kind];
	// It goes in the statement's text: rebuilt from its date, whatever the event said.
	const at = iso(Date.parse(when));
	const simple = v.actor === "automatic" ? c.person : `COALESCE(${c.person}, ${quote(at)})`;
	if (kind === "open")
		return { human: simple, auto: `${c.auto} + ${+(v.actor === "automatic")}` };
	// A sweep takes back clicks already counted, so both are read from the clicks themselves.
	const [from, to] = around(at);
	const id = quote(emailId);
	const swept = `EXISTS (SELECT 1 FROM email_events WHERE email_id = ${id} AND at BETWEEN ${quote(from)} AND ${quote(to)} AND actor_reason = 'link_sweep')`;
	const clicks = `FROM email_events WHERE email_id = ${id} AND type = 'email.clicked' AND actor`;
	return {
		human: `CASE WHEN ${swept} THEN (SELECT MIN(at) ${clicks} IS NOT 'automatic') ELSE ${simple} END`,
		auto: `CASE WHEN ${swept} THEN (SELECT COUNT(*) ${clicks} = 'automatic') ELSE ${c.auto} + ${+(v.actor === "automatic")} END`,
	};
}

/** What the event changes in its email's row. */
export function humanSet(
	kind: "open" | "click",
	v: Verdict,
	emailId: string,
	at: string,
): Record<string, SQL> {
	const c = COLUMNS[kind];
	const next = after(kind, v, emailId, at);
	return { [c.human]: sql.raw(next.human), [c.auto]: sql.raw(next.auto) };
}

/**
 * The day's auto_opened or auto_clicked, before the email's row changes: opened grows with an
 * email's first open, whoever made it, and this keeps opened - auto_opened at the emails first
 * opened by a person that day. So an email a machine opened on Monday and a person on Tuesday adds
 * 1 on Monday and takes 1 off on Tuesday (below 0 if need be), and days from before stay as they
 * were.
 */
export function splitCounters(
	kind: "open" | "click",
	v: Verdict,
	o: {
		emailId: string;
		organizationId: string;
		day: string;
		at: string;
		domain: string;
		provider: string;
	},
) {
	const c = COLUMNS[kind];
	const next = after(kind, v, o.emailId, o.at).human;
	const upsert = (table: string, key: string | null, value: string) =>
		raw(
			`INSERT INTO ${table} (organization_id, day, ${key ? `${key}, ` : ""}${c.counter})
			SELECT ?1, ?2, ${key ? "?4, " : ""}change FROM (
				SELECT (${c.first} IS NULL) - ((${next}) IS NOT NULL) + (${c.person} IS NOT NULL) AS change
				FROM emails WHERE id = ?3
			) WHERE change <> 0
			ON CONFLICT (organization_id, day${key ? `, ${key}` : ""}) DO UPDATE SET ${c.counter} = ${c.counter} + excluded.${c.counter}`,
			o.organizationId,
			o.day,
			o.emailId,
			...(key ? [value] : []),
		);
	return [
		upsert("daily_stats", null, ""),
		...(o.domain ? [upsert("domain_stats", "domain", o.domain)] : []),
		// Providers have no clicks.
		...(kind === "open" ? [upsert("provider_stats", "provider", o.provider)] : []),
	];
}

/** SQL over a counters table: its people's opens and clicks, next to all of them. */
export const humanSums = (
	s: Pick<
		typeof schema.dailyStats | typeof schema.domainStats,
		"opened" | "clicked" | "auto_opened" | "auto_clicked"
	>,
) => ({
	human_opened: sql<number>`SUM(${s.opened} - ${s.auto_opened})`,
	human_clicked: sql<number>`SUM(${s.clicked} - ${s.auto_clicked})`,
});
