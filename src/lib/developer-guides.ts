/** The guides of the public developer docs (/developers), in reading order. */
export const GUIDES = [
	{
		slug: "",
		title: "Getting started",
		about: "Make a key, send your first email and see what happened to it.",
	},
	{
		slug: "sending",
		title: "Sending",
		about: "Scheduling, batches, attachments, templates, unsubscribe links and brands.",
	},
	{
		slug: "idempotency",
		title: "Idempotency",
		about: "Retry a request without sending the same email twice.",
	},
	{
		slug: "testing",
		title: "Testing",
		about: "Run your whole flow without an email reaching anyone.",
	},
	{
		slug: "webhooks",
		title: "Webhooks",
		about: "Hear about deliveries, bounces and replies as they happen, and check it's really Mailroom.",
	},
	{
		slug: "errors",
		title: "Errors and rate limits",
		about: "What a failed request answers, and how many you can make.",
	},
	{
		slug: "sdk",
		title: "SDKs",
		about: "Mailroom's TypeScript client, and Resend's SDKs pointed at Mailroom.",
	},
	{ slug: "cli", title: "CLI", about: "The API from a terminal." },
	{
		slug: "mcp",
		title: "MCP",
		about: "Connect Claude and other assistants, or give an agent its own inbox.",
	},
	{
		slug: "smtp",
		title: "SMTP",
		about: "For apps that can't call an API: WordPress, a printer, an older system.",
	},
] as const;

export type GuideSlug = (typeof GUIDES)[number]["slug"];

export const guidePath = (slug: string) => (slug ? `/developers/${slug}` : "/developers");
