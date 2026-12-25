import { z } from "zod";
import { RECEIVING_PREFIX_RE } from "./inbound";
import { TRACKING_PREFIX } from "./tracking";
import { GROUP } from "./unsubscribes";

/**
 * The bodies the API's own routes take (src/server/api.ts, src/server/inbox-api.ts), apart from
 * the ones their modules already define (sendSchema, contactInput, broadcastInput…). The handlers
 * parse with them and the OpenAPI spec is made from them, so the two can't disagree.
 */

const brand = z.string().optional().describe("The brand it's for: its id, slug or external id.");

export const emailUpdateInput = z.object({
	scheduled_at: z
		.string()
		.describe("An ISO 8601 date or a phrase like `in 1 hour`, up to 30 days ahead."),
});

export const contentCheckInput = z.object({
	subject: z.string().max(998).default(""),
	html: z.string().max(2_000_000).nullish(),
	text: z.string().max(2_000_000).nullish(),
	marketing: z.boolean().optional(),
	preview_text: z.string().max(500).nullish(),
});

export const contactTopicsInput = z
	.array(z.object({ id: z.string(), subscription: z.enum(["opt_in", "opt_out"]) }))
	.max(100);

export const signupInput = z.object({
	email: z.string().max(320),
	name: z.string().max(200).nullish(),
	utm_source: z.string().max(100).nullish(),
	// The visitor's own Turnstile token and IP, when the site passes them on: then the brand's
	// widget and the per-IP limit apply as on the public form.
	turnstile: z.string().trim().min(1).max(2048).nullish(),
	ip: z.union([z.ipv4(), z.ipv6()]).nullish(),
});

export const brandInput = z.object({
	name: z.string().trim().min(1).max(80),
	external_id: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe("Your own id for it. The same one again answers the brand already made."),
});

export const brandUpdateInput = z.object({
	name: z.string().trim().min(1).max(80).optional(),
	paused: z.boolean().optional().describe("Pause or resume its sending."),
});

export const brandRemoveInput = z.object({ move_domains_to: z.string().optional() });

export const domainInput = z.object({
	name: z.string(),
	brand,
	purpose: z.enum(["transactional", "marketing"]).optional(),
	sending: z.boolean().optional().describe("Brands send from it (the default)."),
	receiving: z.boolean().optional().describe("Mailroom receives its email."),
	replace_mx: z
		.boolean()
		.optional()
		.describe("Receive even though its MX sends its mail elsewhere today."),
});

export const domainUpdateInput = z.object({
	open_tracking: z.boolean().optional(),
	click_tracking: z.boolean().optional(),
	tracking_subdomain: z
		.string()
		.regex(TRACKING_PREFIX)
		.nullable()
		.optional()
		.describe(
			"`links` for links.<domain> as the tracking host; its CNAME then shows in `records`. null stops it.",
		),
	purpose: z.enum(["transactional", "marketing"]).optional(),
	paused: z.boolean().optional(),
	sending: z.boolean().optional().describe("false: a domain only for receiving."),
	receiving: z
		.boolean()
		.optional()
		.describe("Mailroom receives its email; its MX then shows in `records`."),
	receiving_prefix: z
		.union([z.string().regex(RECEIVING_PREFIX_RE), z.literal("")])
		.optional()
		.describe(
			"Where: <prefix>.<domain> (`reply` by default), or an empty string for the domain.",
		),
	replace_mx: z
		.boolean()
		.optional()
		.describe("Receive even though that host's MX sends its mail elsewhere today."),
});

export const apiKeyInput = z.object({
	name: z.string().min(1).max(100),
	permission: z.enum(["full_access", "sending_access"]).default("full_access"),
	domain_id: z
		.string()
		.optional()
		.describe("With sending_access: the only domain the key can send from."),
	test: z
		.boolean()
		.optional()
		.describe("A test key (`mr_test_…`): what it sends is simulated and never reaches anyone."),
});

export const suppressionInput = z.object({
	email: z.string().email(),
	reason: z.string().max(200).optional(),
	brand,
});

export const unsubscribeInput = z.object({
	email: z.string().email(),
	group: z.string().regex(GROUP),
	brand,
});

export const firewallInput = z.object({
	brand,
	block_disposable: z.boolean().optional(),
	block_free: z.boolean().optional(),
	block_plus: z.boolean().optional(),
	never: z.array(z.string().max(320)).max(1000).optional().describe("Addresses or domains."),
	always: z.array(z.string().max(320)).max(1000).optional().describe("Addresses or domains."),
});

export const claimInput = z.object({
	minutes: z.number().int().min(1).max(240).optional(),
	force: z.boolean().optional(),
});

export const messageUpdateInput = z.object({ read: z.boolean() });

export const ruleOrderInput = z.object({ ids: z.array(z.string()).max(200) });
