import type { AiProvider } from "../lib/ai-models";
import { jsonIn } from "./ai-prompt";
import type { schema } from "./db";
import { ApiError } from "./errors";
import { decryptSecret } from "./org-aws";
import { reportError } from "./sentry";

/**
 * Asking an organization's model: Anthropic's Messages API, OpenAI (Chat Completions, and the
 * Responses API with tools, which its current models need for them), or a server that speaks
 * OpenAI's Chat Completions (OpenRouter, Gemini, Ollama, Workers AI…).
 *
 * A conversation with tools only grows: each turn the model wrote goes back exactly as it came.
 * Current Claude and OpenAI models refuse or forget their thinking otherwise.
 */

export type LlmSettings = Pick<
	typeof schema.orgAiSettings.$inferSelect,
	"provider" | "model" | "base_url" | "api_key_encrypted"
>;

/** A tool the model may call; its input is always an object of strings. */
export type LlmTool = {
	name: string;
	description: string;
	/** Its inputs, all required, with what each is. */
	input: Record<string, string>;
};
export type LlmCall = { id: string; name: string; input: Record<string, unknown> | null };

export type LlmMessage =
	| { role: "user" | "assistant"; content: string }
	/** What the model wrote with its calls, as its provider sent it. */
	| { role: "turn"; raw: unknown }
	/** What the calls answered, and what Mailroom adds after them. */
	| {
			role: "results";
			results: { id: string; content: string; error: boolean }[];
			note?: string;
	  };

export type LlmTurn = {
	text: string;
	/** Empty: it's done. */
	calls: LlmCall[];
	raw: unknown;
	tokens: { input: number; output: number };
};

type Ask = {
	system: string;
	messages: LlmMessage[];
	tools: LlmTool[];
	/** The tools stay in the request (its history has calls), but it must answer now. */
	noMoreTools: boolean;
	maxTokens: number;
	temperature: number;
	signal: AbortSignal;
};

/**
 * Room for what a model thinks before it writes. Current Claude and OpenAI models always think a
 * little, and it counts against the limit: with only the answer's length they'd stop with nothing
 * written (https://platform.claude.com/docs/en/build-with-claude/effort,
 * https://developers.openai.com/api/docs/guides/reasoning). Prompts set how long an answer is.
 */
const THINKING_ROOM = 4000;

/** How long a person waits for the Copilot before it gives up. */
const COPILOT_TIMEOUT_MS = 60_000;

/** The model or its server doesn't take tools: ask it again without them. */
export class NoToolsError extends Error {}

/** What the provider said went wrong, in its words. */
async function refusal(who: string, res: Response, tools: boolean) {
	const text = await res.text().catch(() => "");
	const error = (jsonIn(text)?.error ?? null) as { message?: unknown } | string | null;
	const said = typeof error === "string" ? error : error?.message;
	const message = `${who} HTTP ${res.status}: ${(typeof said === "string" ? said : text).slice(0, 300)}`;
	// "… does not support tools" (Ollama), "No endpoints found that support tool use" (OpenRouter).
	if (tools && [400, 404, 405, 422, 501].includes(res.status) && /tool|function/i.test(message))
		return new NoToolsError(message);
	return new Error(message);
}

/** One turn of the model's, with tools or without. Throws an ApiError that says what went wrong. */
export async function askModel(
	row: LlmSettings,
	o: {
		system: string;
		messages: LlmMessage[];
		tools?: LlmTool[];
		noMoreTools?: boolean;
		maxTokens?: number;
		temperature?: number;
		timeoutMs?: number;
	},
): Promise<LlmTurn> {
	if (!row.api_key_encrypted)
		throw new ApiError(422, "ai_not_configured", "Add an AI API key in Settings → AI first");
	const apiKey = await decryptSecret(row.api_key_encrypted);
	const timeoutMs = o.timeoutMs ?? COPILOT_TIMEOUT_MS;
	const ask: Ask = {
		system: o.system,
		messages: o.messages,
		tools: o.tools ?? [],
		noMoreTools: o.noMoreTools ?? false,
		maxTokens: o.maxTokens ?? 700,
		temperature: o.temperature ?? 0.3,
		signal: AbortSignal.timeout(timeoutMs),
	};
	try {
		const provider = row.provider as AiProvider;
		const turn =
			provider === "anthropic"
				? await askAnthropic(row, apiKey, ask)
				: ownOpenAi(row) && ask.tools.length
					? await askResponses(row, apiKey, ask)
					: await askChatCompletions(row, apiKey, ask);
		// A server that doesn't count: about four letters a token.
		if (!turn.tokens.input && !turn.tokens.output)
			turn.tokens = {
				input: Math.ceil(
					(ask.system.length + JSON.stringify([ask.messages, ask.tools]).length) / 4,
				),
				output: Math.ceil((turn.text.length + JSON.stringify(turn.calls).length) / 4),
			};
		return turn;
	} catch (error) {
		if (error instanceof NoToolsError) throw error;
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

/** One answer in words, without tools. */
export async function callLlm(
	row: LlmSettings,
	messages: { role: "system" | "user" | "assistant"; content: string }[],
	opts: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {},
): Promise<string> {
	const turn = await askModel(row, {
		system: messages
			.filter((m) => m.role === "system")
			.map((m) => m.content)
			.join("\n\n"),
		messages: messages.flatMap((m) =>
			m.role === "system" ? [] : [{ role: m.role, content: m.content }],
		),
		...opts,
	});
	return turn.text;
}

const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);

const inputSchema = (t: LlmTool) => ({
	type: "object",
	properties: Object.fromEntries(
		Object.entries(t.input).map(([k, description]) => [k, { type: "string", description }]),
	),
	required: Object.keys(t.input),
	additionalProperties: false,
});

/** A call's arguments as OpenAI writes them; null: not the JSON object it should be. */
function argumentsIn(raw: unknown): Record<string, unknown> | null {
	if (raw && typeof raw === "object" && !Array.isArray(raw))
		return raw as Record<string, unknown>;
	if (typeof raw !== "string") return null;
	try {
		const v: unknown = JSON.parse(raw || "{}");
		return v && typeof v === "object" && !Array.isArray(v)
			? (v as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

// ── Anthropic ────────────────────────────────────────────────────────────────

async function askAnthropic(
	row: LlmSettings,
	apiKey: string,
	{ system, messages, tools, noMoreTools, maxTokens, signal }: Ask,
): Promise<LlmTurn> {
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
			...(tools.length
				? {
						tools: tools.map((t) => ({
							name: t.name,
							description: t.description,
							input_schema: inputSchema(t),
						})),
						// Forcing a call answers 400 on current models: only "none" is safe.
						...(noMoreTools ? { tool_choice: { type: "none" } } : {}),
					}
				: {}),
			messages: messages.map((m) => {
				if (m.role === "turn") return { role: "assistant", content: m.raw };
				if (m.role !== "results") return { role: m.role, content: m.content };
				return {
					role: "user",
					content: [
						...m.results.map((r) => ({
							type: "tool_result",
							tool_use_id: r.id,
							content: r.content,
							...(r.error ? { is_error: true } : {}),
						})),
						...(m.note ? [{ type: "text", text: m.note }] : []),
					],
				};
			}),
		}),
		signal,
	});
	if (!res.ok) throw await refusal("Anthropic", res, tools.length > 0);
	const body = (await res.json()) as {
		content?: { type: string; text?: string; id?: string; name?: string; input?: unknown }[];
		stop_reason?: string;
		usage?: Record<string, unknown>;
	};
	if (body.stop_reason === "refusal") throw new Error("Anthropic: the model declined to answer");
	const content = body.content ?? [];
	const text = content
		.filter((c) => c.type === "text" && c.text)
		.map((c) => c.text)
		.join("\n")
		.trim();
	// A call cut off (max_tokens) or written with another stop reason may be half a call.
	const calls =
		body.stop_reason === "tool_use"
			? content.flatMap((c) =>
					c.type === "tool_use" && c.id && c.name
						? [{ id: c.id, name: c.name, input: argumentsIn(c.input) }]
						: [],
				)
			: [];
	if (!text && !calls.length)
		throw new Error(`Empty response from Anthropic (${body.stop_reason ?? "no reason"})`);
	const u = body.usage ?? {};
	return {
		text,
		calls,
		raw: content,
		tokens: {
			input:
				count(u.input_tokens) +
				count(u.cache_creation_input_tokens) +
				count(u.cache_read_input_tokens),
			output: count(u.output_tokens),
		},
	};
}

// ── OpenAI, and servers that speak its Chat Completions ──────────────────────

const openAiBase = (row: LlmSettings) =>
	(row.base_url || "https://api.openai.com/v1")
		.replace(/\/$/, "")
		.replace(/\/chat\/completions$/, "");

const ownOpenAi = (row: LlmSettings) =>
	row.provider === "openai" || new URL(openAiBase(row)).host === "api.openai.com";

async function askChatCompletions(
	row: LlmSettings,
	apiKey: string,
	{ system, messages, tools, noMoreTools, maxTokens, temperature, signal }: Ask,
): Promise<LlmTurn> {
	const own = ownOpenAi(row);
	const res = await fetch(`${openAiBase(row)}/chat/completions`, {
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
			messages: [
				...(system ? [{ role: "system", content: system }] : []),
				...messages.flatMap((m): unknown[] => {
					if (m.role === "turn") return [m.raw];
					if (m.role !== "results") return [{ role: m.role, content: m.content }];
					return [
						...m.results.map((r) => ({
							role: "tool",
							tool_call_id: r.id,
							content: r.content,
						})),
						...(m.note ? [{ role: "user", content: m.note }] : []),
					];
				}),
			],
			...(tools.length
				? {
						tools: tools.map((t) => ({
							type: "function",
							function: {
								name: t.name,
								description: t.description,
								parameters: inputSchema(t),
							},
						})),
						...(noMoreTools ? { tool_choice: "none" } : {}),
					}
				: {}),
		}),
		signal,
	});
	if (!res.ok) throw await refusal(own ? "OpenAI" : "AI provider", res, tools.length > 0);
	const body = (await res.json()) as {
		choices?: {
			message?: {
				content?: string | null;
				refusal?: string | null;
				tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[];
			};
			finish_reason?: string;
		}[];
		usage?: Record<string, unknown>;
	};
	const choice = body.choices?.[0];
	const text = choice?.message?.content?.trim() ?? "";
	// Cut off at its limit: the last call may be half written.
	const calls =
		tools.length && choice?.finish_reason !== "length"
			? (choice?.message?.tool_calls ?? []).flatMap((c) =>
					c.id && c.function?.name
						? [
								{
									id: c.id,
									name: c.function.name,
									input: argumentsIn(c.function.arguments),
								},
							]
						: [],
				)
			: [];
	if (!text && !calls.length)
		throw new Error(
			choice?.message?.refusal
				? "The model declined to answer"
				: `Empty response from the AI provider (${choice?.finish_reason ?? "no reason"})`,
		);
	return {
		text,
		calls,
		raw: { role: "assistant", ...choice?.message },
		tokens: {
			input: count(body.usage?.prompt_tokens),
			output: count(body.usage?.completion_tokens),
		},
	};
}

/**
 * OpenAI's Responses API: its current models call functions only here
 * (https://developers.openai.com/api/docs/guides/migrate-to-responses). Nothing is stored there
 * (`store: false`), so every item it wrote, its reasoning included, goes back with the next turn.
 */
async function askResponses(
	row: LlmSettings,
	apiKey: string,
	{ system, messages, tools, noMoreTools, maxTokens, signal }: Ask,
): Promise<LlmTurn> {
	const res = await fetch(`${openAiBase(row)}/responses`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${apiKey}`,
		},
		body: JSON.stringify({
			model: row.model,
			store: false,
			max_output_tokens: maxTokens + THINKING_ROOM,
			input: [
				...(system ? [{ role: "developer", content: system }] : []),
				...messages.flatMap((m): unknown[] => {
					if (m.role === "turn") return m.raw as unknown[];
					if (m.role !== "results") return [{ role: m.role, content: m.content }];
					return [
						...m.results.map((r) => ({
							type: "function_call_output",
							call_id: r.id,
							output: r.content,
						})),
						...(m.note ? [{ role: "user", content: m.note }] : []),
					];
				}),
			],
			tools: tools.map((t) => ({
				type: "function",
				name: t.name,
				description: t.description,
				parameters: inputSchema(t),
				strict: true,
			})),
			...(noMoreTools ? { tool_choice: "none" } : {}),
		}),
		signal,
	});
	if (!res.ok) throw await refusal("OpenAI", res, true);
	const body = (await res.json()) as {
		status?: string;
		incomplete_details?: { reason?: string } | null;
		output?: {
			type: string;
			call_id?: string;
			name?: string;
			arguments?: unknown;
			content?: { type: string; text?: string; refusal?: string }[];
		}[];
		usage?: Record<string, unknown>;
	};
	const output = body.output ?? [];
	const parts = output.flatMap((x) => (x.type === "message" ? (x.content ?? []) : []));
	const text = parts
		.filter((p) => p.type === "output_text" && p.text)
		.map((p) => p.text)
		.join("\n")
		.trim();
	const calls =
		body.status === "incomplete"
			? []
			: output.flatMap((x) =>
					x.type === "function_call" && x.call_id && x.name
						? [{ id: x.call_id, name: x.name, input: argumentsIn(x.arguments) }]
						: [],
				);
	if (!text && !calls.length)
		throw new Error(
			parts.some((p) => p.type === "refusal")
				? "The model declined to answer"
				: `Empty response from OpenAI (${body.incomplete_details?.reason ?? body.status ?? "no reason"})`,
		);
	return {
		text,
		calls,
		raw: output,
		tokens: {
			input: count(body.usage?.input_tokens),
			output: count(body.usage?.output_tokens),
		},
	};
}
