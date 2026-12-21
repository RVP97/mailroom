/**
 * Who made an open or a click, as the dashboard, the API, webhooks and the MCP say it. How it's
 * decided is in src/server/human.ts.
 *
 * - person: it came the way a person's does (an email app showing the message, a browser).
 * - automatic: a machine made it. It says nothing about whether the person read the email too.
 * - unknown: nothing tells which. It's counted with people's, as every open was before.
 */
export type Actor = "person" | "automatic" | "unknown";

export const REASONS = {
	apple_privacy:
		"Apple Mail's privacy protection loads every image by itself, so whether they read it is hidden.",
	gmail_prefetch: "Gmail loaded the images ahead of time, before showing the email.",
	prefetch: "The browser or app was loading it ahead of time.",
	ses_bot: "Amazon SES marked it as likely made by a bot.",
	scanner: "It came from a known link checker or script.",
	before_delivery: "It came before the email reached the mailbox: a security scanner.",
	too_fast: "It came within 3 seconds of delivery, faster than a person can.",
	link_sweep:
		"Three or more different links were followed within 10 seconds: a security scanner.",
	gmail_proxy: "Gmail loads images through its own servers when the email is shown.",
	mail_app: "An email app showed the message.",
	browser: "It came from a browser.",
	soon: "It came within seconds of delivery, so it could be a scanner.",
	mail_proxy: "A mail provider's server loaded the images, without saying why.",
	no_agent: "It came without saying which app made it.",
	unrecognized: "It came from an app Mailroom doesn't recognize.",
} as const;
export type ActorReason = keyof typeof REASONS;

export interface Verdict {
	actor: Actor;
	reason: ActorReason;
}

/** How many of a count weren't a machine's: open_count and auto_open_count, say. */
export const byPeople = (all: number | null | undefined, automatic: number | null | undefined) =>
	Math.max(0, (all ?? 0) - (automatic ?? 0));
