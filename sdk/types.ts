/**
 * What the API takes and answers, written from its OpenAPI spec (`bun run api:generate`).
 * Don't edit it by hand.
 */

export type ApiKey = {
	id: string;
	name: string;
	permission: string;
	test: boolean;
	created_at: string;
	last_used_at: string | null;
};

export type ApiKeyRequest = {
	name: string;
	permission?: "full_access" | "sending_access";
	/** With sending_access: the only domain the key can send from. */
	domain_id?: string;
	/** A test key (`mr_test_…`): what it sends is simulated and never reaches anyone. */
	test?: boolean;
};

export type ArchiveFile = {
	key: string;
	brand_id: string;
	kind: "bodies" | "chats" | "emails" | "received";
	day: string;
	size: number;
	count: number | null;
	uploaded_at: string;
	object: "archive_file";
};

export type Article = {
	html?: string;
	text?: string;
	translations?: {
		[key: string]: {
			title: string;
			description?: string | null;
			category?: string | null;
			design?: {
				version: 1;
				theme: Theme;
				blocks: Array<Block>;
			} | null;
			html: string;
			text: string;
			updated_at?: string;
		};
	};
	object: "help_article";
	id: string;
	brand_id: string;
	title: string;
	description: string | null;
	category: string | null;
	slug: string;
	locale: string;
	locales: Array<string>;
	status: "draft" | "published";
	url: string | null;
	views: number;
	helpful: number;
	unhelpful: number;
	published_at: string | null;
	created_at: string;
	updated_at: string;
};

export type ArticleSummary = {
	text: string;
	design?: {
		version: 1;
		theme: Theme;
		blocks: Array<Block>;
	} | null;
	html?: string;
	translations?: {
		[key: string]: {
			title: string;
			description?: string | null;
			category?: string | null;
			design?: {
				version: 1;
				theme: Theme;
				blocks: Array<Block>;
			} | null;
			html: string;
			text: string;
			updated_at?: string;
		};
	};
	object: "help_article";
	id: string;
	brand_id: string;
	title: string;
	description: string | null;
	category: string | null;
	slug: string;
	locale: string;
	locales: Array<string>;
	status: "draft" | "published";
	url: string | null;
	views: number;
	helpful: number;
	unhelpful: number;
	published_at: string | null;
	created_at: string;
	updated_at: string;
};

export type Automation = {
	object: "automation";
	id: string;
	brand_id: string;
	name: string;
	status: "active" | "draft" | "paused";
	trigger:
		| {
				type: "contact.created";
				segment_id?: string | null;
		  }
		| {
				type: "conversation.opened";
				inbox_id?: string | null;
				channel?: "chat" | "email" | null;
		  }
		| {
				type: "conversation.rated";
				op: "at_least" | "at_most";
				rating: number;
		  }
		| {
				type: "conversation.resolved";
				inbox_id?: string | null;
		  }
		| {
				type: "date";
				key: string;
				offset_days: number;
				yearly: boolean;
		  }
		| {
				type: "email.clicked";
				broadcast_id?: string | null;
				link?: string | null;
		  }
		| {
				type: "email.opened";
				broadcast_id?: string | null;
		  }
		| {
				type: "event";
				event: string;
		  }
		| {
				type: "form.submitted";
				form_id?: string | null;
		  }
		| {
				type: "inactive";
				days: number;
		  }
		| {
				type: "property.changed";
				key: string;
				equals?: string | null;
		  }
		| {
				type: "segment.joined";
				segment_id: string;
		  }
		| {
				type: "topic.changed";
				topic_id: string;
				value: "opt_in" | "opt_out";
		  }
		| {
				type: "unsubscribed";
		  };
	steps: Array<
		| {
				id: string;
				type: "condition";
				segment_id?: string | null;
				property?: string | null;
				equals?: number | string | null;
				engaged?: "clicked" | "opened" | null;
				poll_broadcast_id?: string | null;
				poll_id?: string | null;
				poll_answer?: number | null;
				survey_id?: string | null;
				survey_answer?:
					| "any"
					| "at_least"
					| "at_most"
					| "choice"
					| "detractor"
					| "passive"
					| "promoter"
					| null;
				survey_value?: number | null;
				no?: Array<AutomationStep> | null;
		  }
		| {
				id: string;
				type: "conversation";
				action: "assign" | "priority" | "resolve" | "tag";
				value?: string | null;
		  }
		| {
				id: string;
				type: "email";
				from: string;
				subject: string;
				body: string;
		  }
		| {
				id: string;
				type: "newsletter";
				newsletter_id: string;
				action: "remove" | "subscribe";
		  }
		| {
				id: string;
				type: "notify";
				to: Array<string>;
				message: string;
		  }
		| {
				id: string;
				type: "property";
				key: string;
				value: number | string;
		  }
		| {
				id: string;
				type: "score";
				key: string;
				add: number;
		  }
		| {
				id: string;
				type: "segment";
				action: "add" | "remove";
				segment_id: string;
		  }
		| {
				id: string;
				type: "send";
				template_id: string;
				from?: string | null;
				subject?: string | null;
				variables?: { [key: string]: number | string };
		  }
		| {
				id: string;
				type: "split";
				percent: number;
				no?: Array<AutomationStep> | null;
		  }
		| {
				id: string;
				type: "topic";
				topic_id: string;
				value: "opt_in" | "opt_out";
		  }
		| {
				id: string;
				type: "wait";
				minutes: number;
		  }
		| {
				id: string;
				type: "wait_event";
				event: string;
				minutes: number;
				no?: Array<AutomationStep> | null;
		  }
		| {
				id: string;
				type: "webhook";
				url: string;
				method?: "POST" | "PUT";
				headers?: { [key: string]: string };
				body?: string | null;
		  }
	>;
	reentry: boolean;
	goal_event: string | null;
	draft: {
		updated_at: string | null;
		name: string;
		trigger:
			| {
					type: "contact.created";
					segment_id?: string | null;
			  }
			| {
					type: "conversation.opened";
					inbox_id?: string | null;
					channel?: "chat" | "email" | null;
			  }
			| {
					type: "conversation.rated";
					op: "at_least" | "at_most";
					rating: number;
			  }
			| {
					type: "conversation.resolved";
					inbox_id?: string | null;
			  }
			| {
					type: "date";
					key: string;
					offset_days: number;
					yearly: boolean;
			  }
			| {
					type: "email.clicked";
					broadcast_id?: string | null;
					link?: string | null;
			  }
			| {
					type: "email.opened";
					broadcast_id?: string | null;
			  }
			| {
					type: "event";
					event: string;
			  }
			| {
					type: "form.submitted";
					form_id?: string | null;
			  }
			| {
					type: "inactive";
					days: number;
			  }
			| {
					type: "property.changed";
					key: string;
					equals?: string | null;
			  }
			| {
					type: "segment.joined";
					segment_id: string;
			  }
			| {
					type: "topic.changed";
					topic_id: string;
					value: "opt_in" | "opt_out";
			  }
			| {
					type: "unsubscribed";
			  };
		steps: Array<AutomationStep>;
		reentry: boolean;
		goal_event: string | null;
	} | null;
	created_at: string;
	updated_at: string;
};

export type AutomationRequest = {
	name: string;
	status?: "draft" | "active" | "paused";
	/** What starts it. */
	trigger:
		| {
				type: "contact.created";
				segment_id?: string | null;
		  }
		| {
				type: "segment.joined";
				segment_id: string;
		  }
		| {
				type: "event";
				event: string;
		  }
		| {
				type: "email.opened";
				broadcast_id?: string | null;
		  }
		| {
				type: "email.clicked";
				broadcast_id?: string | null;
				link?: string | null;
		  }
		| {
				type: "form.submitted";
				form_id?: string | null;
		  }
		| {
				type: "unsubscribed";
		  }
		| {
				type: "topic.changed";
				topic_id: string;
				value: "opt_in" | "opt_out";
		  }
		| {
				type: "property.changed";
				key: string;
				equals?: string | null;
		  }
		| {
				type: "date";
				key: string;
				offset_days: number;
				yearly: boolean;
		  }
		| {
				type: "inactive";
				days: number;
		  }
		| {
				type: "conversation.opened";
				inbox_id?: string | null;
				channel?: "email" | "chat" | null;
		  }
		| {
				type: "conversation.resolved";
				inbox_id?: string | null;
		  }
		| {
				type: "conversation.rated";
				op: "at_most" | "at_least";
				rating: number;
		  };
	/** What it does, in order. */
	steps: Array<AutomationStepRequest>;
	/** Whether a contact can go through it more than once. */
	reentry?: boolean;
	/** When the contact does this event, their run ends. */
	goal_event?: string | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type AutomationStep =
	| {
			id?: string;
			type: "condition";
			segment_id?: string | null;
			property?: string | null;
			equals?: number | string | null;
			engaged?: "clicked" | "opened" | null;
			poll_broadcast_id?: string | null;
			poll_id?: string | null;
			poll_answer?: number | null;
			survey_id?: string | null;
			survey_answer?:
				| "any"
				| "at_least"
				| "at_most"
				| "choice"
				| "detractor"
				| "passive"
				| "promoter"
				| null;
			survey_value?: number | null;
			no?: Array<AutomationStep> | null;
	  }
	| {
			id?: string;
			type: "conversation";
			action: "assign" | "priority" | "resolve" | "tag";
			value?: string | null;
	  }
	| {
			id?: string;
			type: "email";
			from: string;
			subject: string;
			body: string;
	  }
	| {
			id?: string;
			type: "newsletter";
			newsletter_id: string;
			action: "remove" | "subscribe";
	  }
	| {
			id?: string;
			type: "notify";
			to: Array<string>;
			message: string;
	  }
	| {
			id?: string;
			type: "property";
			key: string;
			value: number | string;
	  }
	| {
			id?: string;
			type: "score";
			key: string;
			add: number;
	  }
	| {
			id?: string;
			type: "segment";
			action: "add" | "remove";
			segment_id: string;
	  }
	| {
			id?: string;
			type: "send";
			template_id: string;
			from?: string | null;
			subject?: string | null;
			variables?: { [key: string]: number | string };
	  }
	| {
			id?: string;
			type: "split";
			percent: number;
			no?: Array<AutomationStep> | null;
	  }
	| {
			id?: string;
			type: "topic";
			topic_id: string;
			value: "opt_in" | "opt_out";
	  }
	| {
			id?: string;
			type: "wait";
			minutes: number;
	  }
	| {
			id?: string;
			type: "wait_event";
			event: string;
			minutes: number;
			no?: Array<AutomationStep> | null;
	  }
	| {
			id?: string;
			type: "webhook";
			url: string;
			method?: "POST" | "PUT";
			headers?: { [key: string]: string };
			body?: string | null;
	  };

export type AutomationStepRequest =
	| {
			id?: string;
			type: "wait";
			minutes?: number;
			hours?: number;
			days?: number;
	  }
	| {
			id?: string;
			type: "send";
			template_id: string;
			from?: string | null;
			subject?: string | null;
			variables?: { [key: string]: string | number };
	  }
	| {
			id?: string;
			type: "segment";
			action: "add" | "remove";
			segment_id: string;
	  }
	| {
			id?: string;
			type: "property";
			key: string;
			value: string | number;
	  }
	| {
			id?: string;
			type: "notify";
			to: Array<string>;
			message: string;
	  }
	| {
			id?: string;
			type: "conversation";
			action: "tag" | "priority" | "assign" | "resolve";
			value?: string | null;
	  }
	| {
			id?: string;
			type: "topic";
			topic_id: string;
			value: "opt_in" | "opt_out";
	  }
	| {
			id?: string;
			type: "newsletter";
			newsletter_id: string;
			action: "subscribe" | "remove";
	  }
	| {
			id?: string;
			type: "webhook";
			url: string;
			method?: "POST" | "PUT";
			headers?: { [key: string]: string };
			body?: string | null;
	  }
	| {
			id?: string;
			type: "email";
			from: string;
			subject: string;
			body: string;
	  }
	| {
			id?: string;
			type: "score";
			key: string;
			add: number;
	  }
	| {
			id?: string;
			type: "condition";
			segment_id?: string | null;
			property?: string | null;
			equals?: string | number | null;
			engaged?: "opened" | "clicked" | null;
			poll_broadcast_id?: string | null;
			poll_id?: string | null;
			poll_answer?: number | null;
			survey_id?: string | null;
			survey_answer?:
				| "any"
				| "promoter"
				| "passive"
				| "detractor"
				| "at_least"
				| "at_most"
				| "choice"
				| null;
			survey_value?: number | null;
			no?: Array<AutomationStepRequest> | null;
	  }
	| {
			id?: string;
			type: "wait_event";
			event: string;
			minutes?: number;
			hours?: number;
			days?: number;
			no?: Array<AutomationStepRequest> | null;
	  }
	| {
			id?: string;
			type: "split";
			percent: number;
			no?: Array<AutomationStepRequest> | null;
	  };

export type Block =
	| ColumnsBlock
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "button";
			label: string;
			url: string;
			align: "center" | "left" | "right";
			full: boolean;
			color: string | null;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "divider";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "footer";
			html: string;
			unsubscribe: string;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "heading";
			html: string;
			level: 0 | 1 | 2 | 3;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "html";
			html: string;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "image";
			src: string;
			alt: string;
			href: string;
			width: number;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "logo";
			src: string;
			alt: string;
			width: number;
			align: "center" | "left" | "right";
			href: string;
			shape: "circle" | "original" | "rounded";
			background: string | null;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "poll";
			question: string;
			options: Array<string>;
			align: "center" | "left" | "right";
			save_property?: string;
			actions?: Array<{
				message?: string;
				cta_label?: string;
				cta_url?: string;
			} | null>;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "quote";
			html: string;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "social";
			links: Array<{
				label: string;
				url: string;
			}>;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "spacer";
			height: number;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "survey";
			survey_id: string;
			kind: "choice" | "csat" | "nps";
			question: string;
			options: Array<string>;
			low_label: string;
			high_label: string;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "text";
			html: string;
			align: "center" | "left" | "right";
			size?: "body" | "lead" | "small";
	  };

export type Brand = {
	object: "brand";
	id: string;
	name: string;
	slug: string;
	default: boolean;
	external_id: string | null;
	sending: string;
	sending_error: string | null;
	ses_status: string | null;
	paused: {
		at: string;
		by: string;
		reason: string | null;
	} | null;
	created_at: string;
};

export type BrandRequest = {
	name: string;
	/** Your own id for it. The same one again answers the brand already made. */
	external_id?: string;
};

export type Broadcast = {
	stats: {
		queued: number;
		sent: number;
		delivered: number;
		bounced: number;
		complained: number;
		failed: number;
		suppressed: number;
		canceled: number;
		opened: number;
		clicked: number;
		unsubscribed: number;
		human_opened: number;
		human_clicked: number;
		total: number;
	};
	object: "broadcast";
	id: string;
	brand_id: string;
	name: string;
	segment_id: string | null;
	audience_id: string | null;
	topic_id: string | null;
	from: string;
	subject: string;
	reply_to: Array<string> | null;
	preview_text: string | null;
	html: string;
	text: string | null;
	design: {
		version: 1;
		theme: Theme;
		blocks: Array<Block>;
	} | null;
	ab_test: {
		subjects: Array<string>;
		metric: "clicks" | "opens";
		size: number;
		wait_minutes: number;
		winner: number | null;
	} | null;
	test_ends_at: string | null;
	local_time: string | null;
	resend_of: string | null;
	template_id: string | null;
	newsletter_id: string | null;
	web: boolean;
	slug: string | null;
	campaign_id: string | null;
	campaign_dedupe: boolean;
	status: "canceled" | "draft" | "failed" | "scheduled" | "sending" | "sent" | "testing";
	planned_on: string | null;
	scheduled_at: string | null;
	sent_at: string | null;
	completed_at: string | null;
	queued: number;
	error: string | null;
	review: "approved" | "changes" | "requested" | null;
	review_requested_by: string | null;
	reviewed_by: string | null;
	reviewed_at: string | null;
	created_at: string;
	updated_at: string;
};

export type BroadcastRequest = {
	name?: string | null;
	/** Who gets it. Needed to send. */
	segment_id?: string | null;
	audience_id?: string | null;
	/** Only the segment's contacts who get this topic. */
	topic_id?: string | null;
	/** `you@example.com` or `Name <you@example.com>`, at a verified domain. */
	from?: string | null;
	subject?: string | null;
	/** Where replies go: one address or several. */
	reply_to?: string | Array<string> | null;
	/** What mail apps show after the subject. */
	preview_text?: string | null;
	/** The HTML body. */
	html?: string | null;
	/** The plain text body. Made from the HTML when left out. */
	text?: string | null;
	/** Blocks from the visual editor. The HTML is made from them. */
	design?: unknown | null;
	/** A published template by id or alias, instead of `html` and `text`. */
	template?: {
		id: string;
		variables?: { [key: string]: unknown };
	} | null;
	/** With `send`: when it goes. An ISO 8601 date or a phrase like `in 1 hour`, `tomorrow at 9am` or `Friday at 3pm ET` (UTC when it names no zone), up to 30 days ahead. */
	scheduled_at?: string | null;
	/** Makes it an issue of this newsletter. */
	newsletter_id?: string | null;
	/** Show the issue on the newsletter's public archive once it's sent. */
	web?: boolean;
	/** Makes it one of this campaign's emails. */
	campaign_id?: string | null;
	/** Leave out contacts another email of the campaign went to. */
	campaign_dedupe?: boolean;
	/** The draft's day on the content calendar. */
	planned_on?: string | null;
	/** Send or schedule it now instead of keeping a draft. */
	send?: boolean;
	/** The `updated_at` you last read: if someone changed it since, it's refused with 409 `edit_conflict`. */
	if_updated_at?: string | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type BroadcastSummary = {
	object: "broadcast";
	id: string;
	brand_id: string;
	name: string;
	segment_id: string | null;
	audience_id: string | null;
	topic_id: string | null;
	from: string;
	subject: string;
	reply_to: Array<string> | null;
	preview_text: string | null;
	design: {
		version: 1;
		theme: Theme;
		blocks: Array<Block>;
	} | null;
	ab_test: {
		subjects: Array<string>;
		metric: "clicks" | "opens";
		size: number;
		wait_minutes: number;
		winner: number | null;
	} | null;
	test_ends_at: string | null;
	local_time: string | null;
	resend_of: string | null;
	template_id: string | null;
	newsletter_id: string | null;
	web: boolean;
	slug: string | null;
	campaign_id: string | null;
	campaign_dedupe: boolean;
	status: "canceled" | "draft" | "failed" | "scheduled" | "sending" | "sent" | "testing";
	planned_on: string | null;
	scheduled_at: string | null;
	sent_at: string | null;
	completed_at: string | null;
	queued: number;
	error: string | null;
	review: "approved" | "changes" | "requested" | null;
	review_requested_by: string | null;
	reviewed_by: string | null;
	reviewed_at: string | null;
	created_at: string;
	updated_at: string;
};

export type CheckEmailRequest = {
	subject?: string;
	html?: string | null;
	text?: string | null;
	/** Judge it as a newsletter, which also needs an unsubscribe link. */
	marketing?: boolean;
	preview_text?: string | null;
};

export type ClaimRequest = {
	/** How long it lasts. */
	minutes?: number;
	/** Take it from whoever has it. */
	force?: boolean;
};

export type ColumnsBlock = {
	id: string;
	bg?: string | null;
	show_if?: {
		field: string;
		op: "contains" | "eq" | "exists" | "neq" | "not_exists";
		value?: string;
	} | null;
	type: "columns";
	ratio: "1-1" | "1-2" | "2-1";
	columns: Array<Array<LeafBlock>>;
};

export type Company = {
	object: "company";
	id: string;
	brand_id: string;
	name: string;
	domain: string | null;
	plan: string | null;
	mrr: number | null;
	seats: number | null;
	renewal_at: string | null;
	website: string | null;
	notes: string | null;
	properties: { [key: string]: number | string };
	portal_sharing: boolean;
	contacts_count: number;
	open_conversations: number;
	created_at: string;
	updated_at: string;
};

export type CompanyRequest = {
	name: string;
	/** Its email domain. The same one again updates the company. */
	domain?: string | null;
	plan?: string | null;
	/** What it pays a month. */
	mrr?: number | null;
	seats?: number | null;
	/** The day its contract renews. */
	renewal_at?: string | null;
	website?: string | null;
	notes?: string | null;
	/** Anything else, by key. */
	properties?: { [key: string]: string | number };
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type Contact = {
	object: "contact";
	id: string;
	brand_id: string;
	email: string;
	first_name: string | null;
	last_name: string | null;
	unsubscribed: boolean;
	properties: { [key: string]: number | string };
	timezone: string | null;
	pace: string | null;
	paused_until: string | null;
	created_at: string;
	updated_at: string;
};

export type ContactEvent = {
	object: "event";
	id: string;
	event: string;
	contact_id: string;
	data: { [key: string]: Json };
	source: string;
	value: number | null;
	currency: string | null;
	credit: {
		type: string;
		id: string;
		email_id: string | null;
	} | null;
	created_at: string;
};

export type ContactProperty = {
	object: "contact_property";
	id: string;
	key: string;
	type: "number" | "string";
	fallback_value: number | string | null;
	created_at: string;
};

export type ContactPropertyRequest = {
	/** Lowercase letters, numbers and _. */
	key: string;
	type?: "string" | "number";
	/** What a contact without a value shows. */
	fallback_value?: string | number | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type ContactRequest = {
	email: string;
	first_name?: string | null;
	last_name?: string | null;
	/** Off every broadcast. */
	unsubscribed?: boolean;
	/** Values for your contact properties, by key. */
	properties?: { [key: string]: string | number | null };
	/** Segments to add them to, by id. */
	segments?: Array<
		| string
		| {
				id: string;
		  }
	>;
	/** Resend's older name for a segment. */
	audience_id?: string;
	/** Topics to opt them in to or out of. */
	topics?: Array<{
		id: string;
		subscription: "opt_in" | "opt_out";
	}>;
	/** Where they came from, for a new contact. */
	source?: string;
	source_detail?: string;
	/** How often they want broadcasts. null: every one. */
	pace?: "weekly" | "monthly" | null;
	/** No broadcasts or automation emails until then. */
	paused_until?: string | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type ContactTopicsRequest = Array<{
	id: string;
	subscription: "opt_in" | "opt_out";
}>;

export type Conversation = {
	visitor?: {
		name: string | null;
		email: string | null;
		page_url: string | null;
		seen_at: string | null;
		verified: boolean;
		user_id: string | null;
		attributes: { [key: string]: boolean | number | string } | null;
		context: VisitorSessionContext | null;
	};
	object: "conversation";
	id: string;
	brand_id: string;
	inbox_id: string | null;
	subject: string;
	contact: string;
	status: "open" | "resolved";
	unread: boolean;
	messages: number;
	drafts: number;
	snippet: string | null;
	last_message_at: string;
	last_inbound_at: string | null;
	last_reply_at: string | null;
	replied_by: string | null;
	resolved_at: string | null;
	created_at: string;
	assignee: {
		reader: string;
		name: string;
		type: "agent" | "person";
		until: string | null;
	} | null;
	tags: Array<string>;
	priority: "high" | "low" | "normal" | "urgent";
	snoozed_until: string | null;
	first_reply_at: string | null;
	sla: {
		reply_due_at: string | null;
		resolve_due_at: string | null;
		breached: Array<"reply" | "resolve">;
	};
	csat:
		| {
				rating: null;
				comment: null;
				at: null;
				sent_at: string;
		  }
		| {
				rating: number;
				comment: string | null;
				at: string | null;
		  }
		| null;
	held: boolean;
	held_at: string | null;
	channel: "chat" | "email" | "telegram" | "whatsapp";
	match: {
		id: string;
		kind: "chat" | "email" | "note" | "reply";
		at: string;
		from: string;
		snippet: string;
		highlights: Array<Array<number>>;
	} | null;
};

export type ConversationDetail = {
	timeline: Array<
		| {
				attachments: Array<{
					id: string;
					filename: string | null;
					content_type: string;
					content_disposition: string | null;
					content_id: string | null;
				}>;
				spam: boolean;
				verdicts: {
					spam: string | null;
					virus: string | null;
					spf: string | null;
					dkim: string | null;
					dmarc: string | null;
				};
				flags: {
					score: number;
					reasons: Array<{
						code: string;
						text: string;
					}>;
				} | null;
				held: boolean;
				html?: string | null;
				text?: string | null;
				new_text?: string | null;
				quoted?: boolean;
				type: "inbound";
				id: string;
				at: string;
				unread: boolean;
				from: string;
				to: Array<string>;
				cc: Array<string>;
				reply_to: Array<string>;
				subject: string | null;
				message_id: string | null;
		  }
		| {
				text: string;
				object: "note";
				id: string;
				conversation_id: string;
				author: {
					type: string;
					id: string | null;
					name: string;
				};
				mentions: Array<{
					id: string;
					name: string;
				}>;
				created_at: string;
				updated_at: string;
				type: "note";
				at: string;
		  }
		| {
				text: string;
				type: "chat";
				id: string;
				at: string;
				author: {
					type: "agent" | "api" | "person" | "system" | "visitor";
					id: string | null;
					name: string | null;
				};
				files: Array<{
					id: string;
					filename: string;
					content_type: string;
					size: number;
					image: boolean;
					url: string | null;
				}>;
				via: "api" | "dashboard" | "email" | "widget";
				sent_by: string | null;
				emailed_at: string | null;
				delivery: {
					state: "failed" | "sending" | "sent";
					error: string | null;
					at: string | null;
				} | null;
		  }
		| {
				type: "origin";
				id: string;
				at: string;
				from: string;
				to: Array<string>;
				subject: string | null;
				email_id: string;
				delivery: string;
		  }
		| {
				type: "draft" | "reply";
				id: string;
				at: string;
				from: string | null;
				to: Array<string>;
				cc: Array<string>;
				subject: string | null;
				text: string | null;
				attachments: Array<{
					id: string;
					filename: string;
					content_type: string | null;
					size: number;
					message_id?: string | null;
					attachment_id?: string | null;
				}>;
				author: {
					type: string;
					id: string | null;
					name: string;
				};
				sent_by: string | null;
				review: "edited" | "unchanged" | null;
				email_id: string | null;
				delivery: string | null;
				scheduled_for: string | null;
		  }
	>;
	has_more: boolean;
	before: string | null;
	visitor?: {
		name: string | null;
		email: string | null;
		page_url: string | null;
		seen_at: string | null;
		verified: boolean;
		user_id: string | null;
		attributes: { [key: string]: boolean | number | string } | null;
		context: VisitorSessionContext | null;
	};
	object: "conversation";
	id: string;
	brand_id: string;
	inbox_id: string | null;
	subject: string;
	contact: string;
	status: "open" | "resolved";
	unread: boolean;
	messages: number;
	drafts: number;
	snippet: string | null;
	last_message_at: string;
	last_inbound_at: string | null;
	last_reply_at: string | null;
	replied_by: string | null;
	resolved_at: string | null;
	created_at: string;
	assignee: {
		reader: string;
		name: string;
		type: "agent" | "person";
		until: string | null;
	} | null;
	tags: Array<string>;
	priority: "high" | "low" | "normal" | "urgent";
	snoozed_until: string | null;
	first_reply_at: string | null;
	sla: {
		reply_due_at: string | null;
		resolve_due_at: string | null;
		breached: Array<"reply" | "resolve">;
	};
	csat:
		| {
				rating: null;
				comment: null;
				at: null;
				sent_at: string;
		  }
		| {
				rating: number;
				comment: string | null;
				at: string | null;
		  }
		| null;
	held: boolean;
	held_at: string | null;
	channel: "chat" | "email" | "telegram" | "whatsapp";
};

export type DeleteBrandRequest = {
	/** The brand that gets its domains. The query parameter works too. */
	move_domains_to?: string;
};

export type Domain = {
	object: "domain";
	id: string;
	name: string;
	brand_id: string;
	purpose: string;
	sending: boolean;
	paused: {
		at: string;
		reason: string | null;
	} | null;
	status: string;
	region: string;
	created_at: string;
	open_tracking: boolean;
	click_tracking: boolean;
	tracking_domain: {
		name: string;
		status: string | null;
	} | null;
	receiving: {
		host: string;
		status: string;
	} | null;
	records: Array<{
		status: string;
		priority?: number;
		record:
			| "BIMI"
			| "DKIM"
			| "DMARC"
			| "Gmail"
			| "MX"
			| "Ownership"
			| "Receiving"
			| "SPF"
			| "Tracking";
		name: string;
		type: "CNAME" | "MX" | "TXT";
		ttl: "Auto";
		value: string;
	}>;
};

export type DomainHealth = {
	checked_at?: string;
	ok?: boolean;
	problems?: Array<{
		record: string;
		name: string;
		expected: string;
		found: Array<string>;
		level: "error" | "warning";
	}>;
	listings?: Array<{
		list: string;
		status: "clean" | "listed" | "unknown";
		detail?: string;
	}>;
	object: "domain_health";
	domain: string;
};

export type DomainRequest = {
	name: string;
	/** The brand it's for: its id, slug or external id. */
	brand?: string;
	/** `marketing` keeps newsletters' reputation apart. */
	purpose?: "transactional" | "marketing";
	/** Brands send from it (the default). */
	sending?: boolean;
	/** Mailroom receives its email. */
	receiving?: boolean;
	/** Receive even though its MX sends its mail elsewhere today. */
	replace_mx?: boolean;
};

export type Draft = {
	object: "draft" | "reply";
	id: string;
	conversation_id: string;
	inbox_id: string | null;
	status: string;
	from: string | null;
	to: Array<string>;
	cc: Array<string>;
	subject: string;
	text: string;
	html: string | null;
	attachments: Array<{
		id: string;
		filename: string;
		content_type: string | null;
		size: number;
		message_id?: string | null;
		attachment_id?: string | null;
	}>;
	author: {
		type: string;
		id: string | null;
		name: string;
	};
	sent_by: string | null;
	review: string | null;
	email_id: string | null;
	sent_at: string | null;
	created_at: string;
	updated_at: string;
};

export type Email = {
	scheduled_at: string | null;
	created_at: string;
	tags: Array<{
		name: string;
		value: string;
	}> | null;
	unsubscribe_group: string | null;
	topic_id: string | null;
	error: string | null;
	dropped_recipients: { [key: string]: string } | null;
	events: Array<{
		type: string;
		at: string;
		recipient: string | null;
		data: { [key: string]: unknown } | null;
		actor: "automatic" | "person" | "unknown" | null;
		actor_reason:
			| "apple_privacy"
			| "before_delivery"
			| "browser"
			| "gmail_prefetch"
			| "gmail_proxy"
			| "link_sweep"
			| "mail_app"
			| "mail_proxy"
			| "no_agent"
			| "prefetch"
			| "scanner"
			| "ses_bot"
			| "soon"
			| "too_fast"
			| "unrecognized"
			| null;
	}>;
	human_opened_at: string | null;
	human_clicked_at: string | null;
	object: "email";
	id: string;
	test: boolean;
	brand_id: string;
	from: string;
	to: Array<string>;
	cc: Array<string> | null;
	bcc: Array<string> | null;
	reply_to: Array<string> | null;
	subject: string;
	html: string | null;
	text: string | null;
	status:
		| "bounced"
		| "canceled"
		| "complained"
		| "delivered"
		| "delivery_delayed"
		| "failed"
		| "queued"
		| "scheduled"
		| "sending"
		| "sent"
		| "soft_bounced"
		| "suppressed";
	last_event: string;
	opened_at: string | null;
	clicked_at: string | null;
};

export type EmailSummary = {
	test: boolean;
	last_event: string;
	scheduled_at: string | null;
	id: string;
	organization_id: string;
	from: string;
	to: Array<string>;
	cc: Array<string> | null;
	bcc: Array<string> | null;
	reply_to: Array<string> | null;
	subject: string;
	status:
		| "bounced"
		| "canceled"
		| "complained"
		| "delivered"
		| "delivery_delayed"
		| "failed"
		| "queued"
		| "scheduled"
		| "sending"
		| "sent"
		| "soft_bounced"
		| "suppressed";
	dropped: { [key: string]: string } | null;
	error: string | null;
	bounce_type: string | null;
	created_at: string;
	send_at: string | null;
	source: string;
	api_key_id: string | null;
	tags: Array<{
		name: string;
		value: string;
	}> | null;
	open_count: number;
	click_count: number;
	auto_open_count: number;
	auto_click_count: number;
};

/** What every error answers. */
export type Error = {
	statusCode: number;
	/** What went wrong, for code: `validation_error`. */
	name: string;
	/** What went wrong, for people. */
	message: string;
};

export type EventRequest = {
	/** Its name: `order.paid`. */
	event: string;
	/** Who did it. Or `contact_id`. */
	email?: string;
	contact_id?: string;
	/** Anything about it. Conditions and emails can use it. */
	data?: { [key: string]: unknown };
	/** A purchase's amount. */
	value?: number;
	/** Its 3-letter code. */
	currency?: string;
	/** Add them when they aren't a contact yet (the default). */
	create_contact?: boolean;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type Firewall = {
	updated_at: string | null;
	block_disposable: boolean;
	block_free: boolean;
	block_plus: boolean;
	never: Array<string>;
	always: Array<string>;
	object: "firewall";
	brand_id: string;
};

export type FirewallRequest = {
	/** The brand it's for: its id, slug or external id. */
	brand?: string;
	block_disposable?: boolean;
	block_free?: boolean;
	block_plus?: boolean;
	/** Addresses or domains. */
	never?: Array<string>;
	/** Addresses or domains. */
	always?: Array<string>;
};

export type FormDesign = {
	template: "banner" | "card" | "minimal" | "split" | "spotlight";
	display: "bar" | "inline" | "popup" | "slide_in";
	trigger: "delay" | "exit" | "scroll";
	trigger_value: number;
	frequency_days: number;
	show_logo: boolean;
	eyebrow: string;
	show_title: boolean;
	description: string;
	show_labels: boolean;
	email_label: string;
	email_placeholder: string;
	name_label: string;
	button: string;
	fine_print: string;
	proof: string;
	success_title: string;
	success: string;
	image_url: string;
	accent: string;
	background: string;
	text: string;
	gradient: boolean;
	font:
		| "dm_sans"
		| "fraunces"
		| "inherit"
		| "inter"
		| "manrope"
		| "playfair"
		| "space_grotesk"
		| "system";
	radius: "full" | "large" | "medium" | "none" | "small";
	fields: "filled" | "outline" | "underline";
	size: "compact" | "large" | "regular";
	shadow: boolean;
	align: "center" | "left";
	logo_shape: "circle" | "original" | "rounded";
	logo_size: "large" | "medium" | "small";
	logo_position: "beside" | "top";
	border: "accent" | "none" | "subtle";
	button_style: "outline" | "soft" | "solid";
	title_size: "large" | "regular" | "small";
	width: "narrow" | "regular" | "wide";
	overlay: "blur" | "dim" | "light" | "none";
	slide_position: "left" | "right";
	bar_position: "bottom" | "top";
	bar_style: "floating" | "full";
	bar_tone: "accent" | "surface";
};

export type ImportContactsRequest = {
	rows: Array<{
		email: string;
		first_name?: string | null;
		last_name?: string | null;
		unsubscribed?: boolean | null;
		properties?: { [key: string]: string | number | null };
	}>;
	/** Add them all to this segment. */
	segment_id?: string;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type InboundRule = {
	object: "inbound_rule";
	id: string;
	brand_id: string;
	name: string;
	match_to: string;
	match_from: string | null;
	match_subject: string | null;
	action: "drop" | "forward";
	forward_to: Array<string>;
	continue: boolean;
	enabled: boolean;
	position: number;
	created_at: string;
	updated_at: string;
};

export type InboundRuleRequest = {
	name: string;
	/** An address, `*@domain`, `name@*` or `*`. */
	match_to?: string;
	/** Part of the sender's address. */
	match_from?: string | null;
	/** Part of the subject. */
	match_subject?: string | null;
	action: "forward" | "drop";
	/** Where `forward` sends it: one address or several. */
	forward_to?: string | Array<string> | null;
	/** Keep checking the rules after this one. */
	continue?: boolean;
	enabled?: boolean;
	/** Its place in the order, from 0. */
	position?: number;
};

export type Inbox = {
	object: "inbox";
	id: string;
	brand_id: string;
	name: string;
	address: string;
	domain_id: string | null;
	reply_from: string | null;
	send_allow: Array<string>;
	send_block: Array<string>;
	description: string | null;
	settings: {
		signature: string | null;
		assignment: {
			mode: "manual" | "round_robin";
			members: Array<string>;
			max_open: number | null;
			last: string | null;
		};
		claim_minutes: number;
		sla: {
			enabled: boolean;
			targets: {
				normal: {
					reply: number | null;
					resolve: number | null;
				};
				urgent: {
					reply: number | null;
					resolve: number | null;
				};
				high: {
					reply: number | null;
					resolve: number | null;
				};
				low: {
					reply: number | null;
					resolve: number | null;
				};
			};
			business_hours: {
				timezone: string;
				days: Array<number>;
				start: string;
				end: string;
			} | null;
			warn_minutes: number;
			notify: Array<string>;
		};
		csat: {
			enabled: boolean;
			question: string;
			thanks: string;
			delay_minutes: number;
			survey_id: string | null;
		};
		hold_suspicious: boolean;
		undo_seconds: number;
		tags: Array<{
			name: string;
			color: string;
		}>;
	};
	created_at: string;
	updated_at: string;
};

export type InboxActivity = {
	object: "inbox_activity";
	id: string;
	inbox_id: string | null;
	conversation_id: string | null;
	actor: {
		type: string;
		id: string | null;
		name: string;
	};
	action: string;
	detail: { [key: string]: Array<string> | boolean | number | string | null };
	created_at: string;
};

export type InboxCredential = {
	object: "inbox_credential";
	id: string;
	inbox_id: string;
	name: string;
	start: string;
	permissions: Array<"attachments" | "draft" | "notes" | "read" | "send" | "triage">;
	send_scope: string;
	scope: "brand" | "inbox" | "inboxes";
	inbox_ids: Array<string>;
	status: "active" | "revoked";
	created_at: string;
	last_used_at: string | null;
	rotated_at: string | null;
	revoked_at: string | null;
};

export type InboxCredentialRequest = {
	name: string;
	/** What it may do. `read` is always included, and the default. */
	permissions?: Array<"read" | "attachments" | "triage" | "notes" | "draft" | "send">;
	/** `replies`: only to people who wrote. `anyone`: to anybody. */
	send_scope?: "replies" | "anyone";
	/** Which inboxes: this one, the ones in `inbox_ids`, or all of the brand's. */
	scope?: "inbox" | "inboxes" | "brand";
	inbox_ids?: Array<string>;
};

export type InboxRequest = {
	name: string;
	/** The part before the @: `support`. */
	local_part: string;
	/** One of the brand's receiving domains. Without it, a Mailroom address. */
	domain?: string | null;
	/** The address replies are from, when it isn't the inbox's own. */
	reply_from?: string | null;
	/** The only addresses or domains it may write to. */
	send_allow?: Array<string> | null;
	/** Addresses or domains it may never write to. */
	send_block?: Array<string> | null;
	description?: string | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type InboxRule = {
	object: "inbox_rule";
	id: string;
	inbox_id: string;
	name: string;
	enabled: boolean;
	position: number;
	match: "all" | "any";
	conditions: Array<{
		field: string;
		op: string;
		value: string;
	}>;
	actions: Array<{
		type: string;
		value?: number | string | null;
	}>;
	stop: boolean;
	matched: number;
	last_matched_at: string | null;
	created_at: string;
	updated_at: string;
};

export type InboxRuleOrderRequest = {
	ids: Array<string>;
};

export type InboxRuleRequest = {
	name: string;
	enabled?: boolean;
	/** Whether all the conditions must match, or any. */
	match?: "all" | "any";
	conditions: Array<{
		field:
			| "from"
			| "from_domain"
			| "to"
			| "subject"
			| "body"
			| "has_attachments"
			| "channel"
			| "new_conversation"
			| "suspicious"
			| "business_hours"
			| "is_contact"
			| "segment";
		op?:
			| "contains"
			| "not_contains"
			| "is"
			| "is_not"
			| "starts_with"
			| "ends_with"
			| "matches";
		value?: string;
	}>;
	actions: Array<{
		type:
			| "add_tag"
			| "set_priority"
			| "assign"
			| "round_robin"
			| "snooze_hours"
			| "resolve"
			| "auto_reply"
			| "note"
			| "hold"
			| "notify";
		value?: string | number | null;
	}>;
	/** Don't check the rules after this one. */
	stop?: boolean;
};

export type Json = Array<Json> | boolean | number | { [key: string]: Json } | string | null;

export type LeafBlock =
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "button";
			label: string;
			url: string;
			align: "center" | "left" | "right";
			full: boolean;
			color: string | null;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "divider";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "footer";
			html: string;
			unsubscribe: string;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "heading";
			html: string;
			level: 0 | 1 | 2 | 3;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "html";
			html: string;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "image";
			src: string;
			alt: string;
			href: string;
			width: number;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "logo";
			src: string;
			alt: string;
			width: number;
			align: "center" | "left" | "right";
			href: string;
			shape: "circle" | "original" | "rounded";
			background: string | null;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "poll";
			question: string;
			options: Array<string>;
			align: "center" | "left" | "right";
			save_property?: string;
			actions?: Array<{
				message?: string;
				cta_label?: string;
				cta_url?: string;
			} | null>;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "quote";
			html: string;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "social";
			links: Array<{
				label: string;
				url: string;
			}>;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "spacer";
			height: number;
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "survey";
			survey_id: string;
			kind: "choice" | "csat" | "nps";
			question: string;
			options: Array<string>;
			low_label: string;
			high_label: string;
			align: "center" | "left" | "right";
	  }
	| {
			id: string;
			bg?: string | null;
			show_if?: {
				field: string;
				op: "contains" | "eq" | "exists" | "neq" | "not_exists";
				value?: string;
			} | null;
			type: "text";
			html: string;
			align: "center" | "left" | "right";
			size?: "body" | "lead" | "small";
	  };

export type Message = {
	inbox_id: string | null;
	conversation_id: string | null;
	headers?: { [key: string]: string } | null;
	subject: string;
	text?: string | null;
	html?: string | null;
	attachments: Array<{
		id: string;
		filename: string | null;
		content_type: string;
		content_disposition: string | null;
		content_id: string | null;
	}>;
	reply_to: Array<string>;
	in_reply_to: string | null;
	actions: Array<string>;
	recipients: Array<string>;
	size: number;
	verdicts: {
		spam: string | null;
		virus: string | null;
		spf: string | null;
		dkim: string | null;
		dmarc: string | null;
	};
	in_reply_to_email_id: string | null;
	cc: Array<string>;
	bcc: Array<string>;
	message_id: string | null;
	spam: boolean;
	object: "email";
	id: string;
	brand_id: string;
	created_at: string;
	from: string;
	to: Array<string>;
};

export type MessageHit = {
	object: "message_match";
	conversation: {
		id: string;
		brand_id: string;
		inbox_id: string | null;
		subject: string;
		contact: string;
		status: "open" | "resolved";
	};
	text?: string;
	id: string;
	kind: "chat" | "email" | "note" | "reply";
	at: string;
	from: string;
	snippet: string;
	highlights: Array<Array<number>>;
};

export type Note = {
	object: "note";
	id: string;
	conversation_id: string;
	text: string;
	author: {
		type: string;
		id: string | null;
		name: string;
	};
	mentions: Array<{
		id: string;
		name: string;
	}>;
	created_at: string;
	updated_at: string;
};

export type NoteRequest = {
	text: string;
	/** Members to email: their ids or addresses. */
	mentions?: Array<string>;
};

export type ReceivedAttachment = {
	download_url: string;
	expires_at: string;
	id: string;
	filename: string | null;
	content_type: string;
	content_disposition: string | null;
	content_id: string | null;
	size: number;
	object: "attachment";
};

export type ReceivedEmail = {
	html?: string | null;
	text?: string | null;
	headers?: { [key: string]: string } | null;
	reply_to: Array<string>;
	subject: string;
	in_reply_to: string | null;
	actions: Array<string>;
	recipients: Array<string>;
	size: number;
	verdicts: {
		spam: string | null;
		virus: string | null;
		spf: string | null;
		dkim: string | null;
		dmarc: string | null;
	};
	in_reply_to_email_id: string | null;
	cc: Array<string>;
	bcc: Array<string>;
	message_id: string | null;
	spam: boolean;
	attachments: Array<{
		id: string;
		filename: string | null;
		content_type: string;
		content_disposition: string | null;
		content_id: string | null;
	}>;
	object: "email";
	id: string;
	brand_id: string;
	created_at: string;
	from: string;
	to: Array<string>;
};

export type Recipient = {
	object: "recipient";
	address: string;
	can_receive: boolean;
	reasons: Array<string>;
	unsubscribed: Array<{
		brand_id: string;
		brand: string | null;
		group: string;
		created_at: string;
	}>;
	suppressions: Array<{
		brand_id: string;
		brand: string | null;
		reason: string;
		detail: string | null;
		email_id: string | null;
		created_at: string;
		explanation: {
			category:
				| "blocked"
				| "domain_missing"
				| "mailbox_full"
				| "other"
				| "suppressed"
				| "temporary"
				| "too_large"
				| "unknown_recipient";
			title: string;
			sentence: string;
			retry: boolean;
		} | null;
	}>;
	firewall: Array<{
		brand_id: string;
		brand: string | null;
		rule: "disposable" | "free" | "never" | "plus";
		reason: string;
	}>;
	last_status: {
		status:
			| "bounced"
			| "canceled"
			| "complained"
			| "delivered"
			| "delivery_delayed"
			| "failed"
			| "queued"
			| "scheduled"
			| "sending"
			| "sent"
			| "soft_bounced"
			| "suppressed";
		last_event: string | null;
		at: string;
	} | null;
	last_bounce_id: string | null;
	emails: Array<{
		id: string;
		brand_id: string;
		subject: string;
		status:
			| "bounced"
			| "canceled"
			| "complained"
			| "delivered"
			| "delivery_delayed"
			| "failed"
			| "queued"
			| "scheduled"
			| "sending"
			| "sent"
			| "soft_bounced"
			| "suppressed";
		last_event: string | null;
		dropped: { [key: string]: string } | null;
		open_count: number;
		click_count: number;
		auto_open_count: number;
		auto_click_count: number;
		created_at: string;
	}>;
};

export type ReplyRequest = {
	/** Files to send. `[]` removes the draft's. */
	attachments?: Array<
		| {
				id: string;
		  }
		| {
				filename: string;
				content: string;
				content_type?: string;
		  }
		| {
				message_id: string;
				attachment_id: string;
		  }
	>;
	text?: string;
	html?: string | null;
	/** Who gets it, when it isn't who wrote. */
	to?: string | Array<string>;
	cc?: string | Array<string>;
	subject?: string;
	from?: string;
	/** The newest message you read. A newer one refuses the reply (409). */
	after_message?: string;
	/** Send it then, up to 30 days ahead. */
	send_at?: string;
	/** A saved reply's id or shortcut, for its text and actions. */
	saved_reply_id?: string;
	/** false: without the inbox's signature. */
	signature?: boolean;
};

export type ResendBroadcastRequest = {
	/** Another subject. The first one's when left out. */
	subject?: string;
	name?: string;
};

export type SavedReply = {
	object: "saved_reply";
	id: string;
	brand_id: string;
	inbox_id: string | null;
	name: string;
	shortcut: string | null;
	text: string;
	add_tags: Array<string>;
	set_status: "resolved" | null;
	snooze_days: number | null;
	uses: number;
	created_at: string;
	updated_at: string;
};

export type SavedReplyRequest = {
	name: string;
	/** Only for this inbox. null: every inbox of the brand. */
	inbox_id?: string | null;
	/** A short word to call it by. */
	shortcut?: string | null;
	text: string;
	/** Tags the conversation gets. */
	add_tags?: Array<string> | null;
	/** Resolve the conversation too. */
	set_status?: "resolved" | null;
	/** Snooze it for this long. */
	snooze_days?: number | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type Segment = {
	contacts?: number;
	object: "segment";
	id: string;
	brand_id: string;
	name: string;
	created_at: string;
	live: boolean;
	rules: {
		match: "all" | "any";
		conditions: Array<
			| {
					type: "chatted";
					page?: string;
					days?: number;
			  }
			| {
					type: "conversation";
					status: "any" | "open";
					did: boolean;
					days?: number;
			  }
			| {
					type: "email";
					op: "contains" | "ends_with";
					value: string;
			  }
			| {
					type: "email_activity";
					action: "clicked" | "opened" | "received";
					did: boolean;
					days: number;
					min?: number;
					broadcast_id?: string | null;
			  }
			| {
					type: "engagement";
					levels: Array<"champion" | "cold" | "cooling" | "engaged" | "new">;
			  }
			| {
					type: "event";
					name: string;
					did: boolean;
					days?: number;
					min?: number;
					key?: string;
					value?: string;
			  }
			| {
					type: "joined";
					op: "before" | "within";
					days: number;
			  }
			| {
					type: "lead_score";
					op: "at_least" | "at_most" | "cold" | "hot" | "warm";
					value?: number;
			  }
			| {
					type: "poll";
					broadcast_id: string;
					answer: number;
					poll_id?: string;
			  }
			| {
					type: "property";
					key: string;
					op: "contains" | "gt" | "is" | "is_not" | "lt" | "not_set" | "set";
					value?: string;
			  }
			| {
					type: "rating";
					op: "at_least" | "at_most";
					value: number;
					days?: number;
			  }
			| {
					type: "referrals";
					min: number;
			  }
			| {
					type: "segment";
					segment_id: string;
					value: boolean;
			  }
			| {
					type: "source";
					value: string;
			  }
			| {
					type: "subscribed";
					value: boolean;
			  }
			| {
					type: "survey";
					survey_id: string;
					answer:
						| "any"
						| "at_least"
						| "at_most"
						| "choice"
						| "detractor"
						| "passive"
						| "promoter";
					value?: number;
					days?: number;
			  }
			| {
					type: "topic";
					topic_id: string;
					value: "opt_in" | "opt_out";
			  }
		>;
	} | null;
	refreshed_at: string | null;
};

export type SegmentRequest = {
	name: string;
	/** Makes it a live segment: who matches is in it. null makes it a list again. */
	rules?: unknown;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type SendBroadcastRequest = {
	/** Other subject lines to try on part of the segment first. */
	ab_test?: {
		subjects: Array<string>;
		metric?: "opens" | "clicks";
		size?: number;
		wait_minutes?: number;
	} | null;
	/** This wall-clock time (`2026-11-10T09:00`) in each contact's time zone. */
	local_time?: string | null;
	/** An ISO 8601 date or a phrase like `in 1 hour`, `tomorrow at 9am` or `Friday at 3pm ET` (UTC when it names no zone), up to 30 days ahead. */
	scheduled_at?: string;
};

export type SendEmailRequest = {
	/** `you@example.com` or `Name <you@example.com>`, at a verified domain. Required unless the template has one. */
	from?: string;
	/** One address or an array of up to 50. */
	to: string | Array<string>;
	cc?: string | Array<string>;
	bcc?: string | Array<string>;
	/** Where replies go: one address or several. */
	reply_to?: string | Array<string>;
	/** Required unless the template has one. */
	subject?: string;
	/** The HTML body. Give `html`, `text` or both, unless there's a `template`. */
	html?: string;
	/** The plain text body. */
	text?: string;
	/** Your own headers, by name. */
	headers?: { [key: string]: string };
	/** Up to 30, each with a `filename` and its `content` in base64, or a `path` to download it from. `content_id` makes an image usable in the HTML as `cid:<id>`. */
	attachments?: Array<{
		filename: string;
		content?:
			| string
			| {
					type: "Buffer";
					data: Array<number>;
			  }
			| Array<number>;
		path?: string;
		content_type?: string;
		content_id?: string;
	}>;
	/** Up to 40 name and value pairs. Webhooks carry them back. */
	tags?: Array<{
		name: string;
		value: string;
	}>;
	/** An ISO 8601 date or a phrase like `in 1 hour`, `tomorrow at 9am` or `Friday at 3pm ET` (UTC when it names no zone), up to 30 days ahead. */
	scheduled_at?: string;
	/** Adds a one-click unsubscribe from this group (an id of yours). Who left it isn't sent to. */
	unsubscribe_group?: string;
	/** A topic's id: who opted out of it isn't sent to, and the unsubscribe link opts out of it. Not together with `unsubscribe_group`. */
	topic_id?: string | null;
	/** The brand it's from (id, slug or external id). Without it, the brand of the From domain. */
	brand?: string;
	/** Runs every check and answers what would happen, without sending or recording. */
	sandbox?: boolean;
	/** A published template by id or alias, instead of `html` and `text`. */
	template?: {
		id: string;
		variables?: { [key: string]: unknown };
	};
};

export type SignupForm = {
	turnstile: boolean;
	script: string;
	html: string;
	object: "signup_form";
	id: string;
	brand_id: string;
	name: string;
	title: string;
	segment_id: string | null;
	topic_id: string | null;
	from: string;
	ask_name: boolean;
	website: string | null;
	redirect_url: string | null;
	enabled: boolean;
	design: FormDesign;
	signups: number;
	confirmed: number;
	url: string;
	created_at: string;
	updated_at: string;
};

export type SignupFormRequest = {
	name: string;
	/** The heading people see. */
	title?: string;
	/** Where new contacts go. */
	segment_id?: string | null;
	/** The topic they opt in to. */
	topic_id?: string | null;
	/** Who the confirmation email is from, at a verified domain. */
	from: string;
	ask_name?: boolean;
	/** The site it's embedded on. */
	website?: string | null | "";
	/** Where people go after confirming. */
	redirect_url?: string | null | "";
	enabled?: boolean;
	/** How it looks and what it says. Keys left out keep their value. */
	design?: { [key: string]: unknown };
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type SignupRequest = {
	email: string;
	name?: string | null;
	utm_source?: string | null;
	/** The visitor's Turnstile token. */
	turnstile?: string | null;
	/** The visitor's IP address, for the limit per visitor. */
	ip?: string | null;
};

export type Suppression = {
	brand_id: string;
	created_at: string;
	address: string;
	email_id: string | null;
	detail: string | null;
	reason: string;
	object: "suppression";
	id: string;
	email: string;
	origin: string;
	source_id: string | null;
};

export type SuppressionRequest = {
	email: string;
	/** Why, for whoever looks it up. */
	reason?: string;
	/** The brand it's for: its id, slug or external id. */
	brand?: string;
};

export type Template = {
	object: "template";
	id: string;
	name: string;
	alias: string | null;
	status: "draft" | "published";
	has_unpublished_changes: boolean;
	published_at: string | null;
	from: string | null;
	subject: string | null;
	reply_to: Array<string> | null;
	html: string;
	text: string | null;
	variables: Array<{
		key: string;
		type: "number" | "string";
		fallback_value?: number | string | null;
	}>;
	design: {
		version: 1;
		theme: Theme;
		blocks: Array<Block>;
	} | null;
	created_at: string;
	updated_at: string;
};

export type TemplateRequest = {
	name: string;
	/** A short name to send it by (`welcome-email`). */
	alias?: string | null;
	/** The sender when the send names none. */
	from?: string | null;
	subject?: string | null;
	/** Where replies go: one address or several. */
	reply_to?: string | Array<string> | null;
	/** The HTML body. */
	html: string;
	/** The plain text body. Made from the HTML when left out. */
	text?: string | null;
	/** The variables the content uses, with a type and a fallback. */
	variables?: Array<{
		key: string;
		type?: "string" | "number";
		fallback_value?: string | number | null;
	}>;
	/** Blocks from the visual editor. The HTML is made from them. */
	design?: unknown | null;
	/** The `updated_at` you last read: if someone changed it since, it's refused with 409 `edit_conflict`. */
	if_updated_at?: string | null;
	/** Publish it right away. */
	publish?: boolean;
};

export type TemplateSummary = {
	object: "template";
	id: string;
	name: string;
	alias: string | null;
	status: "draft" | "published";
	has_unpublished_changes: boolean;
	published_at: string | null;
	from: string | null;
	subject: string | null;
	reply_to: Array<string> | null;
	design: {
		version: 1;
		theme: Theme;
		blocks: Array<Block>;
	} | null;
	created_at: string;
	updated_at: string;
};

export type Theme = {
	background: string;
	surface: string;
	text: string;
	heading: string;
	accent: string;
	button_text: string;
	font: "book" | "georgia" | "helvetica" | "inter" | "modern" | "mono";
	heading_font: "book" | "georgia" | "helvetica" | "inter" | "modern" | "mono";
	width: number;
	radius: number;
	padding: number;
	size: number;
	font_face?: {
		family: string;
		url: string;
	} | null;
	heading_face?: {
		family: string;
		url: string;
	} | null;
};

export type TimelineItem =
	| {
			kind: "automation";
			at: string;
			id: string;
			automation_id: string;
			name: string;
			status: string;
	  }
	| {
			kind: "conversation";
			at: string;
			id: string;
			subject: string;
			channel: "chat" | "email";
			status: string;
			messages: number;
			inbox_id: string | null;
			rating: number | null;
			page_url: string | null;
	  }
	| {
			kind: "email";
			at: string;
			id: string;
			subject: string;
			status: string;
			source: string;
			broadcast_id: string | null;
			template_id: string | null;
			opened_at: string | null;
			clicked_at: string | null;
			human_opened_at: string | null;
			human_clicked_at: string | null;
	  }
	| {
			kind: "event";
			at: string;
			object: "event";
			id: string;
			event: string;
			contact_id: string;
			data: { [key: string]: Json };
			source: string;
			value: number | null;
			currency: string | null;
			credit: {
				type: string;
				id: string;
				email_id: string | null;
			} | null;
			created_at: string;
	  }
	| {
			kind: "joined";
			at: string;
			source: string | null;
			detail: string | null;
	  }
	| {
			kind: "referred";
			at: string;
			id: string;
			email: string;
			name: string | null;
	  }
	| {
			kind: "unsubscribed";
			at: string;
	  };

export type Topic = {
	object: "topic";
	id: string;
	brand_id: string;
	name: string;
	description: string | null;
	default_subscription: "opt_in" | "opt_out";
	visibility: "private" | "public";
	created_at: string;
};

export type TopicRequest = {
	name: string;
	description?: string | null;
	/** `opt_in`: people get it unless they opt out. `opt_out`: only who opted in. */
	default_subscription?: "opt_in" | "opt_out";
	/** Whether the preferences page shows it to everyone. */
	visibility?: "public" | "private";
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type Totals = {
	sent: number;
	delivered: number;
	bounced: number;
	soft_bounced: number;
	complained: number;
	opened: number;
	clicked: number;
	human_opened: number;
	human_clicked: number;
	failed: number;
	delayed: number;
	suppressed: number;
};

export type Unsubscribe = {
	object: "unsubscribe";
	email: string;
	group: string;
	brand_id: string;
	email_id: string | null;
	created_at: string;
};

export type UnsubscribeRequest = {
	email: string;
	/** The `unsubscribe_group` your sends name. */
	group: string;
	/** The brand it's for: its id, slug or external id. */
	brand?: string;
};

export type UpdateAutomationRequest = {
	name?: string;
	status?: "draft" | "active" | "paused";
	trigger?:
		| {
				type: "contact.created";
				segment_id?: string | null;
		  }
		| {
				type: "segment.joined";
				segment_id: string;
		  }
		| {
				type: "event";
				event: string;
		  }
		| {
				type: "email.opened";
				broadcast_id?: string | null;
		  }
		| {
				type: "email.clicked";
				broadcast_id?: string | null;
				link?: string | null;
		  }
		| {
				type: "form.submitted";
				form_id?: string | null;
		  }
		| {
				type: "unsubscribed";
		  }
		| {
				type: "topic.changed";
				topic_id: string;
				value: "opt_in" | "opt_out";
		  }
		| {
				type: "property.changed";
				key: string;
				equals?: string | null;
		  }
		| {
				type: "date";
				key: string;
				offset_days: number;
				yearly: boolean;
		  }
		| {
				type: "inactive";
				days: number;
		  }
		| {
				type: "conversation.opened";
				inbox_id?: string | null;
				channel?: "email" | "chat" | null;
		  }
		| {
				type: "conversation.resolved";
				inbox_id?: string | null;
		  }
		| {
				type: "conversation.rated";
				op: "at_most" | "at_least";
				rating: number;
		  };
	steps?: Array<AutomationStepRequest>;
	reentry?: boolean;
	goal_event?: string | null;
	/** The `updated_at` you last read: if someone changed it since, it's refused with 409 `edit_conflict`. */
	if_updated_at?: string | null;
};

export type UpdateBrandRequest = {
	name?: string;
	/** Pause or resume its sending. */
	paused?: boolean;
};

export type UpdateBroadcastRequest = {
	name?: string | null;
	/** Who gets it. Needed to send. */
	segment_id?: string | null;
	audience_id?: string | null;
	/** Only the segment's contacts who get this topic. */
	topic_id?: string | null;
	/** `you@example.com` or `Name <you@example.com>`, at a verified domain. */
	from?: string | null;
	subject?: string | null;
	/** Where replies go: one address or several. */
	reply_to?: string | Array<string> | null;
	/** What mail apps show after the subject. */
	preview_text?: string | null;
	/** The HTML body. */
	html?: string | null;
	/** The plain text body. Made from the HTML when left out. */
	text?: string | null;
	/** Blocks from the visual editor. The HTML is made from them. */
	design?: unknown | null;
	/** A published template by id or alias, instead of `html` and `text`. */
	template?: {
		id: string;
		variables?: { [key: string]: unknown };
	} | null;
	/** With `send`: when it goes. An ISO 8601 date or a phrase like `in 1 hour`, `tomorrow at 9am` or `Friday at 3pm ET` (UTC when it names no zone), up to 30 days ahead. */
	scheduled_at?: string | null;
	/** Makes it an issue of this newsletter. */
	newsletter_id?: string | null;
	/** Show the issue on the newsletter's public archive once it's sent. */
	web?: boolean;
	/** Makes it one of this campaign's emails. */
	campaign_id?: string | null;
	/** Leave out contacts another email of the campaign went to. */
	campaign_dedupe?: boolean;
	/** The draft's day on the content calendar. */
	planned_on?: string | null;
	/** Send or schedule it now instead of keeping a draft. */
	send?: boolean;
	/** The `updated_at` you last read: if someone changed it since, it's refused with 409 `edit_conflict`. */
	if_updated_at?: string | null;
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type UpdateCompanyRequest = {
	name?: string;
	/** Its email domain. The same one again updates the company. */
	domain?: string | null;
	plan?: string | null;
	/** What it pays a month. */
	mrr?: number | null;
	seats?: number | null;
	/** The day its contract renews. */
	renewal_at?: string | null;
	website?: string | null;
	notes?: string | null;
	/** Anything else, by key. */
	properties?: { [key: string]: string | number };
	/** The brand it's for: its id, slug or external id. `?brand=` says the same. */
	brand?: string;
};

export type UpdateContactPropertyRequest = {
	fallback_value?: string | number | null;
};

export type UpdateContactRequest = {
	first_name?: string | null;
	last_name?: string | null;
	/** Off every broadcast. */
	unsubscribed?: boolean;
	/** Only the keys given change. null clears one. */
	properties?: { [key: string]: string | number | null };
	segments?: Array<
		| string
		| {
				id: string;
		  }
	>;
	audience_id?: string;
	topics?: Array<{
		id: string;
		subscription: "opt_in" | "opt_out";
	}>;
	source?: string;
	source_detail?: string;
	pace?: "weekly" | "monthly" | null;
	paused_until?: string | null;
	/** A new address. */
	email?: string;
};

export type UpdateConversationRequest = {
	status?: "open" | "resolved";
	/** For the caller only. */
	read?: boolean;
	/** Replaces its tags. `add_tags` and `remove_tags` change some. */
	tags?: Array<string>;
	add_tags?: string | Array<string>;
	remove_tags?: string | Array<string>;
	priority?: "urgent" | "high" | "normal" | "low";
	/** Out of Open until then. null wakes it. */
	snooze_until?: string | null;
	/** `me`, an id from its assignees, or null for nobody. */
	assignee?: string | null;
	/** Let agents see the mail held in it. */
	release_held?: true;
	held_seen?: string;
	/** Give a website chat an agent has to a person. */
	hand_off?: true;
};

export type UpdateDomainRequest = {
	open_tracking?: boolean;
	click_tracking?: boolean;
	/** `links` for links.<domain> as the tracking host; its CNAME then shows in `records`. null stops it. */
	tracking_subdomain?: string | null;
	purpose?: "transactional" | "marketing";
	paused?: boolean;
	/** false: a domain only for receiving. */
	sending?: boolean;
	/** Mailroom receives its email; its MX then shows in `records`. */
	receiving?: boolean;
	/** Where: <prefix>.<domain> (`reply` by default), or an empty string for the domain. */
	receiving_prefix?: string | "";
	/** Receive even though that host's MX sends its mail elsewhere today. */
	replace_mx?: boolean;
};

export type UpdateEmailRequest = {
	/** An ISO 8601 date or a phrase like `in 1 hour`, `tomorrow at 9am` or `Friday at 3pm ET` (UTC when it names no zone), up to 30 days ahead. */
	scheduled_at: string;
};

export type UpdateInboundRuleRequest = {
	name?: string;
	/** An address, `*@domain`, `name@*` or `*`. */
	match_to?: string;
	/** Part of the sender's address. */
	match_from?: string | null;
	/** Part of the subject. */
	match_subject?: string | null;
	action?: "forward" | "drop";
	/** Where `forward` sends it: one address or several. */
	forward_to?: string | Array<string> | null;
	/** Keep checking the rules after this one. */
	continue?: boolean;
	enabled?: boolean;
	/** Its place in the order, from 0. */
	position?: number;
};

export type UpdateInboxCredentialRequest = {
	name?: string;
	permissions?: Array<"read" | "attachments" | "triage" | "notes" | "draft" | "send">;
	send_scope?: "replies" | "anyone";
	scope?: "inbox" | "inboxes" | "brand";
	inbox_ids?: Array<string>;
};

export type UpdateInboxRequest = {
	name?: string;
	reply_from?: string | null;
	send_allow?: Array<string> | null;
	send_block?: Array<string> | null;
	description?: string | null;
	/** Its workflow: signature, assignment, SLA, tags. Merged into what it has. */
	settings?: { [key: string]: unknown };
};

export type UpdateInboxRuleRequest = {
	name?: string;
	enabled?: boolean;
	match?: "all" | "any";
	conditions?: Array<{
		field:
			| "from"
			| "from_domain"
			| "to"
			| "subject"
			| "body"
			| "has_attachments"
			| "channel"
			| "new_conversation"
			| "suspicious"
			| "business_hours"
			| "is_contact"
			| "segment";
		op?:
			| "contains"
			| "not_contains"
			| "is"
			| "is_not"
			| "starts_with"
			| "ends_with"
			| "matches";
		value?: string;
	}>;
	actions?: Array<{
		type:
			| "add_tag"
			| "set_priority"
			| "assign"
			| "round_robin"
			| "snooze_hours"
			| "resolve"
			| "auto_reply"
			| "note"
			| "hold"
			| "notify";
		value?: string | number | null;
	}>;
	stop?: boolean;
};

export type UpdateMessageRequest = {
	read: boolean;
};

export type UpdateSavedReplyRequest = {
	name?: string;
	inbox_id?: string | null;
	shortcut?: string | null;
	text?: string;
	add_tags?: Array<string> | null;
	set_status?: "resolved" | null;
	snooze_days?: number | null;
};

export type UpdateSegmentRequest = {
	name?: string;
	/** Makes it a live segment. null makes it a list again, with its members. */
	rules?: unknown;
};

export type UpdateSignupFormRequest = {
	name?: string;
	title?: string;
	segment_id?: string | null;
	topic_id?: string | null;
	from?: string;
	ask_name?: boolean;
	website?: string | null | "";
	redirect_url?: string | null | "";
	enabled?: boolean;
	design?: { [key: string]: unknown };
};

export type UpdateTemplateRequest = {
	name?: string;
	/** A short name to send it by (`welcome-email`). */
	alias?: string | null;
	/** The sender when the send names none. */
	from?: string | null;
	subject?: string | null;
	/** Where replies go: one address or several. */
	reply_to?: string | Array<string> | null;
	/** The HTML body. */
	html?: string;
	/** The plain text body. Made from the HTML when left out. */
	text?: string | null;
	/** The variables the content uses, with a type and a fallback. */
	variables?: Array<{
		key: string;
		type?: "string" | "number";
		fallback_value?: string | number | null;
	}>;
	/** Blocks from the visual editor. The HTML is made from them. */
	design?: unknown | null;
	/** The `updated_at` you last read: if someone changed it since, it's refused with 409 `edit_conflict`. */
	if_updated_at?: string | null;
	/** Publish it right away. */
	publish?: boolean;
};

export type UpdateTopicRequest = {
	name?: string;
	description?: string | null;
	visibility?: "public" | "private";
};

export type UpdateWebhookRequest = {
	/** Where the events are posted (https). `endpoint` works too. */
	url?: string;
	/** Resend's name for `url`. */
	endpoint?: string;
	events?: Array<
		| "email.sent"
		| "email.delivered"
		| "email.delivery_delayed"
		| "email.bounced"
		| "email.complained"
		| "email.opened"
		| "email.clicked"
		| "email.failed"
		| "email.suppressed"
		| "email.scheduled"
		| "email.unsubscribed"
		| "email.received"
		| "inbox.message.received"
		| "inbox.conversation.created"
		| "inbox.draft.created"
		| "inbox.reply.sent"
		| "inbox.conversation.resolved"
		| "inbox.conversation.assigned"
		| "inbox.conversation.tagged"
		| "inbox.conversation.snoozed"
		| "inbox.conversation.woke"
		| "inbox.note.created"
		| "inbox.message.held"
		| "inbox.sla.warning"
		| "inbox.sla.breached"
		| "inbox.csat.received"
	>;
	enabled?: boolean;
	/** Resend's name for `enabled`. */
	status?: "enabled" | "disabled";
	/** Don't retry an `inbox.message.received` once the team has replied after it, the conversation is resolved, or a newer message of the conversation was delivered here or is about to be. The first try is always made. Off by default. */
	skip_stale_retries?: boolean;
};

export type VisitorSessionContext = {
	page?: string;
	title?: string;
	trail?: Array<{
		path: string;
		title?: string;
		at: string;
	}>;
	browser?: string;
	os?: string;
	timezone?: string;
	viewport?: string;
	updated_at?: string;
	external_channel?: "telegram" | "whatsapp";
	external_chat_id?: string;
	external_phone?: string;
	external_username?: string;
};

export type Webhook = {
	object: "webhook";
	organization_id: string;
	id: string;
	created_at: string;
	inbox_id: string | null;
	enabled: boolean;
	url: string;
	events: Array<string>;
	failures: number;
	down_since: string | null;
	skip_stale_retries: boolean;
	endpoint: string;
	status: "disabled" | "enabled";
};

export type WebhookPayload = {
	type:
		| "email.sent"
		| "email.delivered"
		| "email.delivery_delayed"
		| "email.bounced"
		| "email.complained"
		| "email.opened"
		| "email.clicked"
		| "email.failed"
		| "email.suppressed"
		| "email.scheduled"
		| "email.unsubscribed"
		| "email.received"
		| "inbox.message.received"
		| "inbox.conversation.created"
		| "inbox.draft.created"
		| "inbox.reply.sent"
		| "inbox.conversation.resolved"
		| "inbox.conversation.assigned"
		| "inbox.conversation.tagged"
		| "inbox.conversation.snoozed"
		| "inbox.conversation.woke"
		| "inbox.note.created"
		| "inbox.message.held"
		| "inbox.sla.warning"
		| "inbox.sla.breached"
		| "inbox.csat.received";
	created_at: string;
	/** What happened. Email events carry `email_id`, `from`, `to`, `subject` and `tags`. */
	data: { [key: string]: unknown };
};

export type WebhookRequest = {
	/** Where the events are posted (https). `endpoint` works too. */
	url?: string;
	/** Resend's name for `url`. */
	endpoint?: string;
	events: Array<
		| "email.sent"
		| "email.delivered"
		| "email.delivery_delayed"
		| "email.bounced"
		| "email.complained"
		| "email.opened"
		| "email.clicked"
		| "email.failed"
		| "email.suppressed"
		| "email.scheduled"
		| "email.unsubscribed"
		| "email.received"
		| "inbox.message.received"
		| "inbox.conversation.created"
		| "inbox.draft.created"
		| "inbox.reply.sent"
		| "inbox.conversation.resolved"
		| "inbox.conversation.assigned"
		| "inbox.conversation.tagged"
		| "inbox.conversation.snoozed"
		| "inbox.conversation.woke"
		| "inbox.note.created"
		| "inbox.message.held"
		| "inbox.sla.warning"
		| "inbox.sla.breached"
		| "inbox.csat.received"
	>;
	enabled?: boolean;
	/** Resend's name for `enabled`. */
	status?: "enabled" | "disabled";
	/** Only this agent inbox's conversation events (`inbox.*`). */
	inbox_id?: string | null;
	/** Don't retry an `inbox.message.received` once the team has replied after it, the conversation is resolved, or a newer message of the conversation was delivered here or is about to be. The first try is always made. Off by default. */
	skip_stale_retries?: boolean;
};

export type WebhookWithSecret = {
	signing_secret: string;
	object: "webhook";
	organization_id: string;
	id: string;
	created_at: string;
	inbox_id: string | null;
	enabled: boolean;
	url: string;
	events: Array<string>;
	failures: number;
	down_since: string | null;
	skip_stale_retries: boolean;
	endpoint: string;
	status: "disabled" | "enabled";
};

/** Every operation: its query, body and answer. */
export interface Operations {
	"POST /emails": {
		query: { brand?: string };
		body: SendEmailRequest;
		answer:
			| {
					id: string;
			  }
			| {
					object: "sandbox";
					brand_id: string;
					would_send: boolean;
					recipients: {
						to: Array<string>;
						cc: Array<string>;
						bcc: Array<string>;
					};
					dropped_recipients: { [key: string]: string };
			  }
			| {
					id: string;
			  };
	};
	"GET /emails": {
		query: {
			status?: string;
			provider?: string;
			brand?: string;
			day?: string;
			domain?: string;
			search?: string;
			tag?: string;
			after?: string;
			before?: string;
			limit?: number;
		};
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<EmailSummary>;
		};
	};
	"POST /emails/batch": {
		query: { brand?: string };
		body: Array<SendEmailRequest>;
		answer: {
			data: Array<{
				id: string;
			}>;
		};
	};
	"GET /emails/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: Email;
	};
	"PATCH /emails/{id}": {
		query: Record<string, never>;
		body: UpdateEmailRequest;
		answer: {
			object: "email";
			id: string;
		};
	};
	"POST /emails/{id}/cancel": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "email";
			id: string;
		};
	};
	"POST /emails/check": {
		query: Record<string, never>;
		body: CheckEmailRequest;
		answer: {
			object: "content_check";
			ok: boolean;
			findings: Array<{
				level: "note" | "warning";
				code: string;
				message: string;
			}>;
		};
	};
	"GET /emails/receiving": {
		query: { brand?: string; search?: string; domain?: string; after?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<ReceivedEmail>;
		};
	};
	"POST /emails/receiving": {
		query: {
			to: Array<string>;
			spam?: string;
			spf?: string;
			dkim?: string;
			dmarc?: string;
			from?: string;
		};
		body: Uint8Array;
		answer: {
			object: "receipt";
			id: string;
			status: "applied" | "duplicate";
		};
	};
	"GET /emails/receiving/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: ReceivedEmail;
	};
	"GET /emails/receiving/{id}/attachments": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<ReceivedAttachment>;
		};
	};
	"GET /emails/receiving/{id}/attachments/{attachment}": {
		query: Record<string, never>;
		body: undefined;
		answer: ReceivedAttachment;
	};
	"GET /inbound-rules": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			data: Array<InboundRule>;
		};
	};
	"POST /inbound-rules": {
		query: { brand?: string };
		body: InboundRuleRequest;
		answer: InboundRule;
	};
	"GET /inbound-rules/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: InboundRule;
	};
	"PATCH /inbound-rules/{id}": {
		query: { brand?: string };
		body: UpdateInboundRuleRequest;
		answer: InboundRule;
	};
	"DELETE /inbound-rules/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "inbound_rule";
			id: string;
			deleted: true;
		};
	};
	"GET /templates": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<TemplateSummary>;
		};
	};
	"POST /templates": {
		query: Record<string, never>;
		body: TemplateRequest;
		answer: {
			id: string;
			object: "template";
		};
	};
	"GET /templates/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: Template;
	};
	"PATCH /templates/{id}": {
		query: Record<string, never>;
		body: UpdateTemplateRequest;
		answer: {
			id: string;
			object: "template";
		};
	};
	"DELETE /templates/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "template";
			id: string;
			deleted: true;
		};
	};
	"POST /templates/{id}/publish": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			id: string;
			object: "template";
		};
	};
	"POST /templates/{id}/duplicate": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			id: string;
			object: "template";
		};
	};
	"GET /broadcasts": {
		query: { brand?: string; after?: string; before?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<BroadcastSummary>;
		};
	};
	"POST /broadcasts": {
		query: { brand?: string };
		body: BroadcastRequest;
		answer: {
			object: "broadcast";
			id: string;
			status: "canceled" | "draft" | "failed" | "scheduled" | "sending" | "sent" | "testing";
		};
	};
	"GET /broadcasts/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: Broadcast;
	};
	"PATCH /broadcasts/{id}": {
		query: { brand?: string };
		body: UpdateBroadcastRequest;
		answer: {
			object: "broadcast";
			id: string;
		};
	};
	"DELETE /broadcasts/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "broadcast";
			id: string;
			deleted: true;
		};
	};
	"POST /broadcasts/{id}/send": {
		query: { brand?: string };
		body: SendBroadcastRequest;
		answer: {
			object: "broadcast";
			id: string;
			status: "canceled" | "draft" | "failed" | "scheduled" | "sending" | "sent" | "testing";
			scheduled_at: string | null;
		};
	};
	"POST /broadcasts/{id}/cancel": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "broadcast";
			id: string;
			status: "canceled" | "draft" | "failed" | "scheduled" | "sending" | "sent" | "testing";
		};
	};
	"POST /broadcasts/{id}/resend": {
		query: { brand?: string };
		body: ResendBroadcastRequest;
		answer: {
			object: "broadcast";
			id: string;
			brand_id: string;
			name: string;
			segment_id: string | null;
			audience_id: string | null;
			topic_id: string | null;
			from: string;
			subject: string;
			reply_to: Array<string> | null;
			preview_text: string | null;
			html: string;
			text: string | null;
			design: {
				version: 1;
				theme: Theme;
				blocks: Array<Block>;
			} | null;
			ab_test: {
				subjects: Array<string>;
				metric: "clicks" | "opens";
				size: number;
				wait_minutes: number;
				winner: number | null;
			} | null;
			test_ends_at: string | null;
			local_time: string | null;
			resend_of: string | null;
			template_id: string | null;
			newsletter_id: string | null;
			web: boolean;
			slug: string | null;
			campaign_id: string | null;
			campaign_dedupe: boolean;
			status: "canceled" | "draft" | "failed" | "scheduled" | "sending" | "sent" | "testing";
			planned_on: string | null;
			scheduled_at: string | null;
			sent_at: string | null;
			completed_at: string | null;
			queued: number;
			error: string | null;
			review: "approved" | "changes" | "requested" | null;
			review_requested_by: string | null;
			reviewed_by: string | null;
			reviewed_at: string | null;
			created_at: string;
			updated_at: string;
		};
	};
	"GET /contacts": {
		query: {
			brand?: string;
			unsubscribed?: string;
			segment_id?: string;
			audience_id?: string;
			search?: string;
			after?: string;
			before?: string;
			limit?: number;
		};
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			next: string | null;
			data: Array<Contact>;
		};
	};
	"POST /contacts": {
		query: { brand?: string };
		body: ContactRequest;
		answer: {
			object: "contact";
			id: string;
			created: boolean;
		};
	};
	"POST /contacts/import": {
		query: { brand?: string };
		body: ImportContactsRequest;
		answer: {
			imported: number;
			added: number;
			updated: number;
			skipped: number;
			object: "contact_import";
		};
	};
	"GET /contacts/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: Contact;
	};
	"PATCH /contacts/{id}": {
		query: { brand?: string };
		body: UpdateContactRequest;
		answer: {
			object: "contact";
			id: string;
		};
	};
	"DELETE /contacts/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "contact";
			id: string;
			contact: string;
			deleted: true;
		};
	};
	"GET /contacts/{id}/segments": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Segment>;
		};
	};
	"POST /contacts/{id}/segments/{segment}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			id?: string;
			object: "segment";
		};
	};
	"DELETE /contacts/{id}/segments/{segment}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			id?: string;
			object: "segment";
			deleted: true;
		};
	};
	"GET /contacts/{id}/topics": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<{
				subscription: "opt_in" | "opt_out";
				object: "topic";
				id: string;
				brand_id: string;
				name: string;
				description: string | null;
				default_subscription: "opt_in" | "opt_out";
				visibility: "private" | "public";
				created_at: string;
			}>;
		};
	};
	"PATCH /contacts/{id}/topics": {
		query: { brand?: string };
		body: ContactTopicsRequest;
		answer: {
			object: "contact";
			id: string;
		};
	};
	"GET /contacts/{id}/events": {
		query: { brand?: string; event?: string; before?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			next: string | null;
			data: Array<ContactEvent>;
		};
	};
	"GET /contacts/{id}/timeline": {
		query: { brand?: string; before?: string; limit?: number };
		body: undefined;
		answer: {
			has_more: boolean;
			object: "list";
			data: Array<TimelineItem>;
			next: string | null;
		};
	};
	"GET /segments": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Segment>;
		};
	};
	"POST /segments": {
		query: { brand?: string };
		body: SegmentRequest;
		answer: {
			object: "segment";
			id: string;
			name: string;
		};
	};
	"GET /segments/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: Segment;
	};
	"PATCH /segments/{id}": {
		query: { brand?: string };
		body: UpdateSegmentRequest;
		answer: Segment;
	};
	"DELETE /segments/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "segment";
			id: string;
			deleted: true;
		};
	};
	"GET /segments/{segment}/contacts": {
		query: { brand?: string; after?: string; before?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			next: string | null;
			data: Array<Contact>;
		};
	};
	"POST /segments/{segment}/contacts": {
		query: { brand?: string };
		body: ContactRequest;
		answer: {
			object: "contact";
			id: string;
		};
	};
	"GET /segments/{segment}/contacts/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: Contact;
	};
	"PATCH /segments/{segment}/contacts/{id}": {
		query: { brand?: string };
		body: UpdateContactRequest;
		answer: {
			object: "contact";
			id: string;
		};
	};
	"DELETE /segments/{segment}/contacts/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "contact";
			id: string;
			deleted: true;
		};
	};
	"GET /topics": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Topic>;
		};
	};
	"POST /topics": {
		query: { brand?: string };
		body: TopicRequest;
		answer: {
			object: "topic";
			id: string;
		};
	};
	"GET /topics/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: Topic;
	};
	"PATCH /topics/{id}": {
		query: { brand?: string };
		body: UpdateTopicRequest;
		answer: Topic;
	};
	"DELETE /topics/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "topic";
			id: string;
			deleted: true;
		};
	};
	"GET /contact-properties": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<ContactProperty>;
		};
	};
	"POST /contact-properties": {
		query: { brand?: string };
		body: ContactPropertyRequest;
		answer: {
			object: "contact_property";
			id: string;
		};
	};
	"GET /contact-properties/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: ContactProperty;
	};
	"PATCH /contact-properties/{id}": {
		query: { brand?: string };
		body: UpdateContactPropertyRequest;
		answer: ContactProperty;
	};
	"DELETE /contact-properties/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "contact_property";
			id: string;
			deleted: true;
		};
	};
	"GET /signup-forms": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			data: Array<{
				object: "signup_form";
				id: string;
				brand_id: string;
				name: string;
				title: string;
				segment_id: string | null;
				topic_id: string | null;
				from: string;
				ask_name: boolean;
				website: string | null;
				redirect_url: string | null;
				enabled: boolean;
				design: FormDesign;
				signups: number;
				confirmed: number;
				url: string;
				created_at: string;
				updated_at: string;
			}>;
		};
	};
	"POST /signup-forms": {
		query: { brand?: string };
		body: SignupFormRequest;
		answer: SignupForm;
	};
	"GET /signup-forms/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: SignupForm;
	};
	"PATCH /signup-forms/{id}": {
		query: { brand?: string };
		body: UpdateSignupFormRequest;
		answer: SignupForm;
	};
	"DELETE /signup-forms/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "signup_form";
			id: string;
			deleted: true;
		};
	};
	"POST /signup-forms/{id}/signups": {
		query: Record<string, never>;
		body: SignupRequest;
		answer: {
			object: "signup";
			form_id: string;
			status: "check_inbox";
		};
	};
	"POST /events": {
		query: { brand?: string };
		body: EventRequest;
		answer: {
			value?: number;
			currency?: string | null;
			credit?: {
				type: "automation" | "broadcast" | "chat";
				id: string;
			} | null;
			object: "event";
			id: string;
			event: string;
			contact_id: string;
			started: number;
		};
	};
	"GET /automations": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			data: Array<Automation>;
		};
	};
	"POST /automations": {
		query: { brand?: string };
		body: AutomationRequest;
		answer: Automation;
	};
	"GET /automations/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: Automation;
	};
	"PATCH /automations/{id}": {
		query: { brand?: string };
		body: UpdateAutomationRequest;
		answer: Automation;
	};
	"DELETE /automations/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "automation";
			id: string;
			deleted: true;
		};
	};
	"GET /automations/{id}/runs": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			counts: { [key: string]: number };
			data: Array<{
				id: string;
				status: "active" | "canceled" | "done" | "exited" | "failed";
				step: number;
				path: Array<number> | null;
				next_at: string | null;
				error: string | null;
				created_at: string;
				updated_at: string;
				contact_id: string;
				email: string | null;
			}>;
		};
	};
	"GET /companies": {
		query: { brand?: string; search?: string; plan?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			data: Array<Company>;
		};
	};
	"POST /companies": {
		query: { brand?: string };
		body: CompanyRequest;
		answer: Company;
	};
	"GET /companies/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			company: Company;
			contacts: Array<{
				id: string;
				email: string;
				first_name: string | null;
				last_name: string | null;
				unsubscribed: boolean;
				portal_access: boolean;
				created_at: string;
			}>;
			conversations: Array<{
				id: string;
				subject: string;
				contact: string;
				status: string;
				channel: string;
				priority: string;
				last_message_at: string;
			}>;
		};
	};
	"PATCH /companies/{id}": {
		query: { brand?: string };
		body: UpdateCompanyRequest;
		answer: Company;
	};
	"DELETE /companies/{id}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			deleted: true;
			id: string;
			object: "company";
		};
	};
	"GET /inboxes": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Inbox>;
		};
	};
	"POST /inboxes": {
		query: Record<string, never>;
		body: InboxRequest;
		answer: Inbox;
	};
	"GET /inboxes/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: Inbox;
	};
	"PATCH /inboxes/{id}": {
		query: Record<string, never>;
		body: UpdateInboxRequest;
		answer: Inbox;
	};
	"DELETE /inboxes/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "inbox";
			id: string;
			deleted: true;
		};
	};
	"GET /inboxes/{id}/conversations": {
		query: {
			status?: string;
			priority?: string;
			sla?: string;
			unread?: boolean;
			assignee?: string;
			tag?: string;
			held?: boolean;
			search?: string;
			q?: string;
			after?: string;
			limit?: number;
		};
		body: undefined;
		answer: {
			has_more: boolean;
			data: Array<Conversation>;
			search: {
				problems: Array<string>;
				indexing: number | null;
			} | null;
			object: "list";
		};
	};
	"GET /inboxes/{id}/activity": {
		query: { before?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			data: Array<InboxActivity>;
		};
	};
	"GET /inboxes/report": {
		query: { from?: string; to?: string; inbox?: string };
		body: undefined;
		answer: {
			object: "inbox_report";
			from: string;
			to: string;
			days: number;
			timezone: string;
			inbox: {
				id: string;
				name: string;
			} | null;
			inboxes: Array<{
				id: string;
				name: string;
				sla: boolean;
				csat: boolean;
			}>;
			totals: {
				conversations: number;
				resolved: number;
				replies: number;
				replies_by: {
					agent: number;
					agent_approved: number;
					person: number;
					api: number;
				};
				ai_resolution: {
					deflected: number;
					deflection_rate: number | null;
					estimated_fin_savings_usd: number;
				};
				first_response_minutes: {
					median: number | null;
					p90: number | null;
					count: number;
				};
				resolution_minutes: {
					median: number | null;
					p90: number | null;
					count: number;
				};
				unanswered: number;
				sla: {
					met: number;
					missed: number;
					rate: number | null;
				};
				csat: {
					average: number | null;
					satisfied: number | null;
					responses: number;
					sent: number;
					distribution: Array<number>;
				};
				agent_drafts: {
					sent_unchanged: number;
					edited: number;
					discarded: number;
				};
			};
			previous: {
				conversations: number;
				resolved: number;
				replies: number;
				replies_by: {
					agent: number;
					agent_approved: number;
					person: number;
					api: number;
				};
				ai_resolution: {
					deflected: number;
					deflection_rate: number | null;
					estimated_fin_savings_usd: number;
				};
				first_response_minutes: {
					median: number | null;
					p90: number | null;
					count: number;
				};
				resolution_minutes: {
					median: number | null;
					p90: number | null;
					count: number;
				};
				unanswered: number;
				sla: {
					met: number;
					missed: number;
					rate: number | null;
				};
				csat: {
					average: number | null;
					satisfied: number | null;
					responses: number;
					sent: number;
					distribution: Array<number>;
				};
				agent_drafts: {
					sent_unchanged: number;
					edited: number;
					discarded: number;
				};
			};
			now: {
				open: number;
				unassigned: number;
				overdue: number;
				snoozed: number;
				held: number;
				waiting: number;
				oldest_waiting_at: string | null;
				agent_drafts_waiting: number;
			};
			series: Array<{
				day: string;
				conversations: number;
				resolved: number;
				agent: number;
				person: number;
				first_response: number | null;
			}>;
			heatmap: Array<Array<number>>;
			by_inbox: Array<{
				replies: number;
				conversations: number;
				resolved: number;
				open: number;
				first_response_median: number | null;
				sla_missed: number;
				csat: number | null;
				id: string;
				name: string;
			}>;
			by_assignee: Array<{
				conversations: number;
				resolved: number;
				open: number;
				first_response_median: number | null;
				sla_missed: number;
				csat: number | null;
				reader: string;
				name: string;
				type: "agent" | "person";
			}>;
			by_responder: Array<{
				name: string;
				type: string;
				replies: number;
				approved: number;
			}>;
			by_tag: Array<{
				conversations: number;
				resolved: number;
				open: number;
				first_response_median: number | null;
				sla_missed: number;
				csat: number | null;
				tag: string;
			}>;
			by_channel: Array<{
				conversations: number;
				resolved: number;
				open: number;
				first_response_median: number | null;
				sla_missed: number;
				csat: number | null;
				channel: "chat" | "email";
			}>;
			by_priority: Array<{
				conversations: number;
				resolved: number;
				open: number;
				first_response_median: number | null;
				sla_missed: number;
				csat: number | null;
				priority: string;
			}>;
			no_article: Array<{
				question: string;
				times: number;
				source: "chat" | "search";
				last_at: string;
				brand_id: string;
			}>;
			capped: boolean;
		};
	};
	"GET /inboxes/{id}/credentials": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			data: Array<InboxCredential>;
		};
	};
	"POST /inboxes/{id}/credentials": {
		query: Record<string, never>;
		body: InboxCredentialRequest;
		answer: {
			token: string;
			object: "inbox_credential";
			id: string;
			inbox_id: string;
			name: string;
			start: string;
			permissions: Array<"attachments" | "draft" | "notes" | "read" | "send" | "triage">;
			send_scope: string;
			scope: "brand" | "inbox" | "inboxes";
			inbox_ids: Array<string>;
			status: "active" | "revoked";
			created_at: string;
			last_used_at: string | null;
			rotated_at: string | null;
			revoked_at: string | null;
		};
	};
	"PATCH /inboxes/{id}/credentials/{cid}": {
		query: Record<string, never>;
		body: UpdateInboxCredentialRequest;
		answer: InboxCredential;
	};
	"DELETE /inboxes/{id}/credentials/{cid}": {
		query: Record<string, never>;
		body: undefined;
		answer: InboxCredential;
	};
	"POST /inboxes/{id}/credentials/{cid}/rotate": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			token: string;
			object: "inbox_credential";
			id: string;
			inbox_id: string;
			name: string;
			start: string;
			permissions: Array<"attachments" | "draft" | "notes" | "read" | "send" | "triage">;
			send_scope: string;
			scope: "brand" | "inbox" | "inboxes";
			inbox_ids: Array<string>;
			status: "active" | "revoked";
			created_at: string;
			last_used_at: string | null;
			rotated_at: string | null;
			revoked_at: string | null;
		};
	};
	"GET /inboxes/{id}/rules": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			data: Array<InboxRule>;
		};
	};
	"POST /inboxes/{id}/rules": {
		query: Record<string, never>;
		body: InboxRuleRequest;
		answer: InboxRule;
	};
	"PUT /inboxes/{id}/rules/order": {
		query: Record<string, never>;
		body: InboxRuleOrderRequest;
		answer: {
			object: "list";
			data: Array<InboxRule>;
		};
	};
	"PATCH /inboxes/{id}/rules/{rule}": {
		query: Record<string, never>;
		body: UpdateInboxRuleRequest;
		answer: InboxRule;
	};
	"DELETE /inboxes/{id}/rules/{rule}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "inbox_rule";
			id?: string;
			deleted: true;
		};
	};
	"GET /conversations": {
		query: {
			status?: string;
			priority?: string;
			sla?: string;
			unread?: boolean;
			assignee?: string;
			tag?: string;
			held?: boolean;
			search?: string;
			q?: string;
			after?: string;
			limit?: number;
			inbox?: string;
		};
		body: undefined;
		answer: {
			has_more: boolean;
			data: Array<Conversation>;
			search: {
				problems: Array<string>;
				indexing: number | null;
			} | null;
			object: "list";
		};
	};
	"GET /conversations/{id}": {
		query: {
			html?: boolean;
			mark_read?: boolean;
			before?: string;
			limit?: number;
			full?: boolean;
		};
		body: undefined;
		answer: ConversationDetail;
	};
	"PATCH /conversations/{id}": {
		query: Record<string, never>;
		body: UpdateConversationRequest;
		answer: {
			visitor?: {
				name: string | null;
				email: string | null;
				page_url: string | null;
				seen_at: string | null;
				verified: boolean;
				user_id: string | null;
				attributes: { [key: string]: boolean | number | string } | null;
				context: VisitorSessionContext | null;
			};
			object: "conversation";
			id: string;
			brand_id: string;
			inbox_id: string | null;
			subject: string;
			contact: string;
			status: "open" | "resolved";
			unread: boolean;
			messages: number;
			drafts: number;
			snippet: string | null;
			last_message_at: string;
			last_inbound_at: string | null;
			last_reply_at: string | null;
			replied_by: string | null;
			resolved_at: string | null;
			created_at: string;
			assignee: {
				reader: string;
				name: string;
				type: "agent" | "person";
				until: string | null;
			} | null;
			tags: Array<string>;
			priority: "high" | "low" | "normal" | "urgent";
			snoozed_until: string | null;
			first_reply_at: string | null;
			sla: {
				reply_due_at: string | null;
				resolve_due_at: string | null;
				breached: Array<"reply" | "resolve">;
			};
			csat:
				| {
						rating: null;
						comment: null;
						at: null;
						sent_at: string;
				  }
				| {
						rating: number;
						comment: string | null;
						at: string | null;
				  }
				| null;
			held: boolean;
			held_at: string | null;
			channel: "chat" | "email" | "telegram" | "whatsapp";
		};
	};
	"POST /conversations/{id}/reply": {
		query: Record<string, never>;
		body: ReplyRequest;
		answer:
			| {
					object: "reply";
					id: string;
					conversation_id: string;
					inbox_id: string | null;
					status: "sent";
					channel: "chat";
					from: null;
					to: Array<string>;
					cc: Array<unknown>;
					subject: string;
					text: string;
					html: null;
					author: {
						type: string;
						id: string | null;
						name: string | null;
					};
					sent_by: string | null;
					email_id: null;
					sent_at: string;
					created_at: string;
					updated_at: string;
					delivery: {
						state: "failed" | "sending" | "sent";
						error: string | null;
						at: string | null;
					} | null;
			  }
			| {
					scheduled_for: string | null;
					object: "draft" | "reply";
					id: string;
					conversation_id: string;
					inbox_id: string | null;
					status: string;
					from: string | null;
					to: Array<string>;
					cc: Array<string>;
					subject: string;
					text: string;
					html: string | null;
					attachments: Array<{
						id: string;
						filename: string;
						content_type: string | null;
						size: number;
						message_id?: string | null;
						attachment_id?: string | null;
					}>;
					author: {
						type: string;
						id: string | null;
						name: string;
					};
					sent_by: string | null;
					review: string | null;
					email_id: string | null;
					sent_at: string | null;
					created_at: string;
					updated_at: string;
			  };
	};
	"POST /conversations/{id}/drafts": {
		query: Record<string, never>;
		body: ReplyRequest;
		answer: Draft;
	};
	"POST /conversations/{id}/claim": {
		query: Record<string, never>;
		body: ClaimRequest;
		answer: {
			visitor?: {
				name: string | null;
				email: string | null;
				page_url: string | null;
				seen_at: string | null;
				verified: boolean;
				user_id: string | null;
				attributes: { [key: string]: boolean | number | string } | null;
				context: VisitorSessionContext | null;
			};
			object: "conversation";
			id: string;
			brand_id: string;
			inbox_id: string | null;
			subject: string;
			contact: string;
			status: "open" | "resolved";
			unread: boolean;
			messages: number;
			drafts: number;
			snippet: string | null;
			last_message_at: string;
			last_inbound_at: string | null;
			last_reply_at: string | null;
			replied_by: string | null;
			resolved_at: string | null;
			created_at: string;
			assignee: {
				reader: string;
				name: string;
				type: "agent" | "person";
				until: string | null;
			} | null;
			tags: Array<string>;
			priority: "high" | "low" | "normal" | "urgent";
			snoozed_until: string | null;
			first_reply_at: string | null;
			sla: {
				reply_due_at: string | null;
				resolve_due_at: string | null;
				breached: Array<"reply" | "resolve">;
			};
			csat:
				| {
						rating: null;
						comment: null;
						at: null;
						sent_at: string;
				  }
				| {
						rating: number;
						comment: string | null;
						at: string | null;
				  }
				| null;
			held: boolean;
			held_at: string | null;
			channel: "chat" | "email" | "telegram" | "whatsapp";
		};
	};
	"DELETE /conversations/{id}/claim": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			visitor?: {
				name: string | null;
				email: string | null;
				page_url: string | null;
				seen_at: string | null;
				verified: boolean;
				user_id: string | null;
				attributes: { [key: string]: boolean | number | string } | null;
				context: VisitorSessionContext | null;
			};
			object: "conversation";
			id: string;
			brand_id: string;
			inbox_id: string | null;
			subject: string;
			contact: string;
			status: "open" | "resolved";
			unread: boolean;
			messages: number;
			drafts: number;
			snippet: string | null;
			last_message_at: string;
			last_inbound_at: string | null;
			last_reply_at: string | null;
			replied_by: string | null;
			resolved_at: string | null;
			created_at: string;
			assignee: {
				reader: string;
				name: string;
				type: "agent" | "person";
				until: string | null;
			} | null;
			tags: Array<string>;
			priority: "high" | "low" | "normal" | "urgent";
			snoozed_until: string | null;
			first_reply_at: string | null;
			sla: {
				reply_due_at: string | null;
				resolve_due_at: string | null;
				breached: Array<"reply" | "resolve">;
			};
			csat:
				| {
						rating: null;
						comment: null;
						at: null;
						sent_at: string;
				  }
				| {
						rating: number;
						comment: string | null;
						at: string | null;
				  }
				| null;
			held: boolean;
			held_at: string | null;
			channel: "chat" | "email" | "telegram" | "whatsapp";
		};
	};
	"GET /conversations/{id}/notes": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			data: Array<Note>;
		};
	};
	"POST /conversations/{id}/notes": {
		query: Record<string, never>;
		body: NoteRequest;
		answer: Note;
	};
	"DELETE /conversations/{id}/notes/{note}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "note";
			id?: string;
			deleted: true;
		};
	};
	"GET /conversations/{id}/assignees": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			data: Array<
				| {
						reader: string;
						name: string;
						type: "agent";
				  }
				| {
						reader: string;
						name: string;
						type: "person";
				  }
			>;
		};
	};
	"PATCH /drafts/{id}": {
		query: Record<string, never>;
		body: ReplyRequest;
		answer: Draft;
	};
	"DELETE /drafts/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "draft";
			id?: string;
			deleted: true;
		};
	};
	"POST /drafts/{id}/send": {
		query: Record<string, never>;
		body: ReplyRequest;
		answer:
			| {
					object: "reply";
					id: string;
					conversation_id: string;
					inbox_id: string | null;
					status: "sent";
					channel: "chat";
					from: null;
					to: Array<string>;
					cc: Array<unknown>;
					subject: string;
					text: string;
					html: null;
					author: {
						type: string;
						id: string | null;
						name: string | null;
					};
					sent_by: string | null;
					email_id: null;
					sent_at: string;
					created_at: string;
					updated_at: string;
					delivery: {
						state: "failed" | "sending" | "sent";
						error: string | null;
						at: string | null;
					} | null;
			  }
			| {
					scheduled_for: string | null;
					object: "draft" | "reply";
					id: string;
					conversation_id: string;
					inbox_id: string | null;
					status: string;
					from: string | null;
					to: Array<string>;
					cc: Array<string>;
					subject: string;
					text: string;
					html: string | null;
					attachments: Array<{
						id: string;
						filename: string;
						content_type: string | null;
						size: number;
						message_id?: string | null;
						attachment_id?: string | null;
					}>;
					author: {
						type: string;
						id: string | null;
						name: string;
					};
					sent_by: string | null;
					review: string | null;
					email_id: string | null;
					sent_at: string | null;
					created_at: string;
					updated_at: string;
			  };
	};
	"POST /replies/{id}/unsend": {
		query: Record<string, never>;
		body: undefined;
		answer: Draft;
	};
	"GET /messages": {
		query: {
			inbox?: string;
			q?: string;
			from?: string;
			since?: string;
			has_attachments?: boolean;
			after?: string;
			limit?: number;
		};
		body: undefined;
		answer: {
			has_more: boolean;
			data: Array<{
				inbox_id: string | null;
				conversation_id: string | null;
				subject: string;
				html?: string | null;
				text?: string | null;
				headers?: { [key: string]: string } | null;
				reply_to: Array<string>;
				in_reply_to: string | null;
				actions: Array<string>;
				recipients: Array<string>;
				size: number;
				verdicts: {
					spam: string | null;
					virus: string | null;
					spf: string | null;
					dkim: string | null;
					dmarc: string | null;
				};
				in_reply_to_email_id: string | null;
				cc: Array<string>;
				bcc: Array<string>;
				message_id: string | null;
				spam: boolean;
				attachments: Array<{
					id: string;
					filename: string | null;
					content_type: string;
					content_disposition: string | null;
					content_id: string | null;
				}>;
				object: "email";
				id: string;
				brand_id: string;
				created_at: string;
				from: string;
				to: Array<string>;
			}>;
			object: "list";
		};
	};
	"GET /messages/search": {
		query: { q?: string; inbox?: string; after?: string; limit?: number };
		body: undefined;
		answer: {
			problems: Array<string>;
			indexing: number | null;
			has_more: boolean;
			data: Array<MessageHit>;
			object: "list";
		};
	};
	"GET /messages/wait": {
		query: { inbox?: string; since?: string; timeout?: number };
		body: undefined;
		answer: {
			object: "list";
			data: Array<{
				inbox_id: string | null;
				conversation_id: string | null;
				subject: string;
				html?: string | null;
				text?: string | null;
				headers?: { [key: string]: string } | null;
				reply_to: Array<string>;
				in_reply_to: string | null;
				actions: Array<string>;
				recipients: Array<string>;
				size: number;
				verdicts: {
					spam: string | null;
					virus: string | null;
					spf: string | null;
					dkim: string | null;
					dmarc: string | null;
				};
				in_reply_to_email_id: string | null;
				cc: Array<string>;
				bcc: Array<string>;
				message_id: string | null;
				spam: boolean;
				attachments: Array<{
					id: string;
					filename: string | null;
					content_type: string;
					content_disposition: string | null;
					content_id: string | null;
				}>;
				object: "email";
				id: string;
				brand_id: string;
				created_at: string;
				from: string;
				to: Array<string>;
			}>;
			since: string;
			next_since: string;
		};
	};
	"GET /messages/{id}": {
		query: { mark_read?: boolean };
		body: undefined;
		answer: Message;
	};
	"PATCH /messages/{id}": {
		query: Record<string, never>;
		body: UpdateMessageRequest;
		answer: {
			id: string;
			unread: boolean;
			object: "message";
		};
	};
	"GET /messages/{id}/attachments/{attachment}": {
		query: { content?: boolean };
		body: undefined;
		answer: {
			content_base64?: string | null;
			download_url: string;
			expires_at: string;
			id: string;
			filename: string | null;
			content_type: string;
			content_disposition: string | null;
			content_id: string | null;
			size: number;
			object: "attachment";
		};
	};
	"GET /saved-replies": {
		query: { inbox?: string };
		body: undefined;
		answer: {
			object: "list";
			data: Array<SavedReply>;
		};
	};
	"POST /saved-replies": {
		query: Record<string, never>;
		body: SavedReplyRequest;
		answer: SavedReply;
	};
	"GET /saved-replies/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: SavedReply;
	};
	"PATCH /saved-replies/{id}": {
		query: Record<string, never>;
		body: UpdateSavedReplyRequest;
		answer: SavedReply;
	};
	"DELETE /saved-replies/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "saved_reply";
			id: string;
			deleted: true;
		};
	};
	"GET /articles": {
		query: { q?: string };
		body: undefined;
		answer: {
			object: "list";
			data: Array<ArticleSummary>;
		};
	};
	"GET /articles/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: Article;
	};
	"GET /domains": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<{
				id: string;
				name: string;
				brand_id: string;
				purpose: string;
				paused: boolean;
				status: string;
				created_at: string;
				region: string;
			}>;
		};
	};
	"POST /domains": {
		query: Record<string, never>;
		body: DomainRequest;
		answer: Domain;
	};
	"GET /domains/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: Domain;
	};
	"PATCH /domains/{id}": {
		query: Record<string, never>;
		body: UpdateDomainRequest;
		answer: Domain;
	};
	"DELETE /domains/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "domain";
			id?: string;
			deleted: true;
		};
	};
	"POST /domains/{id}/verify": {
		query: Record<string, never>;
		body: undefined;
		answer: Domain;
	};
	"GET /domains/{id}/health": {
		query: Record<string, never>;
		body: undefined;
		answer: DomainHealth;
	};
	"POST /domains/{id}/health": {
		query: Record<string, never>;
		body: undefined;
		answer: DomainHealth;
	};
	"GET /webhooks": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Webhook>;
		};
	};
	"POST /webhooks": {
		query: Record<string, never>;
		body: WebhookRequest;
		answer: {
			secret: string;
			signing_secret: string;
			object: "webhook";
			organization_id: string;
			id: string;
			created_at: string;
			inbox_id: string | null;
			enabled: boolean;
			url: string;
			events: Array<
				| "email.bounced"
				| "email.clicked"
				| "email.complained"
				| "email.delivered"
				| "email.delivery_delayed"
				| "email.failed"
				| "email.opened"
				| "email.received"
				| "email.scheduled"
				| "email.sent"
				| "email.suppressed"
				| "email.unsubscribed"
				| "inbox.conversation.assigned"
				| "inbox.conversation.created"
				| "inbox.conversation.resolved"
				| "inbox.conversation.snoozed"
				| "inbox.conversation.tagged"
				| "inbox.conversation.woke"
				| "inbox.csat.received"
				| "inbox.draft.created"
				| "inbox.message.held"
				| "inbox.message.received"
				| "inbox.note.created"
				| "inbox.reply.sent"
				| "inbox.sla.breached"
				| "inbox.sla.warning"
			>;
			skip_stale_retries: boolean;
			endpoint: string;
			status: "disabled" | "enabled";
		};
	};
	"GET /webhooks/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: WebhookWithSecret;
	};
	"PATCH /webhooks/{id}": {
		query: Record<string, never>;
		body: UpdateWebhookRequest;
		answer: Webhook;
	};
	"DELETE /webhooks/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "webhook";
			id?: string;
			deleted: true;
		};
	};
	"POST /webhooks/{id}/replay_failed": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "webhook";
			id?: string;
			replayed: number;
		};
	};
	"GET /suppressions": {
		query: {
			reason?: string;
			origin?: string;
			brand?: string;
			search?: string;
			limit?: number;
			offset?: number;
			after?: string;
		};
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Suppression>;
		};
	};
	"POST /suppressions": {
		query: Record<string, never>;
		body: SuppressionRequest;
		answer: {
			object: "suppression";
			id: string;
			email: string;
			brand_id: string;
		};
	};
	"GET /suppressions/{email}": {
		query: { brand?: string };
		body: undefined;
		answer: Suppression;
	};
	"DELETE /suppressions/{email}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "suppression";
			id: string;
			email: string;
			deleted: true;
		};
	};
	"GET /unsubscribes": {
		query: { brand?: string; group?: string; search?: string; limit?: number; offset?: number };
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<Unsubscribe>;
		};
	};
	"POST /unsubscribes": {
		query: Record<string, never>;
		body: UnsubscribeRequest;
		answer: {
			object: "unsubscribe";
			email: string;
			group: string;
			brand_id: string;
		};
	};
	"DELETE /unsubscribes/{group}/{email}": {
		query: { brand?: string };
		body: undefined;
		answer: {
			object: "unsubscribe";
			email: string;
			group: string;
			deleted: true;
		};
	};
	"GET /recipients/{email}": {
		query: Record<string, never>;
		body: undefined;
		answer: Recipient;
	};
	"GET /firewall": {
		query: { brand?: string };
		body: undefined;
		answer: Firewall;
	};
	"PATCH /firewall": {
		query: Record<string, never>;
		body: FirewallRequest;
		answer: {
			block_disposable: boolean;
			block_free: boolean;
			block_plus: boolean;
			never: Array<string>;
			always: Array<string>;
			updated_at: string;
			object: "firewall";
			brand_id: string;
		};
	};
	"GET /brands": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			data: Array<Brand>;
		};
	};
	"POST /brands": {
		query: Record<string, never>;
		body: BrandRequest;
		answer: Brand;
	};
	"GET /brands/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: Brand;
	};
	"PATCH /brands/{id}": {
		query: Record<string, never>;
		body: UpdateBrandRequest;
		answer: Brand;
	};
	"DELETE /brands/{id}": {
		query: { move_domains_to?: string };
		body: DeleteBrandRequest;
		answer: {
			deleted: true;
			id: string;
			moved_to: string;
			domains: number;
			object: string;
		};
	};
	"GET /api-keys": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "list";
			has_more: boolean;
			data: Array<ApiKey>;
		};
	};
	"POST /api-keys": {
		query: Record<string, never>;
		body: ApiKeyRequest;
		answer: {
			id: string;
			token: string;
		};
	};
	"DELETE /api-keys/{id}": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "api_key";
			id?: string;
			deleted: true;
		};
	};
	"GET /status": {
		query: Record<string, never>;
		body: undefined;
		answer: {
			object: "status";
			can_send: boolean;
			brands: Array<{
				id: string;
				name: string;
				can_send: boolean;
				stopped:
					| {
							code: "brand_not_ready";
							by: null;
							reason: string | null;
					  }
					| {
							code: "brand_paused";
							by: string;
							reason: string | null;
					  }
					| null;
				domains: Array<{
					id: string;
					name: string;
					status: string;
					paused: {
						at: string;
						reason: string | null;
					} | null;
				}>;
			}>;
			webhooks_down: Array<{
				id: string;
				url: string;
				down_since: string | null;
			}>;
		};
	};
	"GET /stats": {
		query: { days?: number; brand?: string };
		body: undefined;
		answer: {
			by_provider: Array<{
				bounceRate: number;
				complaintRate: number;
				bounce: string;
				complaint: string;
				provider: string;
				sent: number;
				delivered: number;
				opened: number;
				human_opened: number;
				deliveryRate: number;
				openRate: number;
				humanOpenRate: number;
			}>;
			series: Array<{
				day: string;
				sent: number;
				delivered: number;
				bounced: number;
				soft_bounced: number;
				complained: number;
				opened: number;
				clicked: number;
				human_opened: number;
				human_clicked: number;
				failed: number;
				delayed: number;
				suppressed: number;
			}>;
			totals: Totals;
			health: {
				bounceRate: number;
				complaintRate: number;
				bounce: string;
				complaint: string;
			};
			object: "stats";
		};
	};
	"GET /archive": {
		query: { brand?: string; kind?: string; cursor?: string; limit?: number };
		body: undefined;
		answer: {
			object: "list";
			enabled: boolean;
			has_more: boolean;
			cursor: string | null;
			data: Array<ArchiveFile>;
		};
	};
	"GET /archive/file": {
		query: { key?: string; brand?: string };
		body: undefined;
		answer: ArrayBuffer;
	};
	"GET /openapi.json": {
		query: Record<string, never>;
		body: undefined;
		answer: { [key: string]: unknown };
	};
}
