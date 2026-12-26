import { regionInfo } from "./regions";

/**
 * The setup checklist's items and words, shared by the server (src/server/setup-status.ts, which
 * finds each one's state), the dashboard (Overview, AWS account) and the MCP's setup_status.
 */

export const SETUP_STATES = ["done", "todo", "waiting", "failed", "blocked"] as const;
/**
 * todo: someone has to do it. waiting: done on Mailroom's side, now it's AWS's, the DNS host's or
 * the mail server's turn. failed: tried, and it says why. blocked: an earlier step comes first.
 */
export type SetupState = (typeof SETUP_STATES)[number];

/** Through Amazon SES. */
export const SES_ITEMS = [
	"keys",
	"region",
	"access",
	"events",
	"sending",
	"domain",
	"first_email",
] as const;
/** Through Resend or Postmark: nothing in AWS. */
export const EXTERNAL_ITEMS = ["provider", "webhook", "sending", "domain", "first_email"] as const;
/** The deployment's AWS side (the AWS account page shows these). */
export const AWS_ITEMS = ["keys", "region", "access", "events"] as const;

export type SetupKey = (typeof SES_ITEMS)[number] | (typeof EXTERNAL_ITEMS)[number];
export type SetupVia = "ses" | "resend" | "postmark";
export const VIA_LABEL: Record<SetupVia, string> = {
	ses: "Amazon SES",
	resend: "Resend",
	postmark: "Postmark",
};

/** The one thing that moves an item on: a page to open, or something Mailroom does itself. */
export type SetupAction = { label: string } & (
	| { kind: "page"; to: string; search?: Record<string, string>; hash?: string }
	| { kind: "url"; url: string }
	| { kind: "run"; run: "events" | "sending" }
	/** Sends one email from this address to the person who asks. */
	| { kind: "test"; from: string }
);

export interface SetupItem {
	key: SetupKey;
	title: string;
	state: SetupState;
	/** What it's set to, once known ("us-east-1", the domain's name). */
	note: string | null;
	/** What to do, or what it's waiting for; null when done or blocked. */
	detail: string | null;
	/** What AWS, the provider or the mail server answered, word for word. */
	error: string | null;
	action: SetupAction | null;
	/** Who can do it, when the person looking can't. */
	ask: string | null;
}

export interface SetupStatus {
	/** The first real email was delivered: there's nothing left to set up. */
	done: boolean;
	via: SetupVia;
	items: SetupItem[];
	/** The item to do now. */
	next: SetupKey | null;
	/** The AWS steps can be skipped with a Resend or Postmark key, by this person. */
	can_skip_aws: boolean;
}

export const setupTitle = (key: SetupKey, via: SetupVia = "ses"): string =>
	({
		keys: "Connect AWS",
		region: "Check the SES region",
		access: "Leave the SES sandbox",
		events: "Set up events",
		provider: `Connect ${VIA_LABEL[via]}`,
		webhook: `Add ${VIA_LABEL[via]}'s webhook`,
		sending: "Set up sending",
		domain: "Verify a domain",
		first_email: "Send your first email",
	})[key];

/** A region as people know it: "us-east-1 (North Virginia)". */
export const regionLabel = (region: string) => {
	const info = regionInfo(region);
	return info ? `${region} (${info.name})` : region;
};

/** The item to do now: the first one someone can act on, else the first still waiting. */
export const nextItem = (items: Pick<SetupItem, "key" | "state">[]): SetupKey | null =>
	(
		items.find((i) => i.state === "todo" || i.state === "failed") ??
		items.find((i) => i.state === "waiting")
	)?.key ?? null;

/** What to tell AWS when asking for production access (its form wants the use described). */
export const PRODUCTION_ACCESS_TEXT =
	"We send transactional email (receipts, sign-in codes, notifications) and newsletters to people who signed up for them. Addresses come only from our own customers and sign-up forms, never from bought lists. Bounces and complaints reach our system through SNS, and those addresses are suppressed automatically and never emailed again. Every newsletter has a one-click unsubscribe.";

/** What to do in each state whose words don't depend on what went wrong. */
export const SETUP_DETAIL = {
	keysTodo:
		"Make Mailroom's IAM user with the CloudFormation template, then give its access key to the Worker.",
	accessTodo:
		"New SES accounts only send to addresses and domains verified in them. Ask AWS to lift that now: it usually answers within a day, and the next steps don't wait for it.",
	accessWaiting:
		"AWS is reviewing your request, usually within a day. Until then SES only sends to addresses and domains verified in it.",
	eventsTodo:
		"Tells Mailroom what happened to each email: delivered, bounced, marked as spam. One click, nothing to do in AWS.",
	sendingTodo:
		"Gives your organization its own place in SES, so its reputation is only its own. One click.",
	domainTodo:
		"Add the domain your emails come from, ideally a subdomain like mail.example.com. Mailroom lists the DNS records it needs.",
	eventsWaiting: (endpoint: string) =>
		`Amazon SNS is confirming ${endpoint}. It takes seconds; if it doesn't, check that BETTER_AUTH_URL is the address Mailroom is really at, then set up again.`,
	webhookTodo: (via: SetupVia) =>
		`Without it Mailroom never hears what ${VIA_LABEL[via]} did with each email: delivered, bounced, marked as spam.`,
	domainWaiting: (name: string, via: SetupVia, inSes: boolean) =>
		inSes
			? `Add ${name}'s DNS records at your DNS host. Mailroom checks every minute; SES usually finds them within minutes.`
			: `Add ${name}'s TXT record at your DNS host, which proves it's yours, and verify the domain at ${VIA_LABEL[via]} too. Mailroom checks every minute.`,
	firstEmailTodo: (domain: string, sandbox: boolean) =>
		`Sends one from test@${domain} to your own address. This list goes away once it's delivered.${
			sandbox
				? " While SES is in the sandbox, it only reaches addresses and domains verified there."
				: ""
		}`,
	firstEmailWaiting: (to: string) => `The email to ${to} left. Waiting to hear it was delivered.`,
};

/** An item as it usually reads in a state: what the checklist's skeleton draws. */
export function standInItem(key: SetupKey, state: SetupState, via: SetupVia): SetupItem {
	const d = SETUP_DETAIL;
	const name = "mail.example.com";
	const usual: Partial<Record<`${SetupKey}:${SetupState}`, [detail: string, label: string]>> = {
		"keys:todo": [d.keysTodo, "Create the keys"],
		"access:todo": [d.accessTodo, "Request access"],
		"access:waiting": [d.accessWaiting, "Open SES"],
		"events:todo": [d.eventsTodo, "Set up events"],
		"events:waiting": [
			d.eventsWaiting("https://mailroom.example.com/webhooks/ses"),
			"Set up again",
		],
		"webhook:todo": [d.webhookTodo(via), "Add the webhook"],
		"sending:todo": [d.sendingTodo, "Set up sending"],
		"domain:todo": [d.domainTodo, "Add a domain"],
		"domain:waiting": [d.domainWaiting(name, via, via === "ses"), "See the records"],
		"first_email:todo": [d.firstEmailTodo(name, false), "Email me a test"],
		"first_email:waiting": [d.firstEmailWaiting("ana@example.com"), "Send another"],
	};
	const [detail, label] = usual[`${key}:${state}`] ?? [
		state === "done" || state === "blocked" ? null : "Something about it didn't work.",
		"See how",
	];
	// Each about as long as the real one: a longer one wraps on a phone.
	const notes: Partial<Record<SetupKey, string>> = {
		keys: "000000000000",
		access: "50,000 emails a day",
		provider: "Key …0000",
		domain: name,
	};
	const note =
		key === "region"
			? "us-east-1 (North Virginia)"
			: state === "done" || (key === "domain" && (state === "waiting" || state === "failed"))
				? (notes[key] ?? null)
				: null;
	return {
		key,
		state,
		title: setupTitle(key, via),
		note,
		detail,
		error: null,
		action: detail ? { kind: "page", to: "/", label } : null,
		ask: null,
	};
}

/** Whether an item's words name something of the organization's, so its skeleton can't show them. */
export const detailVaries = (i: Pick<SetupItem, "key" | "state">) =>
	i.state === "failed" ||
	i.key === "first_email" ||
	(i.state === "waiting" && (i.key === "domain" || i.key === "events"));

// ── The checklist's shape in a small number, for its skeleton (src/lib/sketch.tsx) ──

const VIAS: SetupVia[] = ["ses", "resend", "postmark"];

/** 0: no checklist. Else which provider, whether the shortcut shows, and each item's state. */
export function packSetup(s: Pick<SetupStatus, "done" | "via" | "items" | "can_skip_aws">): number {
	if (s.done) return 0;
	const keys: readonly SetupKey[] = s.via === "ses" ? SES_ITEMS : EXTERNAL_ITEMS;
	let n = 1;
	for (const key of keys) {
		const state = s.items.find((i) => i.key === key)?.state;
		n = n * 6 + (state ? SETUP_STATES.indexOf(state) : 5);
	}
	return (n * 2 + (s.can_skip_aws ? 1 : 0)) * 3 + VIAS.indexOf(s.via);
}

/** The states packSetup kept, or null for no checklist (or a number it didn't make). */
export function unpackSetup(packed: number) {
	if (!Number.isSafeInteger(packed) || packed <= 0) return null;
	const via = VIAS[packed % 3] as SetupVia;
	let n = Math.floor(packed / 3);
	const canSkip = n % 2 === 1;
	n = Math.floor(n / 2);
	const keys: readonly SetupKey[] = via === "ses" ? SES_ITEMS : EXTERNAL_ITEMS;
	const states: { key: SetupKey; state: SetupState }[] = [];
	for (const key of [...keys].reverse()) {
		const state = SETUP_STATES[n % 6];
		if (state) states.unshift({ key, state });
		n = Math.floor(n / 6);
	}
	return n === 1 ? { via, canSkip, states } : null;
}
