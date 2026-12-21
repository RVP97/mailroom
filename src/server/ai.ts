import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { AI_PROVIDERS, type AiProvider, DEFAULT_MODELS } from "../lib/ai-models";
import { DATA_RULE, jsonIn, tagged, untrusted } from "./ai-prompt";
import { bareAddress } from "./aws/mime";
import { db, schema } from "./db";
import { ApiError, validation } from "./errors";
import type { InboxActor } from "./inboxes";
import { decryptSecret, encryptSecret, organizationOf } from "./org-aws";
import { reportError } from "./sentry";
import { iso } from "./time";

/**
 * BYO-key AI Copilot & Auto-Responder for the Inbox.
 *
 * Organizations optionally plug in their own Anthropic, OpenAI, or OpenAI-compatible API key
 * (encrypted with AES-GCM via BETTER_AUTH_SECRET). Nothing leaves the Worker unless configured.
 * Automatic drafts and replies are in src/server/ai-auto.ts.
 */

export type { AiProvider };
export { AI_PROVIDERS, DEFAULT_MODELS };
export const AI_AUTO_MODES = ["off", "draft", "reply"] as const;
export type AiAutoMode = (typeof AI_AUTO_MODES)[number];
export const AI_TONES = ["clear", "friendly", "shorter", "formal"] as const;
export type AiTone = (typeof AI_TONES)[number];

export type OrgAiRow = typeof schema.orgAiSettings.$inferSelect;

const saveSchema = z.object({
	provider: z.enum(AI_PROVIDERS).optional(),
	model: z.string().trim().min(1).max(120).optional(),
	base_url: z.string().trim().max(500).nullable().optional(),
	api_key: z.string().trim().min(4).max(500).optional(),
	clear_key: z.boolean().optional(),
	copilot_enabled: z.boolean().optional(),
	auto_mode: z.enum(AI_AUTO_MODES).optional(),
	system_prompt: z.string().max(4000).nullable().optional(),
});

export function aiSettingsView(row: OrgAiRow | null) {
	return {
		configured: Boolean(row?.api_key_encrypted),
		provider: (row?.provider ?? "anthropic") as AiProvider,
		model: row?.model ?? DEFAULT_MODELS.anthropic,
		base_url: row?.base_url ?? null,
		api_key_hint: row?.api_key_hint ?? null,
		copilot_enabled: row?.copilot_enabled ?? true,
		auto_mode: (row?.auto_mode ?? "off") as AiAutoMode,
		system_prompt: row?.system_prompt ?? null,
		updated_at: row?.updated_at ?? null,
	};
}

export async function getAiSettings(organizationId: string): Promise<OrgAiRow | null> {
	const org = await organizationOf(organizationId);
	return (
		(await db
			.select()
			.from(schema.orgAiSettings)
			.where(eq(schema.orgAiSettings.organization_id, org))
			.get()) ?? null
	);
}

/** The settings as they'd be saved with these changes. */
async function mergeSettings(org: string, raw: unknown, userId: string, now: number) {
	const v = saveSchema.parse(raw ?? {});
	const prev = await getAiSettings(org);
	const provider: AiProvider = v.provider ?? (prev?.provider as AiProvider) ?? "anthropic";
	const baseUrl =
		v.base_url !== undefined ? v.base_url?.trim() || null : (prev?.base_url ?? null);
	if (baseUrl && !/^https?:\/\/\S+$/i.test(baseUrl))
		throw validation("base_url: must start with https:// or http://");
	if (provider === "compatible" && !baseUrl)
		throw validation("base_url: required for an OpenAI-compatible provider");

	let encrypted = prev?.api_key_encrypted ?? null;
	let hint = prev?.api_key_hint ?? null;
	if (v.clear_key) {
		encrypted = null;
		hint = null;
	} else if (v.api_key) {
		encrypted = await encryptSecret(v.api_key);
		hint = v.api_key.length >= 4 ? `…${v.api_key.slice(-4)}` : "saved";
	}

	// Another provider doesn't have the old one's model.
	const kept = prev?.provider === provider ? prev.model : null;
	return {
		organization_id: org,
		provider,
		model: v.model ?? kept ?? DEFAULT_MODELS[provider],
		base_url: baseUrl,
		api_key_encrypted: encrypted,
		api_key_hint: hint,
		copilot_enabled: v.copilot_enabled ?? prev?.copilot_enabled ?? true,
		auto_mode: v.auto_mode ?? (prev?.auto_mode as AiAutoMode) ?? "off",
		system_prompt:
			v.system_prompt !== undefined
				? v.system_prompt?.trim() || null
				: (prev?.system_prompt ?? null),
		updated_by: userId,
		updated_at: iso(now),
	};
}

export async function saveAiSettings(
	organizationId: string,
	raw: unknown,
	userId: string,
	now = Date.now(),
) {
	const org = await organizationOf(organizationId);
	const row = await mergeSettings(org, raw, userId, now);
	await db
		.insert(schema.orgAiSettings)
		.values(row)
		.onConflictDoUpdate({ target: schema.orgAiSettings.organization_id, set: row });
	return aiSettingsView(row);
}

export async function clearAiSettings(organizationId: string) {
	const org = await organizationOf(organizationId);
	await db.delete(schema.orgAiSettings).where(eq(schema.orgAiSettings.organization_id, org));
	return aiSettingsView(null);
}

/**
 * Asks the provider for one word, with the saved settings or the ones given (nothing is saved),
 * and answers what the provider really said when it refuses.
 */
export async function testAiConnection(organizationId: string, raw: unknown, userId: string) {
	const now = Date.now();
	const row = await mergeSettings(await organizationOf(organizationId), raw, userId, now);
	const { provider, model } = row;
	try {
		await callLlm(row, [{ role: "user", content: "Reply with the single word: ready" }], {
			maxTokens: 50,
			timeoutMs: 30_000,
		});
		return { ok: true, provider, model, ms: Date.now() - now, error: null };
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return { ok: false, provider, model, ms: Date.now() - now, error: error.message };
	}
}

// ── LLM invocation ───────────────────────────────────────────────────────────

interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

/**
 * Room for what a model thinks before it writes. Current Claude and OpenAI models always think a
 * little, and it counts against the limit: with only the answer's length they'd stop with nothing
 * written (https://platform.claude.com/docs/en/build-with-claude/effort,
 * https://developers.openai.com/api/docs/guides/reasoning). Prompts set how long an answer is.
 */
const THINKING_ROOM = 4000;

/** How long a person waits for the Copilot before it gives up. */
const COPILOT_TIMEOUT_MS = 60_000;

/** What the provider said went wrong, in its words. */
async function refusal(who: string, res: Response) {
	const text = await res.text().catch(() => "");
	const error = (jsonIn(text)?.error ?? null) as { message?: unknown } | string | null;
	const said = typeof error === "string" ? error : error?.message;
	return new Error(
		`${who} HTTP ${res.status}: ${(typeof said === "string" ? said : text).slice(0, 300)}`,
	);
}

export async function callLlm(
	row: Pick<OrgAiRow, "provider" | "model" | "base_url" | "api_key_encrypted">,
	messages: ChatMessage[],
	opts: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {},
): Promise<string> {
	if (!row.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Add an AI API key in Settings → General first",
		);
	const apiKey = await decryptSecret(row.api_key_encrypted);
	const maxTokens = opts.maxTokens ?? 700;
	const timeoutMs = opts.timeoutMs ?? COPILOT_TIMEOUT_MS;
	const signal = AbortSignal.timeout(timeoutMs);

	try {
		return row.provider === "anthropic"
			? await askAnthropic(row, apiKey, messages, maxTokens, signal)
			: await askOpenAi(row, apiKey, messages, maxTokens, opts.temperature ?? 0.3, signal);
	} catch (error) {
		await reportError(error);
		if (error instanceof ApiError) throw error;
		if (error instanceof Error && error.name === "TimeoutError")
			throw new ApiError(
				504,
				"ai_timeout",
				`The AI provider didn't answer within ${Math.max(1, Math.round(timeoutMs / 1000))} seconds`,
			);
		throw new ApiError(
			502,
			"ai_upstream_error",
			error instanceof Error ? error.message : "The AI provider could not answer",
		);
	}
}

async function askAnthropic(
	row: Pick<OrgAiRow, "model" | "base_url">,
	apiKey: string,
	messages: ChatMessage[],
	maxTokens: number,
	signal: AbortSignal,
) {
	const system = messages
		.filter((m) => m.role === "system")
		.map((m) => m.content)
		.join("\n\n");
	const turns = messages.filter((m) => m.role !== "system");
	const base = (row.base_url || "https://api.anthropic.com").replace(/\/$/, "");
	const res = await fetch(`${base}/v1/messages`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-api-key": apiKey,
			"anthropic-version": "2023-06-01",
		},
		// No temperature, top_p or top_k: Claude 4.7 and later answer 400 to them. No `thinking`
		// either: Sonnet 5.6 refuses turning it off or giving it a budget, and older models think
		// only when asked (https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide).
		body: JSON.stringify({
			model: row.model,
			max_tokens: maxTokens + THINKING_ROOM,
			...(system ? { system } : {}),
			messages: turns,
		}),
		signal,
	});
	if (!res.ok) throw await refusal("Anthropic", res);
	const body = (await res.json()) as {
		content?: { type: string; text?: string }[];
		stop_reason?: string;
	};
	if (body.stop_reason === "refusal") throw new Error("Anthropic: the model declined to answer");
	const text = (body.content ?? [])
		.filter((c) => c.type === "text" && c.text)
		.map((c) => c.text)
		.join("\n")
		.trim();
	if (!text)
		throw new Error(`Empty response from Anthropic (${body.stop_reason ?? "no reason"})`);
	return text;
}

/** OpenAI, or a server that speaks its /chat/completions (OpenRouter, Ollama, Workers AI…). */
async function askOpenAi(
	row: Pick<OrgAiRow, "provider" | "model" | "base_url">,
	apiKey: string,
	messages: ChatMessage[],
	maxTokens: number,
	temperature: number,
	signal: AbortSignal,
) {
	const base = (row.base_url || "https://api.openai.com/v1").replace(/\/$/, "");
	const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
	const own = row.provider === "openai" || new URL(base).host === "api.openai.com";
	const res = await fetch(endpoint, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${apiKey}`,
		},
		body: JSON.stringify({
			model: row.model,
			// OpenAI's reasoning models refuse max_tokens, and any temperature but their own
			// (https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).
			// Compatible servers may know only the old names.
			...(own
				? { max_completion_tokens: maxTokens + THINKING_ROOM }
				: { max_tokens: maxTokens, temperature }),
			messages,
		}),
		signal,
	});
	if (!res.ok) throw await refusal(own ? "OpenAI" : "AI provider", res);
	const body = (await res.json()) as {
		choices?: {
			message?: { content?: string | null; refusal?: string | null };
			finish_reason?: string;
		}[];
	};
	const choice = body.choices?.[0];
	const text = choice?.message?.content?.trim();
	if (!text)
		throw new Error(
			choice?.message?.refusal
				? "The model declined to answer"
				: `Empty response from the AI provider (${choice?.finish_reason ?? "no reason"})`,
		);
	return text;
}

/** The JSON a prompt asked for; an answer without it is the provider's failure, said as such. */
function askedJson(raw: string) {
	const value = jsonIn(raw);
	if (!value)
		throw new ApiError(
			502,
			"ai_bad_answer",
			"The AI didn't answer in the form Mailroom asked for: try again, or use another model",
		);
	return value;
}

const words = (v: unknown, max: number) =>
	typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

// ── Grounding context ────────────────────────────────────────────────────────

/**
 * Who the customer provably is: a chat visitor the website signed in (src/server/chat-identity.ts),
 * or an email's sender when DMARC passed, which is what ties the From address to its domain. A
 * typed email, a WhatsApp name or an unauthenticated From is only what someone says: anyone can
 * say they're another customer. An email whose answers go to another address doesn't count either:
 * a signed message can be sent again with a new Reply-To.
 */
export async function verifiedIdentity(
	x: Pick<
		typeof schema.conversations.$inferSelect,
		"id" | "channel" | "visitor_user_id" | "visitor_email" | "visitor_email_verified"
	>,
): Promise<{ email: string | null; userId: string | null } | null> {
	if (x.channel === "chat")
		return x.visitor_user_id
			? {
					userId: x.visitor_user_id,
					email: x.visitor_email_verified ? x.visitor_email : null,
				}
			: null;
	if (x.channel !== "email") return null;
	const last = await lastReceived(x.id);
	if (last?.dmarc !== "PASS") return null;
	const email = bareAddress(last.from).toLowerCase();
	// One address and nothing that looks like a second (a name with <someone@else> in it).
	if ((last.from.match(/@[^\s<>]+>/g)?.length ?? 0) > 1) return null;
	if (!/^[^\s@<>",;:]+@[^\s@<>",;:]+$/.test(email)) return null;
	if (last.reply_to?.some((a) => bareAddress(a).toLowerCase() !== email)) return null;
	return { email, userId: null };
}

const lastReceived = (conversationId: string) =>
	db
		.select({
			id: schema.receivedEmails.id,
			from: schema.receivedEmails.from,
			reply_to: schema.receivedEmails.reply_to,
			dmarc: schema.receivedEmails.dmarc,
		})
		.from(schema.receivedEmails)
		.where(eq(schema.receivedEmails.conversation_id, conversationId))
		.orderBy(desc(schema.receivedEmails.created_at), desc(schema.receivedEmails.id))
		.limit(1)
		.get();

/**
 * What a model is told about a conversation. `reader` is who sees its answer: "team" (the Copilot:
 * a person reads it first) or "customer" (nobody does), which leaves out what only the team may
 * know (notes, segments), anything about a person who isn't verified, and the earlier thread when
 * the answer would go to someone else than the customer who started it.
 */
export async function buildContext(
	actor: InboxActor,
	conversationId: string,
	o: {
		reader?: "team" | "customer";
		/** The conversation alone: no articles, saved replies or live actions. */
		bare?: boolean;
	} = {},
) {
	const forCustomer = o.reader === "customer";
	const [
		{ getConversation },
		{ articleView, helpCenterOf, searchArticles },
		{ listSavedReplies },
		{ personPanel },
	] = await Promise.all([
		import("./conversations"),
		import("./help-center"),
		import("./inbox-workflow"),
		import("./timeline"),
	]);
	const conv = await getConversation(actor, conversationId, { bodies: true, markRead: false });
	const row = await db
		.select()
		.from(schema.conversations)
		.where(eq(schema.conversations.id, conversationId))
		.get();
	const identity = row ? await verifiedIdentity(row) : null;

	const spoken = conv.timeline.filter(
		(t) =>
			t.type === "inbound" ||
			t.type === "reply" ||
			t.type === "chat" ||
			(t.type === "note" && !forCustomer),
	);
	const fromCustomer = (t: (typeof spoken)[number]) =>
		t.type === "inbound" || (t.type === "chat" && t.author.type === "visitor");
	const latest = spoken.findLast(fromCustomer);
	const question = latest && "text" in latest ? (latest.text ?? "").trim() : "";
	let recent = spoken.slice(-14);
	if (forCustomer && latest?.type === "inbound") {
		const goesTo = latest.reply_to?.length ? latest.reply_to : [latest.from];
		if (goesTo.some((a) => bareAddress(a).toLowerCase() !== row?.contact_address))
			recent = [latest];
	}

	const actionParams: Record<string, string> = {
		conversation_id: conv.id,
		subject: conv.subject || "",
		...(identity?.email
			? { email: identity.email, contact_email: identity.email, contact: identity.email }
			: {}),
		...(identity?.userId ? { user_id: identity.userId } : {}),
	};
	// The team's own panel shows the same person; a customer hears only about themselves.
	const about = forCustomer ? identity?.email : (row?.contact_address ?? conv.contact);
	const queryText = o.bare ? "" : (question || conv.subject || "").slice(0, 400);

	const [articlesRes, center, saved, person, knowledgeChunks, actionResults] = await Promise.all([
		queryText
			? searchArticles(conv.brand_id, queryText, { limit: 4 }).catch(() => ({ results: [] }))
			: { results: [] },
		o.bare ? null : helpCenterOf(conv.brand_id).catch(() => null),
		o.bare ? [] : listSavedReplies(actor, { inbox: conv.inbox_id }).catch(() => []),
		about ? personPanel(conv.brand_id, about, conv.id).catch(() => null) : null,
		queryText
			? import("./ai-knowledge")
					.then((m) => m.searchKnowledgeChunks(conv.brand_id, queryText, 4))
					.catch(() => [])
			: [],
		o.bare
			? []
			: import("./ai-knowledge")
					.then((m) => m.gatherAiActionContext(conv.brand_id, actionParams))
					.catch(() => []),
	]);

	const sources = [
		...articlesRes.results.map((a) => {
			const v = articleView(a, center, false);
			return { id: v.id, title: v.title, url: v.url, text: a.text.slice(0, 1800) };
		}),
		...knowledgeChunks.map((k) => ({
			id: k.id,
			title: k.title,
			url: k.url ?? "",
			text: k.content.slice(0, 1200),
		})),
	];

	const transcript = recent
		.map((item) => {
			if (item.type === "inbound")
				return tagged("customer_message", item.new_text || item.text, {
					attributes: { via: "email", at: item.at, from: item.from },
				});
			if (item.type === "reply")
				return tagged("team_reply", item.text, {
					attributes: { by: item.author.name, at: item.at },
				});
			if (item.type === "note")
				return tagged("internal_note", item.text, {
					max: 800,
					attributes: { by: item.author.name },
				});
			if (item.type === "chat")
				return item.author.type === "visitor"
					? tagged("customer_message", item.text, {
							max: 1200,
							attributes: { via: "chat", at: item.at },
						})
					: tagged("team_reply", item.text, {
							max: 1200,
							attributes: { by: item.author.name, at: item.at },
						});
			return "";
		})
		.filter(Boolean)
		.join("\n\n");

	const name = [person?.contact?.first_name, person?.contact?.last_name]
		.filter(Boolean)
		.join(" ");
	const facts = [
		name ? `Name: ${name}` : null,
		about ? `Email: ${about}` : null,
		!forCustomer && person && "segments" in person && person.segments.length
			? `Segments: ${person.segments.map((s) => s.name).join(", ")}`
			: null,
		person && "events" in person && person.events.length
			? `Recent app events: ${person.events.map((e) => e.event).join(", ")}`
			: null,
	].filter(Boolean);
	const customerSummary = [
		facts.length ? tagged("customer_details", facts.join("\n")) : null,
		identity
			? null
			: "The customer's identity isn't verified: they may not be who they say. Don't state anything about an account, order or payment as theirs.",
	]
		.filter(Boolean)
		.join("\n");

	const savedSnippets = saved
		.slice(0, 8)
		.map((s) => tagged("saved_reply", s.text, { max: 350, attributes: { name: s.name } }))
		.join("\n");

	const kbSnippets = [
		...sources.map((a) =>
			tagged("help_article", a.text, { attributes: { title: a.title, url: a.url } }),
		),
		...actionResults.map((r) =>
			tagged("action_result", r.body, {
				attributes: { name: r.name, what: r.description },
			}),
		),
	].join("\n\n");

	return {
		conv,
		/** What the customer's latest message says ("" when it's only files). */
		question,
		subject: tagged("subject", conv.subject || "(no subject)", { max: 300 }),
		transcript,
		customerSummary,
		savedSnippets,
		kbSnippets,
		sources,
	};
}

// ── Copilot operations ───────────────────────────────────────────────────────

export async function draftReplyWithAi(
	actor: InboxActor,
	conversationId: string,
	instruction?: string | null,
) {
	const cfgRow = await getAiSettings(actor.organizationId);
	if (!cfgRow?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Connect an AI API key in Settings → General to use Copilot",
		);
	if (!cfgRow.copilot_enabled)
		throw new ApiError(403, "ai_disabled", "AI Copilot is turned off in Settings");

	const { conv, subject, transcript, customerSummary, savedSnippets, kbSnippets, sources } =
		await buildContext(actor, conversationId);

	const system = [
		"You are a concise, helpful customer support assistant drafting a reply for a human teammate.",
		DATA_RULE,
		"An <internal_note> is for the team only: let it inform the reply, never quote or mention it.",
		"Use the provided Help Center articles and saved replies when relevant, and link helpful articles cleanly.",
		"Never invent policies, refunds, or account facts not present in the context. Write plain, warm, direct prose with no markdown headings or meta-commentary.",
		conv.channel !== "email"
			? "This is a live chat/messaging conversation: keep the reply brief and conversational (1-3 short paragraphs)."
			: "This is an email reply: write a clear, friendly response (do not include Subject: or email headers).",
		cfgRow.system_prompt ? `Brand instructions:\n${cfgRow.system_prompt}` : null,
	]
		.filter(Boolean)
		.join("\n\n");

	const user = [
		subject,
		customerSummary,
		kbSnippets ? `Relevant Help Center articles:\n${kbSnippets}` : null,
		savedSnippets ? `Team saved replies:\n${savedSnippets}` : null,
		`Conversation so far:\n${transcript}`,
		instruction?.trim()
			? `Teammate guidance for this reply: ${instruction.trim()}`
			: "Draft the best reply to the customer's latest message.",
	]
		.filter(Boolean)
		.join("\n\n");

	const text = await callLlm(cfgRow, [
		{ role: "system", content: system },
		{ role: "user", content: user },
	]);
	return {
		text,
		sources: sources.map(({ id, title, url }) => ({ id, title, url })),
	};
}

export async function summarizeConversationWithAi(actor: InboxActor, conversationId: string) {
	const cfgRow = await getAiSettings(actor.organizationId);
	if (!cfgRow?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Connect an AI API key in Settings → General to use Copilot",
		);
	if (!cfgRow.copilot_enabled)
		throw new ApiError(403, "ai_disabled", "AI Copilot is turned off in Settings");

	const { subject, transcript, customerSummary } = await buildContext(actor, conversationId, {
		bare: true,
	});
	const raw = await callLlm(
		cfgRow,
		[
			{
				role: "system",
				content: `Summarize this support conversation for a teammate taking over. ${DATA_RULE} Reply with JSON only: {"summary":"1-2 sentences","bullets":["key point 1","key point 2"],"sentiment":"positive"|"neutral"|"frustrated"}`,
			},
			{
				role: "user",
				content: `${subject}\n${customerSummary}\n\n${transcript}`,
			},
		],
		{ maxTokens: 400, temperature: 0.2 },
	);
	const parsed = jsonIn(raw);
	if (!parsed) return { summary: raw, bullets: [], sentiment: "neutral" as const };
	return {
		summary: words(parsed.summary, 2000) ?? raw,
		bullets: Array.isArray(parsed.bullets)
			? parsed.bullets.filter((b): b is string => typeof b === "string").slice(0, 6)
			: [],
		sentiment: (["positive", "neutral", "frustrated"].includes(String(parsed.sentiment))
			? parsed.sentiment
			: "neutral") as "positive" | "neutral" | "frustrated",
	};
}

export async function polishReplyWithAi(organizationId: string, text: string, tone: AiTone) {
	const cfgRow = await getAiSettings(organizationId);
	if (!cfgRow?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Connect an AI API key in Settings → General to use Copilot",
		);
	if (!cfgRow.copilot_enabled)
		throw new ApiError(403, "ai_disabled", "AI Copilot is turned off in Settings");
	const goal: Record<AiTone, string> = {
		clear: "Make this reply clearer, fix grammar, and keep the exact meaning and facts.",
		friendly: "Make this reply warmer and more friendly while keeping it concise and accurate.",
		shorter:
			"Make this reply significantly shorter and tighter without losing key information.",
		formal: "Make this reply more polished and professional while staying natural.",
	};
	const out = await callLlm(
		cfgRow,
		[
			{
				role: "system",
				content: `${goal[tone]} Return only the rewritten reply with no commentary or quotes.`,
			},
			{ role: "user", content: text.slice(0, 12_000) },
		],
		{ maxTokens: 700, temperature: 0.3 },
	);
	return { text: out };
}

// ── Email copywriting & Help Center AI helpers ──────────────────────────────

export async function aiAssistEmailCopy(
	organizationId: string,
	input: {
		mode: "subjects" | "rewrite" | "spam_check";
		subject?: string;
		body: string;
		instruction?: string;
	},
) {
	const cfg = await getAiSettings(organizationId);
	if (!cfg?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Configure an AI API key in Settings → General first",
		);
	if (input.mode === "subjects") {
		const raw = await callLlm(
			cfg,
			[
				{
					role: "system",
					content:
						'You are an email copywriter. Given an email draft, suggest 5 concise, high-open-rate subject lines (under 60 chars, no clickbait or ALL CAPS) and 2 preview text options. Return JSON only: {"subjects":["..."],"previews":["..."]}',
				},
				{
					role: "user",
					content: [
						input.subject ? `Current subject: ${input.subject}` : null,
						input.instruction ? `Goal: ${input.instruction}` : null,
						`Email content:\n${input.body.slice(0, 4000)}`,
					]
						.filter(Boolean)
						.join("\n\n"),
				},
			],
			{ maxTokens: 450, temperature: 0.6 },
		);
		const parsed = jsonIn(raw);
		if (!parsed) return { subjects: [], previews: [], text: raw };
		const list = (v: unknown, n: number) =>
			(Array.isArray(v) ? v : [])
				.filter((x): x is string => typeof x === "string")
				.slice(0, n);
		return { subjects: list(parsed.subjects, 5), previews: list(parsed.previews, 3), text: "" };
	}

	if (input.mode === "spam_check") {
		const text = await callLlm(
			cfg,
			[
				{
					role: "system",
					content:
						"You are an email deliverability specialist. Briefly review the subject and copy for spam triggers, unclear CTA, or readability issues. Give 3-5 short, actionable bullet points.",
				},
				{
					role: "user",
					content: `Subject: ${input.subject ?? "(none)"}\n\n${input.body.slice(0, 5000)}`,
				},
			],
			{ maxTokens: 450, temperature: 0.2 },
		);
		return { subjects: [], previews: [], text };
	}

	const text = await callLlm(
		cfg,
		[
			{
				role: "system",
				content:
					"You are an email copy editor. Rewrite the given email copy to be clearer, punchier, and scannable while preserving any {{{MERGE_TAGS}}} and links verbatim. Return only the rewritten copy.",
			},
			{
				role: "user",
				content: [
					input.instruction ? `Instruction: ${input.instruction}` : null,
					input.body.slice(0, 5000),
				]
					.filter(Boolean)
					.join("\n\n"),
			},
		],
		{ maxTokens: 700, temperature: 0.4 },
	);
	return { subjects: [], previews: [], text };
}

/** Generate a complete Help Center article draft from an unanswered customer question (help gap). */
export async function aiDraftHelpArticle(
	organizationId: string,
	brandId: string,
	question: string,
) {
	const cfg = await getAiSettings(organizationId);
	if (!cfg?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Configure an AI API key in Settings → General first",
		);
	const { listArticles } = await import("./help-center");
	const existing = (await listArticles([brandId], { status: "published" })).slice(0, 6);
	const styleRef = existing
		.map((a) => `- ${a.title} [${a.category ?? "General"}]: ${a.description ?? ""}`)
		.join("\n");
	const raw = await callLlm(
		cfg,
		[
			{
				role: "system",
				content: [
					"You write clear, helpful Help Center articles for a customer support knowledge base.",
					DATA_RULE,
					"Write in concise, direct paragraphs with clear headings or numbered steps. If specific company details (like exact pricing or phone numbers) are unknown, insert a brief [TODO: ...] placeholder so the editor can fill it in before publishing.",
					'Return JSON only: {"title":"...","description":"One-line summary","category":"Short category","paragraphs":["<p>...</p>"]}',
					cfg.system_prompt ? `Brand instructions:\n${cfg.system_prompt}` : null,
				]
					.filter(Boolean)
					.join("\n\n"),
			},
			{
				role: "user",
				content: [
					`Customer question to answer:\n${tagged("customer_question", question, { max: 400 })}`,
					styleRef ? `Existing articles for tone & category style:\n${styleRef}` : null,
				]
					.filter(Boolean)
					.join("\n\n"),
			},
		],
		{ maxTokens: 1000, temperature: 0.35 },
	);
	const parsed = askedJson(raw);
	const title = (words(parsed.title, 160) ?? question).trim().slice(0, 160);
	const htmlBody = (Array.isArray(parsed.paragraphs) ? parsed.paragraphs : [])
		.filter((p): p is string => typeof p === "string")
		.map((p) => (p.trim().startsWith("<") ? p.trim() : `<p>${p.trim()}</p>`))
		.join("\n");
	return {
		title,
		description: words(parsed.description, 300),
		category: words(parsed.category, 60),
		html: htmlBody || `<p>${untrusted(question)}</p>`,
	};
}

/** Translate a Help Center article into another language (BCP-47 tag like "es", "fr", "de", "pt"). */
export async function aiTranslateHelpArticle(
	organizationId: string,
	article: {
		title: string;
		description?: string | null;
		category?: string | null;
		html: string;
	},
	targetLocale: string,
) {
	const cfg = await getAiSettings(organizationId);
	if (!cfg?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Configure an AI API key in Settings → General first",
		);
	const raw = await callLlm(
		cfg,
		[
			{
				role: "system",
				content: `You are a professional technical translator. Translate the Help Center article accurately into language "${targetLocale}". Keep all HTML structure, tags, links, and URLs intact — translate only human-readable text. Return JSON only: {"title":"...","description":"...","category":"...","html":"..."}`,
			},
			{
				role: "user",
				content: JSON.stringify({
					title: article.title,
					description: article.description ?? "",
					category: article.category ?? "",
					html: article.html.slice(0, 12_000),
				}),
			},
		],
		{ maxTokens: 2000, temperature: 0.2 },
	);
	const parsed = askedJson(raw);
	return {
		title: words(parsed.title, 160) ?? article.title.trim().slice(0, 160),
		description: words(parsed.description, 300),
		category: words(parsed.category, 60),
		html: words(parsed.html, Number.POSITIVE_INFINITY) ?? article.html,
	};
}

// ── Inbound AI Auto-Triage (tags, priority, sentiment escalation) ────────────

const TRIAGE_PRIORITIES = new Set(["urgent", "high", "normal", "low"]);
const TRIAGE_SENTIMENTS = new Set(["positive", "neutral", "frustrated"]);

export async function triageConversationWithAi(
	actor: InboxActor,
	conversationId: string,
	now = Date.now(),
) {
	const cfgRow = await getAiSettings(actor.organizationId);
	if (!cfgRow?.api_key_encrypted)
		throw new ApiError(
			422,
			"ai_not_configured",
			"Connect an AI API key in Settings → General to use AI Triage",
		);
	if (!cfgRow.copilot_enabled)
		throw new ApiError(403, "ai_disabled", "AI Copilot is turned off in Settings");

	const { conv, subject, transcript, customerSummary } = await buildContext(
		actor,
		conversationId,
		{ bare: true },
	);
	const raw = await callLlm(
		cfgRow,
		[
			{
				role: "system",
				content: [
					"You triage incoming customer support conversations.",
					DATA_RULE,
					"Classify priority (urgent|high|normal|low), sentiment (positive|neutral|frustrated), up to 3 concise lowercase tags (e.g. billing, bug, feature, account, refund, onboarding, security, delivery), and a 1-sentence reason.",
					'Respond with JSON only: {"priority":"normal","sentiment":"neutral","tags":["billing"],"reason":"..."}',
				].join("\n\n"),
			},
			{
				role: "user",
				content: [subject, customerSummary, `Conversation:\n${transcript}`].join("\n\n"),
			},
		],
		{ maxTokens: 250, temperature: 0.1 },
	);

	const parsed = askedJson(raw);
	const sentiment = (
		TRIAGE_SENTIMENTS.has(String(parsed.sentiment)) ? parsed.sentiment : "neutral"
	) as "positive" | "neutral" | "frustrated";
	let priority = (TRIAGE_PRIORITIES.has(String(parsed.priority)) ? parsed.priority : "normal") as
		| "urgent"
		| "high"
		| "normal"
		| "low";
	// Escalate frustrated customers to at least high priority.
	if (sentiment === "frustrated" && (priority === "normal" || priority === "low")) {
		priority = "high";
	}
	const suggestedTags = Array.isArray(parsed.tags)
		? parsed.tags
				.filter((t): t is string => typeof t === "string")
				.map((t) =>
					t
						.trim()
						.toLowerCase()
						.replace(/[^a-z0-9-]+/g, "-")
						.replace(/^-|-$/g, "")
						.slice(0, 32),
				)
				.filter(Boolean)
				.slice(0, 3)
		: [];
	const mergedTags = [...new Set([...(conv.tags ?? []), ...suggestedTags])].slice(0, 10);
	const reason = words(parsed.reason, 300);

	await db
		.update(schema.conversations)
		.set({
			priority,
			tags: mergedTags,
			updated_at: iso(now),
		})
		.where(eq(schema.conversations.id, conv.id));

	if (sentiment === "frustrated") {
		await db.insert(schema.conversationNotes).values({
			id: `nt_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
			organization_id: conv.brand_id ?? actor.organizationId,
			conversation_id: conv.id,
			author_type: "agent",
			author_id: "ai-assistant",
			author_name: "AI Triage",
			text: `Customer appears frustrated — escalated priority to ${priority}.${reason ? ` ${reason}` : ""}`,
			mentions: null,
			created_at: iso(now),
			updated_at: iso(now),
		});
	}

	return {
		conversation_id: conv.id,
		priority,
		sentiment,
		tags: mergedTags,
		added_tags: suggestedTags,
		reason,
	};
}
