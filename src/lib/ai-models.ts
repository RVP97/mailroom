/**
 * The models Settings → General suggests for each AI provider. The field takes any id: these are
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
