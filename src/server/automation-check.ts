import { and, eq, inArray } from "drizzle-orm";
import {
	formOf,
	type SavedStep,
	type SavedTrigger,
	stepNeeds,
	triggerNeeds,
} from "../lib/automation-form";
import { withIds } from "../lib/automation-steps";
import type { Automation, Checked } from "./automations";
import { bareAddress } from "./aws/mime";
import { orgOf } from "./brands";
import { chunk, db, schema } from "./db";
import type { AutomationStep, AutomationTrigger } from "./db/schema";
import { ApiError } from "./errors";
import { domainFor, type OrgContext, orgContext } from "./org";
import { getTemplate, variableValues } from "./templates";

/**
 * What's wrong with an automation, before it's turned on: errors (it can't do what it says: an
 * email without a subject, a template that was deleted) stop it; warnings (a path nobody can take,
 * a step after which nothing comes) are said, and the person decides.
 */

export interface Problem {
	level: "error" | "warning";
	code: string;
	/** The step it's in, by its id; null: what starts it, or the automation as a whole. */
	step_id: string | null;
	/** Where that step is: its index, then its index in the "no" steps of the one before… */
	path: number[] | null;
	message: string;
}

type Step = AutomationStep & { id: string };
type At = { s: Step; path: number[] };

/** Every step with where it is. */
function all(steps: Step[], at: number[] = []): At[] {
	return steps.flatMap((s, i) => {
		const path = [...at, i];
		return [{ s, path }, ...("no" in s && s.no ? all(s.no as Step[], path) : [])];
	});
}

export async function problemsIn(brand: string, x: Checked): Promise<Problem[]> {
	const steps = withIds(x.steps) as Step[];
	const out: Problem[] = [];
	const say =
		(level: Problem["level"]) =>
		(code: string, message: string, at: At | null = null) =>
			out.push({
				level,
				code,
				step_id: at?.s.id ?? null,
				path: at?.path ?? null,
				message,
			});
	const error = say("error");
	const warn = say("warning");

	if (!steps.length) error("no_steps", "Add a step before turning it on");
	await inTrigger(brand, x.trigger, error);

	const list = all(steps);
	const form = formOf({
		name: "",
		trigger: x.trigger as SavedTrigger,
		reentry: false,
		steps: steps as SavedStep[],
	});
	const needs = triggerNeeds(form);
	if (needs) error("trigger_unfinished", `What starts it: ${lower(needs)}`);
	// What's missing in a step says so in the form's own words, and isn't looked up.
	const unfinished = new Set<string>();
	const walk = (fs: typeof form.steps) => {
		for (const f of fs) {
			const missing = stepNeeds(f);
			const at = list.find((y) => y.s.id === f.key);
			if (missing && at) {
				unfinished.add(f.key);
				const wait = f.type === "wait" || f.type === "wait_event";
				error(wait ? "no_wait" : "unfinished", missing, at);
			}
			walk(f.no);
		}
	};
	walk(form.steps);
	await inSteps(
		brand,
		list.filter((y) => !unfinished.has(y.s.id)),
		error,
	);
	paths(steps, x, warn);
	const rank = (p: Problem) => (p.level === "error" ? 0 : 1);
	return out.sort((p, q) => rank(p) - rank(q) || order(p.path, q.path));
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** As the canvas reads: a branching step, its "no" steps, then what follows it. */
function order(p: number[] | null, q: number[] | null) {
	if (!p || !q) return (p ? 1 : 0) - (q ? 1 : 0);
	for (let i = 0; i < Math.max(p.length, q.length); i++) {
		const d = (p[i] ?? -1) - (q[i] ?? -1);
		if (d) return d;
	}
	return 0;
}

type Say = (code: string, message: string, at?: At | null) => void;

/** What starts it: a segment, form, topic or broadcast that's gone. */
async function inTrigger(brand: string, t: AutomationTrigger, error: Say) {
	const { checkTrigger } = await import("./automations");
	const name: Partial<Record<AutomationTrigger["type"], string>> = {
		"contact.created": "segment",
		"segment.joined": "segment",
		"email.opened": "broadcast",
		"email.clicked": "broadcast",
		"form.submitted": "form",
		"topic.changed": "topic",
		"conversation.opened": "inbox",
		"conversation.resolved": "inbox",
	};
	// Not picked yet is said as such (triggerNeeds).
	const picked =
		!("segment_id" in t && t.segment_id === "") && !("topic_id" in t && t.topic_id === "");
	if (!picked) return;
	try {
		await checkTrigger(brand, t);
	} catch (e) {
		if (!(e instanceof ApiError)) throw e;
		error("trigger_gone", `The ${name[t.type] ?? "thing"} that starts it was deleted`);
	}
}

/** Which of these ids the brand has. */
async function existing(
	table:
		| typeof schema.segments
		| typeof schema.topics
		| typeof schema.newsletters
		| typeof schema.surveys
		| typeof schema.broadcasts,
	brand: string,
	ids: string[],
) {
	const found = new Set<string>();
	for (const part of chunk([...new Set(ids)]))
		for (const x of await db
			.select({ id: table.id })
			.from(table)
			.where(and(inArray(table.id, part), eq(table.organization_id, brand))))
			found.add(x.id);
	return found;
}

/** What a From is missing to be sent from, if anything. */
function fromProblem(ctx: OrgContext, from: string): [code: string, message: string] | null {
	if (/[\r\n\0]/.test(from)) return ["from_invalid", "From: may not contain line breaks"];
	const address = bareAddress(from).toLowerCase();
	const d = domainFor(ctx, address);
	const host = address.split("@")[1] ?? address;
	if (!d) return ["from_domain", `From: ${host} isn't one of this brand's verified domains`];
	if (!d.verified) return ["from_domain", `From: ${host} isn't verified yet`];
	return null;
}

/** Steps that point at something that's gone, not published or not theirs. */
async function inSteps(brand: string, list: At[], error: Say) {
	const of = <T extends Step["type"]>(type: T) =>
		list.filter((y) => y.s.type === type) as (At & { s: Extract<Step, { type: T }> })[];
	const sends = of("send");
	const emails = of("email");
	const conditions = of("condition");
	const segments = of("segment");
	const topics = of("topic");
	const newsletters = of("newsletter");
	const surveys = conditions.filter((y) => y.s.survey_id);
	const pollBroadcasts = conditions.filter((y) => y.s.poll_broadcast_id);
	const [hasSegment, hasTopic, hasNewsletter, hasSurvey, hasBroadcast] = await Promise.all([
		existing(schema.segments, brand, [
			...segments.map((y) => y.s.segment_id),
			...conditions.flatMap((y) => (y.s.segment_id ? [y.s.segment_id] : [])),
		]),
		existing(
			schema.topics,
			brand,
			topics.map((y) => y.s.topic_id),
		),
		existing(
			schema.newsletters,
			brand,
			newsletters.map((y) => y.s.newsletter_id),
		),
		existing(
			schema.surveys,
			brand,
			surveys.map((y) => y.s.survey_id as string),
		),
		existing(
			schema.broadcasts,
			brand,
			pollBroadcasts.map((y) => y.s.poll_broadcast_id as string),
		),
	]);
	for (const y of conditions)
		if (y.s.segment_id && !hasSegment.has(y.s.segment_id))
			error("segment_gone", "The segment it checks was deleted", y);
	for (const y of surveys)
		if (!hasSurvey.has(y.s.survey_id as string))
			error("survey_gone", "The survey it checks was deleted", y);
	for (const y of pollBroadcasts)
		if (!hasBroadcast.has(y.s.poll_broadcast_id as string))
			error("broadcast_gone", "The broadcast it checks was deleted", y);
	for (const y of topics)
		if (!hasTopic.has(y.s.topic_id)) error("topic_gone", "Its topic was deleted", y);
	for (const y of newsletters)
		if (!hasNewsletter.has(y.s.newsletter_id))
			error("newsletter_gone", "Its newsletter was deleted", y);
	if (segments.length) {
		const { listSegmentOf } = await import("./contacts");
		for (const y of segments)
			if (!hasSegment.has(y.s.segment_id))
				error("segment_gone", "Its segment was deleted", y);
			else
				await listSegmentOf(brand, y.s.segment_id).catch((e) => {
					if (!(e instanceof ApiError)) throw e;
					error("segment_live", e.message, y);
				});
	}

	if (sends.length || emails.length) {
		const [org, ctx] = await Promise.all([orgOf(brand), orgContext(brand)]);
		for (const y of emails) {
			const wrong = fromProblem(ctx, y.s.from);
			if (wrong) error(...wrong, y);
		}
		const templates = new Map(
			await Promise.all(
				[...new Set(sends.map((y) => y.s.template_id))].map(
					async (id) =>
						[
							id,
							await getTemplate(org, id).catch((e) => {
								if (!(e instanceof ApiError)) throw e;
								return null;
							}),
						] as const,
				),
			),
		);
		for (const y of sends) {
			const t = templates.get(y.s.template_id);
			if (!t) {
				error("template_gone", "Its template was deleted", y);
				continue;
			}
			const p = t.published;
			if (!p) {
				error("template_unpublished", `The template ${t.name} isn't published yet`, y);
				continue;
			}
			const from = y.s.from || p.from;
			if (!from) error("no_from", "Add a From: the template has none", y);
			else {
				const wrong = fromProblem(ctx, from);
				if (wrong) error(...wrong, y);
			}
			if (!(y.s.subject || p.subject)?.trim())
				error("no_subject", "Add a subject: the template has none", y);
			for (const v of p.variables)
				try {
					variableValues([v], y.s.variables ?? {});
				} catch {
					error(
						"no_variable",
						`The template needs a value for ${v.key}, or a fallback for it`,
						y,
					);
				}
		}
	}

	const notify = of("notify");
	const assigns = of("conversation").filter((y) => y.s.action === "assign");
	if (notify.length || assigns.length) {
		const { member, user } = await import("./db/auth-schema");
		const team = await db
			.select({ id: user.id, email: user.email })
			.from(member)
			.innerJoin(user, eq(user.id, member.userId))
			.where(eq(member.organizationId, await orgOf(brand)));
		const addresses = new Set(team.map((m) => m.email.toLowerCase()));
		for (const y of notify) {
			const out = y.s.to.filter((t) => !addresses.has(t.toLowerCase()));
			if (out.length) error("not_on_team", `${out.join(", ")} isn't on your team`, y);
		}
		for (const y of assigns)
			if (!team.some((m) => m.id === y.s.value))
				error("not_on_team", "Who it assigns to isn't on your team any more", y);
	}
	const { isPrivateWebhookHost } = await import("./automations");
	for (const y of of("webhook"))
		if (isPrivateWebhookHost(y.s.url))
			error("private_url", "Its URL is a private address: Mailroom won't call it", y);
}

/** What's known at a point of a path, to tell the sides nobody can take. */
type Known = {
	/** An email went out before. */
	sent: boolean;
	/** And there was time to open it since. */
	time: boolean;
	/** Checks already made since anything could change their answer. */
	settled: Map<string, boolean>;
};

const NEVER_YES: Record<"none" | "soon", string> = {
	none: "No email goes out before this check, so everyone takes No: the Yes path can't be reached",
	soon: "There's no wait after the email, so nobody has opened it yet: everyone takes No. Add a wait before this check",
};

/** Paths nobody can take, and steps that do nothing. */
function paths(steps: Step[], x: Checked, warn: Say) {
	const unsubscribed = x.trigger.type === "unsubscribed";
	const walk = (list: Step[], at: number[], from: number, known: Known) => {
		let k = known;
		for (let i = from; i < list.length; i++) {
			const s = list[i] as Step;
			const y = { s, path: [...at, i] };
			const last = i === list.length - 1;
			if (s.type === "send" || s.type === "email") {
				if (unsubscribed) {
					warn(
						"never_sent",
						last
							? "People who unsubscribed get no email: it's never sent"
							: "People who unsubscribed get no email: their run ends here, and the steps after it can't be reached",
						y,
					);
					return;
				}
				k = { sent: true, time: false, settled: withoutEngaged(k.settled) };
			} else if (s.type === "wait") {
				if (last) warn("nothing_after", "Nothing comes after this wait", y);
				k = { ...k, time: true, settled: new Map() };
			} else if (s.type === "wait_event" || s.type === "split" || s.type === "condition") {
				const no = (s.no ?? []) as Step[];
				if (last && !no.length)
					warn("nothing_after", "Neither path does anything: add a step to one", y);
				if (s.type === "wait_event") {
					if (s.event === x.goal_event && !last)
						warn(
							"unreachable",
							`${s.event} is also the goal, which ends the run: the “Did it” path can't be reached`,
							y,
						);
					k = { ...k, time: true, settled: new Map() };
					walk(no, y.path, 0, k);
					continue;
				}
				if (s.type === "split") {
					walk(no, y.path, 0, k);
					continue;
				}
				const { id: _id, no: _no, ...what } = s;
				const key = JSON.stringify(what);
				const before = k.settled.get(key);
				if (before !== undefined)
					warn(
						"unreachable",
						`It was just checked above, with nothing in between: everyone here takes ${before ? "Yes, and the No path" : "No, and the Yes path"} can't be reached`,
						y,
					);
				else if (s.engaged && !(k.sent && k.time))
					warn("unreachable", NEVER_YES[k.sent ? "soon" : "none"], y);
				walk(no, y.path, 0, { ...k, settled: new Map(k.settled).set(key, false) });
				k = { ...k, settled: new Map(k.settled).set(key, true) };
			} else {
				if (
					x.reentry &&
					x.trigger.type === "property.changed" &&
					((s.type === "score" && s.key === x.trigger.key && s.add !== 0) ||
						(s.type === "property" &&
							s.key === x.trigger.key &&
							(!x.trigger.equals ||
								String(s.value).toLowerCase() === x.trigger.equals.toLowerCase())))
				)
					warn(
						"self_loop",
						`Changes ${s.key}, which also starts this automation: Mailroom ignores self-triggers to avoid an infinite loop`,
						y,
					);
				// Steps that change the contact can change what a check answers.
				k = { ...k, settled: new Map() };
			}
		}
	};
	walk(steps, [], 0, { sent: false, time: false, settled: new Map() });
}

/** Another email went out: what they did with the last one is another question now. */
const withoutEngaged = (settled: Known["settled"]) =>
	new Map([...settled].filter(([k]) => !k.includes('"engaged":"')));

/**
 * What's wrong with an automation as it would be turned on: with the changes not published yet,
 * if it has any. A step taken out or moved while people are part-way through is one more.
 */
export async function checkAutomation(x: Automation) {
	const d = x.draft;
	const problems = await problemsIn(x.organization_id, {
		trigger: d?.trigger ?? x.trigger,
		steps: d?.steps ?? x.steps,
		goal_event: d ? d.goal_event : x.goal_event,
		reentry: d ? d.reentry : x.reentry,
	});
	if (d) {
		const { sameShape } = await import("./automations");
		if (!d.name.trim())
			problems.unshift({
				level: "error",
				code: "no_name",
				step_id: null,
				path: null,
				message: "Give it a name",
			});
		if (!sameShape(withIds(x.steps), withIds(d.steps))) {
			const r = schema.automationRuns;
			const n = await db.$count(r, and(eq(r.automation_id, x.id), eq(r.status, "active")));
			if (n)
				problems.unshift({
					level: "error",
					code: "runs_under_way",
					step_id: null,
					path: null,
					message: `${n === 1 ? "1 person is" : `${n.toLocaleString("en-US")} people are`} part-way through, so steps can't be removed or moved: they'd land on another one. Add steps at the end of a path, stop those runs, or duplicate the automation`,
				});
		}
	}
	return {
		object: "automation_check" as const,
		id: x.id,
		/** Nothing stops it from being turned on (it may still have warnings). */
		ok: !problems.some((p) => p.level === "error"),
		problems,
	};
}
