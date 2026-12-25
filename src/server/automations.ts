import { and, asc, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { STEP_ID, settleIds, withIds } from "../lib/automation-steps";
import { isPrivateWebhookHost } from "../lib/safe-url";
import { fill, htmlToText } from "../lib/template-fill";
import { clickedAt, openedAt, wasOpened } from "./automation-opens";
import {
	deleteRuns,
	endStatements,
	nextSeq,
	openVisits,
	startStatements,
	Trail,
	type Visit,
} from "./automation-visits";
import { htmlFor } from "./block-conditions";
import { orgOf } from "./brands";
import { type EventSource, storeEvent } from "./contact-events";
import {
	ALL_BROADCASTS_GROUP,
	type Contact,
	contactValues,
	getContact,
	segmentOf,
	upsertContact,
} from "./contacts";
import { batch, chunk, db, raw, schema } from "./db";
import { retrying } from "./db/retry";
import type { AutomationDraft, AutomationStep, AutomationTrigger, VisitOutcome } from "./db/schema";
import { ApiError, notFound, validation } from "./errors";
import { createEmails, parseSend } from "./send";
import { getTemplate, variableValues } from "./templates";
import { iso } from "./time";

/**
 * Automations, like Resend's: a trigger and steps, per brand. A trigger (a contact added, a
 * segment joined, or an event from POST /events) starts a run for the contact; the cron moves
 * runs on every minute (runAutomations): a wait sets when the next step is due, a send queues the
 * template's email for the Dispatcher (to the contact, filled in with their values and the
 * event's), a condition ends the run when it doesn't hold. Runs live in D1, so nothing is lost
 * between minutes. Contacts imported from a file don't start automations.
 */

export type Automation = typeof schema.automations.$inferSelect;
export type AutomationRun = typeof schema.automationRuns.$inferSelect;
const a = schema.automations;
const r = schema.automationRuns;

/** Runs moved on per cron minute, and steps one run may take in a go. */
const RUNS_PER_MINUTE = 200;
const STEPS_PER_GO = 20;
const CLAIM_MS = 5 * 60_000;
const MAX_WAIT_MINUTES = 90 * 24 * 60;

const EVENT_NAME = /^[A-Za-z0-9_.:-]{1,100}$/;

const trigger = z.discriminatedUnion("type", [
	z.object({ type: z.literal("contact.created"), segment_id: z.string().nullish() }),
	z.object({ type: z.literal("segment.joined"), segment_id: z.string().min(1) }),
	z.object({
		type: z.literal("event"),
		event: z.string().regex(EVENT_NAME, "event: letters, numbers, _ . : and - (up to 100)"),
	}),
	z.object({ type: z.literal("email.opened"), broadcast_id: z.string().nullish() }),
	z.object({
		type: z.literal("email.clicked"),
		broadcast_id: z.string().nullish(),
		link: z.string().trim().max(2000).nullish(),
	}),
	z.object({ type: z.literal("form.submitted"), form_id: z.string().nullish() }),
	z.object({ type: z.literal("unsubscribed") }),
	z.object({
		type: z.literal("topic.changed"),
		topic_id: z.string().min(1, "pick a topic"),
		value: z.enum(["opt_in", "opt_out"]),
	}),
	z.object({
		type: z.literal("property.changed"),
		key: z.string().trim().min(1, "pick a property").max(100),
		equals: z.string().max(500).nullish(),
	}),
	z.object({
		type: z.literal("date"),
		key: z.string().trim().min(1, "pick a property").max(100),
		offset_days: z.number().int().min(-365).max(365),
		yearly: z.boolean(),
	}),
	z.object({ type: z.literal("inactive"), days: z.number().int().min(7).max(365) }),
	z.object({
		type: z.literal("conversation.opened"),
		inbox_id: z.string().nullish(),
		channel: z.enum(["email", "chat"]).nullish(),
	}),
	z.object({ type: z.literal("conversation.resolved"), inbox_id: z.string().nullish() }),
	z.object({
		type: z.literal("conversation.rated"),
		op: z.enum(["at_most", "at_least"]),
		rating: z.number().int().min(1).max(5),
	}),
]);

/** Its own id, kept from one version to the next. Left out, the step at its place keeps its own. */
const stepId = {
	id: z.string().regex(STEP_ID, "id: letters, numbers, _ and - (up to 40)").optional(),
};

/** Steps in all, counting each condition's "no" steps, and how deep conditions may nest. */
const MAX_STEPS = 40;
const MAX_DEPTH = 4;

type Branching =
	| z.input<typeof conditionStep>
	| z.input<typeof waitEventStep>
	| z.input<typeof splitStep>;
type StepIn = z.input<typeof leaf> | (Branching & { no?: StepIn[] | null });
/** Waits for an event; on time out, the "no" steps. */
const waitEventStep = z.object({
	...stepId,
	type: z.literal("wait_event"),
	event: z.string().regex(EVENT_NAME, "event: letters, numbers, _ . : and - (up to 100)"),
	minutes: z.number().int().min(1).max(MAX_WAIT_MINUTES).optional(),
	hours: z
		.number()
		.min(0)
		.max(MAX_WAIT_MINUTES / 60)
		.optional(),
	days: z.number().min(0).max(90).optional(),
});
const splitStep = z.object({
	...stepId,
	type: z.literal("split"),
	percent: z.number().int().min(1).max(99),
});
const conditionStep = z.object({
	...stepId,
	type: z.literal("condition"),
	segment_id: z.string().nullish(),
	property: z.string().nullish(),
	equals: z.union([z.string(), z.number()]).nullish(),
	engaged: z.enum(["opened", "clicked"]).nullish(),
	poll_broadcast_id: z.string().nullish(),
	poll_id: z.string().nullish(),
	poll_answer: z.number().int().min(0).max(20).nullish(),
	survey_id: z.string().nullish(),
	survey_answer: z
		.enum(["any", "promoter", "passive", "detractor", "at_least", "at_most", "choice"])
		.nullish(),
	survey_value: z.number().int().min(0).max(10).nullish(),
});

const noLineBreak = (s: string) => !/[\r\n\0]/.test(s);

const leaf = z.discriminatedUnion("type", [
	z.object({
		...stepId,
		type: z.literal("wait"),
		minutes: z.number().int().min(1).max(MAX_WAIT_MINUTES).optional(),
		hours: z
			.number()
			.min(0)
			.max(MAX_WAIT_MINUTES / 60)
			.optional(),
		days: z.number().min(0).max(90).optional(),
	}),
	z.object({
		...stepId,
		type: z.literal("send"),
		template_id: z.string().min(1),
		from: z
			.string()
			.trim()
			.max(320)
			.refine(noLineBreak, "from may not contain line breaks")
			.nullish(),
		subject: z.string().max(998).nullish(),
		variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
	}),
	z.object({
		...stepId,
		type: z.literal("segment"),
		action: z.enum(["add", "remove"]),
		segment_id: z.string().min(1),
	}),
	z.object({
		...stepId,
		type: z.literal("property"),
		key: z.string().trim().min(1, "pick a property").max(100),
		value: z.union([z.string().max(2000), z.number()]),
	}),
	z.object({
		...stepId,
		type: z.literal("notify"),
		to: z.array(z.string().trim().email()).min(1).max(10),
		message: z.string().trim().min(1).max(2000),
	}),
	z.object({
		...stepId,
		type: z.literal("conversation"),
		action: z.enum(["tag", "priority", "assign", "resolve"]),
		value: z.string().trim().max(100).nullish(),
	}),
	z.object({
		...stepId,
		type: z.literal("topic"),
		topic_id: z.string().min(1, "pick a topic"),
		value: z.enum(["opt_in", "opt_out"]),
	}),
	z.object({
		...stepId,
		type: z.literal("newsletter"),
		newsletter_id: z.string().min(1),
		action: z.enum(["subscribe", "remove"]),
	}),
	z.object({
		...stepId,
		type: z.literal("webhook"),
		url: z
			.string()
			.trim()
			.url()
			.max(2000)
			.refine((u) => u.startsWith("https://"), "the URL must use https"),
		method: z.enum(["POST", "PUT"]).optional(),
		headers: z
			.record(
				z
					.string()
					.trim()
					.min(1)
					.max(64)
					.refine(
						(k) => /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(k),
						"header names may only use HTTP token characters",
					),
				z
					.string()
					.max(1000)
					.refine(noLineBreak, "header values may not contain line breaks"),
			)
			.refine((h) => Object.keys(h).length <= 10, "up to 10 custom headers")
			.optional(),
		body: z.string().max(16_000).nullish(),
	}),
	z.object({
		...stepId,
		type: z.literal("email"),
		from: z
			.string()
			.trim()
			.min(3)
			.max(320)
			.refine(noLineBreak, "from may not contain line breaks"),
		subject: z.string().trim().min(1).max(998),
		body: z.string().trim().min(1).max(20_000),
	}),
	z.object({
		...stepId,
		type: z.literal("score"),
		key: z.string().trim().min(1, "pick a property").max(100),
		add: z.number().min(-1_000_000).max(1_000_000),
	}),
]);

const step: z.ZodType<StepIn> = z.lazy(() =>
	z.union([
		leaf,
		conditionStep.extend({ no: z.array(step).nullish() }),
		waitEventStep.extend({ no: z.array(step).nullish() }),
		splitStep.extend({ no: z.array(step).nullish() }),
	]),
);

const TRIGGER_TYPES = trigger.options.map((o) => o.shape.type.value);
const STEP_TYPES = [...leaf.options, conditionStep, waitEventStep, splitStep].map(
	(o) => o.shape.type.value,
);

export const automationInput = z.object({
	name: z.string().trim().min(1).max(200),
	status: z.enum(["draft", "active", "paused"]).optional(),
	trigger,
	steps: z.array(step).max(MAX_STEPS),
	reentry: z.boolean().optional(),
	/** The goal: when the contact does this event, their run ends there, as reached. */
	goal_event: z
		.string()
		.regex(EVENT_NAME, "goal_event: letters, numbers, _ . : and - (up to 100)")
		.nullish(),
});

/** The steps with a "no" path of their own. */
export type BranchStep = Extract<AutomationStep, { type: "condition" | "wait_event" | "split" }>;
export const branches = (s: AutomationStep | undefined): s is BranchStep =>
	s?.type === "condition" || s?.type === "wait_event" || s?.type === "split";

/** Every step, the "no" steps of conditions too. */
export function eachStep(steps: AutomationStep[], at: number[] = []): [AutomationStep, number[]][] {
	return steps.flatMap((s, i) => [
		[s, [...at, i]] as [AutomationStep, number[]],
		...(branches(s) && s.no ? eachStep(s.no, [...at, i]) : []),
	]);
}

const minutesOf = (s: { minutes?: number; hours?: number; days?: number }) =>
	Math.round((s.minutes ?? 0) + (s.hours ?? 0) * 60 + (s.days ?? 0) * 24 * 60);

function normalizeAll(list: StepIn[], depth = 0): AutomationStep[] {
	if (depth > MAX_DEPTH) throw validation(`Conditions go ${MAX_DEPTH} deep at most`);
	const out = list.map((s) => normalize(s, depth));
	if (depth === 0 && eachStep(out).length > MAX_STEPS)
		throw validation(`An automation has ${MAX_STEPS} steps at most`);
	return out;
}

/** A step as stored: waits in minutes, with its id. */
function normalize(s: StepIn, depth: number): AutomationStep {
	return { ...(s.id ? { id: s.id } : {}), ...normalizeDo(s, depth) };
}

function normalizeDo(s: StepIn, depth: number): AutomationStep {
	if (s.type === "wait") {
		const minutes = minutesOf(s);
		if (minutes < 1) throw validation("A wait step needs minutes, hours or days");
		return { type: "wait", minutes: Math.min(minutes, MAX_WAIT_MINUTES) };
	}
	const no = (list?: StepIn[] | null) =>
		list?.length ? { no: normalizeAll(list, depth + 1) } : {};
	if (s.type === "wait_event") {
		const minutes = minutesOf(s);
		if (minutes < 1) throw validation("A wait for an event needs how long to wait at most");
		return {
			type: "wait_event",
			event: s.event,
			minutes: Math.min(minutes, MAX_WAIT_MINUTES),
			...no(s.no),
		};
	}
	if (s.type === "split") return { type: "split", percent: s.percent, ...no(s.no) };
	if (
		s.type === "notify" ||
		s.type === "topic" ||
		s.type === "newsletter" ||
		s.type === "webhook" ||
		s.type === "email" ||
		s.type === "score"
	)
		return s;
	if (s.type === "conversation") {
		if (s.action !== "resolve" && !s.value)
			throw validation(`A ${s.action} step needs a value`);
		if (s.action === "priority" && !["urgent", "high", "normal", "low"].includes(s.value ?? ""))
			throw validation("priority: urgent, high, normal or low");
		return { type: "conversation", action: s.action, value: s.value || null };
	}
	if (s.type === "send")
		return {
			type: "send",
			template_id: s.template_id,
			from: s.from || null,
			subject: s.subject || null,
			...(s.variables ? { variables: s.variables } : {}),
		};
	if (s.type === "segment")
		return { type: "segment", action: s.action, segment_id: s.segment_id };
	if (s.type === "property") return { type: "property", key: s.key, value: s.value };
	if (
		!s.segment_id &&
		!s.property &&
		!s.engaged &&
		!s.poll_broadcast_id &&
		!s.poll_id &&
		!s.survey_id
	)
		throw validation(
			"A condition step needs segment_id, property, engaged, poll_broadcast_id/poll_id or survey_id",
		);
	return {
		type: "condition",
		segment_id: s.segment_id || null,
		property: s.property || null,
		equals: s.equals ?? null,
		engaged: s.engaged ?? null,
		...(s.poll_broadcast_id ? { poll_broadcast_id: s.poll_broadcast_id } : {}),
		...(s.poll_id ? { poll_id: s.poll_id } : {}),
		...(s.poll_answer !== null && s.poll_answer !== undefined
			? { poll_answer: s.poll_answer }
			: {}),
		...(s.survey_id ? { survey_id: s.survey_id } : {}),
		...(s.survey_answer ? { survey_answer: s.survey_answer } : {}),
		...(s.survey_value !== null && s.survey_value !== undefined
			? { survey_value: s.survey_value }
			: {}),
		...no(s.no),
	};
}

export const automationView = (x: Automation) => ({
	object: "automation",
	id: x.id,
	brand_id: x.organization_id,
	name: x.name,
	status: x.status,
	trigger: x.trigger,
	steps: withIds(x.steps),
	reentry: x.reentry,
	goal_event: x.goal_event ?? null,
	/** Changes not published yet: contacts still get the trigger and steps above. */
	draft: x.draft ? { ...x.draft, updated_at: x.draft_at } : null,
	created_at: x.created_at,
	updated_at: x.updated_at,
});

/** Refuses to turn on what can't work: the first thing wrong with it (src/server/automation-check.ts). */
async function check(brand: string, v: Checked) {
	const { problemsIn } = await import("./automation-check");
	const wrong = (await problemsIn(brand, v)).find((p) => p.level === "error");
	if (wrong)
		throw validation(
			wrong.path ? `steps[${wrong.path.join(".no.")}]: ${wrong.message}` : wrong.message,
		);
}

/** What's checked before it's turned on. */
export type Checked = Pick<Automation, "trigger" | "steps" | "goal_event"> & {
	reentry?: boolean;
};

/** Refuses an id that isn't one of the brand's rows of `table`. */
async function owned(
	table:
		| typeof schema.topics
		| typeof schema.newsletters
		| typeof schema.signupForms
		| typeof schema.inboxes
		| typeof schema.surveys,
	brand: string,
	id: string,
	field: string,
) {
	const row = await db
		.select({ id: table.id })
		.from(table)
		.where(and(eq(table.id, id), eq(table.organization_id, brand)))
		.get();
	if (!row) throw validation(`${field}: no such one in this brand`);
}

export async function checkTrigger(brand: string, t: AutomationTrigger) {
	if ((t.type === "contact.created" || t.type === "segment.joined") && t.segment_id)
		await segmentOf(brand, t.segment_id);
	if ((t.type === "email.opened" || t.type === "email.clicked") && t.broadcast_id) {
		const b = await db
			.select({ id: schema.broadcasts.id })
			.from(schema.broadcasts)
			.where(
				and(
					eq(schema.broadcasts.id, t.broadcast_id),
					eq(schema.broadcasts.organization_id, brand),
				),
			)
			.get();
		if (!b) throw validation(`trigger.broadcast_id: no broadcast ${t.broadcast_id}`);
	}
	if (t.type === "form.submitted" && t.form_id)
		await owned(schema.signupForms, brand, t.form_id, "trigger.form_id");
	if (t.type === "topic.changed")
		await owned(schema.topics, brand, t.topic_id, "trigger.topic_id");
	if ((t.type === "conversation.opened" || t.type === "conversation.resolved") && t.inbox_id)
		await owned(schema.inboxes, brand, t.inbox_id, "trigger.inbox_id");
}

export async function listAutomations(brands: string[]) {
	if (!brands.length) return [];
	if (brands.length <= 90)
		return db
			.select()
			.from(a)
			.where(inArray(a.organization_id, brands))
			.orderBy(desc(a.created_at))
			.limit(200);
	const out: Automation[] = [];
	for (const part of chunk(brands))
		out.push(
			...(await db
				.select()
				.from(a)
				.where(inArray(a.organization_id, part))
				.orderBy(desc(a.created_at))
				.limit(200)),
		);
	return out.sort((p, q) => (p.created_at < q.created_at ? 1 : -1)).slice(0, 200);
}

export async function getAutomation(brands: string | string[], id: string) {
	const list = Array.isArray(brands) ? brands : [brands];
	if (!list.length) throw notFound("Automation");
	for (const part of chunk(list)) {
		const row = await db
			.select()
			.from(a)
			.where(and(eq(a.id, id), inArray(a.organization_id, part)))
			.get();
		if (row) return row;
	}
	throw notFound("Automation");
}

export async function createAutomation(brand: string, raw: unknown, now = Date.now()) {
	const v = automationInput.parse(raw);
	const steps = settleIds(normalizeAll(v.steps));
	const status = v.status ?? "draft";
	const trigger = v.trigger as AutomationTrigger;
	await checkTrigger(brand, trigger);
	if (status === "active")
		await check(brand, {
			trigger,
			steps,
			goal_event: v.goal_event || null,
			reentry: v.reentry ?? false,
		});
	const [row] = await db
		.insert(a)
		.values({
			id: crypto.randomUUID(),
			organization_id: brand,
			name: v.name,
			status,
			trigger,
			steps,
			reentry: v.reentry ?? false,
			goal_event: v.goal_event || null,
			created_at: iso(now),
			updated_at: iso(now),
		})
		.returning();
	return row as Automation;
}

/**
 * A copy with the same trigger and steps (and changes not published yet), as a draft nobody has
 * gone through.
 */
export async function duplicateAutomation(brands: string | string[], id: string, now = Date.now()) {
	const x = await getAutomation(brands, id);
	const [row] = await db
		.insert(a)
		.values({
			...x,
			id: crypto.randomUUID(),
			name: `${x.name} (copy)`.slice(0, 200),
			status: "draft",
			steps: withIds(x.steps),
			draft: x.draft ? { ...x.draft, name: `${x.draft.name} (copy)`.slice(0, 200) } : null,
			draft_at: x.draft ? iso(now) : null,
			counted_since: null,
			created_at: iso(now),
			updated_at: iso(now),
		})
		.returning();
	return row as Automation;
}

/** A change to an automation: any of its fields, and the version it was made on. */
export const automationUpdate = automationInput.partial().extend({
	if_updated_at: z
		.string()
		.max(40)
		.nullish()
		.describe(
			"The `updated_at` you last read: if someone changed it since, it's refused with 409 `edit_conflict`.",
		),
});

/** The version after `was`: always a later one, so a save on an older version is noticed. */
const nextVersion = (was: string, now: number) => iso(Math.max(now, Date.parse(was) + 1));

/** Someone saved since the version it was edited from: what they left, if it says the same. */
async function clash(x: Automation, fields: Partial<Automation>) {
	const { sameOr } = await import("./edit-conflicts");
	return sameOr(
		await orgOf(x.organization_id),
		{ type: "automation", id: x.id },
		await getAutomation(x.organization_id, x.id),
		fields,
	);
}

/** Whether anyone is part-way through it. */
const busy = async (id: string) =>
	!!(await db
		.select({ id: r.id })
		.from(r)
		.where(and(eq(r.automation_id, id), eq(r.status, "active")))
		.limit(1)
		.get());

/**
 * Changes it, at once: runs under way go on with the new steps from where they are. With
 * `publish`, the changes kept apart (saveDraft) are these, so they're done with.
 */
export async function updateAutomation(
	brand: string,
	id: string,
	raw: unknown,
	now = Date.now(),
	o: { publish?: boolean } = {},
) {
	const x = await getAutomation(brand, id);
	const { if_updated_at: base, ...v } = automationUpdate.parse(raw ?? {});
	const t = (v.trigger as AutomationTrigger | undefined) ?? x.trigger;
	const steps = v.steps ? settleIds(normalizeAll(v.steps), x.steps) : x.steps;
	const status = v.status ?? x.status;
	const goal = v.goal_event === undefined ? x.goal_event : v.goal_event || null;
	const reentry = v.reentry ?? x.reentry;
	const fields = {
		name: v.name ?? x.name,
		status,
		trigger: t,
		steps,
		reentry,
		goal_event: goal,
	};
	if (base && base !== x.updated_at) return clash(x, fields);
	if (v.trigger) await checkTrigger(brand, t);
	if (status === "active") await check(brand, { trigger: t, steps, goal_event: goal, reentry });
	// Runs under way keep their place by step number: steps may be changed and added, but not
	// removed or moved while someone is part-way through (they'd land on another step).
	if (v.steps && !sameShape(withIds(x.steps), steps) && (await busy(id)))
		throw new ApiError(
			409,
			"runs_under_way",
			"Contacts are part-way through this automation: you can change steps and add new ones at the end, but removing or reordering steps would move them to the wrong step. Duplicate it to make a new version, or cancel their runs first.",
		);
	const [row] = await db
		.update(a)
		.set({
			...fields,
			...(o.publish ? { draft: null, draft_at: null } : {}),
			updated_at: nextVersion(x.updated_at, now),
		})
		.where(
			and(
				eq(a.id, id),
				eq(a.organization_id, brand),
				base ? eq(a.updated_at, base) : undefined,
			),
		)
		.returning();
	// Paused: runs under way wait where they are; on again, they go on.
	return (row as Automation | undefined) ?? clash(x, fields);
}

/** Turns it on or off as it is: not an edit, so whoever is editing it goes on. */
export async function setAutomationStatus(
	brand: string,
	id: string,
	status: "active" | "paused",
): Promise<Automation> {
	const x = await getAutomation(brand, id);
	if (status === "active") await check(brand, x);
	const [row] = await db
		.update(a)
		.set({ status })
		.where(and(eq(a.id, id), eq(a.organization_id, brand)))
		.returning();
	if (!row) throw notFound("Automation");
	return row;
}

/** Changes as the page's form sends them: each step has its kind, but may be half written. */
type HalfStep = { type: string; no?: HalfStep[] | null };
const halfStep: z.ZodType<HalfStep> = z.lazy(() =>
	z.looseObject({
		id: stepId.id,
		type: z.enum(STEP_TYPES),
		no: z.array(halfStep).max(MAX_STEPS).nullish(),
	}),
);
const draftInput = z.object({
	name: z.string().max(200),
	trigger: z.looseObject({ type: z.enum(TRIGGER_TYPES) }),
	steps: z.array(halfStep).max(MAX_STEPS),
	reentry: z.boolean(),
	goal_event: z.string().max(100).nullish(),
});
const MAX_DRAFT = 500_000;

/** Enforces MAX_DEPTH and MAX_STEPS across a half-written draft step tree. */
function checkDraftTree(steps: HalfStep[], depth = 0): number {
	if (depth > MAX_DEPTH) throw validation(`Conditions go ${MAX_DEPTH} deep at most`);
	let total = 0;
	for (const s of steps) {
		total++;
		if (total > MAX_STEPS) throw validation(`An automation has ${MAX_STEPS} steps at most`);
		if (s.no?.length) {
			total += checkDraftTree(s.no, depth + 1);
			if (total > MAX_STEPS) throw validation(`An automation has ${MAX_STEPS} steps at most`);
		}
	}
	return total;
}

/** The same whatever order its keys are in, and whether a missing one is null or left out. */
const canonical = (x: unknown): string =>
	JSON.stringify(x, (_, y) =>
		y && typeof y === "object" && !Array.isArray(y)
			? Object.fromEntries(
					Object.entries(y)
						.filter(([, z]) => z !== null && z !== undefined)
						.sort(([p], [q]) => (p < q ? -1 : 1)),
				)
			: y,
	);

/** The changes as an automation has them, or null while something in them is missing. */
async function finished(x: Automation, d: z.output<typeof draftInput>) {
	const v = automationInput.safeParse(d);
	if (!v.success) return null;
	try {
		await checkTrigger(x.organization_id, v.data.trigger as AutomationTrigger);
		return {
			name: v.data.name,
			trigger: v.data.trigger as AutomationTrigger,
			steps: settleIds(normalizeAll(v.data.steps), x.steps),
			reentry: v.data.reentry ?? false,
			goal_event: v.data.goal_event || null,
		};
	} catch (error) {
		if (error instanceof ApiError) return null;
		throw error;
	}
}

/**
 * Keeps changes while someone makes them. What's on (or paused, with people waiting in it) isn't
 * touched: they're kept apart (`draft`) until updateAutomation publishes them. One nobody is going
 * through (a draft) is changed itself, once what's written is whole.
 */
export async function saveDraft(
	brand: string,
	id: string,
	raw: unknown,
	seen?: string | null,
	now = Date.now(),
) {
	const x = await getAutomation(brand, id);
	const d = draftInput.parse(raw);
	checkDraftTree(d.steps);
	if (JSON.stringify(d).length > MAX_DRAFT) throw validation("These changes are too big to keep");
	const whole = await finished(x, d);
	const live = {
		name: x.name,
		trigger: x.trigger,
		steps: withIds(x.steps),
		reentry: x.reentry,
		goal_event: x.goal_event,
	};
	const kept = { draft: { ...d, goal_event: d.goal_event ?? null } as AutomationDraft };
	const fields: Partial<Automation> =
		whole && x.status === "draft" && (sameShape(live.steps, whole.steps) || !(await busy(id)))
			? { ...whole, draft: null }
			: whole && canonical(whole) === canonical(live)
				? { draft: null }
				: kept;
	if (seen && seen !== x.updated_at) return clash(x, fields);
	const at = nextVersion(x.updated_at, now);
	const [row] = await db
		.update(a)
		.set({ ...fields, draft_at: fields.draft ? at : null, updated_at: at })
		// While nobody turned it on: a draft's own save would change what's now going out.
		.where(
			and(
				eq(a.id, id),
				eq(a.organization_id, brand),
				eq(a.status, x.status),
				seen ? eq(a.updated_at, seen) : undefined,
			),
		)
		.returning();
	return (row as Automation | undefined) ?? clash(x, fields);
}

/** The MCP's save: live at once, kept apart as a draft, or what to do with the draft. */
export async function changeAutomation(
	x: Automation,
	fields: Record<string, unknown>,
	o: { asDraft?: unknown; draft?: unknown },
	now = Date.now(),
) {
	const [brand, id] = [x.organization_id, x.id];
	if (o.draft === "discard") return discardDraft(brand, id, now);
	if (o.draft === "publish") {
		if (!x.draft) throw validation("draft: it has no unpublished changes");
		return updateAutomation(brand, id, { ...x.draft, ...fields }, now, { publish: true });
	}
	if (!o.asDraft) return updateAutomation(brand, id, fields, now);
	if (fields.status) throw validation("status: a draft isn't turned on; publish it first");
	const { if_updated_at: seen, ...v } = automationUpdate.parse(fields);
	const was = x.draft ?? { ...x, steps: withIds(x.steps) };
	return saveDraft(
		brand,
		id,
		{
			name: v.name ?? was.name,
			trigger: v.trigger ?? was.trigger,
			// Whole steps only: a half-written one is for whoever is typing it.
			steps: v.steps ? settleIds(normalizeAll(v.steps), was.steps) : was.steps,
			reentry: v.reentry ?? was.reentry,
			goal_event: v.goal_event === undefined ? was.goal_event : v.goal_event,
		},
		seen,
		now,
	);
}

/** Drops the changes not published: it's edited from what's running again. */
export async function discardDraft(brand: string, id: string, now = Date.now()) {
	const x = await getAutomation(brand, id);
	const [row] = await db
		.update(a)
		.set({ draft: null, draft_at: null, updated_at: nextVersion(x.updated_at, now) })
		.where(and(eq(a.id, id), eq(a.organization_id, brand)))
		.returning();
	return row as Automation;
}

/**
 * Whether every step of `before` is still where it was in `after`, of the same kind (a
 * condition's "no" steps too): steps changed in place or added at the end of a list are fine.
 */
export function sameShape(before: AutomationStep[], after: AutomationStep[]): boolean {
	return before.every((s, i) => {
		const t = after[i];
		if (!t || t.type !== s.type) return false;
		// Another step of the same kind in its place (one was moved, or taken out and replaced).
		if (s.id && t.id && s.id !== t.id) return false;
		if (branches(s) && branches(t)) return sameShape(s.no ?? [], t.no ?? []);
		return true;
	});
}

export async function deleteAutomation(brand: string, id: string) {
	const x = await getAutomation(brand, id);
	// Off first: nobody starts it while its runs go.
	await db
		.update(a)
		.set({ status: "paused" })
		.where(and(eq(a.id, id), eq(a.organization_id, brand)));
	await deleteRuns(id);
	await db.delete(a).where(and(eq(a.id, id), eq(a.organization_id, brand)));
	return x;
}

/** The triggers that may start again for the same contact (when it's set to). */
export const REENTERS = new Set<AutomationTrigger["type"]>([
	"event",
	"email.opened",
	"email.clicked",
	"form.submitted",
	"topic.changed",
	"property.changed",
	"date",
	"inactive",
	"conversation.opened",
	"conversation.resolved",
	"conversation.rated",
]);

/**
 * Pairs of `<automationId>:<contactId>` currently inside actStep: stops an automation with
 * reentry from infinitely re-enrolling the same contact via its own property/score/topic step,
 * while still allowing one automation to trigger another.
 */
const inActStep = new Set<string>();

/** Starts it for a contact (once, unless it re-enters); the cron does the first step. */
async function start(
	x: Automation,
	contactId: string,
	data: Record<string, unknown> | null,
	now: number,
) {
	if (inActStep.has(`${x.id}:${contactId}`)) return false;
	const once = !(x.reentry && REENTERS.has(x.trigger.type));
	// One statement: the active check, once-only check, and insert can't be split by a pause,
	// delete, or second trigger for the same contact at the same moment.
	const id = crypto.randomUUID();
	const insert = raw(
		`INSERT INTO automation_runs (id, automation_id, organization_id, contact_id, step, status, next_at, data, created_at, updated_at)
		SELECT ?1, ?2, ?3, ?4, 0, 'active', ?5, ?6, ?5, ?5
		WHERE EXISTS (SELECT 1 FROM automations WHERE id = ?2 AND status = 'active')
			AND (?7 = 0 OR NOT EXISTS (SELECT 1 FROM automation_runs WHERE automation_id = ?2 AND contact_id = ?4))`,
		id,
		x.id,
		x.organization_id,
		contactId,
		iso(now),
		data === null ? null : JSON.stringify(data),
		once ? 1 : 0,
	);
	return begin(x, id, insert, now);
}

/** Starts the run `insert` makes (if it makes one), at the first step. Whether it did. */
async function begin(x: Automation, id: string, insert: D1PreparedStatement, now: number) {
	const run = { id, automation_id: x.id, created_at: iso(now) };
	const [res] = await batch([insert, ...startStatements(run, withIds(x.steps)[0])]);
	return (res?.meta?.changes ?? 0) > 0;
}

const active = (brand: string) =>
	db
		.select()
		.from(a)
		.where(and(eq(a.organization_id, brand), eq(a.status, "active")));

export async function onContactAdded(
	brand: string,
	c: Contact,
	segments: string[],
	now = Date.now(),
) {
	for (const x of await active(brand))
		if (
			x.trigger.type === "contact.created" &&
			(!x.trigger.segment_id || segments.includes(x.trigger.segment_id))
		)
			await start(x, c.id, null, now);
}

export async function onSegmentJoined(
	brand: string,
	contactId: string,
	segmentId: string,
	now = Date.now(),
) {
	for (const x of await active(brand))
		if (x.trigger.type === "segment.joined" && x.trigger.segment_id === segmentId)
			await start(x, contactId, null, now);
}

/** Batch version for live segment refreshes: loads matching automations once instead of per contact. */
export async function onSegmentJoinedMany(
	brand: string,
	contactIds: string[],
	segmentId: string,
	now = Date.now(),
) {
	if (!contactIds.length) return 0;
	const list = (await active(brand)).filter(
		(x) => x.trigger.type === "segment.joined" && x.trigger.segment_id === segmentId,
	);
	if (!list.length) return 0;
	let started = 0;
	for (const contactId of contactIds)
		for (const x of list) if (await start(x, contactId, null, now)) started++;
	return started;
}

/** The same link, give or take a trailing slash, its case of host, and the query it was sent with. */
export function sameLink(clicked: string, wanted: string) {
	const norm = (u: string) => {
		try {
			const x = new URL(u.trim());
			return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, "")}`;
		} catch {
			return u.trim().replace(/\/+$/, "");
		}
	};
	return norm(clicked) === norm(wanted);
}

/**
 * An open or a click of a broadcast's email (src/server/events.ts): automations that start on it,
 * for the contact it went to.
 */
export async function onEngaged(
	email: { organization_id: string; broadcast_id: string | null; to: string[] },
	kind: "opened" | "clicked",
	link: string | null,
	now = Date.now(),
) {
	if (!email.broadcast_id) return 0;
	const type = kind === "opened" ? "email.opened" : "email.clicked";
	const list = (await active(email.organization_id)).filter((x) => {
		const t = x.trigger;
		if (t.type !== type) return false;
		if (t.broadcast_id && t.broadcast_id !== email.broadcast_id) return false;
		if (t.type === "email.clicked" && t.link && !(link && sameLink(link, t.link))) return false;
		return true;
	});
	if (!list.length) return 0;
	const to = email.to[0];
	if (!to) return 0;
	const address = (/<([^>]+)>/.exec(to)?.[1] ?? to).trim().toLowerCase();
	const contact = await db
		.select({ id: schema.contacts.id })
		.from(schema.contacts)
		.where(
			and(
				eq(schema.contacts.organization_id, email.organization_id),
				eq(schema.contacts.email, address),
			),
		)
		.get();
	if (!contact) return 0;
	let started = 0;
	for (const x of list) if (await start(x, contact.id, link ? { link } : null, now)) started++;
	return started;
}

/** Starts the brand's active automations whose trigger fits, for the contact. */
async function startWhere(
	brand: string,
	contactId: string,
	fits: (t: AutomationTrigger) => boolean,
	data: Record<string, unknown> | null,
	now: number,
) {
	let started = 0;
	for (const x of await active(brand))
		if (fits(x.trigger) && (await start(x, contactId, data, now))) started++;
	return started;
}

/** Someone confirmed their sign-up on a form. */
export const onFormSubmitted = (
	brand: string,
	contactId: string,
	formId: string,
	now = Date.now(),
) =>
	startWhere(
		brand,
		contactId,
		(t) => t.type === "form.submitted" && (!t.form_id || t.form_id === formId),
		{ form_id: formId },
		now,
	);

/** A topic choice changed. */
export const onTopicChanged = (
	brand: string,
	contactId: string,
	topicId: string,
	value: "opt_in" | "opt_out",
	now = Date.now(),
) =>
	startWhere(
		brand,
		contactId,
		(t) => t.type === "topic.changed" && t.topic_id === topicId && t.value === value,
		{ topic_id: topicId, value },
		now,
	);

/** A contact changed (by the API, the dashboard, a step or a link): unsubscribing, properties. */
export async function onContactChanged(
	before: Pick<Contact, "unsubscribed" | "properties">,
	after: Contact,
	now = Date.now(),
) {
	const brand = after.organization_id;
	if (!before.unsubscribed && after.unsubscribed)
		await startWhere(brand, after.id, (t) => t.type === "unsubscribed", null, now);
	const was = before.properties ?? {};
	const is = after.properties ?? {};
	const changed = Object.keys({ ...was, ...is }).filter(
		(k) => String(was[k] ?? "") !== String(is[k] ?? ""),
	);
	for (const key of changed)
		await startWhere(
			brand,
			after.id,
			(t) =>
				t.type === "property.changed" &&
				t.key === key &&
				(!t.equals || String(is[key] ?? "").toLowerCase() === t.equals.toLowerCase()),
			{ property: key, value: is[key] ?? null, previous: was[key] ?? null },
			now,
		);
}

/**
 * A conversation started, was resolved or rated: automations on it start for its contact (the
 * brand's contact of that address; a visitor who isn't one starts nothing).
 */
export async function onConversation(
	conversationId: string,
	kind: "opened" | "resolved" | "rated",
	now = Date.now(),
) {
	const x = await db
		.select()
		.from(schema.conversations)
		.where(eq(schema.conversations.id, conversationId))
		.get();
	if (!x?.contact_address) return 0;
	const type = `conversation.${kind}` as const;
	const list = (await active(x.organization_id)).filter((y) => y.trigger.type === type);
	if (!list.length) return 0;
	const contact = await db
		.select({ id: schema.contacts.id })
		.from(schema.contacts)
		.where(
			and(
				eq(schema.contacts.organization_id, x.organization_id),
				eq(schema.contacts.email, x.contact_address),
			),
		)
		.get();
	if (!contact) return 0;
	const fits = (t: AutomationTrigger) => {
		if (t.type === "conversation.opened")
			return (
				(!t.inbox_id || t.inbox_id === x.inbox_id) &&
				(!t.channel || t.channel === x.channel)
			);
		if (t.type === "conversation.resolved") return !t.inbox_id || t.inbox_id === x.inbox_id;
		if (t.type === "conversation.rated") {
			const n = x.csat_rating;
			if (!n) return false;
			return t.op === "at_most" ? n <= t.rating : n >= t.rating;
		}
		return false;
	};
	let started = 0;
	for (const y of list)
		if (
			fits(y.trigger) &&
			(await start(
				y,
				contact.id,
				{
					conversation_id: x.id,
					subject: x.subject ?? "",
					channel: x.channel,
					...(x.csat_rating ? { rating: x.csat_rating } : {}),
				},
				now,
			))
		)
			started++;
	return started;
}

/** The day (YYYY-MM-DD, UTC) a property's value names, if it's a date. */
export function dayOf(v: unknown): string | null {
	if (typeof v !== "string" && typeof v !== "number") return null;
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v).trim());
	if (m) {
		const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
		const out = `${m[1]}-${m[2]}-${m[3]}`;
		const d = new Date(Date.UTC(y, mo - 1, da));
		return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === out ? out : null;
	}
	const t = typeof v === "number" ? v : Date.parse(String(v));
	return Number.isFinite(t) && t > 0 ? new Date(t).toISOString().slice(0, 10) : null;
}

/**
 * The cron, once a day: date triggers (a birthday, a trial's end) and "stopped engaging" ones.
 * Each starts at most once a day per contact (a yearly date once a year).
 */
export async function runDailyTriggers(now = Date.now()) {
	const list = (await db.select().from(a).where(eq(a.status, "active"))).filter(
		(x) => x.trigger.type === "date" || x.trigger.type === "inactive",
	);
	let started = 0;
	for (const x of list) {
		const t = x.trigger;
		try {
			if (t.type === "date") started += await startDates(x, t, now);
			if (t.type === "inactive") started += await startInactive(x, t.days, now);
		} catch (e) {
			console.error("automations: daily trigger failed", x.id, e);
		}
	}
	return started;
}

async function startDates(
	x: Automation,
	t: Extract<AutomationTrigger, { type: "date" }>,
	now: number,
) {
	// The property's day that makes today the day: `offset_days` after it.
	const target = new Date(now - t.offset_days * 86_400_000).toISOString().slice(0, 10);
	const path = `$."${t.key.replace(/"/g, "")}"`;
	const v = sql`substr(json_extract(${schema.contacts.properties}, ${path}), 1, 10)`;
	const rows = await db
		.select({
			id: schema.contacts.id,
			value: sql<string>`json_extract(${schema.contacts.properties}, ${path})`,
		})
		.from(schema.contacts)
		.where(
			and(
				eq(schema.contacts.organization_id, x.organization_id),
				t.yearly ? sql`substr(${v}, 6, 5) = ${target.slice(5)}` : sql`${v} = ${target}`,
			),
		)
		.limit(5000);
	let started = 0;
	for (const c of rows) {
		if (dayOf(c.value) === null) continue;
		if (await startOnce(x, c.id, t.yearly ? 300 : null, { date: c.value }, now)) started++;
	}
	return started;
}

async function startInactive(x: Automation, days: number, now: number) {
	const e = schema.emails;
	const from = iso(now - (days + 1) * 86_400_000);
	const to = iso(now - days * 86_400_000);
	// Their last open or click fell on that day, and they got something since.
	const rows = await db
		.select({ address: e.recipient })
		.from(e)
		.where(
			and(
				eq(e.organization_id, x.organization_id),
				sql`${e.recipient} IS NOT NULL`,
				sql`coalesce(${e.clicked_at}, ${e.opened_at}) IS NOT NULL`,
			),
		)
		.groupBy(e.recipient)
		.having(
			and(
				sql`max(coalesce(${e.clicked_at}, ${e.opened_at})) >= ${from}`,
				sql`max(coalesce(${e.clicked_at}, ${e.opened_at})) < ${to}`,
			),
		)
		.limit(5000);
	const addresses = rows.map((r0) => r0.address).filter((addr): addr is string => !!addr);
	let started = 0;
	// Batch contact lookups under D1's 100-parameter limit instead of N+1 serial queries.
	for (const part of chunk(addresses)) {
		const contacts = await db
			.select({ id: schema.contacts.id })
			.from(schema.contacts)
			.where(
				and(
					eq(schema.contacts.organization_id, x.organization_id),
					inArray(schema.contacts.email, part),
					eq(schema.contacts.unsubscribed, false),
				),
			);
		for (const c of contacts)
			if (await startOnce(x, c.id, x.reentry ? 1 : null, { days }, now)) started++;
	}
	return started;
}

/**
 * Starts it unless the contact went through it already: ever (`withinDays` null), or in the
 * last `withinDays` days.
 */
async function startOnce(
	x: Automation,
	contactId: string,
	withinDays: number | null,
	data: Record<string, unknown>,
	now: number,
) {
	const id = crypto.randomUUID();
	const insert = raw(
		`INSERT INTO automation_runs (id, automation_id, organization_id, contact_id, step, status, next_at, data, created_at, updated_at)
		SELECT ?1, ?2, ?3, ?4, 0, 'active', ?5, ?6, ?5, ?5
		WHERE EXISTS (SELECT 1 FROM automations WHERE id = ?2 AND status = 'active')
			AND NOT EXISTS (SELECT 1 FROM automation_runs WHERE automation_id = ?2 AND contact_id = ?4 AND (?7 IS NULL OR created_at >= ?7))`,
		id,
		x.id,
		x.organization_id,
		contactId,
		iso(now),
		JSON.stringify(data),
		withinDays === null ? null : iso(now - withinDays * 86_400_000),
	);
	return begin(x, id, insert, now);
}

/**
 * An event came in for a contact: runs waiting for it wake up, and automations whose goal it is
 * count it (runs under way end there, as reached).
 */
async function eventArrived(brand: string, contactId: string, event: string, now: number) {
	await retrying(() =>
		db
			.update(r)
			.set({ next_at: iso(now) })
			.where(
				and(
					eq(r.contact_id, contactId),
					eq(r.status, "active"),
					eq(r.waiting_for, event),
					eq(r.organization_id, brand),
				),
			),
	);
	const goals = await db
		.select({ id: a.id })
		.from(a)
		.where(and(eq(a.organization_id, brand), eq(a.goal_event, event)));
	if (!goals.length) return;
	// Named by a query, not a list: however many automations share the goal, it's one parameter.
	const theirs = db
		.select({ id: a.id })
		.from(a)
		.where(and(eq(a.organization_id, brand), eq(a.goal_event, event)));
	// Active runs always count (even long waits past 30 days); finished ones count within 30 days.
	await retrying(() =>
		db
			.update(r)
			.set({ converted_at: iso(now) })
			.where(
				and(
					inArray(r.automation_id, theirs),
					eq(r.organization_id, brand),
					eq(r.contact_id, contactId),
					isNull(r.converted_at),
					or(
						eq(r.status, "active"),
						sql`${r.created_at} >= ${iso(now - 30 * 86_400_000)}`,
					),
				),
			),
	);
	const under = await db
		.select({ id: r.id, automation_id: r.automation_id, created_at: r.created_at })
		.from(r)
		.where(
			and(
				inArray(r.automation_id, theirs),
				eq(r.organization_id, brand),
				eq(r.contact_id, contactId),
				eq(r.status, "active"),
			),
		);
	// Each only while it's under way, so doing it again after a lost answer changes nothing.
	for (const run of under)
		await retrying(() =>
			batch([
				...endStatements(run, "goal", iso(now)),
				db
					.update(r)
					.set({
						status: "done",
						next_at: null,
						waiting_for: null,
						waiting_since: null,
						locked_until: null,
						updated_at: iso(now),
					})
					.where(and(eq(r.id, run.id), eq(r.status, "active"))),
			]),
		);
}

export const eventInput = z.object({
	event: z.string().regex(EVENT_NAME, "event: letters, numbers, _ . : and - (up to 100)"),
	email: z.string().max(320).optional(),
	contact_id: z.string().optional(),
	data: z.record(z.string(), z.unknown()).optional(),
	/** A purchase's amount (also read from data.value, data.revenue or data.total). */
	value: z.number().min(0).max(1e9).optional(),
	/** Its ISO currency code (also data.currency). */
	currency: z
		.string()
		.regex(/^[A-Za-z]{3}$/, "currency: a 3-letter code like USD")
		.optional(),
	/** Add the contact when the address isn't one yet (the default). */
	create_contact: z.boolean().optional(),
});

/**
 * An app's event about a contact (or Mailroom's own: a poll answered, a referral milestone):
 * kept on the contact, and automations waiting for it start.
 */
export async function recordEvent(
	brand: string,
	raw: unknown,
	now = Date.now(),
	source: EventSource = "api",
) {
	const v = eventInput.parse(raw);
	if (!v.email && !v.contact_id) throw validation("Give the contact's email or contact_id");
	let contact: Contact | null = await getContact(
		brand,
		(v.contact_id ?? v.email) as string,
	).catch((e) => {
		if (e instanceof ApiError && e.status === 404) return null;
		throw e;
	});
	if (!contact) {
		if (!v.email || v.create_contact === false) throw notFound("Contact");
		contact = (await upsertContact(brand, { email: v.email, source: "event" }, now)).contact;
	}
	const data = v.data ? boundedData(v.data) : null;
	// A purchase: the last broadcast, automation email or chat that reached them gets the credit.
	const { creditFor, purchaseOf } = await import("./revenue");
	const purchase = purchaseOf({ value: v.value, currency: v.currency, data });
	const credit = purchase ? await creditFor(brand, contact.email, now) : null;
	const stored = await storeEvent(
		brand,
		contact.id,
		v.event,
		data,
		source,
		now,
		purchase ? { ...purchase, credit } : null,
	);
	await eventArrived(brand, contact.id, v.event, now);
	let started = 0;
	for (const x of await active(brand))
		if (x.trigger.type === "event" && x.trigger.event === v.event)
			if (await start(x, contact.id, data, now)) started++;
	return {
		object: "event",
		id: stored.id,
		event: v.event,
		contact_id: contact.id,
		started,
		...(purchase
			? {
					value: purchase.value,
					currency: purchase.currency,
					credit: credit ? { type: credit.type, id: credit.id } : null,
				}
			: {}),
	};
}

/** The event's data, cut to 16 KB: whole keys are dropped from the end, never cut mid-value. */
function boundedData(data: Record<string, unknown>) {
	const out: Record<string, unknown> = {};
	let size = 2;
	for (const [k, x] of Object.entries(data)) {
		const piece = JSON.stringify({ [k]: x }).length;
		if (size + piece > 16_000) break;
		out[k] = x;
		size += piece;
	}
	return out;
}

/** Claims the runs due now (a run left by a cron that died is claimable again). */
async function claim(now: number) {
	const due = db
		.select({ id: r.id })
		.from(r)
		.innerJoin(a, eq(a.id, r.automation_id))
		.where(
			and(
				eq(r.status, "active"),
				eq(a.status, "active"),
				lte(r.next_at, iso(now)),
				or(isNull(r.locked_until), lt(r.locked_until, iso(now))),
			),
		)
		.orderBy(asc(r.next_at))
		.limit(RUNS_PER_MINUTE);
	// Safe to repeat after a transient D1 error: runs the first try did lock aren't taken again
	// (they're locked now), so they just wait for the lock to pass, as after a Worker that died.
	return retrying(() =>
		db
			.update(r)
			.set({ locked_until: iso(now + CLAIM_MS) })
			.where(
				and(inArray(r.id, due), or(isNull(r.locked_until), lt(r.locked_until, iso(now)))),
			)
			.returning(),
	);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The run's next email: the template filled in with the contact's and the event's values. */
async function sendStep(
	x: Automation,
	run: AutomationRun,
	contact: Contact,
	s: Extract<AutomationStep, { type: "send" }> & { id: string },
) {
	const org = await orgOf(x.organization_id);
	const t = await getTemplate(org, s.template_id);
	if (!t.published) throw new Error(`The template ${t.name} isn't published`);
	const p = t.published;
	const own = variableValues(p.variables, s.variables ?? {}, "variables");
	const event: Record<string, string | number> = {};
	for (const [k, v] of Object.entries(run.data ?? {}))
		if (typeof v === "string" || typeof v === "number") event[`event.${k}`] = v;
	const values = { ...(await contactValues(x.organization_id, contact)), ...event, ...own };
	const escaped = Object.fromEntries(
		Object.entries(values).map(([k, v]) => [k, typeof v === "string" ? escapeHtml(v) : v]),
	);
	const html = fill(
		await htmlFor(p, { values, contact, title: s.subject || p.subject }),
		escaped,
	);
	const text = p.text === "" ? undefined : p.text ? fill(p.text, values) : htmlToText(html);
	const input = parseSend({
		from: s.from || p.from,
		to: contact.email,
		subject: fill(s.subject || p.subject || "", values),
		reply_to: p.reply_to ?? undefined,
		html,
		text,
		unsubscribe_group: ALL_BROADCASTS_GROUP,
		template_id: t.id,
		tags: [{ name: "automation", value: x.id }],
	});
	const { kickDispatcher } = await import("./dispatcher");
	const [res] = await createEmails(x.organization_id, [input], {
		source: "automation",
		automation: { id: x.id, step: s.id },
		queue: true,
		kick: kickDispatcher,
	});
	if (res?.error) throw res.error;
	return res?.id ?? null;
}

async function holds(
	run: AutomationRun,
	contact: Contact,
	s: Extract<AutomationStep, { type: "condition" }>,
	now = Date.now(),
) {
	if (s.segment_id) {
		const { freshSegment } = await import("./live-segments");
		const seg = await freshSegment(run.organization_id, s.segment_id, 60_000, now);
		if (!seg) return false;
		const inIt = await db
			.select({ id: schema.contactSegments.contact_id })
			.from(schema.contactSegments)
			.where(
				and(
					eq(schema.contactSegments.contact_id, contact.id),
					eq(schema.contactSegments.segment_id, seg.id),
				),
			)
			.get();
		if (!inIt) return false;
	}
	if (s.property) {
		const v = contact.properties?.[s.property];
		if (s.equals === null || s.equals === undefined) {
			if (v === undefined || v === null || v === "") return false;
		} else if (v === undefined || v === null || String(v) !== String(s.equals)) return false;
	}
	if (s.engaged) {
		if (!run.last_email_id) return false;
		// By a person: what a mail app or a scanner opened on its own doesn't count (human.ts).
		const e = await db
			.select({ opened: openedAt, clicked: clickedAt })
			.from(schema.emails)
			.where(
				and(
					eq(schema.emails.id, run.last_email_id),
					eq(schema.emails.organization_id, run.organization_id),
				),
			)
			.get();
		if (!(s.engaged === "clicked" ? e?.clicked : wasOpened(e))) return false;
	}
	if (s.poll_broadcast_id || s.poll_id) {
		const vote = await db
			.select({ answer: schema.pollVotes.answer })
			.from(schema.pollVotes)
			.where(
				and(
					eq(schema.pollVotes.contact_id, contact.id),
					s.poll_broadcast_id
						? eq(schema.pollVotes.broadcast_id, s.poll_broadcast_id)
						: undefined,
					s.poll_id ? eq(schema.pollVotes.poll_id, s.poll_id) : undefined,
				),
			)
			.orderBy(desc(schema.pollVotes.created_at))
			.limit(1)
			.get();
		if (!vote) return false;
		if (s.poll_answer !== null && s.poll_answer !== undefined && vote.answer !== s.poll_answer)
			return false;
	}
	if (s.survey_id) {
		const latest = await db
			.select({ score: schema.surveyResponses.score })
			.from(schema.surveyResponses)
			.where(
				and(
					eq(schema.surveyResponses.organization_id, run.organization_id),
					eq(schema.surveyResponses.contact_id, contact.id),
					eq(schema.surveyResponses.survey_id, s.survey_id),
				),
			)
			.orderBy(desc(schema.surveyResponses.updated_at))
			.limit(1)
			.get();
		if (!latest) return false;
		const ans = s.survey_answer ?? "any";
		const v = s.survey_value ?? 0;
		const score = latest.score;
		if (ans !== "any" && score === null) return false;
		if (score !== null) {
			if (ans === "promoter" && score < 9) return false;
			if (ans === "passive" && (score < 7 || score > 8)) return false;
			if (ans === "detractor" && score > 6) return false;
			if (ans === "at_least" && score < v) return false;
			if (ans === "at_most" && score > v) return false;
			if (ans === "choice" && score !== v) return false;
		}
	}
	return true;
}

/** The steps a run's place is in (a condition's "no" steps, or the top level). */
export function stepsAt<T extends AutomationStep>(steps: T[], path: number[]): T[] | null {
	let list = steps;
	for (const i of path.slice(0, -1)) {
		const s = list[i];
		if (!branches(s) || !s.no) return null;
		// The "no" steps are the same kind as the list they're in (with their ids, or as stored).
		list = s.no as T[];
	}
	return list;
}

/** The steps that do one thing for the contact and go on. */
type ActStep = Extract<
	AutomationStep,
	{
		type:
			| "segment"
			| "property"
			| "notify"
			| "conversation"
			| "topic"
			| "newsletter"
			| "webhook"
			| "score";
	}
>;
const ACTS = new Set<AutomationStep["type"]>([
	"segment",
	"property",
	"notify",
	"conversation",
	"topic",
	"newsletter",
	"webhook",
	"score",
]);
const isAct = (s: AutomationStep): s is ActStep => ACTS.has(s.type);

/**
 * From a conversation's person panel (or the assistant): put someone in a segment, subscribe them
 * to a newsletter, or start an automation for them. Not a contact yet: they become one first
 * (source "conversation"). Returns the contact and, for an automation, whether it started.
 */
export async function actForPerson(
	brand: string,
	address: string,
	v:
		| { type: "contact" }
		| { type: "segment"; segment_id: string; action: "add" | "remove" }
		| { type: "newsletter"; newsletter_id: string; action: "subscribe" | "unsubscribe" }
		| { type: "automation"; automation_id: string },
	now = Date.now(),
) {
	const { upsertContact, segmentOf } = await import("./contacts");
	const email = address.trim().toLowerCase();
	if (!email.includes("@")) throw validation("That conversation has no email address");
	let contact = await db
		.select()
		.from(schema.contacts)
		.where(and(eq(schema.contacts.organization_id, brand), eq(schema.contacts.email, email)))
		.get();
	if (!contact)
		contact = (await upsertContact(brand, { email, source: "conversation" }, now)).contact;
	if (v.type === "contact") return { contact_id: contact.id, started: null };
	if (v.type === "automation") {
		const x = await getAutomation(brand, v.automation_id);
		if (x.status !== "active") throw validation("Turn the automation on first");
		return { contact_id: contact.id, started: await start(x, contact.id, null, now) };
	}
	if (v.type === "segment") {
		const seg = await segmentOf(brand, v.segment_id);
		if (seg.rules) throw validation("A live segment picks its people by its rules");
	}
	const fake = { organization_id: brand } as Automation;
	await actStep(fake, {} as AutomationRun, contact as Contact, v as ActStep, now);
	return { contact_id: contact.id, started: null };
}

/** Does one of those steps for the contact. Returns the updated contact when properties changed. */
async function actStep(
	x: Automation,
	run: AutomationRun,
	contact: Contact,
	s: ActStep,
	now: number,
): Promise<Contact | undefined> {
	const brand = x.organization_id;
	const { addToSegment, removeFromSegment, updateContact, setTopics } = await import(
		"./contacts"
	);
	const guardKey = x.id ? `${x.id}:${contact.id}` : null;
	if (guardKey) inActStep.add(guardKey);
	try {
		switch (s.type) {
			case "segment":
				if (s.action === "add") await addToSegment(brand, contact.id, s.segment_id, now);
				else await removeFromSegment(brand, contact.id, s.segment_id);
				return;
			case "property":
				return await updateContact(
					brand,
					contact.id,
					{ properties: { [s.key]: s.value } },
					now,
				);
			case "score": {
				const was = Number(contact.properties?.[s.key] ?? 0);
				const value = (Number.isFinite(was) ? was : 0) + s.add;
				return await updateContact(
					brand,
					contact.id,
					{ properties: { [s.key]: value } },
					now,
				);
			}
			case "topic":
				await setTopics(
					brand,
					contact.id,
					[{ id: s.topic_id, subscription: s.value }],
					now,
				);
				return;
			case "newsletter": {
				const n = await db
					.select()
					.from(schema.newsletters)
					.where(
						and(
							eq(schema.newsletters.id, s.newsletter_id),
							eq(schema.newsletters.organization_id, brand),
						),
					)
					.get();
				if (!n) throw new Error("The newsletter was deleted");
				if (n.segment_id) {
					const seg = await segmentOf(brand, n.segment_id).catch(() => null);
					if (seg && !seg.rules) {
						if (s.action === "subscribe")
							await addToSegment(brand, contact.id, n.segment_id, now);
						else await removeFromSegment(brand, contact.id, n.segment_id);
					}
				}
				if (n.topic_id)
					await setTopics(
						brand,
						contact.id,
						[
							{
								id: n.topic_id,
								subscription: s.action === "subscribe" ? "opt_in" : "opt_out",
							},
						],
						now,
					);
				return;
			}
			case "notify":
				await notifyTeam(x, run, contact, s);
				return;
			case "conversation":
				await conversationStep(brand, contact, s, now);
				return;
			case "webhook":
				await callWebhook(x, run, contact, s, now);
				return;
		}
	} finally {
		if (guardKey) inActStep.delete(guardKey);
	}
}

/** What the automation page picks from beyond segments and templates. */
export async function automationOptions(brand: string) {
	const org = await orgOf(brand);
	const { member, user } = await import("./db/auth-schema");
	const { eventNames } = await import("./contact-events");
	const own = <T extends { organization_id: unknown }>(t: T) =>
		eq(t.organization_id as never, brand);
	const [forms, newsletters, inboxes, team, events] = await Promise.all([
		db
			.select({ id: schema.signupForms.id, name: schema.signupForms.name })
			.from(schema.signupForms)
			.where(own(schema.signupForms)),
		db
			.select({ id: schema.newsletters.id, name: schema.newsletters.name })
			.from(schema.newsletters)
			.where(own(schema.newsletters)),
		db
			.select({ id: schema.inboxes.id, name: schema.inboxes.name })
			.from(schema.inboxes)
			.where(own(schema.inboxes)),
		db
			.select({ id: user.id, name: user.name, email: user.email })
			.from(member)
			.innerJoin(user, eq(user.id, member.userId))
			.where(eq(member.organizationId, org)),
		eventNames(brand),
	]);
	return { forms, newsletters, inboxes, team, events };
}

/** The team's addresses among `to`: only members of the brand's organization get it. */
async function teamAddresses(brand: string, to: string[]) {
	const org = await orgOf(brand);
	const { member, user } = await import("./db/auth-schema");
	const rows = await db
		.select({ email: user.email })
		.from(member)
		.innerJoin(user, eq(user.id, member.userId))
		.where(eq(member.organizationId, org));
	const team = new Set(rows.map((r) => r.email.toLowerCase()));
	return to.filter((t) => team.has(t.toLowerCase()));
}

async function notifyTeam(
	x: Automation,
	run: AutomationRun,
	contact: Contact,
	s: Extract<AutomationStep, { type: "notify" }>,
) {
	const to = await teamAddresses(x.organization_id, s.to);
	if (!to.length) return;
	const values = await runValues(x, run, contact);
	const { sendSystemEmail, systemLayout } = await import("./system-email");
	const { appLink } = await import("./org-handles");
	const subject = `${x.name}: ${contact.email}`;
	const body = systemLayout({
		title: subject,
		lines: fill(s.message, values).split(/\n+/).filter(Boolean),
		button: {
			label: "Open the contact",
			url: await appLink(x.organization_id, `/contacts/${contact.id}`),
		},
	});
	for (const address of to) await sendSystemEmail({ to: address, subject, ...body });
}

/** The contact's latest open conversation gets the step: tagged, prioritized, assigned or resolved. */
async function conversationStep(
	brand: string,
	contact: Contact,
	s: Extract<AutomationStep, { type: "conversation" }>,
	now: number,
) {
	const cv = schema.conversations;
	const x = await db
		.select()
		.from(cv)
		.where(
			and(
				eq(cv.organization_id, brand),
				eq(cv.contact_address, contact.email.toLowerCase()),
				eq(cv.status, "open"),
			),
		)
		.orderBy(desc(cv.last_message_at))
		.get();
	if (!x) return;
	const at = iso(now);
	const match = and(eq(cv.id, x.id), eq(cv.organization_id, brand));
	if (s.action === "tag") {
		const tags = [...new Set([...(x.tags ?? []), (s.value ?? "").toLowerCase()])].filter(
			Boolean,
		);
		await db.update(cv).set({ tags, updated_at: at }).where(match);
	} else if (s.action === "priority")
		await db
			.update(cv)
			.set({ priority: s.value ?? "normal", updated_at: at })
			.where(match);
	else if (s.action === "assign") {
		// Only members of the brand's organization may be assigned (Checklist #11).
		const org = await orgOf(brand);
		const { member, user } = await import("./db/auth-schema");
		const u = await db
			.select({ id: user.id, name: user.name, email: user.email })
			.from(member)
			.innerJoin(user, eq(user.id, member.userId))
			.where(and(eq(member.organizationId, org), eq(user.id, s.value ?? "")))
			.get();
		if (!u) return;
		await db
			.update(cv)
			.set({
				assignee: `user:${u.id}`,
				assignee_name: u.name || u.email,
				claimed_until: null,
				updated_at: at,
			})
			.where(match);
	} else
		await db
			.update(cv)
			.set({ status: "resolved", resolved_at: at, updated_at: at })
			.where(match);
}

export { isPrivateWebhookHost } from "../lib/safe-url";

const FORBIDDEN_WEBHOOK_HEADERS = new Set([
	"host",
	"content-length",
	"transfer-encoding",
	"connection",
	"keep-alive",
	"upgrade",
	"te",
	"trailer",
	"proxy-authorization",
]);

/** Posts the contact and the run's event data (or custom template payload) to the step's URL. */
async function callWebhook(
	x: Automation,
	run: AutomationRun,
	contact: Contact,
	s: Extract<AutomationStep, { type: "webhook" }>,
	now: number,
) {
	let parsedUrl: URL;
	try {
		parsedUrl = new URL(s.url);
	} catch {
		throw new Error("Refused to call an invalid webhook URL");
	}
	if (parsedUrl.protocol !== "https:") throw new Error("Refused to call a non-HTTPS webhook URL");
	if (isPrivateWebhookHost(s.url))
		throw new Error("Refused to call a private or localhost webhook URL");
	const values = await runValues(x, run, contact);
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"user-agent": "Mailroom-Automations",
	};
	for (const [k, v] of Object.entries(s.headers ?? {})) {
		const lk = k.trim().toLowerCase();
		if (!lk || FORBIDDEN_WEBHOOK_HEADERS.has(lk) || !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(lk))
			continue;
		// Strip CR/LF/NUL after template expansion to prevent header injection from contact values.
		// Named as the customer wrote it; one of the defaults above is replaced, not repeated.
		const same = Object.keys(headers).find((name) => name.toLowerCase() === lk);
		headers[same ?? k.trim()] = fill(v, values).replace(/[\r\n\0]+/g, " ");
	}
	const payload = s.body?.trim()
		? fill(s.body, values)
		: JSON.stringify({
				type: "automation.step",
				created_at: iso(now),
				automation: { id: x.id, name: x.name },
				run_id: run.id,
				contact: {
					id: contact.id,
					email: contact.email,
					first_name: contact.first_name,
					last_name: contact.last_name,
					properties: contact.properties ?? {},
				},
				data: run.data ?? null,
			});
	const res = await fetch(s.url, {
		method: s.method ?? "POST",
		headers,
		body: payload,
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
	});
	res.body?.cancel().catch(() => {});
	if (res.status >= 300 && res.status < 400)
		throw new Error(`Refused webhook redirect (${res.status})`);
	if (res.status < 200 || res.status >= 300)
		throw new Error(`The webhook answered ${res.status}`);
}

/** The values a run's emails are filled in with: the contact's and the event's. */
async function runValues(x: Automation, run: AutomationRun, contact: Contact) {
	const event: Record<string, string | number> = {};
	for (const [k, v] of Object.entries(run.data ?? {}))
		if (typeof v === "string" || typeof v === "number") event[`event.${k}`] = v;
	return { ...(await contactValues(x.organization_id, contact)), ...event };
}

/** A short email written in the step: its paragraphs, filled in, with the unsubscribe link. */
async function emailStep(
	x: Automation,
	run: AutomationRun,
	contact: Contact,
	s: Extract<AutomationStep, { type: "email" }> & { id: string },
) {
	const values = await runValues(x, run, contact);
	const text = fill(s.body, values);
	const html = `<!doctype html><html><body style="margin:0;padding:24px 16px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#1c1c1a"><div style="max-width:560px;margin:0 auto">${text
		.split(/\n{2,}/)
		.map((p) => `<p style="margin:0 0 14px">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
		.join("")}</div></body></html>`;
	const input = parseSend({
		from: s.from,
		to: contact.email,
		subject: fill(s.subject, values),
		html,
		text,
		unsubscribe_group: ALL_BROADCASTS_GROUP,
		tags: [{ name: "automation", value: x.id }],
	});
	const { kickDispatcher } = await import("./dispatcher");
	const [res] = await createEmails(x.organization_id, [input], {
		source: "automation",
		automation: { id: x.id, step: s.id },
		queue: true,
		kick: kickDispatcher,
	});
	if (res?.error) throw res.error;
	return res?.id ?? null;
}

/** The same contact and run always take the same side of a split. */
export function splitSide(runId: string, path: number[], percent: number) {
	let h = 7;
	for (const ch of `${runId}:${path.join(".")}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return h % 100 < percent;
}

/**
 * Extends the run's claim if it's still the one this cron holds (and the run still active);
 * false when a cancel or another cron took it meanwhile. `run.locked_until` follows.
 */
async function renewClaim(run: AutomationRun, now: number) {
	const until = iso(Math.max(Date.now(), now) + CLAIM_MS);
	const kept = await db
		.update(r)
		.set({ locked_until: until })
		.where(
			and(
				eq(r.id, run.id),
				eq(r.status, "active"),
				run.locked_until ? eq(r.locked_until, run.locked_until) : isNull(r.locked_until),
			),
		)
		.returning({ id: r.id });
	if (!kept.length) return false;
	run.locked_until = until;
	return true;
}

/** Quiet mode holds this person out of the automation's emails now (they're skipped). */
async function quietNow(x: Automation, contact: Contact, now: number) {
	// They paused email from their preferences page.
	if (contact.paused_until && contact.paused_until > iso(now)) return true;
	const { automationHold } = await import("./marketing-rules");
	return (await automationHold(x.organization_id, contact.email, now)) !== null;
}

/** Whether the contact must not be emailed (unsubscribed on contact/group, or suppressed). */
async function sendBlockReason(
	brand: string,
	contact: Pick<Contact, "email" | "unsubscribed">,
): Promise<"unsubscribed" | "suppressed" | null> {
	if (contact.unsubscribed) return "unsubscribed";
	const address = contact.email.trim().toLowerCase();
	const hit = await db.get<{ kind: "unsubscribed" | "suppressed" }>(
		sql`SELECT 'unsubscribed' AS kind FROM unsubscribes WHERE organization_id = ${brand} AND "group" = ${ALL_BROADCASTS_GROUP} AND address = ${address}
		UNION ALL
		SELECT 'suppressed' AS kind FROM suppressions WHERE organization_id = ${brand} AND address = ${address}
		LIMIT 1`,
	);
	return hit?.kind ?? null;
}

/** Moves one run on: steps until a wait or the end. */
async function advance(x: Automation, run: AutomationRun, at: Visit | null, now: number) {
	const steps = withIds(x.steps);
	const trail = new Trail(run, at, iso(now), at ? 0 : await nextSeq(run.id));
	/** How the run ended, if it did. */
	let end: VisitOutcome | null = null;
	const set: Partial<AutomationRun> = { locked_until: null, updated_at: iso(now) };
	// Where it got to, kept even when a later step fails (its emails sent are recorded).
	let path = run.path?.length ? [...run.path] : [run.step];
	let lastEmail = run.last_email_id;
	let waitingFor = run.waiting_for;
	let waitingSince = run.waiting_since;
	try {
		let contact = await db
			.select()
			.from(schema.contacts)
			.where(
				and(
					eq(schema.contacts.id, run.contact_id),
					eq(schema.contacts.organization_id, run.organization_id),
				),
			)
			.get();
		let status: AutomationRun["status"] = "active";
		let nextAt: string | null = iso(now);
		let error: string | null = null;
		if (!contact) {
			status = "exited";
			error = "The contact was deleted";
			end = "deleted";
			trail.leave(end);
		}
		const next = () => {
			path = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
		};
		for (let n = 0; status === "active" && n < STEPS_PER_GO; n++) {
			// The end of any list of steps (the "no" steps too) is the end of the run.
			const s = stepsAt(steps, path)?.[path.at(-1) ?? 0];
			if (!s) {
				status = "done";
				nextAt = null;
				end = "on";
				trail.leave(end);
				break;
			}
			trail.at(s);
			if (s.type === "wait") {
				next();
				nextAt = iso(now + s.minutes * 60_000);
				break;
			}
			if (s.type === "send" || s.type === "email") {
				const blocked = await sendBlockReason(x.organization_id, contact as Contact);
				// Someone suppressed isn't emailed either (createEmails), but goes on to what follows.
				if (blocked === "unsubscribed") {
					status = "exited";
					error = "The contact unsubscribed";
					end = "unsubscribed";
					trail.leave(end);
					break;
				}
				// Still this claim's (renewed): one that ran out was taken by another cron, which sends it.
				if (!(await renewClaim(run, now))) return;
				// Quiet mode: someone with an urgent conversation or a low rating skips this email.
				const quiet = await quietNow(x, contact as Contact, now);
				if (quiet) {
					trail.leave("on", null);
					next();
					continue;
				}
				lastEmail =
					s.type === "send"
						? await sendStep(
								x,
								{ ...run, last_email_id: lastEmail },
								contact as Contact,
								s,
							)
						: await emailStep(x, run, contact as Contact, s);
				trail.leave("on", lastEmail);
				next();
				continue;
			}
			if (isAct(s)) {
				// Confirm claim before side effects (webhooks, notifications, score/property writes).
				if (!(await renewClaim(run, now))) return;
				const updated = await actStep(x, run, contact as Contact, s, now);
				if (updated) contact = updated;
				trail.leave("on");
				next();
				continue;
			}
			let yes: boolean;
			if (s.type === "wait_event") {
				if (!waitingSince) {
					// Starts waiting: an event wakes it sooner (recordEvent), or the time runs out.
					waitingFor = s.event;
					waitingSince = iso(now);
					nextAt = iso(now + s.minutes * 60_000);
					break;
				}
				const did = await db
					.select({ id: schema.contactEvents.id })
					.from(schema.contactEvents)
					.where(
						and(
							// «+»: by contact, never through all of the brand's events of that name.
							sql`+${schema.contactEvents.organization_id} = ${run.organization_id}`,
							eq(schema.contactEvents.contact_id, run.contact_id),
							eq(schema.contactEvents.name, s.event),
							sql`${schema.contactEvents.created_at} >= ${waitingSince}`,
						),
					)
					.get();
				waitingFor = null;
				waitingSince = null;
				yes = !!did;
			} else if (s.type === "split") yes = splitSide(run.id, path, s.percent);
			else
				yes = await holds({ ...run, last_email_id: lastEmail }, contact as Contact, s, now);
			if (yes) {
				trail.leave("on");
				next();
			} else if (s.no?.length) {
				trail.leave("no");
				path = [...path, 0];
			} else {
				status = "exited";
				error = null;
				end = "exited";
				trail.leave(end);
				break;
			}
		}
		// It took its share of steps for one go: it's at the next one.
		if (status === "active" && !trail.waiting) {
			const s = stepsAt(steps, path)?.[path.at(-1) ?? 0];
			if (s) trail.at(s);
		}
		Object.assign(set, {
			step: path[0] ?? 0,
			path: path.length > 1 ? path : null,
			status,
			next_at: status === "active" ? nextAt : null,
			last_email_id: lastEmail,
			waiting_for: status === "active" ? waitingFor : null,
			waiting_since: status === "active" ? waitingSince : null,
			error,
		});
	} catch (e) {
		console.error("automations: run failed", run.id, e);
		end = "failed";
		trail.leave(end);
		Object.assign(set, {
			// The step it failed at, and the last email it did send: nothing is sent twice if it's
			// looked at again.
			step: path[0] ?? 0,
			path: path.length > 1 ? path : null,
			last_email_id: lastEmail,
			status: "failed",
			next_at: null,
			error: (e instanceof Error ? e.message : String(e)).slice(0, 500),
		});
	}
	// Only if it's still this claim's: a cancel in between stays canceled, and a run another
	// cron took over (this one ran past its claim) isn't moved twice. Where it went is written with
	// it, and doing it all again after a lost answer changes nothing: the claim is gone.
	await retrying(() =>
		batch([
			...trail.statements(run.locked_until, end),
			db
				.update(r)
				.set(set)
				.where(
					and(
						eq(r.id, run.id),
						eq(r.status, "active"),
						run.locked_until
							? eq(r.locked_until, run.locked_until)
							: isNull(r.locked_until),
					),
				),
		]),
	);
}

/** The cron's turn: runs due move on. Returns how many. */
export async function runAutomations(now = Date.now()) {
	const runs = await claim(now);
	if (!runs.length) return 0;
	const ids = [...new Set(runs.map((x) => x.automation_id))];
	const byId = new Map<string, Automation>();
	for (const part of chunk(ids))
		for (const x of await db.select().from(a).where(inArray(a.id, part))) byId.set(x.id, x);
	const at = await openVisits(runs.map((x) => x.id));
	for (const run of runs) {
		const x = byId.get(run.automation_id);
		if (!x || x.status !== "active") {
			// Paused or deleted right after claim: release our lock without moving the run on.
			await retrying(() =>
				db
					.update(r)
					.set({ locked_until: null })
					.where(
						and(
							eq(r.id, run.id),
							run.locked_until
								? eq(r.locked_until, run.locked_until)
								: isNull(r.locked_until),
						),
					),
			).catch((e) => console.error("automations: unlock failed", run.id, e));
			continue;
		}
		try {
			await advance(x, run, at.get(run.id) ?? null, now);
		} catch (e) {
			console.error("automations: advance failed", run.id, e);
		}
	}
	return runs.length;
}

/** Ends a contact's runs under way (by hand). */
export async function cancelRun(brand: string, runId: string, now = Date.now()) {
	const run = await db
		.select()
		.from(r)
		.where(and(eq(r.id, runId), eq(r.organization_id, brand), eq(r.status, "active")))
		.get();
	const ended = {
		status: "canceled",
		next_at: null,
		waiting_for: null,
		waiting_since: null,
		locked_until: null,
		updated_at: iso(now),
	} as const;
	const results = run
		? await batch([
				...endStatements(run, "canceled", iso(now)),
				db
					.update(r)
					.set(ended)
					.where(and(eq(r.id, runId), eq(r.status, "active")))
					.returning({ id: r.id }),
			])
		: [];
	if (!run || !results.at(-1)?.results.length)
		throw new ApiError(409, "not_active", "This run isn't under way");
	return { ...run, ...ended };
}

export interface DryRunStep {
	step: number;
	type: string;
	outcome: "would_run" | "would_wait" | "branch_yes" | "branch_no" | "would_skip" | "would_exit";
	detail: string;
}

/** Formats wait minutes safely, even on half-written draft steps. */
function formatWaitMinutes(minutes: number | undefined): string {
	if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0)
		return "unfinished";
	if (minutes >= 1440) return `${Math.round(minutes / 1440)}d`;
	if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
	return `${minutes}m`;
}

/**
 * Simulates an automation for one contact (by email) without sending emails or changing data.
 * Evaluates real segment membership, contact properties, quiet mode, and branch paths.
 */
export async function simulateAutomation(
	brands: string | string[],
	automationId: string,
	email: string,
	now = Date.now(),
	/** Through the changes not published yet, if it has any. */
	draft = false,
) {
	const live = await getAutomation(brands, automationId);
	const x = draft && live.draft ? { ...live, ...live.draft } : live;
	const cleanEmail = email.trim().toLowerCase();
	if (!cleanEmail?.includes("@")) throw validation("email: enter a contact's email address");
	const found = await db
		.select()
		.from(schema.contacts)
		.where(
			and(
				eq(schema.contacts.organization_id, x.organization_id),
				eq(schema.contacts.email, cleanEmail),
			),
		)
		.get();
	const contact: Contact = found ?? {
		id: "dry-run-contact",
		organization_id: x.organization_id,
		email: cleanEmail,
		first_name: null,
		last_name: null,
		unsubscribed: false,
		unsubscribed_at: null,
		properties: {},
		source: "dry_run",
		source_detail: null,
		referred_by: null,
		referral_code: null,
		referrals: 0,
		timezone: null,
		pace: null,
		paused_until: null,
		company_id: null,
		portal_company_id: null,
		created_at: iso(now),
		updated_at: iso(now),
	};
	const [quiet, blocked] = await Promise.all([
		found ? quietNow(x, contact, now) : Promise.resolve(false),
		sendBlockReason(x.organization_id, contact),
	]);
	const fakeRun: AutomationRun = {
		id: "dry-run",
		organization_id: x.organization_id,
		automation_id: x.id,
		contact_id: contact.id,
		status: "active",
		step: 0,
		path: null,
		next_at: iso(now),
		last_email_id: null,
		waiting_for: null,
		waiting_since: null,
		data: null,
		converted_at: null,
		locked_until: null,
		error: null,
		created_at: iso(now),
		updated_at: iso(now),
	};

	const trace: DryRunStep[] = [];
	let path: number[] = [0];
	let outcome: "complete" | "exited" = "complete";
	const next = () => {
		path = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
	};

	for (let n = 0; n < 40; n++) {
		const s = stepsAt(x.steps, path)?.[path.at(-1) ?? 0];
		if (!s) break;
		if (s.type === "wait") {
			trace.push({
				step: n + 1,
				type: s.type,
				outcome: "would_wait",
				detail: `Wait ${formatWaitMinutes(s.minutes)}`,
			});
			next();
			continue;
		}
		if (s.type === "send" || s.type === "email") {
			if (blocked === "unsubscribed") {
				trace.push({
					step: n + 1,
					type: s.type,
					outcome: "would_exit",
					detail: "Exits: contact is unsubscribed",
				});
				outcome = "exited";
				break;
			}
			if (blocked || quiet) {
				trace.push({
					step: n + 1,
					type: s.type,
					outcome: "would_skip",
					detail: blocked
						? "Skipped: contact is suppressed"
						: "Skipped: contact is paused or in quiet mode",
				});
			} else {
				trace.push({
					step: n + 1,
					type: s.type,
					outcome: "would_run",
					detail:
						s.type === "send"
							? `Send template ${s.template_id}`
							: `Send email “${s.subject || "(no subject)"}”`,
				});
			}
			next();
			continue;
		}
		if (s.type === "wait_event") {
			trace.push({
				step: n + 1,
				type: s.type,
				outcome: "would_wait",
				detail: `Wait up to ${formatWaitMinutes(s.minutes)} for event “${s.event}” (assuming yes path)`,
			});
			next();
			continue;
		}
		if (s.type === "split") {
			const yes = splitSide(contact.id, path, s.percent);
			trace.push({
				step: n + 1,
				type: s.type,
				outcome: yes ? "branch_yes" : "branch_no",
				detail: `A/B split (${s.percent}% / ${100 - s.percent}%) → ${yes ? "Path A" : "Path B"}`,
			});
			if (yes) next();
			else if (s.no?.length) path = [...path, 0];
			else {
				outcome = "exited";
				break;
			}
			continue;
		}
		if (s.type === "condition") {
			const yes = found ? await holds(fakeRun, contact, s, now) : false;
			const condDesc = s.segment_id
				? `in segment ${s.segment_id}`
				: s.property
					? `property ${s.property}${s.equals !== null && s.equals !== undefined ? ` = ${s.equals}` : ""}`
					: s.engaged
						? `engaged (${s.engaged})`
						: s.poll_broadcast_id || s.poll_id
							? `poll ${s.poll_id ?? s.poll_broadcast_id}${s.poll_answer !== null && s.poll_answer !== undefined ? ` = #${s.poll_answer}` : ""}`
							: s.survey_id
								? `survey ${s.survey_id} (${s.survey_answer ?? "any"})`
								: "condition";
			trace.push({
				step: n + 1,
				type: s.type,
				outcome: yes ? "branch_yes" : "branch_no",
				detail: `If ${condDesc} → ${yes ? "Yes branch" : "No branch"}`,
			});
			if (yes) next();
			else if (s.no?.length) path = [...path, 0];
			else {
				outcome = "exited";
				break;
			}
			continue;
		}
		trace.push({
			step: n + 1,
			type: s.type,
			outcome: "would_run",
			detail: `Run ${s.type} action`,
		});
		next();
	}

	return {
		automation_id: x.id,
		contact: {
			email: cleanEmail,
			exists: Boolean(found),
			unsubscribed: contact.unsubscribed || blocked === "unsubscribed",
			quiet,
		},
		outcome,
		steps: trace,
	};
}

/** How many runs are in each state, and the latest ones with their contacts. */
export async function automationRuns(id: string, limit = 50) {
	const [counts, latest, reached] = await Promise.all([
		db
			.select({ status: r.status, n: sql<number>`COUNT(*)` })
			.from(r)
			.where(eq(r.automation_id, id))
			.groupBy(r.status),
		db
			.select({
				id: r.id,
				status: r.status,
				step: r.step,
				path: r.path,
				next_at: r.next_at,
				error: r.error,
				created_at: r.created_at,
				updated_at: r.updated_at,
				contact_id: r.contact_id,
				email: schema.contacts.email,
			})
			.from(r)
			.leftJoin(
				schema.contacts,
				and(
					eq(schema.contacts.id, r.contact_id),
					eq(schema.contacts.organization_id, r.organization_id),
				),
			)
			.where(eq(r.automation_id, id))
			.orderBy(desc(r.created_at))
			.limit(limit),
		db
			.select({ n: sql<number>`COUNT(*)` })
			.from(r)
			.where(and(eq(r.automation_id, id), sql`${r.converted_at} IS NOT NULL`))
			.get(),
	]);
	const by: Record<string, number> = { active: 0, done: 0, exited: 0, failed: 0, canceled: 0 };
	for (const c of counts) by[c.status] = Number(c.n);
	by.converted = Number(reached?.n ?? 0);
	return {
		counts: by,
		runs: latest,
	};
}
