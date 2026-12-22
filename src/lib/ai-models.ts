/**
 * The models Settings → AI suggests for each AI provider. The field takes any id: these are
 * only the ones known to work with how src/server/ai.ts asks (checked 2026-12-21).
 *
 * - Anthropic: https://platform.claude.com/docs/en/models/overview, and what has been retired:
 *   https://platform.claude.com/docs/en/about-claude/model-deprecations
 * - OpenAI: https://developers.openai.com/api/docs/models (gpt-4o-mini, the default before,
 *   shuts down 2027-01-14: https://developers.openai.com/api/docs/deprecations)
 */

export const AI_PROVIDERS = ["anthropic", "openai", "compatible"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const KNOWN_MODELS: Record<AiProvider, { id: string; name: string }[]> = {
	anthropic: [
		{ id: "claude-sonnet-5-6", name: "Sonnet 5.6" },
		{ id: "claude-haiku-5-5", name: "Haiku 5.5" },
		{ id: "claude-opus-5-6", name: "Opus 5.6" },
	],
	openai: [
		{ id: "gpt-6-luna", name: "GPT-6 Luna" },
		{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
		{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
	],
	// Whatever the server runs: this one is OpenRouter's name for it.
	compatible: [{ id: "meta-llama/llama-3.3-70b-instruct", name: "Llama 3.3 70B" }],
};

export const DEFAULT_MODELS: Record<AiProvider, string> = {
	anthropic: "claude-sonnet-5-6",
	openai: "gpt-6-luna",
	compatible: "meta-llama/llama-3.3-70b-instruct",
};

/** US dollars per million tokens. */
export type ModelPrice = { input: number; output: number };

/**
 * What the known models cost, for a test's estimate and what a run cost (checked 2026-12-21).
 * https://platform.claude.com/docs/en/about-claude/pricing,
 * https://developers.openai.com/api/docs/pricing
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
	"claude-sonnet-5-6": { input: 2, output: 10 },
	"claude-haiku-5-5": { input: 0.1, output: 0.5 },
	"claude-opus-5-6": { input: 4, output: 20 },
	"gpt-6-luna": { input: 0.1, output: 0.5 },
	"gpt-6.2-sol": { input: 2, output: 10 },
	"gpt-6.3-astra": { input: 8, output: 40 },
};

/**
 * What the model costs: the organization's own numbers, or the list price when the provider itself
 * is asked (a gateway or a server of theirs has its own). null: not known.
 */
export function priceOf(s: {
	provider: string;
	model: string;
	base_url: string | null;
	price_input?: number | null;
	price_output?: number | null;
}): ModelPrice | null {
	if (s.price_input != null && s.price_output != null)
		return { input: s.price_input, output: s.price_output };
	const official =
		!s.base_url || /^https:\/\/api\.(anthropic|openai)\.com(\/|$)/i.test(s.base_url);
	return s.provider !== "compatible" && official ? (MODEL_PRICES[s.model] ?? null) : null;
}

export const costOf = (price: ModelPrice, tokens: { input: number; output: number }) =>
	(tokens.input * price.input + tokens.output * price.output) / 1_000_000;
