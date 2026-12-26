import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
	AI_AGENT_TONES,
	AI_AUTO_MODES,
	AI_PROVIDERS,
	AI_TONES,
	aiAssistEmailCopy,
	aiDraftHelpArticle,
	aiSettingsView,
	aiTranslateHelpArticle,
	clearAiSettings,
	draftReplyWithAi,
	getAiSettings,
	polishReplyWithAi,
	saveAiSettings,
	summarizeConversationWithAi,
	testAiConnection,
	triageConversationWithAi,
} from "@/server/ai";
import { agentGaps, closeGap } from "@/server/ai-runs";
import {
	continueTest,
	estimateTest,
	listTests,
	markRun,
	startTest,
	stopTest,
	testView,
} from "@/server/ai-tests";
import { personOf } from "@/server/inboxes";
import { can, orgMiddleware } from "@/server/middleware";
import { call } from "./call";

export const getAiSettingsFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(({ context }) =>
		call(async () => aiSettingsView(await getAiSettings(context.organizationId))),
	);

export const saveAiSettingsFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.validator(
		z.object({
			provider: z.enum(AI_PROVIDERS).optional(),
			model: z.string().trim().min(1).max(120).optional(),
			base_url: z.string().trim().max(500).nullable().optional(),
			api_key: z.string().trim().min(4).max(500).optional(),
			clear_key: z.boolean().optional(),
			copilot_enabled: z.boolean().optional(),
			auto_mode: z.enum(AI_AUTO_MODES).optional(),
			system_prompt: z.string().max(4000).nullable().optional(),
			tone: z.enum(AI_AGENT_TONES).optional(),
			handover_rules: z.string().max(2000).nullable().optional(),
			handover_message: z.string().max(500).nullable().optional(),
			price_input: z.number().min(0).max(1000).nullable().optional(),
			price_output: z.number().min(0).max(1000).nullable().optional(),
		}),
	)
	.handler(({ data, context }) =>
		call(() => saveAiSettings(context.organizationId, data, context.userId)),
	);

/** Asks the provider for a word with what's in the form (the saved key, when none is typed). */
export const testAiConnectionFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.validator(
		z.object({
			provider: z.enum(AI_PROVIDERS).optional(),
			model: z.string().trim().min(1).max(120).optional(),
			base_url: z.string().trim().max(500).nullable().optional(),
			api_key: z.string().trim().min(4).max(500).optional(),
		}),
	)
	.handler(({ data, context }) =>
		call(() => testAiConnection(context.organizationId, data, context.userId)),
	);

export const clearAiSettingsFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.handler(({ context }) => call(() => clearAiSettings(context.organizationId)));

export const aiDraftReplyFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:reply")])
	.validator(
		z.object({
			conversation: z.string(),
			instruction: z.string().max(1000).optional(),
		}),
	)
	.handler(({ data, context }) =>
		call(async () =>
			draftReplyWithAi(await personOf(context), data.conversation, data.instruction),
		),
	);

export const aiSummarizeFn = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(z.object({ conversation: z.string() }))
	.handler(({ data, context }) =>
		call(async () => summarizeConversationWithAi(await personOf(context), data.conversation)),
	);

export const aiTriageConversationFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:reply")])
	.validator(z.object({ conversation: z.string() }))
	.handler(({ data, context }) =>
		call(async () => triageConversationWithAi(await personOf(context), data.conversation)),
	);

export const aiPolishFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:reply")])
	.validator(
		z.object({
			text: z.string().min(1).max(12_000),
			tone: z.enum(AI_TONES),
		}),
	)
	.handler(({ data, context }) =>
		call(() => polishReplyWithAi(context.organizationId, data.text, data.tone)),
	);

export const aiEmailAssistFn = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(
		z.object({
			mode: z.enum(["subjects", "rewrite", "spam_check"]),
			subject: z.string().max(300).optional(),
			body: z.string().min(1).max(12_000),
			instruction: z.string().max(500).optional(),
		}),
	)
	.handler(({ data, context }) =>
		call(async () => {
			// The builder also writes help center articles.
			const editors = ["broadcasts:edit", "templates:edit", "help:edit"] as const;
			if (!editors.some((p) => context.access.can(p)))
				throw new Response("You don't have permission for this in this organization", {
					status: 403,
				});
			return aiAssistEmailCopy(context.organizationId, data);
		}),
	);

export const aiDraftHelpArticleFn = createServerFn({ method: "POST" })
	.middleware([can("help:edit")])
	.validator(
		z.object({
			brand: z.string().optional(),
			question: z.string().min(2).max(400),
		}),
	)
	.handler(({ data, context }) =>
		call(async () => {
			const { brandIn } = await import("@/server/brands");
			const brand = data.brand
				? await brandIn(context.organizationId, data.brand)
				: context.organizationId;
			return aiDraftHelpArticle(context.organizationId, brand, data.question);
		}),
	);

export const aiTranslateHelpArticleFn = createServerFn({ method: "POST" })
	.middleware([can("help:edit")])
	.validator(
		z.object({
			title: z.string().min(1).max(160),
			description: z.string().max(300).nullable().optional(),
			category: z.string().max(60).nullable().optional(),
			html: z.string().max(500_000),
			locale: z.string().min(2).max(16),
		}),
	)
	.handler(({ data, context }) =>
		call(() =>
			aiTranslateHelpArticle(
				context.organizationId,
				{
					title: data.title,
					description: data.description,
					category: data.category,
					html: data.html,
				},
				data.locale,
			),
		),
	);

// ── The support agent: tests on past conversations, and what it couldn't answer ──────────────

/** The AI page's tests (the latest one whole) and the questions nothing answered. */
export const aiAgentPageFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(({ context }) =>
		call(async () => {
			const actor = await personOf(context);
			const [tests, gaps] = await Promise.all([listTests(actor), agentGaps(actor)]);
			return { tests, gaps, test: tests[0] ? await testView(actor, tests[0].id) : null };
		}),
	);

export const aiTestFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) => call(async () => testView(await personOf(context), data.id)));

const testChoice = z.object({
	conversations: z.number().int().min(1).max(50).optional(),
	rerun_of: z.string().optional(),
});

export const estimateAiTestFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.validator(testChoice)
	.handler(({ data, context }) => call(async () => estimateTest(await personOf(context), data)));

export const startAiTestFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.validator(testChoice.extend({ limit_usd: z.number().positive().max(100) }))
	.handler(({ data, context }) =>
		call(async () => startTest(await personOf(context), data, context.userId)),
	);

/** The page asks again and again while it's open: closing it stops the test. */
export const continueAiTestFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => continueTest(await personOf(context), data.id)),
	);

export const stopAiTestFn = createServerFn({ method: "POST" })
	.middleware([can("settings:manage")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) => call(async () => stopTest(await personOf(context), data.id)));

export const markAiAnswerFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:reply")])
	.validator(
		z.object({
			id: z.string(),
			mark: z.enum(["good", "bad"]).nullable(),
			note: z.string().max(500).nullable().optional(),
		}),
	)
	.handler(({ data: { id, ...mark }, context }) =>
		call(async () => markRun(await personOf(context), id, mark, context.userId)),
	);

export const closeAgentGapFn = createServerFn({ method: "POST" })
	.middleware([can("help:edit")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) => call(async () => closeGap(await personOf(context), data.id)));
