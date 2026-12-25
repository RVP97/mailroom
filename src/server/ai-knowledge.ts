import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
	piecesOf,
	type Section,
	searchKnowledge,
	sectionsOfHtml,
	sectionsOfMarkdown,
} from "./ai-search";
import { isPrivateWebhookHost } from "./automations";
import { batch, db, schema } from "./db";
import { ApiError, notFound, validation } from "./errors";
import { decryptSecret, encryptSecret, organizationOf } from "./org-aws";
import { iso } from "./time";

/**
 * What the AI agent is given besides the Help Center:
 *  - Knowledge sources: a web page, a sitemap's pages or pasted text, kept in pieces that
 *    src/server/ai-search.ts ranks for each question.
 *  - Actions: the organization's own HTTPS endpoints, called with SSRF guards. Who the customer is
 *    comes from Mailroom (a verified identity), never from the model, and one that changes
 *    something runs on its own only once the organization allows it.
 */

const sourceInput = z.object({
	kind: z.enum(["url", "sitemap", "markdown"]),
	title: z.string().trim().min(1).max(160),
	url: z
		.string()
		.trim()
		.url()
		.max(1000)
		.refine((u) => /^https?:\/\//i.test(u), "URL must use http(s)")
		.optional(),
	content: z.string().max(200_000).optional(),
});

const actionInput = z.object({
	id: z.string().optional(),
	name: z
		.string()
		.trim()
		.min(2)
		.max(48)
		.regex(/^[a-z][a-z0-9_]*$/, "name: lowercase letters, numbers, and underscores only"),
	description: z.string().trim().min(4).max(300),
	method: z.enum(["GET", "POST"]).default("GET"),
	url: z
		.string()
		.trim()
		.url()
		.max(1000)
		.refine((u) => u.startsWith("https://"), "Action URL must use https://"),
	headers: z
		.record(
			z
				.string()
				.trim()
				.min(1)
				.max(64)
				.refine(
					(k) => !/[\r\n:]/.test(k) && k.toLowerCase() !== "host",
					"Header name is invalid",
				),
			z
				.string()
				.max(1000)
				.refine((v) => !/[\r\n]/.test(v), "Header values can't contain line breaks"),
		)
		.optional(),
	body_template: z.string().max(8000).nullable().optional(),
	enabled: z.boolean().optional(),
	run_alone: z.boolean().optional(),
	public_data: z.boolean().optional(),
});

/** Strip HTML markup to readable plain text for chunking. */
export function htmlToPlainText(html: string): { title: string | null; text: string } {
	const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() || null;
	const text = html
		.replace(/<(script|style|noscript|svg|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/[ \t]+/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { title, text };
}

/** Split text into overlapping ~900-char chunks for grounded retrieval. */
export function chunkText(text: string, maxChars = 900, overlap = 120): string[] {
	const clean = text.trim();
	if (!clean) return [];
	if (clean.length <= maxChars) return [clean];
	const chunks: string[] = [];
	let start = 0;
	while (start < clean.length && chunks.length < 40) {
		let end = Math.min(start + maxChars, clean.length);
		if (end < clean.length) {
			const br = clean.lastIndexOf("\n", end);
			const sp = clean.lastIndexOf(" ", end);
			if (br > start + maxChars * 0.5) end = br;
			else if (sp > start + maxChars * 0.6) end = sp;
		}
		const slice = clean.slice(start, end).trim();
		if (slice) chunks.push(slice);
		if (end >= clean.length) break;
		start = Math.max(end - overlap, start + 1);
	}
	return chunks;
}

const MAX_CRAWL_BYTES = 300_000;
const MAX_REDIRECTS = 3;

async function readLimitedText(res: Response, maxBytes: number): Promise<string> {
	if (!res.body) return (await res.text()).slice(0, maxBytes);
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (total < maxBytes) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			const remaining = maxBytes - total;
			if (value.byteLength > remaining) {
				chunks.push(value.subarray(0, remaining));
				total += remaining;
				await reader.cancel().catch(() => {});
				break;
			}
			chunks.push(value);
			total += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		out.set(c, offset);
		offset += c.byteLength;
	}
	return new TextDecoder("utf-8", { fatal: false }).decode(out);
}

async function fetchPublicPage(rawUrl: string): Promise<string> {
	let current = rawUrl;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (isPrivateWebhookHost(current)) {
			throw validation("Refused to crawl a private or localhost URL");
		}
		const res = await fetch(current, {
			headers: {
				"user-agent": "Mailroom-KnowledgeBot/1.0",
				accept: "text/html,text/plain,application/xml,*/*",
			},
			redirect: "manual",
			signal: AbortSignal.timeout(10_000),
		});
		if (res.status >= 300 && res.status < 400) {
			const loc = res.headers.get("location");
			if (!loc) throw new ApiError(502, "crawl_failed", "Redirect with no Location header");
			if (hop === MAX_REDIRECTS) {
				throw new ApiError(502, "crawl_failed", "Too many redirects while crawling URL");
			}
			current = new URL(loc, current).toString();
			continue;
		}
		if (!res.ok)
			throw new ApiError(502, "crawl_failed", `Upstream returned HTTP ${res.status}`);
		return readLimitedText(res, MAX_CRAWL_BYTES);
	}
	throw new ApiError(502, "crawl_failed", "Too many redirects while crawling URL");
}

export async function listKnowledgeSources(organizationId: string) {
	const org = await organizationOf(organizationId);
	return db
		.select()
		.from(schema.aiKnowledgeSources)
		.where(eq(schema.aiKnowledgeSources.organization_id, org))
		.orderBy(desc(schema.aiKnowledgeSources.updated_at));
}

type Page = { title: string; url: string | null; pieces: Section[] };

/** What a source says now, page by page. */
async function readSource(v: {
	kind: string;
	title: string;
	url?: string | null;
	content?: string | null;
}): Promise<Page[]> {
	if (v.kind === "markdown") {
		if (!v.content?.trim()) throw validation("content: paste Markdown or text knowledge");
		return [
			{
				title: v.title,
				url: v.url ?? null,
				pieces: piecesOf(sectionsOfMarkdown(v.content)),
			},
		];
	}
	const page = (html: string, url: string, title: string): Page => ({
		title: entitiesOut(htmlToPlainText(html).title) || title,
		url,
		pieces: piecesOf(sectionsOfHtml(html)),
	});
	if (!v.url) throw validation("url: enter the address to read");
	if (v.kind === "url") return [page(await fetchPublicPage(v.url), v.url, v.title)];
	// sitemap.xml: up to MAX_PAGES of its pages.
	const xml = await fetchPublicPage(v.url);
	const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)]
		.map((m) => (m[1] ?? "").replace(/&amp;/g, "&"))
		.filter((u) => /^https?:\/\//i.test(u) && !isPrivateWebhookHost(u))
		.slice(0, MAX_PAGES);
	if (!locs.length) throw validation("No <loc> URLs found in that sitemap");
	const pages: Page[] = [];
	for (const url of locs) {
		try {
			pages.push(page(await fetchPublicPage(url), url, url));
		} catch {
			// One page that doesn't open doesn't stop the others.
		}
	}
	return pages;
}

const entitiesOut = (s: string | null) =>
	s
		?.replace(/&quot;/gi, '"')
		.replace(/&#0?39;|&apos;/gi, "'")
		.replace(/&amp;/gi, "&") ?? null;

const MAX_PAGES = 8;

const chunksOf = (pages: Page[], sourceId: string, org: string, at: string) =>
	pages.flatMap((page) =>
		page.pieces.map((p) => ({
			id: `kc_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
			source_id: sourceId,
			organization_id: org,
			title: page.title.slice(0, 160),
			url: page.url,
			content: p.heading ? `${p.heading}\n${p.text}` : p.text,
			created_at: at,
		})),
	);

export async function addKnowledgeSource(organizationId: string, raw: unknown, now = Date.now()) {
	const v = sourceInput.parse(raw ?? {});
	const org = await organizationOf(organizationId);
	const id = `ks_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
	const at = iso(now);
	const chunks = chunksOf(await readSource(v), id, org, at);
	// All or nothing: the agent's search indexes a source once, as it finds it.
	await batch([
		db.insert(schema.aiKnowledgeSources).values({
			id,
			organization_id: org,
			kind: v.kind,
			title: v.title,
			url: v.url ?? null,
			content: v.kind === "markdown" ? (v.content ?? null) : null,
			chunks_count: chunks.length,
			status: chunks.length ? "ready" : "error",
			last_error: chunks.length ? null : "No readable text found",
			last_synced_at: at,
			created_at: at,
			updated_at: at,
		}),
		...chunks.map((c) => db.insert(schema.aiKnowledgeChunks).values(c)),
	]);
	return db
		.select()
		.from(schema.aiKnowledgeSources)
		.where(eq(schema.aiKnowledgeSources.id, id))
		.get();
}

/** Reads a crawled source again. When it can't be read, what it said before stays. */
export async function refreshKnowledgeSource(organizationId: string, id: string, now = Date.now()) {
	const org = await organizationOf(organizationId);
	const t = schema.aiKnowledgeSources;
	const mine = and(eq(t.id, id), eq(t.organization_id, org));
	const row = await db.select().from(t).where(mine).get();
	if (!row) throw notFound("Knowledge source");
	const at = iso(now);
	const failed = async (message: string) => {
		await db.update(t).set({ status: "error", last_error: message }).where(mine);
		return db.select().from(t).where(mine).get();
	};
	let chunks: ReturnType<typeof chunksOf>;
	try {
		chunks = chunksOf(await readSource(row), row.id, org, at);
	} catch (error) {
		return failed(error instanceof Error ? error.message : "It couldn't be read");
	}
	if (!chunks.length) return failed("No readable text found");
	await batch([
		db.delete(schema.aiKnowledgeChunks).where(eq(schema.aiKnowledgeChunks.source_id, row.id)),
		...chunks.map((c) => db.insert(schema.aiKnowledgeChunks).values(c)),
		db
			.update(t)
			.set({
				status: "ready",
				last_error: null,
				chunks_count: chunks.length,
				last_synced_at: at,
				updated_at: at,
			})
			.where(mine),
	]);
	return db.select().from(t).where(mine).get();
}

export async function deleteKnowledgeSource(organizationId: string, id: string) {
	const org = await organizationOf(organizationId);
	const [removed] = await db
		.delete(schema.aiKnowledgeSources)
		.where(
			and(
				eq(schema.aiKnowledgeSources.id, id),
				eq(schema.aiKnowledgeSources.organization_id, org),
			),
		)
		.returning({ id: schema.aiKnowledgeSources.id });
	if (!removed) throw notFound("Knowledge source");
	return { deleted: true, id: removed.id };
}

/** The knowledge sources' pieces that best answer a question. */
export async function searchKnowledgeChunks(organizationId: string, query: string, limit = 4) {
	return (await searchKnowledge(organizationId, query, { limit, kinds: ["source"] })).map(
		(h) => ({ id: h.ref, title: h.title, url: h.url, content: h.text }),
	);
}

// ── Actions ──────────────────────────────────────────────────────────────────

type ActionRow = typeof schema.aiActions.$inferSelect;

/** Who the customer provably is and what they wrote about: what Mailroom itself fills in. */
export type ActionContext = {
	identity: { email: string | null; userId: string | null } | null;
	conversationId: string;
	subject: string;
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const placeholdersOf = (a: Pick<ActionRow, "url" | "body_template" | "method">) => [
	...new Set(
		[
			...`${a.url} ${a.method === "POST" ? (a.body_template ?? "") : ""}`.matchAll(
				PLACEHOLDER,
			),
		].map((m) => m[1] as string),
	),
];

/**
 * Who a placeholder is about, by its name: these are only ever the verified customer's, whatever
 * the model or the customer says. The rest ({{order_id}}) the model fills in.
 */
function ownPart(name: string): "email" | "user" | "conversation" | "subject" | null {
	const n = name.toLowerCase().replace(/[^a-z0-9]/g, "");
	if (n === "conversationid") return "conversation";
	if (n === "subject") return "subject";
	if (n === "contact" || n === "customer" || /e?mail(address)?$|^e?mail/.test(n)) return "email";
	if (
		/^(user|customer|client|account|member|contact|visitor|person)(id|ref|uuid|number)?$/.test(
			n,
		)
	)
		return "user";
	return null;
}

/** What an action asks for, and why the agent can't run it as it is (null: it can). */
export function actionNeeds(
	a: Pick<ActionRow, "url" | "body_template" | "method" | "run_alone" | "public_data">,
) {
	const all = placeholdersOf(a);
	const fromModel = all.filter((p) => !ownPart(p));
	const customer = all.some((p) => ["email", "user"].includes(ownPart(p) ?? ""));
	return {
		/** Values the agent takes from the conversation. */
		from_model: fromModel,
		/** It says who the customer is, so only verified customers get it. */
		about_customer: customer,
		blocked:
			a.method !== "GET" && !a.run_alone
				? "It changes something: allow the agent to run it on its own first."
				: fromModel.length && !customer && !a.public_data
					? `Anyone could type someone else's ${fromModel[0]}. Add {{email}} or {{user_id}} so your endpoint can check it's theirs, or mark its answer as public.`
					: null,
	};
}

/** The placeholders Mailroom fills in for this conversation; null: one of them isn't known. */
export function ownParams(
	a: Pick<ActionRow, "url" | "body_template" | "method">,
	c: ActionContext,
): Record<string, string> | null {
	const out: Record<string, string> = {};
	for (const p of placeholdersOf(a)) {
		const part = ownPart(p);
		if (!part) continue;
		const v = {
			email: c.identity?.email,
			user: c.identity?.userId,
			conversation: c.conversationId,
			subject: c.subject,
		}[part]?.trim();
		if (!v) return null;
		out[p] = v;
	}
	return out;
}

export async function listAiActions(organizationId: string) {
	const org = await organizationOf(organizationId);
	const rows = await db
		.select()
		.from(schema.aiActions)
		.where(eq(schema.aiActions.organization_id, org))
		.orderBy(desc(schema.aiActions.updated_at));
	return rows.map(actionView);
}

const actionView = (r: ActionRow) => ({
	id: r.id,
	name: r.name,
	description: r.description,
	method: r.method as "GET" | "POST",
	url: r.url,
	has_headers: Boolean(r.headers_encrypted),
	body_template: r.body_template,
	enabled: r.enabled,
	run_alone: r.run_alone,
	public_data: r.public_data,
	needs: actionNeeds(r),
	updated_at: r.updated_at,
});

function assertSafeActionUrlTemplate(rawUrl: string): URL {
	// Placeholders are only permitted in path/query, never in scheme, userinfo, host, or port.
	const originPart = /^https:\/\/[^/?#]*/i.exec(rawUrl)?.[0] ?? "";
	if (
		!originPart ||
		originPart.includes("{{") ||
		originPart.includes("}}") ||
		originPart.includes("@")
	) {
		throw validation(
			"Action URL placeholders ({{param}}) are only allowed in the path or query string, never in the hostname",
		);
	}
	const sanitized = rawUrl.replace(/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/g, "placeholder");
	const parsed = new URL(sanitized);
	if (parsed.protocol !== "https:") throw validation("Action URL must use https://");
	if (isPrivateWebhookHost(parsed.toString())) {
		throw validation("Refused to use a private or localhost action URL");
	}
	return parsed;
}

export async function saveAiAction(organizationId: string, raw: unknown, now = Date.now()) {
	const v = actionInput.parse(raw ?? {});
	assertSafeActionUrlTemplate(v.url);
	const org = await organizationOf(organizationId);
	const existing = v.id
		? await db
				.select()
				.from(schema.aiActions)
				.where(
					and(eq(schema.aiActions.id, v.id), eq(schema.aiActions.organization_id, org)),
				)
				.get()
		: null;
	if (v.id && !existing) throw notFound("AI action");

	const headersEncrypted = v.headers
		? await encryptSecret(JSON.stringify(v.headers))
		: (existing?.headers_encrypted ?? null);
	const id = existing?.id ?? `act_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
	const at = iso(now);
	const row = {
		id,
		organization_id: org,
		name: v.name,
		description: v.description,
		method: v.method,
		url: v.url,
		headers_encrypted: headersEncrypted,
		body_template:
			v.body_template !== undefined ? v.body_template : (existing?.body_template ?? null),
		enabled: v.enabled ?? existing?.enabled ?? true,
		run_alone: v.run_alone ?? existing?.run_alone ?? false,
		public_data: v.public_data ?? existing?.public_data ?? false,
		created_at: existing?.created_at ?? at,
		updated_at: at,
	};
	if (existing) {
		await db.update(schema.aiActions).set(row).where(eq(schema.aiActions.id, existing.id));
	} else {
		await db.insert(schema.aiActions).values(row);
	}
	return actionView(row);
}

export async function deleteAiAction(organizationId: string, id: string) {
	const org = await organizationOf(organizationId);
	const [removed] = await db
		.delete(schema.aiActions)
		.where(and(eq(schema.aiActions.id, id), eq(schema.aiActions.organization_id, org)))
		.returning({ id: schema.aiActions.id });
	if (!removed) throw notFound("AI action");
	return { deleted: true, id: removed.id };
}

/** Execute one custom AI HTTP action with origin-pinned {{param}} substitution, JSON escaping, and SSRF protection. */
export async function executeAiAction(
	organizationId: string,
	actionName: string,
	params: Record<string, string>,
	o: { timeoutMs?: number; idempotencyKey?: string } = {},
): Promise<{ status: number; body: string }> {
	const org = await organizationOf(organizationId);
	const action = await db
		.select()
		.from(schema.aiActions)
		.where(
			and(
				eq(schema.aiActions.organization_id, org),
				eq(schema.aiActions.name, actionName),
				eq(schema.aiActions.enabled, true),
			),
		)
		.get();
	if (!action) throw notFound("AI action");

	const templateUrl = assertSafeActionUrlTemplate(action.url);
	const originPrefix = /^https:\/\/[^/?#]*/i.exec(action.url)?.[0] ?? action.url;
	const restTemplate = action.url.slice(originPrefix.length);

	const substitutedRest = restTemplate.replace(
		/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
		(_m, k: string) => encodeURIComponent(params[k] ?? ""),
	);
	const finalUrl = new URL(`${originPrefix}${substitutedRest}`);
	if (finalUrl.origin !== templateUrl.origin || isPrivateWebhookHost(finalUrl.toString())) {
		throw validation(
			"Refused to call an action URL whose origin changed or points to a private host",
		);
	}

	const headers: Record<string, string> = { "user-agent": "Mailroom-AI-Actions/1.0" };
	if (action.headers_encrypted) {
		const rawHeaders = JSON.parse(await decryptSecret(action.headers_encrypted)) as Record<
			string,
			string
		>;
		for (const [k, v] of Object.entries(rawHeaders)) {
			if (k.toLowerCase() === "host" || /[\r\n:]/.test(k) || /[\r\n]/.test(v)) continue;
			headers[k] = v;
		}
	}
	// The same change asked for twice for one message is one change, where the endpoint honors it.
	if (action.method !== "GET" && o.idempotencyKey) headers["idempotency-key"] = o.idempotencyKey;
	const init: RequestInit = {
		method: action.method,
		headers,
		redirect: "manual",
		signal: AbortSignal.timeout(Math.min(8_000, o.timeoutMs ?? 8_000)),
	};
	if (action.method === "POST" && action.body_template) {
		headers["content-type"] = headers["content-type"] ?? "application/json";
		// Escape substituted values so customer-controlled strings cannot inject JSON syntax.
		init.body = action.body_template.replace(
			/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
			(_m, k: string) => JSON.stringify(String(params[k] ?? "")).slice(1, -1),
		);
	}
	const res = await fetch(finalUrl.toString(), init);
	const body = await readLimitedText(res, 4000);
	return { status: res.status, body };
}

/**
 * Runs, before the model is asked, the reading actions Mailroom can fill in on its own (at most
 * three): "their last order" is usually what the question is about.
 */
export async function gatherAiActionContext(
	organizationId: string,
	context: ActionContext,
): Promise<{ name: string; description: string; body: string }[]> {
	const ready = (await listAiActions(organizationId))
		.filter((a) => a.enabled && a.method === "GET" && !a.needs.from_model.length)
		.flatMap((a) => {
			const params = ownParams(a, context);
			return params ? [{ a, params }] : [];
		})
		.slice(0, 3);
	const results = await Promise.all(
		ready.map(async ({ a, params }) => {
			try {
				const res = await executeAiAction(organizationId, a.name, params);
				return res.status >= 200 && res.status < 300 && res.body.trim()
					? [{ name: a.name, description: a.description, body: res.body.slice(0, 1500) }]
					: [];
			} catch {
				// An endpoint that's down never stops a reply.
				return [];
			}
		}),
	);
	return results.flat();
}
