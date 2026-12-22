import { z } from "zod";
import {
	apiKeyInput,
	brandInput,
	brandRemoveInput,
	brandUpdateInput,
	claimInput,
	contactTopicsInput,
	contentCheckInput,
	domainInput,
	domainUpdateInput,
	emailUpdateInput,
	firewallInput,
	messageUpdateInput,
	ruleOrderInput,
	signupInput,
	suppressionInput,
	unsubscribeInput,
} from "./api-inputs";
import { automationInput, automationUpdate, eventInput } from "./automations";
import { broadcastInput, sendOptions } from "./broadcasts";
import { companyInput } from "./companies";
import {
	contactInput,
	contactPatch,
	importRow,
	propertyInput,
	propertyUpdate,
	segmentInput,
	topicInput,
} from "./contacts";
import { conversationUpdate, replyInput } from "./conversations";
import { ruleInput } from "./inbound-rules";
import { ruleInput as inboxRuleInput, noteInput, savedReplyInput } from "./inbox-workflow";
import { credentialInput, inboxInput, inboxUpdate } from "./inboxes";
import { sendSchema } from "./send";
import { formInput } from "./signup-forms";
import { templateInput, templateRef } from "./templates";
import { webhookInput, webhookUpdateInput } from "./webhook-admin";

/**
 * What each operation's body takes, for the OpenAPI spec (openapi.ts): the same Zod schemas the
 * handlers parse with, plus the few fields a handler reads by itself. `help` explains a field,
 * `required` says what the spec asks for when it isn't what Zod says.
 */
export interface ApiBody {
	schema: z.ZodType;
	help?: Record<string, string>;
	required?: string[];
	/** The body can be left out. */
	optional?: boolean;
	example?: unknown;
}

const brand = z.string().optional();
const WHEN =
	"An ISO 8601 date or a phrase like `in 1 hour`, `tomorrow at 9am` or `Friday at 3pm ET` (UTC when it names no zone), up to 30 days ahead.";
const BRAND = "The brand it's for: its id, slug or external id. `?brand=` says the same.";
const FROM = "`you@example.com` or `Name <you@example.com>`, at a verified domain.";

const content = {
	html: "The HTML body.",
	text: "The plain text body. Made from the HTML when left out.",
	reply_to: "Where replies go: one address or several.",
};

const BODIES = {
	SendEmailRequest: {
		schema: sendSchema.safeExtend({ template: templateRef.optional() }),
		required: ["to"],
		help: {
			from: `${FROM} Required unless the template has one.`,
			to: "One address or an array of up to 50.",
			subject: "Required unless the template has one.",
			html: "The HTML body. Give `html`, `text` or both, unless there's a `template`.",
			text: "The plain text body.",
			reply_to: content.reply_to,
			headers: "Your own headers, by name.",
			attachments:
				"Up to 30, each with a `filename` and its `content` in base64, or a `path` to download it from. `content_id` makes an image usable in the HTML as `cid:<id>`.",
			tags: "Up to 40 name and value pairs. Webhooks carry them back.",
			scheduled_at: WHEN,
			unsubscribe_group:
				"Adds a one-click unsubscribe from this group (an id of yours). Who left it isn't sent to.",
			topic_id:
				"A topic's id: who opted out of it isn't sent to, and the unsubscribe link opts out of it. Not together with `unsubscribe_group`.",
			brand: "The brand it's from (id, slug or external id). Without it, the brand of the From domain.",
			sandbox:
				"Runs every check and answers what would happen, without sending or recording.",
			template: "A published template by id or alias, instead of `html` and `text`.",
		},
		example: {
			from: "Acme <hello@mail.acme.com>",
			to: ["ana@example.com"],
			subject: "Your receipt",
			html: "<p>Thanks for your order.</p>",
			tags: [{ name: "order", value: "1234" }],
		},
	},
	UpdateEmailRequest: {
		schema: emailUpdateInput,
		help: { scheduled_at: WHEN },
		example: { scheduled_at: "tomorrow at 9am" },
	},
	CheckEmailRequest: {
		schema: contentCheckInput,
		help: { marketing: "Judge it as a newsletter, which also needs an unsubscribe link." },
		example: { subject: "Your receipt", html: "<p>Thanks for your order.</p>" },
	},
	InboundRuleRequest: {
		schema: ruleInput,
		help: {
			match_to: "An address, `*@domain`, `name@*` or `*`.",
			match_from: "Part of the sender's address.",
			match_subject: "Part of the subject.",
			forward_to: "Where `forward` sends it: one address or several.",
			continue: "Keep checking the rules after this one.",
			position: "Its place in the order, from 0.",
		},
		example: {
			name: "Invoices to accounting",
			match_to: "invoices@*",
			action: "forward",
			forward_to: ["books@example.com"],
		},
	},
	TemplateRequest: {
		schema: templateInput.extend({ publish: z.boolean().optional() }),
		help: {
			...content,
			alias: "A short name to send it by (`welcome-email`).",
			from: "The sender when the send names none.",
			variables: "The variables the content uses, with a type and a fallback.",
			design: "Blocks from the visual editor. The HTML is made from them.",
			publish: "Publish it right away.",
		},
		example: {
			name: "Welcome",
			alias: "welcome",
			subject: "Welcome, {{{NAME}}}",
			html: "<p>Hi {{{NAME}}}</p>",
			variables: [{ key: "NAME", type: "string", fallback_value: "there" }],
			publish: true,
		},
	},
	BroadcastRequest: {
		schema: broadcastInput.extend({ brand }),
		help: {
			...content,
			segment_id: "Who gets it. Needed to send.",
			topic_id: "Only the segment's contacts who get this topic.",
			from: FROM,
			preview_text: "What mail apps show after the subject.",
			design: "Blocks from the visual editor. The HTML is made from them.",
			template: "A published template by id or alias, instead of `html` and `text`.",
			scheduled_at: `With \`send\`: when it goes. ${WHEN}`,
			newsletter_id: "Makes it an issue of this newsletter.",
			web: "Show the issue on the newsletter's public archive once it's sent.",
			campaign_id: "Makes it one of this campaign's emails.",
			campaign_dedupe: "Leave out contacts another email of the campaign went to.",
			planned_on: "The draft's day on the content calendar.",
			send: "Send or schedule it now instead of keeping a draft.",
			brand: BRAND,
		},
		example: {
			segment_id: "seg_123",
			from: "Acme <news@mail.acme.com>",
			subject: "What's new in May",
			html: '<p>Hi {{{FIRST_NAME|there}}}</p><p><a href="{{{MAILROOM_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>',
		},
	},
	SendBroadcastRequest: {
		schema: sendOptions.extend({ scheduled_at: z.string().optional() }),
		optional: true,
		help: {
			scheduled_at: WHEN,
			ab_test: "Other subject lines to try on part of the segment first.",
			local_time: "This wall-clock time (`2026-11-10T09:00`) in each contact's time zone.",
		},
		example: { scheduled_at: "tomorrow at 9am" },
	},
	ResendBroadcastRequest: {
		schema: z.object({ subject: z.string().optional(), name: z.string().optional() }),
		optional: true,
		help: { subject: "Another subject. The first one's when left out." },
		example: { subject: "In case you missed it" },
	},
	ContactRequest: {
		schema: contactInput.extend({ brand }),
		help: {
			unsubscribed: "Off every broadcast.",
			properties: "Values for your contact properties, by key.",
			segments: "Segments to add them to, by id.",
			topics: "Topics to opt them in to or out of.",
			audience_id: "Resend's older name for a segment.",
			source: "Where they came from, for a new contact.",
			pace: "How often they want broadcasts. null: every one.",
			paused_until: "No broadcasts or automation emails until then.",
			brand: BRAND,
		},
		example: {
			email: "ana@example.com",
			first_name: "Ana",
			properties: { plan: "pro" },
			segments: ["seg_123"],
		},
	},
	UpdateContactRequest: {
		schema: contactPatch,
		help: {
			email: "A new address.",
			unsubscribed: "Off every broadcast.",
			properties: "Only the keys given change. null clears one.",
		},
		example: { first_name: "Ana", unsubscribed: false },
	},
	ImportContactsRequest: {
		schema: z.object({
			rows: z.array(importRow).max(1000),
			segment_id: z.string().optional(),
			brand,
		}),
		help: { segment_id: "Add them all to this segment.", brand: BRAND },
		example: { rows: [{ email: "ana@example.com", first_name: "Ana" }] },
	},
	ContactTopicsRequest: {
		schema: contactTopicsInput,
		example: [{ id: "topic_123", subscription: "opt_in" }],
	},
	SegmentRequest: {
		schema: segmentInput.extend({ brand }),
		help: {
			rules: "Makes it a live segment: who matches is in it. null makes it a list again.",
			brand: BRAND,
		},
		example: { name: "Customers" },
	},
	UpdateSegmentRequest: {
		schema: segmentInput.partial(),
		help: { rules: "Makes it a live segment. null makes it a list again, with its members." },
		example: { name: "Customers" },
	},
	TopicRequest: {
		schema: topicInput.extend({ brand }),
		help: {
			default_subscription:
				"`opt_in`: people get it unless they opt out. `opt_out`: only who opted in.",
			visibility: "Whether the preferences page shows it to everyone.",
			brand: BRAND,
		},
		example: { name: "Product news", default_subscription: "opt_in" },
	},
	UpdateTopicRequest: {
		// Its default can't change: people already chose under it.
		schema: topicInput.omit({ default_subscription: true }).partial(),
		example: { name: "Product news" },
	},
	ContactPropertyRequest: {
		schema: propertyInput.extend({ brand }),
		help: {
			key: "Lowercase letters, numbers and _.",
			fallback_value: "What a contact without a value shows.",
			brand: BRAND,
		},
		example: { key: "plan", type: "string", fallback_value: "free" },
	},
	UpdateContactPropertyRequest: { schema: propertyUpdate, example: { fallback_value: "free" } },
	SignupFormRequest: {
		schema: formInput.extend({ brand }),
		help: {
			title: "The heading people see.",
			segment_id: "Where new contacts go.",
			topic_id: "The topic they opt in to.",
			from: "Who the confirmation email is from, at a verified domain.",
			website: "The site it's embedded on.",
			redirect_url: "Where people go after confirming.",
			design: "How it looks and what it says. Keys left out keep their value.",
			brand: BRAND,
		},
		example: { name: "Footer", from: "Acme <news@mail.acme.com>", segment_id: "seg_123" },
	},
	UpdateSignupFormRequest: { schema: formInput.partial(), example: { enabled: false } },
	SignupRequest: {
		schema: signupInput,
		help: {
			turnstile: "The visitor's Turnstile token.",
			ip: "The visitor's IP address, for the limit per visitor.",
		},
		example: { email: "ana@example.com", name: "Ana" },
	},
	EventRequest: {
		schema: eventInput.extend({ brand }),
		help: {
			event: "Its name: `order.paid`.",
			email: "Who did it. Or `contact_id`.",
			data: "Anything about it. Conditions and emails can use it.",
			value: "A purchase's amount.",
			currency: "Its 3-letter code.",
			create_contact: "Add them when they aren't a contact yet (the default).",
			brand: BRAND,
		},
		example: { event: "order.paid", email: "ana@example.com", value: 49, currency: "USD" },
	},
	/** One step of an automation: its own schema, since a condition's `no` steps hold more. */
	AutomationStepRequest: { schema: automationInput.shape.steps.element },
	AutomationRequest: {
		schema: automationInput.extend({ brand }),
		help: {
			trigger: "What starts it.",
			steps: "What it does, in order.",
			reentry: "Whether a contact can go through it more than once.",
			goal_event: "When the contact does this event, their run ends.",
			brand: BRAND,
		},
		example: {
			name: "Welcome",
			trigger: { type: "contact.created" },
			steps: [
				{ type: "wait", days: 1 },
				{ type: "send", template_id: "welcome" },
			],
			status: "active",
		},
	},
	UpdateAutomationRequest: { schema: automationUpdate, example: { status: "paused" } },
	CompanyRequest: {
		schema: companyInput.extend({ brand }),
		help: {
			domain: "Its email domain. The same one again updates the company.",
			mrr: "What it pays a month.",
			renewal_at: "The day its contract renews.",
			properties: "Anything else, by key.",
			brand: BRAND,
		},
		example: { name: "Acme", domain: "acme.com", plan: "Enterprise", mrr: 4900, seats: 50 },
	},
	InboxRequest: {
		schema: inboxInput.extend({ brand }),
		help: {
			local_part: "The part before the @: `support`.",
			domain: "One of the brand's receiving domains. Without it, a Mailroom address.",
			reply_from: "The address replies are from, when it isn't the inbox's own.",
			send_allow: "The only addresses or domains it may write to.",
			send_block: "Addresses or domains it may never write to.",
			brand: BRAND,
		},
		example: { name: "Support", local_part: "support", domain: "reply.acme.com" },
	},
	UpdateInboxRequest: {
		schema: inboxUpdate,
		help: {
			settings: "Its workflow: signature, assignment, SLA, tags. Merged into what it has.",
		},
		example: { name: "Customer support" },
	},
	InboxCredentialRequest: {
		schema: credentialInput,
		help: {
			permissions: "What it may do. `read` is always included, and the default.",
			send_scope: "`replies`: only to people who wrote. `anyone`: to anybody.",
			scope: "Which inboxes: this one, the ones in `inbox_ids`, or all of the brand's.",
		},
		example: { name: "Support agent", permissions: ["read", "draft"] },
	},
	UpdateInboxCredentialRequest: {
		schema: credentialInput.partial(),
		example: { permissions: ["read", "draft", "send"] },
	},
	InboxRuleRequest: {
		schema: inboxRuleInput,
		help: {
			match: "Whether all the conditions must match, or any.",
			stop: "Don't check the rules after this one.",
		},
		example: {
			name: "Tag invoices",
			conditions: [{ field: "subject", op: "contains", value: "invoice" }],
			actions: [{ type: "add_tag", value: "billing" }],
		},
	},
	UpdateInboxRuleRequest: { schema: inboxRuleInput.partial(), example: { enabled: false } },
	InboxRuleOrderRequest: { schema: ruleOrderInput, example: { ids: ["rule_2", "rule_1"] } },
	UpdateConversationRequest: {
		schema: conversationUpdate,
		help: {
			read: "For the caller only.",
			tags: "Replaces its tags. `add_tags` and `remove_tags` change some.",
			snooze_until: "Out of Open until then. null wakes it.",
			assignee: "`me`, an id from its assignees, or null for nobody.",
			release_held: "Let agents see the mail held in it.",
			hand_off: "Give a website chat an agent has to a person.",
		},
		example: { status: "resolved", add_tags: ["billing"] },
	},
	ReplyRequest: {
		schema: replyInput,
		help: {
			to: "Who gets it, when it isn't who wrote.",
			after_message: "The newest message you read. A newer one refuses the reply (409).",
			send_at: "Send it then, up to 30 days ahead.",
			saved_reply_id: "A saved reply's id or shortcut, for its text and actions.",
			signature: "false: without the inbox's signature.",
			attachments: "Files to send. `[]` removes the draft's.",
		},
		example: { text: "Thanks, it's on its way." },
	},
	ClaimRequest: {
		schema: claimInput,
		optional: true,
		help: { minutes: "How long it lasts.", force: "Take it from whoever has it." },
		example: { minutes: 15 },
	},
	NoteRequest: {
		schema: noteInput,
		help: { mentions: "Members to email: their ids or addresses." },
		example: { text: "Refund approved." },
	},
	UpdateMessageRequest: { schema: messageUpdateInput, example: { read: true } },
	SavedReplyRequest: {
		schema: savedReplyInput.extend({ brand }),
		help: {
			inbox_id: "Only for this inbox. null: every inbox of the brand.",
			shortcut: "A short word to call it by.",
			add_tags: "Tags the conversation gets.",
			set_status: "Resolve the conversation too.",
			snooze_days: "Snooze it for this long.",
			brand: BRAND,
		},
		example: { name: "Refund done", shortcut: "refund", text: "Your refund is on its way." },
	},
	UpdateSavedReplyRequest: {
		schema: savedReplyInput.partial(),
		example: { text: "Your refund is on its way." },
	},
	DomainRequest: {
		schema: domainInput,
		help: { purpose: "`marketing` keeps newsletters' reputation apart." },
		example: { name: "mail.acme.com" },
	},
	UpdateDomainRequest: {
		schema: domainUpdateInput,
		example: { open_tracking: true, click_tracking: true },
	},
	WebhookRequest: {
		schema: webhookInput,
		required: ["events"],
		example: {
			endpoint: "https://example.com/webhooks/mailroom",
			events: ["email.delivered", "email.bounced"],
		},
	},
	UpdateWebhookRequest: { schema: webhookUpdateInput, example: { status: "disabled" } },
	SuppressionRequest: {
		schema: suppressionInput,
		help: { reason: "Why, for whoever looks it up." },
		example: { email: "ana@example.com" },
	},
	UnsubscribeRequest: {
		schema: unsubscribeInput,
		help: { group: "The `unsubscribe_group` your sends name." },
		example: { email: "ana@example.com", group: "customer_123" },
	},
	FirewallRequest: { schema: firewallInput, example: { block_disposable: true } },
	BrandRequest: { schema: brandInput, example: { name: "Acme Labs", external_id: "team_42" } },
	UpdateBrandRequest: { schema: brandUpdateInput, example: { paused: true } },
	DeleteBrandRequest: {
		schema: brandRemoveInput,
		optional: true,
		help: {
			move_domains_to: "The brand that gets its domains. The query parameter works too.",
		},
	},
	ApiKeyRequest: {
		schema: apiKeyInput,
		example: { name: "Production", permission: "sending_access" },
	},
} satisfies Record<string, ApiBody>;

export type BodyName = keyof typeof BODIES;
export const API_BODIES: Record<BodyName, ApiBody> = BODIES;

/** The body each operation takes. */
export const BODY_OF: Record<string, BodyName> = {
	"POST /emails": "SendEmailRequest",
	"PATCH /emails/{id}": "UpdateEmailRequest",
	"POST /emails/check": "CheckEmailRequest",
	"POST /inbound-rules": "InboundRuleRequest",
	"PATCH /inbound-rules/{id}": "InboundRuleRequest",
	"POST /templates": "TemplateRequest",
	"PATCH /templates/{id}": "TemplateRequest",
	"POST /broadcasts": "BroadcastRequest",
	"PATCH /broadcasts/{id}": "BroadcastRequest",
	"POST /broadcasts/{id}/send": "SendBroadcastRequest",
	"POST /broadcasts/{id}/resend": "ResendBroadcastRequest",
	"POST /contacts": "ContactRequest",
	"PATCH /contacts/{id}": "UpdateContactRequest",
	"POST /contacts/import": "ImportContactsRequest",
	"PATCH /contacts/{id}/topics": "ContactTopicsRequest",
	"POST /segments": "SegmentRequest",
	"PATCH /segments/{id}": "UpdateSegmentRequest",
	"POST /segments/{segment}/contacts": "ContactRequest",
	"PATCH /segments/{segment}/contacts/{id}": "UpdateContactRequest",
	"POST /topics": "TopicRequest",
	"PATCH /topics/{id}": "UpdateTopicRequest",
	"POST /contact-properties": "ContactPropertyRequest",
	"PATCH /contact-properties/{id}": "UpdateContactPropertyRequest",
	"POST /signup-forms": "SignupFormRequest",
	"PATCH /signup-forms/{id}": "UpdateSignupFormRequest",
	"POST /signup-forms/{id}/signups": "SignupRequest",
	"POST /events": "EventRequest",
	"POST /automations": "AutomationRequest",
	"PATCH /automations/{id}": "UpdateAutomationRequest",
	"POST /companies": "CompanyRequest",
	"PATCH /companies/{id}": "CompanyRequest",
	"POST /inboxes": "InboxRequest",
	"PATCH /inboxes/{id}": "UpdateInboxRequest",
	"POST /inboxes/{id}/credentials": "InboxCredentialRequest",
	"PATCH /inboxes/{id}/credentials/{cid}": "UpdateInboxCredentialRequest",
	"POST /inboxes/{id}/rules": "InboxRuleRequest",
	"PUT /inboxes/{id}/rules/order": "InboxRuleOrderRequest",
	"PATCH /inboxes/{id}/rules/{rule}": "UpdateInboxRuleRequest",
	"PATCH /conversations/{id}": "UpdateConversationRequest",
	"POST /conversations/{id}/reply": "ReplyRequest",
	"POST /conversations/{id}/drafts": "ReplyRequest",
	"POST /conversations/{id}/claim": "ClaimRequest",
	"POST /conversations/{id}/notes": "NoteRequest",
	"PATCH /drafts/{id}": "ReplyRequest",
	"POST /drafts/{id}/send": "ReplyRequest",
	"PATCH /messages/{id}": "UpdateMessageRequest",
	"POST /saved-replies": "SavedReplyRequest",
	"PATCH /saved-replies/{id}": "UpdateSavedReplyRequest",
	"POST /domains": "DomainRequest",
	"PATCH /domains/{id}": "UpdateDomainRequest",
	"POST /webhooks": "WebhookRequest",
	"PATCH /webhooks/{id}": "UpdateWebhookRequest",
	"POST /suppressions": "SuppressionRequest",
	"POST /unsubscribes": "UnsubscribeRequest",
	"PATCH /firewall": "FirewallRequest",
	"POST /brands": "BrandRequest",
	"PATCH /brands/{id}": "UpdateBrandRequest",
	"DELETE /brands/{id}": "DeleteBrandRequest",
	"POST /api-keys": "ApiKeyRequest",
};

/** Bodies whose fields are all optional when the thing exists already (PATCH). */
export const PARTIAL = new Set([
	"PATCH /inbound-rules/{id}",
	"PATCH /templates/{id}",
	"PATCH /broadcasts/{id}",
	"PATCH /companies/{id}",
]);
