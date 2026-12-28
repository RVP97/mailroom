import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { isPrivateWebhookHost } from "../lib/safe-url";
import { orgOf } from "./brands";
import { db, schema } from "./db";
import { notFound, validation } from "./errors";
import { iso } from "./time";
import { forgetHooks, INBOX_EVENTS, newSecret, WEBHOOK_EVENTS } from "./webhooks";

const url = z
	.string()
	.url()
	.refine((u) => {
		try {
			return new URL(u).protocol === "https:";
		} catch {
			return false;
		}
	}, "the URL must use https")
	.refine((u) => !isPrivateWebhookHost(u), "private or local webhook hosts are not allowed");

/** Resend's names work too: `endpoint` for the url, `status` for enabled. */
export const webhookInput = z.object({
	url: url.optional().describe("Where the events are posted (https). `endpoint` works too."),
	endpoint: url.optional().describe("Resend's name for `url`."),
	events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
	enabled: z.boolean().optional(),
	status: z.enum(["enabled", "disabled"]).optional().describe("Resend's name for `enabled`."),
	inbox_id: z
		.string()
		.nullish()
		.describe("Only this agent inbox's conversation events (`inbox.*`)."),
	skip_stale_retries: z
		.boolean()
		.optional()
		.describe(
			"Don't retry an `inbox.message.received` once the team has replied after it, the conversation is resolved, or a newer message of the conversation was delivered here or is about to be. The first try is always made. Off by default.",
		),
});
export const webhookUpdateInput = webhookInput.omit({ inbox_id: true }).partial();

/** The fields under Mailroom's names; the same thing said twice must agree. */
function named<T extends z.output<typeof webhookUpdateInput>>({ endpoint, status, ...v }: T) {
	if (endpoint !== undefined && v.url !== undefined && endpoint !== v.url)
		throw validation("`url` and `endpoint` are the same thing: give one");
	const on = status === undefined ? undefined : status === "enabled";
	if (on !== undefined && v.enabled !== undefined && on !== v.enabled)
		throw validation("`enabled` and `status` are the same thing: give one");
	const to = v.url ?? endpoint;
	const enabled = v.enabled ?? on;
	return {
		...v,
		...(to !== undefined ? { url: to } : {}),
		...(enabled !== undefined ? { enabled } : {}),
	};
}

/** An inbox's own webhook takes only conversation events, and only of an inbox of the
 * organization's. */
async function checkInbox(organizationId: string, inboxId: string, events: string[]) {
	const inbox = await db
		.select({ brand: schema.inboxes.organization_id })
		.from(schema.inboxes)
		.where(eq(schema.inboxes.id, inboxId))
		.get();
	if (!inbox || (await orgOf(inbox.brand)) !== organizationId) throw notFound("Inbox");
	const other = events.find((e) => !(INBOX_EVENTS as string[]).includes(e));
	if (other)
		throw validation(
			`events: an inbox's webhook takes only conversation events (${INBOX_EVENTS.join(", ")}), not ${other}`,
		);
}

export async function createWebhook(organizationId: string, raw: unknown) {
	const v = named(webhookInput.parse(raw));
	if (!v.url) throw validation("endpoint: give the URL the events go to");
	if (v.inbox_id) await checkInbox(organizationId, v.inbox_id, v.events);
	const row = {
		id: crypto.randomUUID(),
		organization_id: organizationId,
		url: v.url,
		events: v.events,
		secret: newSecret(),
		enabled: v.enabled ?? true,
		inbox_id: v.inbox_id ?? null,
		skip_stale_retries: v.skip_stale_retries ?? false,
		created_at: iso(),
	};
	await db.insert(schema.webhooks).values(row);
	forgetHooks(organizationId);
	return { object: "webhook", ...row };
}

export async function updateWebhook(organizationId: string, id: string, raw: unknown) {
	const v = named(webhookUpdateInput.parse(raw));
	const where = and(
		eq(schema.webhooks.id, id),
		eq(schema.webhooks.organization_id, organizationId),
	);
	const current = await db.select().from(schema.webhooks).where(where).get();
	if (!current) throw notFound("Webhook");
	if (current.inbox_id && v.events) await checkInbox(organizationId, current.inbox_id, v.events);
	const [row] = await db.update(schema.webhooks).set(v).where(where).returning();
	if (!row) throw notFound("Webhook");
	forgetHooks(organizationId);
	const { secret: _s, ...rest } = row;
	return { object: "webhook", ...rest };
}

export async function deleteWebhook(organizationId: string, id: string) {
	const [row] = await db
		.delete(schema.webhooks)
		.where(and(eq(schema.webhooks.id, id), eq(schema.webhooks.organization_id, organizationId)))
		.returning({ id: schema.webhooks.id });
	if (!row) throw notFound("Webhook");
	forgetHooks(organizationId);
}
