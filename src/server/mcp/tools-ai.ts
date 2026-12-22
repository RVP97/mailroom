import { z } from "zod";
import { KNOWN_MODELS } from "../../lib/ai-models";
import { AccessError } from "../access";
import {
	AI_AGENT_TONES,
	AI_AUTO_MODES,
	AI_PROVIDERS,
	aiSettingsView,
	draftReplyWithAi,
	getAiSettings,
	saveAiSettings,
	summarizeConversationWithAi,
	testAiConnection,
} from "../ai";
import { agentGaps, closeGap, conversationRuns } from "../ai-runs";
import {
	continueTest,
	estimateTest,
	listTests,
	markRun,
	startTest,
	stopTest,
	TEST_LIMITS,
	testView,
} from "../ai-tests";
import { conversationFor } from "../conversations";
import { personActor } from "./inbox-tools";
import { organization, type Tool } from "./kit";
import type { McpContext, Membership } from "./tools";

function orgFor(
	ctx: McpContext,
	ref: string | undefined,
	perm?: "settings:manage" | "inbox:reply" | "help:edit",
): Membership {
	const found = ref
		? ctx.organizations.find(
				(o) => o.id === ref || o.slug === ref || o.handle === ref || o.name === ref,
			)
		: ctx.organizations[0];
	if (!found) throw new Error("Organization not found");
	if (perm && !found.access.can(perm))
		throw new AccessError("You don't have permission for that");
	return found;
}

const TEST_CHOICE = {
	conversations: z
		.number()
		.int()
		.min(1)
		.max(TEST_LIMITS.conversations)
		.optional()
		.describe("How many of the latest resolved conversations (default 20)."),
	inbox: z.string().optional().describe("Only this inbox's conversations (its id)."),
	rerun_of: z
		.string()
		.optional()
		.describe("A test's id: the same conversations again, after changing something."),
};

export const AI_TOOLS: Tool[] = [
	{
		name: "get_ai_settings",
		title: "Get AI assistant settings",
		description:
			"Read the organization's optional BYO-key AI Copilot and auto-responder configuration (provider, model, auto mode, whether a key is saved — never returns the key itself).",
		input: { organization },
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			return aiSettingsView(await getAiSettings(org.id));
		},
	},
	{
		name: "save_ai_settings",
		title: "Update AI assistant settings",
		description:
			"Configure the organization's BYO-key AI Copilot and auto-responder settings (provider, model, base_url, copilot_enabled, auto_mode off/draft/reply, system_prompt, tone, when to hand over). auto_mode reply answers customers without anyone reading it first: suggest a test on past conversations (estimate_ai_test) and confirm with the person before turning it on. API keys are set in the dashboard for safety.",
		input: {
			organization,
			provider: z.enum(AI_PROVIDERS).optional(),
			model: z
				.string()
				.min(1)
				.max(120)
				.optional()
				.describe(
					`Any model id the provider has. Known to work: ${KNOWN_MODELS.anthropic.map((m) => m.id).join(", ")} (anthropic); ${KNOWN_MODELS.openai.map((m) => m.id).join(", ")} (openai).`,
				),
			base_url: z.string().max(500).nullable().optional(),
			copilot_enabled: z.boolean().optional(),
			auto_mode: z.enum(AI_AUTO_MODES).optional(),
			system_prompt: z.string().max(4000).nullable().optional(),
			tone: z.enum(AI_AGENT_TONES).optional().describe("How the agent writes."),
			handover_rules: z
				.string()
				.max(2000)
				.nullable()
				.optional()
				.describe("In plain words, when a person must take over (e.g. anything legal)."),
			handover_message: z
				.string()
				.max(500)
				.nullable()
				.optional()
				.describe(
					"What the customer is told when a person will answer; null tells them nothing.",
				),
			price_input: z
				.number()
				.min(0)
				.max(1000)
				.nullable()
				.optional()
				.describe(
					"US dollars per million input tokens, for a model Mailroom doesn't know.",
				),
			price_output: z.number().min(0).max(1000).nullable().optional(),
		},
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "settings:manage");
			const { organization: _o, ...rest } = a;
			return saveAiSettings(org.id, rest, ctx.userId);
		},
	},
	{
		name: "test_ai_connection",
		title: "Test the AI connection",
		description:
			"Ask the organization's AI provider for one word with the saved key and settings, and answer whether it worked, how long it took and, when it failed, the provider's own error (a wrong key, a retired model, no credit). Pass model to try another one without saving it.",
		input: {
			organization,
			model: z.string().min(1).max(120).optional(),
		},
		openWorld: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "settings:manage");
			return testAiConnection(org.id, a.model ? { model: a.model } : {}, ctx.userId);
		},
	},
	{
		name: "ai_draft_reply",
		title: "Draft a conversation reply with AI",
		description:
			"Use the organization's configured AI Copilot to draft a reply for a conversation, grounded in its Help Center articles, saved replies and contact history.",
		input: {
			organization,
			conversation_id: z.string().describe("Conversation id."),
			instruction: z
				.string()
				.max(1000)
				.optional()
				.describe("Optional guidance (e.g. offer a 20% refund)."),
		},
		openWorld: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			const actor = await personActor(org, ctx);
			return draftReplyWithAi(
				actor,
				a.conversation_id as string,
				a.instruction as string | undefined,
			);
		},
	},
	{
		name: "ai_summarize_conversation",
		title: "Summarize a conversation with AI",
		description:
			"Generate a short summary, bullet points and customer sentiment for a conversation using the organization's configured AI Copilot.",
		input: {
			organization,
			conversation_id: z.string().describe("Conversation id."),
		},
		readOnly: true,
		openWorld: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			const actor = await personActor(org, ctx);
			return summarizeConversationWithAi(actor, a.conversation_id as string);
		},
	},
	{
		name: "list_ai_answers",
		title: "See what the AI agent did in a conversation",
		description:
			"What the AI support agent did with a conversation's messages, newest first: what it answered or why it handed over, the articles and lookups it used, what it cost and whether someone marked it good or bad.",
		input: { organization, conversation_id: z.string().describe("Conversation id.") },
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			const actor = await personActor(org, ctx);
			const { c } = await conversationFor(actor, a.conversation_id as string);
			return conversationRuns(actor, c.id, 20);
		},
	},
	{
		name: "mark_ai_answer",
		title: "Mark an AI answer good or bad",
		description:
			"Say whether one of the AI agent's answers (from a test or a real conversation) was right. mark null takes the mark away.",
		input: {
			organization,
			id: z.string().describe("The answer's id (run_…)."),
			mark: z.enum(["good", "bad"]).nullable(),
			note: z.string().max(500).nullable().optional().describe("What was wrong."),
		},
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "inbox:reply");
			return markRun(
				await personActor(org, ctx),
				a.id as string,
				{ mark: a.mark, note: a.note },
				ctx.userId,
			);
		},
	},
	{
		name: "estimate_ai_test",
		title: "Estimate a test of the AI agent",
		description:
			"What it would cost to try the AI agent on past resolved conversations that a person answered. Asks the model nothing. estimate_usd is null when Mailroom doesn't know the model's price (set price_input and price_output with save_ai_settings).",
		input: { organization, ...TEST_CHOICE },
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "settings:manage");
			const { organization: _o, ...rest } = a;
			return estimateTest(await personActor(org, ctx), rest);
		},
	},
	{
		name: "start_ai_test",
		title: "Start a test of the AI agent",
		description:
			"Set up a test of the AI agent on past resolved conversations. Nothing is sent and no action that changes something runs, but each conversation is asked to the organization's AI provider and costs money: say what estimate_ai_test answered and confirm the limit with the person first. Then call continue_ai_test until status isn't running.",
		input: {
			organization,
			...TEST_CHOICE,
			limit_usd: z.number().positive().max(100).describe("It stops before spending more."),
		},
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "settings:manage");
			const { organization: _o, ...rest } = a;
			return startTest(await personActor(org, ctx), rest, ctx.userId);
		},
	},
	{
		name: "continue_ai_test",
		title: "Continue a test of the AI agent",
		description: `Try up to ${TEST_LIMITS.together} more of the test's conversations and answer how it's going. Call it again while status is running.`,
		input: { organization, id: z.string().describe("The test's id (ait_…).") },
		openWorld: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "settings:manage");
			return continueTest(await personActor(org, ctx), a.id as string);
		},
	},
	{
		name: "stop_ai_test",
		title: "Stop a test of the AI agent",
		description: "Stop a running test. What it already answered stays.",
		input: { organization, id: z.string().describe("The test's id (ait_…).") },
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "settings:manage");
			return stopTest(await personActor(org, ctx), a.id as string);
		},
	},
	{
		name: "list_ai_tests",
		title: "List tests of the AI agent",
		description:
			"The latest tests of the AI agent with their summary: how many it would have answered or handed over, how many were marked good or bad, and what they cost.",
		input: { organization },
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			return listTests(await personActor(org, ctx));
		},
	},
	{
		name: "get_ai_test",
		title: "Read a test of the AI agent",
		description:
			"A test's conversations side by side: the question, what the AI agent would have answered (or why it would have handed over), what the person answered, its sources and the marks. before compares with the test it repeats.",
		input: { organization, id: z.string().describe("The test's id (ait_…).") },
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			return testView(await personActor(org, ctx), a.id as string);
		},
	},
	{
		name: "list_ai_gaps",
		title: "List questions the AI agent couldn't answer",
		description:
			"Questions from the last 90 days that nothing the AI agent knows answered, the same ones grouped, most asked first. Each is an article worth writing (save_help_article).",
		input: { organization },
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined);
			return agentGaps(await personActor(org, ctx));
		},
	},
	{
		name: "dismiss_ai_gap",
		title: "Take a question off the AI agent's list",
		description:
			"Take a question, and the ones grouped with it, off list_ai_gaps: it's answered now, or isn't worth an article.",
		input: { organization, id: z.string().describe("The question's id from list_ai_gaps.") },
		run: async (a, ctx) => {
			const org = orgFor(ctx, a.organization as string | undefined, "help:edit");
			return closeGap(await personActor(org, ctx), a.id as string);
		},
	},
];
