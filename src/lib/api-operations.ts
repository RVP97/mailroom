/**
 * Every operation of the HTTP API: its name, what it does and where it belongs. The OpenAPI spec
 * (src/server/openapi.ts), the public reference (/developers/api) and the dashboard's endpoint
 * list are made from this; test/openapi.test.ts fails when a route is missing here or an entry
 * has no route. Request bodies are in src/server/openapi-bodies.ts, answers come from the
 * handlers' types (scripts/api-responses.mjs).
 */

export type ApiMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface ApiOperation {
	/** `GET /emails/{id}`: the key the spec, the bodies and the answers share. */
	key: string;
	method: ApiMethod;
	path: string;
	/** The spec's operationId. */
	id: string;
	summary: string;
	about?: string;
}

export interface ApiGroup {
	/** Its page: /developers/api/<slug>. */
	slug: string;
	name: string;
	about: string;
	operations: ApiOperation[];
}

type Entry = [route: string, id: string, summary: string, about?: string];

const group = (slug: string, name: string, about: string, entries: Entry[]): ApiGroup => ({
	slug,
	name,
	about,
	operations: entries.map(([key, id, summary, more]) => {
		const [method, path] = key.split(" ") as [ApiMethod, string];
		return { key, method, path, id, summary, ...(more ? { about: more } : {}) };
	}),
});

export const API_GROUPS: ApiGroup[] = [
	group("emails", "Emails", "Send email, now or later, and read back what happened to it.", [
		[
			"POST /emails",
			"sendEmail",
			"Send an email",
			"Now, or at `scheduled_at`. Give `html`, `text` or both, or a `template`. An `Idempotency-Key` header makes a retry safe: the same key within 24 hours answers the first email's id instead of sending again.\n\nWith `sandbox: true` nothing is sent or recorded, and the answer says who would have got it. To run your whole flow, webhooks included, send with a test key instead.",
		],
		[
			"POST /emails/batch",
			"sendBatch",
			"Send up to 100 emails",
			"The body is an array of emails, sent at the account's rate. They can't have attachments, `scheduled_at` or `sandbox`. One `Idempotency-Key` covers the whole batch.",
		],
		["GET /emails", "listEmails", "List emails", "Newest first, without their bodies."],
		["GET /emails/{id}", "getEmail", "Retrieve an email", "With its body and every event."],
		[
			"PATCH /emails/{id}",
			"updateEmail",
			"Reschedule an email",
			"Only one that's still scheduled.",
		],
		[
			"POST /emails/{id}/cancel",
			"cancelEmail",
			"Cancel a scheduled email",
			"409 `not_scheduled` when it already left.",
		],
		[
			"POST /emails/check",
			"checkEmail",
			"Check content before sending",
			"Gmail clipping, all-caps subjects, image-only bodies, URL shorteners and more. Nothing is sent.",
		],
	]),
	group(
		"receiving",
		"Received emails",
		"Mail that arrived at a receiving domain or a Mailroom address.",
		[
			["GET /emails/receiving", "listReceivedEmails", "List received emails"],
			[
				"POST /emails/receiving",
				"receiveEmail",
				"Hand over a received message",
				"For mail another server took in: the body is the whole message (RFC 822, up to 25 MB) and `to` its envelope recipients. The same bytes again are a duplicate, so a retry is safe.",
			],
			["GET /emails/receiving/{id}", "getReceivedEmail", "Retrieve a received email"],
			[
				"GET /emails/receiving/{id}/attachments",
				"listReceivedAttachments",
				"List its attachments",
				"Each with a link that works for a limited time.",
			],
			[
				"GET /emails/receiving/{id}/attachments/{attachment}",
				"getReceivedAttachment",
				"Retrieve an attachment",
			],
			[
				"GET /inbound-rules",
				"listInboundRules",
				"List inbound rules",
				"In the order they're checked.",
			],
			[
				"POST /inbound-rules",
				"createInboundRule",
				"Create an inbound rule",
				"Forwards or drops mail by its recipient, sender or subject. `match_to` is an address, `*@domain`, `name@*` or `*`.",
			],
			["GET /inbound-rules/{id}", "getInboundRule", "Retrieve an inbound rule"],
			["PATCH /inbound-rules/{id}", "updateInboundRule", "Update an inbound rule"],
			["DELETE /inbound-rules/{id}", "deleteInboundRule", "Delete an inbound rule"],
		],
	),
	group("templates", "Templates", "Saved content with variables, sent by id or alias.", [
		["GET /templates", "listTemplates", "List templates", "Without their content."],
		[
			"POST /templates",
			"createTemplate",
			"Create a template",
			"A draft, unless `publish` is true. Variables are written `{{{NAME}}}` in the subject, HTML and text.",
		],
		[
			"GET /templates/{id}",
			"getTemplate",
			"Retrieve a template",
			"By id or alias, with its draft.",
		],
		[
			"PATCH /templates/{id}",
			"updateTemplate",
			"Update a template",
			"Changes the draft: sends keep the published version until you publish again.",
		],
		["POST /templates/{id}/publish", "publishTemplate", "Publish a template"],
		["POST /templates/{id}/duplicate", "duplicateTemplate", "Duplicate a template"],
		["DELETE /templates/{id}", "deleteTemplate", "Delete a template"],
	]),
	group("broadcasts", "Broadcasts", "One email to everyone in a segment.", [
		[
			"GET /broadcasts",
			"listBroadcasts",
			"List broadcasts",
			"Newest first, without their content.",
		],
		[
			"POST /broadcasts",
			"createBroadcast",
			"Create a broadcast",
			"A draft, unless `send` is true: then it goes now, or at `scheduled_at`.",
		],
		[
			"GET /broadcasts/{id}",
			"getBroadcast",
			"Retrieve a broadcast",
			"With its content and how many were sent, delivered, opened and clicked.",
		],
		["PATCH /broadcasts/{id}", "updateBroadcast", "Update a draft"],
		[
			"POST /broadcasts/{id}/send",
			"sendBroadcast",
			"Send or schedule a broadcast",
			"At `scheduled_at`, or `local_time` for the same wall-clock time in each contact's time zone. `ab_test` tries other subject lines on part of the segment first.",
		],
		[
			"POST /broadcasts/{id}/cancel",
			"cancelBroadcast",
			"Cancel a broadcast",
			"A scheduled one goes back to draft; one that's sending stops.",
		],
		[
			"POST /broadcasts/{id}/resend",
			"resendBroadcast",
			"Resend to who didn't open",
			"Makes a new draft for the people who didn't open it.",
		],
		["DELETE /broadcasts/{id}", "deleteBroadcast", "Delete a draft or scheduled broadcast"],
	]),
	group(
		"contacts",
		"Contacts",
		"The people broadcasts and automations write to. In paths, a contact is its id or email address.",
		[
			["GET /contacts", "listContacts", "List contacts", "Newest first."],
			[
				"POST /contacts",
				"createContact",
				"Create or update a contact",
				"An address that's already a contact is updated (200) instead of created (201).",
			],
			[
				"POST /contacts/import",
				"importContacts",
				"Import up to 1,000 contacts",
				"Existing ones get what's given. Rows whose address isn't one are skipped and counted.",
			],
			["GET /contacts/{id}", "getContact", "Retrieve a contact"],
			["PATCH /contacts/{id}", "updateContact", "Update a contact"],
			["DELETE /contacts/{id}", "deleteContact", "Delete a contact"],
			["GET /contacts/{id}/segments", "listContactSegments", "List a contact's segments"],
			[
				"POST /contacts/{id}/segments/{segment}",
				"addContactToSegment",
				"Add a contact to a segment",
			],
			[
				"DELETE /contacts/{id}/segments/{segment}",
				"removeContactFromSegment",
				"Remove a contact from a segment",
			],
			["GET /contacts/{id}/topics", "listContactTopics", "List a contact's topics"],
			[
				"PATCH /contacts/{id}/topics",
				"updateContactTopics",
				"Opt a contact in or out of topics",
			],
			["GET /contacts/{id}/events", "listContactEvents", "List a contact's events"],
			[
				"GET /contacts/{id}/timeline",
				"getContactTimeline",
				"Retrieve a contact's timeline",
				"Their emails, opens, clicks, events and conversations, newest first.",
			],
		],
	),
	group(
		"segments",
		"Segments",
		"Lists of contacts, or live segments whose rules decide who is in them. Resend's older name, `/audiences`, works for every path here.",
		[
			["GET /segments", "listSegments", "List segments"],
			["POST /segments", "createSegment", "Create a segment"],
			["GET /segments/{id}", "getSegment", "Retrieve a segment"],
			["PATCH /segments/{id}", "updateSegment", "Update a segment"],
			["DELETE /segments/{id}", "deleteSegment", "Delete a segment", "Its contacts stay."],
			[
				"GET /segments/{segment}/contacts",
				"listSegmentContacts",
				"List a segment's contacts",
			],
			[
				"POST /segments/{segment}/contacts",
				"createSegmentContact",
				"Create a contact in a segment",
				"An address that's already a contact is updated and added.",
			],
			[
				"GET /segments/{segment}/contacts/{id}",
				"getSegmentContact",
				"Retrieve a contact of a segment",
			],
			[
				"PATCH /segments/{segment}/contacts/{id}",
				"updateSegmentContact",
				"Update a contact of a segment",
			],
			[
				"DELETE /segments/{segment}/contacts/{id}",
				"deleteSegmentContact",
				"Take a contact out of a segment",
				"The contact stays.",
			],
		],
	),
	group("topics", "Topics", "What people can opt in to and out of, on their preferences page.", [
		["GET /topics", "listTopics", "List topics"],
		["POST /topics", "createTopic", "Create a topic"],
		["GET /topics/{id}", "getTopic", "Retrieve a topic"],
		["PATCH /topics/{id}", "updateTopic", "Update a topic"],
		["DELETE /topics/{id}", "deleteTopic", "Delete a topic"],
	]),
	group("contact-properties", "Contact properties", "Your own fields on contacts.", [
		["GET /contact-properties", "listContactProperties", "List contact properties"],
		["POST /contact-properties", "createContactProperty", "Create a contact property"],
		["GET /contact-properties/{id}", "getContactProperty", "Retrieve a contact property"],
		["PATCH /contact-properties/{id}", "updateContactProperty", "Update its fallback value"],
		["DELETE /contact-properties/{id}", "deleteContactProperty", "Delete a contact property"],
	]),
	group(
		"signup-forms",
		"Sign-up forms",
		"Forms that add contacts, after they confirm by email.",
		[
			["GET /signup-forms", "listSignupForms", "List sign-up forms"],
			[
				"POST /signup-forms",
				"createSignupForm",
				"Create a sign-up form",
				"Answers its embed HTML and hosted page.",
			],
			["GET /signup-forms/{id}", "getSignupForm", "Retrieve a sign-up form"],
			["PATCH /signup-forms/{id}", "updateSignupForm", "Update a sign-up form"],
			[
				"DELETE /signup-forms/{id}",
				"deleteSignupForm",
				"Delete a sign-up form",
				"Contacts it added stay.",
			],
			[
				"POST /signup-forms/{id}/signups",
				"signUp",
				"Sign someone up",
				"For a form of your own: Mailroom sends the confirmation, one per address and form every 24 hours. A sending key works. Pass the visitor's `turnstile` token and `ip` to have them checked as on the hosted form.",
			],
		],
	),
	group("automations", "Events and automations", "Emails that go out when something happens.", [
		[
			"POST /events",
			"createEvent",
			"Record an event",
			"About a contact, by `email` or `contact_id`. Automations listening for it start.",
		],
		["GET /automations", "listAutomations", "List automations"],
		["POST /automations", "createAutomation", "Create an automation"],
		["GET /automations/{id}", "getAutomation", "Retrieve an automation"],
		[
			"PATCH /automations/{id}",
			"updateAutomation",
			"Update an automation",
			"`status: active` turns it on, `paused` pauses it.",
		],
		[
			"DELETE /automations/{id}",
			"deleteAutomation",
			"Delete an automation",
			"Runs under way stop.",
		],
		[
			"GET /automations/{id}/runs",
			"listAutomationRuns",
			"List an automation's runs",
			"The latest 100, and how many are in each state.",
		],
	]),
	group("companies", "Companies", "The businesses your contacts work at.", [
		["GET /companies", "listCompanies", "List companies"],
		[
			"POST /companies",
			"upsertCompany",
			"Create or update a company",
			"Matched by `domain`. Contacts with an address at that domain are linked to it.",
		],
		[
			"GET /companies/{id}",
			"getCompany",
			"Retrieve a company",
			"With its contacts and recent conversations.",
		],
		["PATCH /companies/{id}", "updateCompany", "Update a company"],
		["DELETE /companies/{id}", "deleteCompany", "Delete a company", "Its contacts stay."],
	]),
	group(
		"inboxes",
		"Inboxes",
		"Shared addresses people and agents answer from, their credentials and rules.",
		[
			["GET /inboxes", "listInboxes", "List inboxes"],
			["POST /inboxes", "createInbox", "Create an inbox"],
			["GET /inboxes/{id}", "getInbox", "Retrieve an inbox", "By id or address."],
			["PATCH /inboxes/{id}", "updateInbox", "Update an inbox"],
			["DELETE /inboxes/{id}", "deleteInbox", "Delete an inbox", "Its conversations stay."],
			[
				"GET /inboxes/{id}/conversations",
				"listInboxConversations",
				"List an inbox's conversations",
			],
			["GET /inboxes/{id}/activity", "listInboxActivity", "List an inbox's activity"],
			[
				"GET /inboxes/report",
				"getInboxReport",
				"Retrieve the inbox report",
				"Volume, response times and ratings between two days.",
			],
			["GET /inboxes/{id}/credentials", "listInboxCredentials", "List credentials"],
			[
				"POST /inboxes/{id}/credentials",
				"createInboxCredential",
				"Create a credential",
				"A token (`mri_…`) for an agent that reaches only this inbox. It's shown once.",
			],
			[
				"PATCH /inboxes/{id}/credentials/{cid}",
				"updateInboxCredential",
				"Update a credential",
			],
			[
				"POST /inboxes/{id}/credentials/{cid}/rotate",
				"rotateInboxCredential",
				"Rotate a credential",
				"The old token stops working.",
			],
			[
				"DELETE /inboxes/{id}/credentials/{cid}",
				"revokeInboxCredential",
				"Revoke a credential",
			],
			["GET /inboxes/{id}/rules", "listInboxRules", "List an inbox's rules"],
			["POST /inboxes/{id}/rules", "createInboxRule", "Create an inbox rule"],
			["PUT /inboxes/{id}/rules/order", "orderInboxRules", "Order an inbox's rules"],
			["PATCH /inboxes/{id}/rules/{rule}", "updateInboxRule", "Update an inbox rule"],
			["DELETE /inboxes/{id}/rules/{rule}", "deleteInboxRule", "Delete an inbox rule"],
		],
	),
	group(
		"conversations",
		"Conversations",
		"Threads in the inboxes. An inbox credential reaches its own inbox's.",
		[
			["GET /conversations", "listConversations", "List conversations"],
			[
				"GET /conversations/{id}",
				"getConversation",
				"Retrieve a conversation",
				"With its messages, replies, notes and draft.",
			],
			[
				"PATCH /conversations/{id}",
				"updateConversation",
				"Update a conversation",
				"Status, tags, priority, snooze, assignee, or read.",
			],
			[
				"POST /conversations/{id}/reply",
				"replyToConversation",
				"Reply",
				"Give `after_message` (the newest message you read) and a reply to something stale is refused with 409 `conversation_changed`.",
			],
			["POST /conversations/{id}/drafts", "createDraft", "Save a draft reply"],
			[
				"POST /conversations/{id}/claim",
				"claimConversation",
				"Claim a conversation",
				"So nobody else answers it. The claim ends by itself.",
			],
			["DELETE /conversations/{id}/claim", "releaseConversation", "Release a claim"],
			["GET /conversations/{id}/notes", "listNotes", "List notes"],
			[
				"POST /conversations/{id}/notes",
				"createNote",
				"Add a note",
				"Only your team sees it.",
			],
			["DELETE /conversations/{id}/notes/{note}", "deleteNote", "Delete a note"],
			[
				"GET /conversations/{id}/assignees",
				"listAssignees",
				"List who it can be assigned to",
			],
			["PATCH /drafts/{id}", "updateDraft", "Update a draft"],
			["POST /drafts/{id}/send", "sendDraft", "Send a draft"],
			["DELETE /drafts/{id}", "deleteDraft", "Delete a draft"],
			[
				"POST /replies/{id}/unsend",
				"unsendReply",
				"Call back a reply",
				"One that hasn't left yet goes back to being a draft.",
			],
		],
	),
	group("messages", "Messages", "Every message the inboxes received, for agents.", [
		["GET /messages", "searchMessages", "Search messages"],
		[
			"GET /messages/search",
			"searchInbox",
			"Search the inbox",
			"Any word in received emails, replies, chats and notes, with the words around each match. Notes are left out for a credential that can't write them.",
		],
		[
			"GET /messages/wait",
			"waitForMessages",
			"Wait for messages",
			"Long polling: answers as soon as one arrives after `since`, or empty after `timeout` seconds. Pass `next_since` in the next call.",
		],
		["GET /messages/{id}", "getMessage", "Retrieve a message"],
		["PATCH /messages/{id}", "updateMessage", "Mark a message read or unread"],
		[
			"GET /messages/{id}/attachments/{attachment}",
			"getMessageAttachment",
			"Retrieve an attachment",
		],
		["GET /saved-replies", "listSavedReplies", "List saved replies"],
		["POST /saved-replies", "createSavedReply", "Create a saved reply"],
		["GET /saved-replies/{id}", "getSavedReply", "Retrieve a saved reply"],
		["PATCH /saved-replies/{id}", "updateSavedReply", "Update a saved reply"],
		["DELETE /saved-replies/{id}", "deleteSavedReply", "Delete a saved reply"],
		[
			"GET /articles",
			"listArticles",
			"List or search help center articles",
			"Only published ones.",
		],
		["GET /articles/{id}", "getArticle", "Retrieve an article"],
	]),
	group("domains", "Domains", "Where you send from and receive at.", [
		["GET /domains", "listDomains", "List domains"],
		["POST /domains", "createDomain", "Add a domain", "Answers the DNS records to create."],
		["GET /domains/{id}", "getDomain", "Retrieve a domain", "With its DNS records."],
		["PATCH /domains/{id}", "updateDomain", "Update a domain"],
		["DELETE /domains/{id}", "deleteDomain", "Remove a domain"],
		["POST /domains/{id}/verify", "verifyDomain", "Check a domain's verification now"],
		[
			"GET /domains/{id}/health",
			"getDomainHealth",
			"Retrieve a domain's health",
			"The daily check of its DNS and of the domain blocklists.",
		],
		["POST /domains/{id}/health", "checkDomainHealth", "Check a domain's health now"],
	]),
	group("webhooks", "Webhooks", "Mailroom posts what happens to your server.", [
		["GET /webhooks", "listWebhooks", "List webhooks", "Without their secrets."],
		["POST /webhooks", "createWebhook", "Create a webhook", "Answers its signing secret."],
		["GET /webhooks/{id}", "getWebhook", "Retrieve a webhook", "With its signing secret."],
		["PATCH /webhooks/{id}", "updateWebhook", "Update a webhook"],
		["DELETE /webhooks/{id}", "deleteWebhook", "Delete a webhook"],
		[
			"POST /webhooks/{id}/replay_failed",
			"replayFailedWebhooks",
			"Replay failed deliveries",
			"Sends again what it gave up on in the last 7 days. Skipped retries (`skip_stale_retries`) aren't among them.",
		],
	]),
	group(
		"suppressions",
		"Suppressions",
		"Addresses that aren't sent to, because they bounced, complained or were added by hand.",
		[
			["GET /suppressions", "listSuppressions", "List suppressions"],
			["POST /suppressions", "createSuppression", "Suppress an address"],
			["GET /suppressions/{email}", "getSuppression", "Retrieve a suppression"],
			["DELETE /suppressions/{email}", "deleteSuppression", "Send to an address again"],
			[
				"GET /unsubscribes",
				"listUnsubscribes",
				"List unsubscribes",
				"Who left an unsubscribe group. Emails in other groups still reach them.",
			],
			["POST /unsubscribes", "createUnsubscribe", "Take someone out of a group"],
			[
				"DELETE /unsubscribes/{group}/{email}",
				"deleteUnsubscribe",
				"Put someone back in a group",
				"When they ask.",
			],
			[
				"GET /recipients/{email}",
				"getRecipient",
				"Look up a recipient",
				"Whether they can get email and why not, and their last 50 emails. Lookups are logged.",
			],
			["GET /firewall", "getFirewall", "Retrieve the firewall"],
			[
				"PATCH /firewall",
				"updateFirewall",
				"Update the firewall",
				"Which kinds of address are never sent to. Fields left out keep their value.",
			],
		],
	),
	group("brands", "Brands", "Senders that share an organization but not a reputation.", [
		["GET /brands", "listBrands", "List brands", "The organization's own first."],
		[
			"POST /brands",
			"createBrand",
			"Create a brand",
			"With its own Amazon SES tenant and suppression list. The same `external_id` again answers the brand already made (200).",
		],
		["GET /brands/{id}", "getBrand", "Retrieve a brand", "By id, slug or external id."],
		[
			"PATCH /brands/{id}",
			"updateBrand",
			"Update a brand",
			"Rename it, or pause and resume it.",
		],
		[
			"DELETE /brands/{id}",
			"deleteBrand",
			"Remove a brand",
			"Its domains, emails and suppressions move to the brand in `move_domains_to`.",
		],
	]),
	group("api-keys", "API keys", "Keys for this API.", [
		["GET /api-keys", "listApiKeys", "List API keys", "Without their tokens."],
		[
			"POST /api-keys",
			"createApiKey",
			"Create an API key",
			"The token is shown once.\n\nWith `test: true` it makes a test key (`mr_test_…`). It only sends, and reads back what it sent: nothing reaches anyone, and the address decides what happens. `delivered@`, `bounced@`, `complained@` and `suppressed@resend.dev` do what they say, with a `+label` if you like, and any other address counts as delivered.",
		],
		["DELETE /api-keys/{id}", "deleteApiKey", "Delete an API key", "It stops working at once."],
	]),
	group("status", "Status and stats", "Whether you can send, and how it's going.", [
		[
			"GET /status",
			"getStatus",
			"Retrieve sending status",
			"Whether each brand can send now and why not, paused domains and webhooks that are down. A sending key works.",
		],
		["GET /stats", "getStats", "Retrieve stats", "Counts by day, rates and mailbox providers."],
		[
			"GET /archive",
			"listArchive",
			"List archive files",
			"What retention took, as compressed NDJSON by day.",
		],
		["GET /archive/file", "getArchiveFile", "Download an archive file"],
		["GET /openapi.json", "getOpenApiSpec", "This API as OpenAPI 3.1", "No key needed."],
	]),
];

/** Older names that answer the same: `/audiences` (Resend's) and `/organizations`. */
export const API_ALIASES: Record<string, string> = {
	audiences: "segments",
	organizations: "brands",
};
