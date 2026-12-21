import { waitUntil } from "cloudflare:workers";
import { and, asc, desc, eq, gt, inArray, lt, lte, or } from "drizzle-orm";
import { parseWhen, WHEN_HELP } from "../lib/schedule-time";
import type { EmailAnswer } from "./api";
import { emailUpdateInput } from "./api-inputs";
import type { KeyAuth } from "./api-keys";
import { bareAddress } from "./aws/mime";
import { sha256Hex } from "./aws/sigv4";
import { batch, db, schema } from "./db";
import type { EmailStatus, TestEmailEvent } from "./db/schema";
import { ApiError, notFound, validation } from "./errors";
import { eventData } from "./events";
import { gunzipJson, gzipJson } from "./gzip";
import { orgContext } from "./org";
import { inScope, type Scope } from "./queries";
import { type parseSend, prepare, type StoredContent } from "./send";
import { iso } from "./time";
import { emitEvent, type WebhookEvent } from "./webhooks";

/**
 * Test mode: what an API key made with `test: true` (mr_test_…) sends. The request goes through
 * the same checks as a real one (its fields, the From domain, the key's domain, pauses, the
 * schedule), then the email is kept in `test_emails` and its outcome made up from its address, as
 * Resend's and SES's test addresses do. Nothing here calls SES, looks an address up or writes to
 * `emails`, so nobody gets it and no counter, limit, suppression or contact ever sees it. The
 * organization's webhooks get its events with `data.test: true`.
 *
 * A test key reaches only what's in this file: every other route refuses it (testRoute), so a
 * test can't change anything real either.
 */

type Outcome = "delivered" | "bounced" | "complained" | "suppressed";

const TEST_ADDRESSES = new Map<string, Outcome>([
	["delivered@resend.dev", "delivered"],
	["bounced@resend.dev", "bounced"],
	["complained@resend.dev", "complained"],
	["suppressed@resend.dev", "suppressed"],
	["success@simulator.amazonses.com", "delivered"],
	["ooto@simulator.amazonses.com", "delivered"],
	["bounce@simulator.amazonses.com", "bounced"],
	["suppressionlist@simulator.amazonses.com", "bounced"],
	["complaint@simulator.amazonses.com", "complained"],
]);

/** What happens to a test email to this address: any that isn't a test address is delivered. */
export function outcomeOf(address: string): Outcome {
	const [local = "", host = ""] = bareAddress(address).toLowerCase().split("@");
	// delivered+signup@resend.dev: a label tells one test from another.
	return TEST_ADDRESSES.get(`${local.split("+")[0]}@${host}`) ?? "delivered";
}

const t = schema.testEmails;
type TestEmail = typeof t.$inferSelect;
const WAITING = ["queued", "scheduled"] as EmailStatus[];
/** Emails settled in one go: each is a write, and one per webhook and event. */
const PER_RUN = 50;
/** An email's body at most, compressed (D1 rows hold 2 MB). */
const MAX_BYTES = 1_500_000;

/** Keeps the emails and makes up what happened to them: their ids, in order. */
export async function createTestEmails(
	brand: string,
	inputs: ReturnType<typeof parseSend>[],
	o: {
		apiKeyId: string;
		onlyDomainId?: string | null;
		idempotencyKey?: string | null;
		now?: number;
	},
): Promise<string[]> {
	const now = o.now ?? Date.now();
	const ctx = await orgContext(brand);
	if (!ctx.ready)
		throw new ApiError(
			403,
			"brand_not_ready",
			"This brand isn't set up for sending yet (Brands › Set up sending).",
		);
	const keyOf = (i: number) =>
		o.idempotencyKey ? (i ? `${o.idempotencyKey}#${i}` : o.idempotencyKey) : null;
	const hash = o.idempotencyKey ? await sha256Hex(JSON.stringify(inputs)) : null;
	const again = hash
		? await replay(
				brand,
				inputs.map((_, i) => keyOf(i) as string),
				hash,
				now,
			)
		: null;
	if (again) return again;
	for (const topic of new Set(inputs.map((i) => i.topic_id ?? i.topicId)))
		if (topic) await (await import("./contacts")).topicOf(brand, topic);
	const rows: (typeof t.$inferInsert)[] = [];
	for (const [i, input] of inputs.entries()) {
		const { row, content } = await prepare(ctx, input, {
			apiKeyId: o.apiKeyId,
			onlyDomainId: o.onlyDomainId,
			queue: true,
			now,
		});
		const bytes = await gzipJson(content);
		if (bytes.byteLength > MAX_BYTES) throw validation("html and text are too large");
		rows.push({
			id: row.id,
			organization_id: brand,
			api_key_id: o.apiKeyId,
			from: row.from,
			to: row.to,
			cc: row.cc,
			bcc: row.bcc,
			reply_to: row.reply_to,
			subject: row.subject,
			content: Buffer.from(bytes),
			tags: row.tags,
			unsubscribe_group: row.unsubscribe_group,
			status: row.status as EmailStatus,
			send_at: row.send_at,
			idempotency_key: keyOf(i),
			request_hash: hash,
			created_at: row.created_at,
		});
	}
	try {
		await batch(rows.map((r) => db.insert(t).values(r)));
	} catch (error) {
		// Two requests with the same key at once: the other one kept it.
		if (!hash || !/UNIQUE/.test(String((error as Error).cause ?? error))) throw error;
		const other = await replay(
			brand,
			rows.map((r) => r.idempotency_key as string),
			hash,
			now,
		);
		if (!other) throw error;
		return other;
	}
	// Saved: whatever goes wrong from here, the cron settles it within a minute.
	const ids = rows.map((r) => r.id);
	const settle = (async () => {
		for (const r of rows)
			if (r.status === "scheduled") await tell(r as TestEmail, "email.scheduled", {}, now);
		await settleTestEmails(now, ids);
	})().catch((error) => console.error("test mode: not settled yet", error));
	if (ids.length === 1) await settle;
	else
		try {
			waitUntil(settle);
		} catch {
			await settle;
		}
	return ids;
}

/** The emails kept under these idempotency keys, if the request is the same one. */
async function replay(brand: string, keys: string[], hash: string, now: number) {
	const mine = (key: string) => and(eq(t.organization_id, brand), eq(t.idempotency_key, key));
	const first = await db
		.select()
		.from(t)
		.where(mine(keys[0] as string))
		.get();
	if (!first) return null;
	// Keys last a day, as real ones: after that they're free again.
	if (Date.parse(first.created_at) < now - 86_400_000) {
		await batch(keys.map((k) => db.update(t).set({ idempotency_key: null }).where(mine(k))));
		return null;
	}
	if (first.request_hash !== hash)
		throw new ApiError(
			409,
			"invalid_idempotent_request",
			"This Idempotency-Key was used with another request",
		);
	const rows: { id: string; key: string | null }[] = [];
	// D1 takes up to 100 parameters a statement.
	for (let i = 0; i < keys.length; i += 90)
		rows.push(
			...(await db
				.select({ id: t.id, key: t.idempotency_key })
				.from(t)
				.where(
					and(
						eq(t.organization_id, brand),
						inArray(t.idempotency_key, keys.slice(i, i + 90)),
					),
				)),
		);
	return keys.map((k) => rows.find((r) => r.key === k)?.id ?? first.id);
}

const tell = (r: TestEmail, type: WebhookEvent, data: Record<string, unknown>, now: number) =>
	emitEvent(r.organization_id, type, r.id, { ...data, test: true }, now, r);

/** What happened to an email, from its addresses: its events and how it ended. */
function simulate(r: TestEmail, at: string) {
	const all = [...r.to, ...(r.cc ?? []), ...(r.bcc ?? [])].map((a) =>
		bareAddress(a).toLowerCase(),
	);
	const to = (o: Outcome) => [...new Set(all.filter((a) => outcomeOf(a) === o))];
	const dropped = Object.fromEntries(to("suppressed").map((a) => [a, "suppressed (bounce)"]));
	const error = Object.entries(dropped)
		.map(([a, why]) => `${a}: ${why}`)
		.join("; ");
	const events: (TestEmailEvent & { type: WebhookEvent })[] = [];
	const add = (type: WebhookEvent, recipient: string | null, data = {}) =>
		events.push({ type, at, recipient, data });
	let status: EmailStatus = "suppressed";
	if (to("suppressed").length === new Set(all).size)
		add("email.suppressed", all[0] ?? null, { reason: error });
	else {
		status = "sent";
		add("email.sent", null);
		const arrived = [...to("delivered"), ...to("complained")];
		if (arrived[0]) {
			status = "delivered";
			add("email.delivered", arrived[0]);
		}
		const bounced = to("bounced");
		if (bounced[0]) {
			status = "bounced";
			add(
				"email.bounced",
				bounced[0],
				eventData({
					bounce: {
						bounceType: "Permanent",
						bounceSubType: "General",
						bouncedRecipients: bounced.map((emailAddress) => ({
							emailAddress,
							diagnosticCode: "smtp; 550 5.1.1 user unknown (simulated)",
						})),
					},
				}),
			);
		}
		if (to("complained")[0]) {
			status = "complained";
			add(
				"email.complained",
				to("complained")[0] as string,
				eventData({ complaint: { complaintFeedbackType: "abuse" } }),
			);
		}
	}
	return {
		status,
		last_event: events.at(-1)?.type.replace("email.", "") ?? null,
		error: status === "suppressed" ? error : null,
		dropped: Object.keys(dropped).length ? dropped : null,
		events,
	};
}

/** The emails that are due: these ones, or any (the cron: scheduled ones and what was left). */
export async function settleTestEmails(now: number, ids?: string[]) {
	const due = and(inArray(t.status, WAITING), lte(t.send_at, iso(now)));
	const rows = await db
		.select()
		.from(t)
		.where(ids ? and(due, inArray(t.id, ids.slice(0, PER_RUN))) : due)
		.orderBy(asc(t.send_at))
		.limit(PER_RUN);
	for (const r of rows) {
		const { events, ...end } = simulate(r, iso(now));
		// Only one run gets to say what happened to it, and only if it wasn't canceled or moved.
		const [taken] = await db
			.update(t)
			.set({ ...end, events, send_at: null })
			.where(and(eq(t.id, r.id), due))
			.returning({ id: t.id });
		if (!taken) continue;
		for (const e of events) await tell(r, e.type, e.data ?? {}, now);
	}
	return rows.length;
}

// ── The routes a test key has ──────────────────────────────────────────────────

/** Real routes that work the same for a test key: they send and change nothing. */
const SAME = [
	["POST", /^\/emails(\/batch)?$/],
	["POST", /^\/emails\/check$/],
	["GET", /^\/status$/],
] as const;

/**
 * A test key's request: its answer, or null for a route that's the same for every key (sends,
 * which api.ts gives to createTestEmails). Anything else is refused.
 */
export async function testRoute(
	req: Request,
	path: string,
	url: URL,
	auth: KeyAuth,
): Promise<Response | null> {
	if (SAME.some(([method, pattern]) => method === req.method && pattern.test(path))) return null;
	const [, id, cancel] = /^\/emails(?:\/([^/]+)(\/cancel)?)?$/.exec(path) ?? [];
	const known =
		path === "/emails"
			? req.method === "GET"
			: id && id !== "receiving" && (cancel ? "POST" : "GET PATCH").includes(req.method);
	if (!known)
		throw new ApiError(
			403,
			"test_api_key",
			"A test API key only sends, reads, reschedules and cancels its test emails. Use a live key for this.",
		);
	if (auth.permission !== "full")
		throw new ApiError(401, "restricted_api_key", "This API key can only send emails");
	const scope = auth.brandId ?? { org: auth.organizationId };
	if (!id) return Response.json(await listTest(scope, url));
	if (req.method === "GET") return Response.json(await testView(scope, id));
	let set: Partial<typeof t.$inferInsert> = {
		status: "canceled",
		last_event: "canceled",
		send_at: null,
	};
	if (!cancel) {
		const raw = await req.json().catch(() => {
			throw validation("The body must be JSON");
		});
		const at = parseWhen(emailUpdateInput.parse(raw).scheduled_at);
		if (at === null) throw validation(`scheduled_at must be ${WHEN_HELP}`);
		if (at < Date.now()) throw validation("scheduled_at must be in the future");
		set = { send_at: iso(at) };
	}
	const [row] = await db
		.update(t)
		.set(set)
		.where(
			and(
				eq(t.id, id),
				inScope(t.organization_id, scope),
				cancel ? inArray(t.status, WAITING) : eq(t.status, "scheduled"),
			),
		)
		.returning({ id: t.id });
	if (!row)
		throw new ApiError(
			409,
			"not_scheduled",
			`Only a scheduled email can be ${cancel ? "canceled" : "rescheduled"}`,
		);
	return Response.json({ object: "email", id: row.id });
}

/** GET /emails/{id}: a real email's answer, with `test: true`. */
async function testView(scope: Scope, id: string): Promise<EmailAnswer> {
	const r = await db
		.select()
		.from(t)
		.where(and(eq(t.id, id), inScope(t.organization_id, scope)))
		.get();
	if (!r) throw notFound("Email");
	const content = await gunzipJson<StoredContent>(r.content);
	return {
		object: "email",
		id: r.id,
		test: true,
		brand_id: r.organization_id,
		from: r.from,
		to: r.to,
		cc: r.cc,
		bcc: r.bcc,
		reply_to: r.reply_to,
		subject: r.subject,
		html: content.html ?? null,
		text: content.text ?? null,
		status: r.status,
		last_event: r.last_event ?? r.status,
		opened_at: null,
		clicked_at: null,
		human_opened_at: null,
		human_clicked_at: null,
		scheduled_at: r.status === "scheduled" ? r.send_at : null,
		created_at: r.created_at,
		tags: r.tags,
		unsubscribe_group: r.unsubscribe_group,
		topic_id: /^topic:(.+)$/.exec(r.unsubscribe_group ?? "")?.[1] ?? null,
		error: r.error,
		dropped_recipients: r.dropped,
		events: (r.events ?? []).map((e) => ({ ...e, actor: null, actor_reason: null })),
	};
}

/** GET /emails, newest first: `status`, `limit`, `after` and `before` as for real ones. */
async function listTest(scope: Scope, url: URL) {
	const q = url.searchParams;
	const after = q.get("after");
	const before = q.get("before");
	if (after && before) throw validation("Use either `after` or `before`, not both");
	const limit = Math.min(Math.max(Number(q.get("limit")) || 20, 1), 100);
	const brand = typeof scope === "string" ? null : q.get("brand");
	const within = brand
		? await (await import("./brands")).brandIn((scope as { org: string }).org, brand)
		: scope;
	const where = [inScope(t.organization_id, within)];
	const status = q.get("status");
	if (status) where.push(eq(t.status, status as EmailStatus));
	const from = after ?? before;
	const cursor = from
		? await db
				.select({ created_at: t.created_at })
				.from(t)
				.where(and(eq(t.id, from), inScope(t.organization_id, within)))
				.get()
		: null;
	const past = before ? gt : lt;
	const rows = await db
		.select()
		.from(t)
		.where(
			and(
				...where,
				cursor && from
					? or(
							past(t.created_at, cursor.created_at),
							and(eq(t.created_at, cursor.created_at), past(t.id, from)),
						)
					: undefined,
			),
		)
		.orderBy(...(before ? [asc(t.created_at), asc(t.id)] : [desc(t.created_at), desc(t.id)]))
		.limit(limit + 1);
	const page = rows.slice(0, limit);
	return {
		object: "list",
		has_more: rows.length > limit,
		data: (before ? page.reverse() : page).map((r) => ({
			id: r.id,
			test: true,
			organization_id: r.organization_id,
			from: r.from,
			to: r.to,
			cc: r.cc,
			bcc: r.bcc,
			reply_to: r.reply_to,
			subject: r.subject,
			status: r.status,
			last_event: r.last_event ?? r.status,
			dropped: r.dropped,
			error: r.error,
			bounce_type: r.status === "bounced" ? "Permanent" : null,
			created_at: r.created_at,
			send_at: r.send_at,
			source: "api",
			api_key_id: r.api_key_id,
			tags: r.tags,
			open_count: 0,
			click_count: 0,
			auto_open_count: 0,
			auto_click_count: 0,
			scheduled_at: r.status === "scheduled" ? r.send_at : null,
		})),
	};
}
