import type { getAutomationFn } from "@/functions/automations";
import type { Form, Step, TriggerType } from "@/lib/automation-form";

/** An automation's steps in words, wherever they're named: its canvas, panel, people and check. */

export type AutomationData = Awaited<ReturnType<typeof getAutomationFn>>;
export type Words = { title: string; detail: string };

export const plural = (n: number, one: string) =>
	`${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** A condition set through the API or MCP, which the panel shows but doesn't change. */
function otherCheck(s: Step) {
	const k = s.kept;
	const parts = [
		k?.poll_id || k?.poll_broadcast_id ? "Answered the poll" : null,
		k?.survey_id ? "Answered the survey" : null,
		k?.engaged === "opened" ? "opened" : null,
		k?.engaged === "clicked" ? "clicked" : null,
		k?.segment_id ? "in a segment" : null,
		k?.property ? `${k.property} is set` : null,
	].filter(Boolean);
	return `${parts.join(" and ") || "A condition"}?`;
}

export function describeStep(s: Step, data: AutomationData): Words {
	const segmentName = (id: string) => data.segments.find((x) => x.id === id)?.name;
	const topicName = (id: string) => data.topics.find((t) => t.id === id)?.name;
	switch (s.type) {
		case "email":
			return { title: s.subject || "A quick email", detail: s.from };
		case "wait_event": {
			const n = Number(s.amount) || 0;
			return {
				title: `Until they do ${s.event || "something"}`,
				detail: `Or ${plural(n, s.unit.replace(/s$/, ""))} pass`,
			};
		}
		case "split":
			return {
				title: `${Number(s.percent) || 0}% A, ${100 - (Number(s.percent) || 0)}% B`,
				detail: "Each contact takes one path",
			};
		case "score":
			return {
				title: `${Number(s.add) >= 0 ? "Add" : "Take"} ${Math.abs(Number(s.add) || 0)} ${Number(s.add) >= 0 ? "to" : "from"} ${s.property || "a score"}`,
				detail: "A number property",
			};
		case "topic":
			return {
				title: `${s.topic_value === "opt_in" ? "Opt in to" : "Opt out of"} ${topicName(s.topic_id) ?? "a topic"}`,
				detail: "",
			};
		case "newsletter":
			return {
				title: `${s.newsletter_action === "subscribe" ? "Subscribe to" : "Take off"} ${data.newsletters.find((n) => n.id === s.newsletter_id)?.name ?? "a newsletter"}`,
				detail: "",
			};
		case "notify":
			return {
				title: s.to.length
					? `Tell ${s.to
							.map((e) => data.team.find((m) => m.email === e)?.name || e)
							.join(", ")}`
					: "Tell the team",
				detail: s.message,
			};
		case "conversation":
			return {
				title:
					s.conversation_action === "tag"
						? `Tag it “${s.value || "…"}”`
						: s.conversation_action === "priority"
							? `Make it ${s.value || "…"}`
							: s.conversation_action === "assign"
								? `Assign to ${data.team.find((m) => m.id === s.value)?.name || "someone"}`
								: "Resolve it",
				detail: "Their latest open conversation",
			};
		case "webhook":
			return { title: "Call a webhook", detail: s.url.replace(/^https:\/\//, "") };
		case "send": {
			const t = data.templates.find((x) => x.id === s.template_id);
			return {
				title: t?.name ?? "Choose a template",
				detail: s.subject || t?.subject || "",
			};
		}
		case "wait": {
			const n = Number(s.amount) || 0;
			return {
				title: `Wait ${plural(n, s.unit.replace(/s$/, ""))}`,
				detail: "Then go on",
			};
		}
		case "segment":
			return {
				title: `${s.action === "add" ? "Add to" : "Remove from"} ${segmentName(s.segment_id) ?? "a segment"}`,
				detail: s.action === "add" ? "Can start other automations" : "",
			};
		case "property":
			return {
				title: `Set ${s.property || "a property"}`,
				detail: s.value ? `to “${s.value}”` : "to nothing",
			};
		case "condition": {
			const title =
				s.check === "other"
					? otherCheck(s)
					: s.check === "opened"
						? "Opened the last email?"
						: s.check === "clicked"
							? "Clicked in the last email?"
							: s.check === "segment"
								? `In ${segmentName(s.segment_id) ?? "a segment"}?`
								: s.equals
									? `${s.property || "property"} is “${s.equals}”?`
									: `${s.property || "property"} has a value?`;
			return {
				title,
				detail: s.no.length ? "Yes and no paths" : "No: the run ends",
			};
		}
	}
}

/** What can start one, as offered in the panel. */
export const TRIGGERS: { type: TriggerType; label: string; hint: string; group: string }[] = [
	{
		type: "contact.created",
		label: "A contact is added",
		hint: "By a form, the API or by hand",
		group: "Audience",
	},
	{
		type: "segment.joined",
		label: "A contact joins a segment",
		hint: "Like a tag being added",
		group: "Audience",
	},
	{
		type: "form.submitted",
		label: "Someone signs up on a form",
		hint: "Any form, or one",
		group: "Audience",
	},
	{
		type: "property.changed",
		label: "A property changes",
		hint: "Like plan becoming pro",
		group: "Audience",
	},
	{
		type: "topic.changed",
		label: "A topic choice changes",
		hint: "Opted in or out",
		group: "Audience",
	},
	{
		type: "unsubscribed",
		label: "A contact unsubscribes",
		hint: "From all broadcasts",
		group: "Audience",
	},
	{
		type: "date",
		label: "A date comes round",
		hint: "Birthdays, anniversaries, trials",
		group: "Time",
	},
	{
		type: "inactive",
		label: "A contact stops engaging",
		hint: "No opens or clicks for a while",
		group: "Time",
	},
	{
		type: "email.opened",
		label: "A contact opens a broadcast",
		hint: "Any, or one of them",
		group: "Email",
	},
	{
		type: "email.clicked",
		label: "A contact clicks a link",
		hint: "In any broadcast, or one",
		group: "Email",
	},
	{
		type: "event",
		label: "Something happens",
		hint: "An event from your app, a poll, a referral",
		group: "Events",
	},
	{
		type: "conversation.opened",
		label: "A conversation starts",
		hint: "An email to an inbox, or a chat",
		group: "Support",
	},
	{
		type: "conversation.resolved",
		label: "A conversation is resolved",
		hint: "Follow up after support",
		group: "Support",
	},
	{
		type: "conversation.rated",
		label: "A conversation is rated",
		hint: "Happy or unhappy guests",
		group: "Support",
	},
];

export function describeTrigger(form: Form, data: AutomationData): Words {
	return {
		title: TRIGGERS.find((t) => t.type === form.trigger)?.label ?? "",
		detail: triggerDetail(form, data),
	};
}

function triggerDetail(form: Form, data: AutomationData): string {
	switch (form.trigger) {
		case "form.submitted":
			return form.form_id
				? (data.forms.find((f) => f.id === form.form_id)?.name ?? "One form")
				: "Any form";
		case "topic.changed":
			return `${form.topic_value === "opt_in" ? "Opts in to" : "Opts out of"} ${data.topics.find((t) => t.id === form.topic_id)?.name ?? "a topic"}`;
		case "property.changed":
			return form.key ? `${form.key}${form.equals ? ` becomes “${form.equals}”` : ""}` : "";
		case "date": {
			const n = Number(form.offset) || 0;
			const when = n === 0 ? "On" : `${Math.abs(n)} days ${n < 0 ? "before" : "after"}`;
			return form.key ? `${when} ${form.key}${form.yearly ? ", every year" : ""}` : "";
		}
		case "inactive":
			return `${form.days || "?"} days without opening or clicking`;
		case "conversation.opened":
		case "conversation.resolved":
			return form.inbox_id
				? (data.inboxes.find((i) => i.id === form.inbox_id)?.name ?? "One inbox")
				: form.channel === "chat"
					? "Chats"
					: "Any inbox";
		case "conversation.rated":
			return `${form.op === "at_most" ? "At most" : "At least"} ${form.rating} stars`;
		case "unsubscribed":
			return "From all broadcasts";
		case "event":
			return form.event;
		case "email.opened":
		case "email.clicked":
			return [
				form.broadcast_id
					? (data.broadcasts.find((b) => b.id === form.broadcast_id)?.name ??
						"One broadcast")
					: "Any broadcast",
				form.trigger === "email.clicked" && form.link
					? form.link.replace(/^https?:\/\//, "")
					: null,
			]
				.filter(Boolean)
				.join(" · ");
		default:
			if (form.segment_id)
				return `In ${data.segments.find((s) => s.id === form.segment_id)?.name ?? "a segment"}`;
			return form.trigger === "contact.created" ? "Anyone" : "";
	}
}
