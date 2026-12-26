/**
 * Mailroom's TypeScript SDK. No dependencies: Node 20+, Bun, Deno, Cloudflare Workers and
 * browsers.
 *
 *   import { Mailroom } from "./sdk";
 *   const mr = new Mailroom({ url: "https://mail.yourapp.com", apiKey: process.env.MAILROOM_API_KEY! });
 *   await mr.emails.send({ from: "hi@yourapp.com", to: "ana@acme.com", subject: "Welcome", html: "<p>Hi!</p>" });
 *
 * Types come from the API's OpenAPI spec (types.ts, made by `bun run api:generate`), so a path or
 * field the API doesn't have doesn't compile.
 */
import type {
	ApiKeyRequest,
	AutomationRequest,
	BrandRequest,
	BroadcastRequest,
	CheckEmailRequest,
	CompanyRequest,
	ContactRequest,
	DomainRequest,
	EventRequest,
	ImportContactsRequest,
	Operations,
	ReplyRequest,
	SegmentRequest,
	SendBroadcastRequest,
	SendEmailRequest,
	SuppressionRequest,
	TemplateRequest,
	TopicRequest,
	UpdateAutomationRequest,
	UpdateBroadcastRequest,
	UpdateCompanyRequest,
	UpdateContactRequest,
	UpdateConversationRequest,
	UpdateDomainRequest,
	UpdateSegmentRequest,
	UpdateTemplateRequest,
	UpdateTopicRequest,
	UpdateWebhookRequest,
	WebhookPayload,
	WebhookRequest,
} from "./types.js";

export type * from "./types.js";

export interface MailroomOptions {
	/** Base URL of your Mailroom deployment, e.g. https://mail.yourapp.com */
	url: string;
	/** Organization API key (mr_…) */
	apiKey: string;
	/** The brand everything is for (its id, slug or external id), unless a call names another. */
	brand?: string;
	/** Another fetch: a proxy, or a fake in tests. */
	fetch?: typeof globalThis.fetch;
	/**
	 * Gives up on a request after this many milliseconds (default: never). A send that timed out
	 * may still have gone out: retry it with the same `idempotencyKey`.
	 */
	timeoutMs?: number;
}

/** A file: its bytes (or base64), or a `path` Mailroom downloads it from. */
export interface Attachment {
	filename: string;
	content?: string | Uint8Array | ArrayBuffer;
	path?: string;
	content_type?: string;
	/** Shows an image in the HTML: `<img src="cid:logo">` for content_id "logo". */
	content_id?: string;
}

export interface SendEmailInput extends Omit<SendEmailRequest, "attachments"> {
	attachments?: Attachment[];
	/** Makes a retry safe: the same key within 24 hours answers the first email's id. */
	idempotencyKey?: string;
}
export type UpsertContactInput = ContactRequest;
export type UpsertCompanyInput = CompanyRequest;

type Answer<K extends keyof Operations> = Operations[K]["answer"];
type Query<K extends keyof Operations> = Operations[K]["query"];
/** What `sandbox: true` answers: who would have got it. */
export type SandboxResult = Extract<Answer<"POST /emails">, { object: "sandbox" }>;

/** An error the API answered. `code` is its name (`validation_error`), for code to check. */
export class MailroomError extends Error {
	status: number;
	code: string;
	/** Seconds to wait before trying again, on a 429. */
	retryAfter?: number;
	constructor(status: number, code: string, message: string, retryAfter?: number) {
		super(message);
		this.name = "MailroomError";
		this.status = status;
		this.code = code;
		if (retryAfter !== undefined) this.retryAfter = retryAfter;
	}
}

type Params = Record<string, string>;
type QueryValues = Record<string, string | number | boolean | string[] | undefined>;

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_UNSAFE_RE = /[\r\n\0]/;

function assertSafeHeaderValue(name: string, value: string) {
	if (!HEADER_NAME_RE.test(name)) throw new TypeError(`Invalid header name: ${name}`);
	if (HEADER_UNSAFE_RE.test(String(value).trim()))
		throw new TypeError(`Header "${name}" contains illegal control characters`);
}

function parseRetryAfter(raw: string | null): number | undefined {
	if (!raw) return undefined;
	const secs = Number(raw);
	if (Number.isFinite(secs) && secs > 0) return secs;
	const at = Date.parse(raw);
	if (Number.isFinite(at)) {
		const diff = Math.ceil((at - Date.now()) / 1000);
		return diff > 0 ? diff : undefined;
	}
	return undefined;
}

function summarizeNonJsonError(text: string, status: number, statusText: string): string {
	const trimmed = text.trim();
	const fallback = statusText || `HTTP ${status}`;
	if (!trimmed) return fallback;
	if (/^<!doctype\s+html\b|^<html\b/i.test(trimmed)) {
		const title = /<title[^>]*>([^<]+)<\/title>/i.exec(trimmed)?.[1]?.trim();
		return title ? `${fallback}: ${title.slice(0, 120)}` : fallback;
	}
	return trimmed.slice(0, 500);
}

function makeSignal(timeoutMs: number, caller?: AbortSignal): AbortSignal | undefined {
	const hasTimeout =
		timeoutMs > 0 &&
		typeof AbortSignal !== "undefined" &&
		typeof AbortSignal.timeout === "function";
	if (!hasTimeout) return caller;
	const timer = AbortSignal.timeout(timeoutMs);
	if (!caller) return timer;
	if (typeof AbortSignal.any === "function") return AbortSignal.any([caller, timer]);
	return caller;
}

function base64(content: Uint8Array | ArrayBuffer) {
	const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
	let text = "";
	// In parts: a big file's bytes are too many arguments for one call.
	for (let i = 0; i < bytes.length; i += 0x8000)
		text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(text);
}

export class Mailroom {
	private baseUrl: string;
	private apiKey: string;
	private brand?: string;
	private fetcher: typeof globalThis.fetch;
	private timeoutMs: number;

	constructor(options: MailroomOptions) {
		// A key read from a file often ends in a newline, which fetch trims off the header.
		if (HEADER_UNSAFE_RE.test(String(options.apiKey).trim()))
			throw new TypeError("Mailroom apiKey contains illegal control characters");
		this.baseUrl = options.url.replace(/\/+$/, "");
		this.apiKey = options.apiKey;
		this.brand = options.brand;
		this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
		this.timeoutMs = options.timeoutMs ?? 0;
	}

	/** Any path of the API, untyped. `call` is the typed one. */
	async request<T = unknown>(
		method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
		path: string,
		opts: {
			body?: unknown;
			query?: QueryValues;
			headers?: Record<string, string>;
			signal?: AbortSignal;
		} = {},
	): Promise<T> {
		if (opts.headers) {
			for (const [k, v] of Object.entries(opts.headers)) assertSafeHeaderValue(k, v);
		}
		const url = new URL(`${this.baseUrl}/api${path.startsWith("/") ? path : `/${path}`}`);
		// A call that names its own brand is for that one, in the URL too.
		const named = (opts.body as { brand?: unknown } | undefined)?.brand;
		const brand = typeof named === "string" ? named : this.brand;
		const query: QueryValues = { ...(brand ? { brand } : {}), ...opts.query };
		for (const [k, v] of Object.entries(query)) {
			if (Array.isArray(v)) for (const one of v) url.searchParams.append(k, one);
			else if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
		}
		const raw = opts.body instanceof Uint8Array;
		const signal = makeSignal(this.timeoutMs, opts.signal);
		const res = await this.fetcher(url.toString(), {
			method,
			headers: {
				authorization: `Bearer ${this.apiKey}`,
				...(opts.body !== undefined
					? { "content-type": raw ? "message/rfc822" : "application/json" }
					: {}),
				...opts.headers,
			},
			...(opts.body !== undefined
				? { body: raw ? (opts.body as unknown as BodyInit) : JSON.stringify(opts.body) }
				: {}),
			...(signal ? { signal } : {}),
		});
		if (res.ok && res.headers.get("content-type")?.includes("gzip"))
			return (await res.arrayBuffer()) as T;
		const text = await res.text();
		let data: Record<string, unknown> | null = null;
		let isJson = false;
		try {
			const parsed: unknown = text ? JSON.parse(text) : null;
			isJson = true;
			data =
				parsed && typeof parsed === "object" && !Array.isArray(parsed)
					? (parsed as Record<string, unknown>)
					: (parsed as Record<string, unknown> | null);
		} catch {
			data = null;
		}
		if (!res.ok) {
			const errObj = data && typeof data === "object" && !Array.isArray(data) ? data : null;
			const message =
				isJson && errObj?.message != null
					? String(errObj.message)
					: summarizeNonJsonError(text, res.status, res.statusText);
			throw new MailroomError(
				res.status,
				String(errObj?.name ?? "api_error"),
				message,
				parseRetryAfter(res.headers.get("retry-after")),
			);
		}
		return (isJson ? data : { message: text }) as T;
	}

	/**
	 * Any operation of the API, typed: `mr.call("GET /inboxes/{id}", { params: { id } })`. The
	 * methods below are this, named.
	 */
	call<K extends keyof Operations & string>(
		operation: K,
		opts: {
			params?: Params;
			query?: Query<K>;
			body?: Operations[K]["body"];
			headers?: Record<string, string>;
			signal?: AbortSignal;
		} = {},
	): Promise<Answer<K>> {
		const [method, path] = operation.split(" ") as ["GET", string];
		const filled = path.replace(/\{(\w+)\}/g, (_all, name: string) => {
			const value = opts.params?.[name];
			// An empty or dot-segment id would reach another path (the list, or a parent route).
			if (!value || value === "." || value === ".." || HEADER_UNSAFE_RE.test(value))
				throw new TypeError(`${operation}: ${name} is invalid`);
			return encodeURIComponent(value);
		});
		return this.request<Answer<K>>(method, filled, {
			body: opts.body,
			query: opts.query as QueryValues | undefined,
			headers: opts.headers,
			signal: opts.signal,
		});
	}

	/** The body with the client's brand, unless it names one. */
	private branded<T extends { brand?: string }>(body: T): T {
		return this.brand && !body.brand ? { ...body, brand: this.brand } : body;
	}

	private email(input: SendEmailInput): SendEmailRequest {
		const { idempotencyKey: _key, attachments, ...email } = input;
		return this.branded({
			...email,
			...(attachments
				? {
						attachments: attachments.map(({ content, ...a }) => ({
							...a,
							...(content === undefined
								? {}
								: {
										content:
											typeof content === "string" ? content : base64(content),
									}),
						})),
					}
				: {}),
		});
	}

	readonly emails = {
		/** Sends an email now, or at `scheduled_at`. */
		send: <T extends SendEmailInput>(input: T) =>
			this.call("POST /emails", {
				body: this.email(input),
				headers: input.idempotencyKey
					? { "Idempotency-Key": input.idempotencyKey }
					: undefined,
			}) as Promise<T extends { sandbox: true } ? SandboxResult : { id: string }>,
		/** Up to 100 emails, without attachments or `scheduled_at`. One key covers them all. */
		batch: (emails: SendEmailInput[], opts: { idempotencyKey?: string } = {}) =>
			this.call("POST /emails/batch", {
				body: emails.map((e) => this.email(e)),
				headers: opts.idempotencyKey
					? { "Idempotency-Key": opts.idempotencyKey }
					: undefined,
			}),
		list: (query?: Query<"GET /emails">) => this.call("GET /emails", { query }),
		get: (id: string) => this.call("GET /emails/{id}", { params: { id } }),
		/** Moves a scheduled email to another time: ISO 8601, or "in 1 hour". */
		reschedule: (id: string, scheduled_at: string) =>
			this.call("PATCH /emails/{id}", { params: { id }, body: { scheduled_at } }),
		cancel: (id: string) => this.call("POST /emails/{id}/cancel", { params: { id } }),
		/** What could hurt it: Gmail clipping, image-only bodies, URL shorteners and more. */
		check: (body: CheckEmailRequest) => this.call("POST /emails/check", { body }),
	};

	readonly received = {
		list: (query?: Query<"GET /emails/receiving">) =>
			this.call("GET /emails/receiving", { query }),
		get: (id: string) => this.call("GET /emails/receiving/{id}", { params: { id } }),
		attachments: (id: string) =>
			this.call("GET /emails/receiving/{id}/attachments", { params: { id } }),
	};

	readonly templates = {
		list: () => this.call("GET /templates"),
		get: (idOrAlias: string) => this.call("GET /templates/{id}", { params: { id: idOrAlias } }),
		create: (body: TemplateRequest) => this.call("POST /templates", { body }),
		update: (id: string, body: UpdateTemplateRequest) =>
			this.call("PATCH /templates/{id}", { params: { id }, body }),
		publish: (id: string) => this.call("POST /templates/{id}/publish", { params: { id } }),
		duplicate: (id: string) => this.call("POST /templates/{id}/duplicate", { params: { id } }),
		delete: (id: string) => this.call("DELETE /templates/{id}", { params: { id } }),
	};

	readonly contacts = {
		list: (query?: Query<"GET /contacts">) => this.call("GET /contacts", { query }),
		/** Adds a contact, or updates the one with that address. */
		upsert: (body: UpsertContactInput) =>
			this.call("POST /contacts", { body: this.branded(body) }),
		get: (idOrEmail: string) => this.call("GET /contacts/{id}", { params: { id: idOrEmail } }),
		update: (idOrEmail: string, body: UpdateContactRequest) =>
			this.call("PATCH /contacts/{id}", { params: { id: idOrEmail }, body }),
		delete: (idOrEmail: string) =>
			this.call("DELETE /contacts/{id}", { params: { id: idOrEmail } }),
		/** Up to 1,000 at a time. */
		import: (body: ImportContactsRequest) =>
			this.call("POST /contacts/import", { body: this.branded(body) }),
		addToSegment: (idOrEmail: string, segment: string) =>
			this.call("POST /contacts/{id}/segments/{segment}", {
				params: { id: idOrEmail, segment },
			}),
		removeFromSegment: (idOrEmail: string, segment: string) =>
			this.call("DELETE /contacts/{id}/segments/{segment}", {
				params: { id: idOrEmail, segment },
			}),
		topics: (idOrEmail: string) =>
			this.call("GET /contacts/{id}/topics", { params: { id: idOrEmail } }),
		setTopics: (idOrEmail: string, body: Operations["PATCH /contacts/{id}/topics"]["body"]) =>
			this.call("PATCH /contacts/{id}/topics", { params: { id: idOrEmail }, body }),
	};

	readonly segments = {
		list: () => this.call("GET /segments"),
		get: (id: string) => this.call("GET /segments/{id}", { params: { id } }),
		create: (body: SegmentRequest) => this.call("POST /segments", { body: this.branded(body) }),
		update: (id: string, body: UpdateSegmentRequest) =>
			this.call("PATCH /segments/{id}", { params: { id }, body }),
		delete: (id: string) => this.call("DELETE /segments/{id}", { params: { id } }),
	};

	readonly topics = {
		list: () => this.call("GET /topics"),
		get: (id: string) => this.call("GET /topics/{id}", { params: { id } }),
		create: (body: TopicRequest) => this.call("POST /topics", { body: this.branded(body) }),
		update: (id: string, body: UpdateTopicRequest) =>
			this.call("PATCH /topics/{id}", { params: { id }, body }),
		delete: (id: string) => this.call("DELETE /topics/{id}", { params: { id } }),
	};

	readonly companies = {
		list: (query?: Query<"GET /companies">) => this.call("GET /companies", { query }),
		/** Adds a company, or updates the one with that domain. */
		upsert: (body: UpsertCompanyInput) =>
			this.call("POST /companies", { body: this.branded(body) }),
		get: (id: string) => this.call("GET /companies/{id}", { params: { id } }),
		update: (id: string, body: UpdateCompanyRequest) =>
			this.call("PATCH /companies/{id}", { params: { id }, body }),
		delete: (id: string) => this.call("DELETE /companies/{id}", { params: { id } }),
	};

	readonly events = {
		/** Something a contact did. Automations listening for it start. */
		track: (body: EventRequest) => this.call("POST /events", { body: this.branded(body) }),
	};

	readonly broadcasts = {
		list: (query?: Query<"GET /broadcasts">) => this.call("GET /broadcasts", { query }),
		get: (id: string) => this.call("GET /broadcasts/{id}", { params: { id } }),
		create: (body: BroadcastRequest) =>
			this.call("POST /broadcasts", { body: this.branded(body) }),
		update: (id: string, body: UpdateBroadcastRequest) =>
			this.call("PATCH /broadcasts/{id}", { params: { id }, body }),
		/** Now, or at `scheduled_at`. */
		send: (id: string, body: SendBroadcastRequest = {}) =>
			this.call("POST /broadcasts/{id}/send", { params: { id }, body }),
		cancel: (id: string) => this.call("POST /broadcasts/{id}/cancel", { params: { id } }),
		delete: (id: string) => this.call("DELETE /broadcasts/{id}", { params: { id } }),
	};

	readonly automations = {
		list: () => this.call("GET /automations"),
		get: (id: string) => this.call("GET /automations/{id}", { params: { id } }),
		create: (body: AutomationRequest) =>
			this.call("POST /automations", { body: this.branded(body) }),
		update: (id: string, body: UpdateAutomationRequest) =>
			this.call("PATCH /automations/{id}", { params: { id }, body }),
		runs: (id: string) => this.call("GET /automations/{id}/runs", { params: { id } }),
		delete: (id: string) => this.call("DELETE /automations/{id}", { params: { id } }),
	};

	readonly inbox = {
		listConversations: (query?: Query<"GET /conversations">) =>
			this.call("GET /conversations", { query }),
		getConversation: (id: string, query?: Query<"GET /conversations/{id}">) =>
			this.call("GET /conversations/{id}", { params: { id }, query }),
		updateConversation: (id: string, body: UpdateConversationRequest) =>
			this.call("PATCH /conversations/{id}", { params: { id }, body }),
		reply: (id: string, input: ReplyRequest & { idempotencyKey?: string }) => {
			const { idempotencyKey, ...body } = input;
			return this.call("POST /conversations/{id}/reply", {
				params: { id },
				body,
				headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
			});
		},
	};

	readonly domains = {
		list: () => this.call("GET /domains"),
		get: (id: string) => this.call("GET /domains/{id}", { params: { id } }),
		/** Adds a domain. Create the DNS `records` it answers, then `verify` it. */
		create: (body: DomainRequest) => this.call("POST /domains", { body: this.branded(body) }),
		update: (id: string, body: UpdateDomainRequest) =>
			this.call("PATCH /domains/{id}", { params: { id }, body }),
		verify: (id: string) => this.call("POST /domains/{id}/verify", { params: { id } }),
		health: (id: string) => this.call("GET /domains/{id}/health", { params: { id } }),
		delete: (id: string) => this.call("DELETE /domains/{id}", { params: { id } }),
	};

	readonly webhooks = {
		list: () => this.call("GET /webhooks"),
		get: (id: string) => this.call("GET /webhooks/{id}", { params: { id } }),
		/** Adds a webhook. Keep the `signing_secret` it answers, to verify what arrives. */
		create: (body: WebhookRequest) => this.call("POST /webhooks", { body }),
		update: (id: string, body: UpdateWebhookRequest) =>
			this.call("PATCH /webhooks/{id}", { params: { id }, body }),
		/** Sends again what it gave up on in the last 7 days. */
		replayFailed: (id: string) =>
			this.call("POST /webhooks/{id}/replay_failed", { params: { id } }),
		delete: (id: string) => this.call("DELETE /webhooks/{id}", { params: { id } }),
		/** The same as `verifyWebhook`. */
		verify: (input: VerifyWebhookInput) => verifyWebhook(input),
	};

	readonly suppressions = {
		list: (query?: Query<"GET /suppressions">) => this.call("GET /suppressions", { query }),
		get: (email: string) => this.call("GET /suppressions/{email}", { params: { email } }),
		add: (body: SuppressionRequest) =>
			this.call("POST /suppressions", { body: this.branded(body) }),
		/** Sends to the address again. */
		remove: (email: string) => this.call("DELETE /suppressions/{email}", { params: { email } }),
	};

	readonly apiKeys = {
		list: () => this.call("GET /api-keys"),
		/** The `token` is answered only now. */
		create: (body: ApiKeyRequest) => this.call("POST /api-keys", { body }),
		delete: (id: string) => this.call("DELETE /api-keys/{id}", { params: { id } }),
	};

	readonly brands = {
		list: () => this.call("GET /brands"),
		get: (id: string) => this.call("GET /brands/{id}", { params: { id } }),
		create: (body: BrandRequest) => this.call("POST /brands", { body }),
	};

	readonly status = {
		get: () => this.call("GET /status"),
		stats: (days = 30) => this.call("GET /stats", { query: { days } }),
	};
}

// ── Webhooks ─────────────────────────────────────────────────────────────────

export interface VerifyWebhookInput {
	/** The request's body as it came, before JSON.parse: one changed space breaks the signature. */
	payload: string;
	/** The request's headers: a `Headers`, or an object (Node's `req.headers`). */
	headers: Headers | Record<string, string | string[] | undefined>;
	/** The webhook's signing secret (whsec_…). */
	secret: string;
	/** Seconds its time may be off, so an old delivery can't be sent again. 300 by default. */
	tolerance?: number;
}

/** What didn't match. Answer 400 and do nothing with the event. */
export class WebhookVerificationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WebhookVerificationError";
	}
}

/**
 * Checks that a webhook came from your Mailroom and answers its event. Throws a
 * WebhookVerificationError when it didn't.
 *
 *   const event = await verifyWebhook({ payload: await request.text(), headers: request.headers, secret });
 */
export async function verifyWebhook({
	payload,
	headers,
	secret,
	tolerance = 300,
}: VerifyWebhookInput): Promise<WebhookPayload> {
	const header = (name: string) => {
		if (typeof (headers as Headers).get === "function")
			return (headers as Headers).get(name) ?? undefined;
		const all = headers as Record<string, string | string[] | undefined>;
		const matchedKey = Object.hasOwn(all, name)
			? name
			: Object.keys(all).find((k) => k.toLowerCase() === name);
		const found = matchedKey ? all[matchedKey] : undefined;
		return Array.isArray(found) ? found[0] : found;
	};
	const id = header("webhook-id") ?? header("svix-id");
	const timestamp = header("webhook-timestamp") ?? header("svix-timestamp");
	const signature = header("webhook-signature") ?? header("svix-signature");
	if (!id || !timestamp || !signature)
		throw new WebhookVerificationError("The webhook's signature headers are missing");
	const age = Math.abs(Date.now() / 1000 - Number(timestamp));
	if (!(age <= tolerance))
		throw new WebhookVerificationError("The webhook's timestamp is too old or too new");
	const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
	let secretBytes: Uint8Array<ArrayBuffer>;
	try {
		secretBytes = bytes(secret.replace(/^whsec_/, ""));
	} catch {
		throw new WebhookVerificationError("The webhook's signing secret is not valid base64");
	}
	if (secretBytes.length === 0)
		throw new WebhookVerificationError("The webhook's signing secret is empty");
	const key = await crypto.subtle.importKey(
		"raw",
		secretBytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const signed = new TextEncoder().encode(`${id}.${timestamp}.${payload}`);
	// Several signatures, separated by spaces, while a secret is being changed.
	for (const part of signature.split(" ")) {
		const [version, value] = part.split(",");
		if (version !== "v1" || !value) continue;
		let given: Uint8Array<ArrayBuffer>;
		try {
			given = bytes(value);
		} catch {
			continue;
		}
		// subtle.verify compares in constant time.
		if (await crypto.subtle.verify("HMAC", key, given, signed)) {
			try {
				return JSON.parse(payload) as WebhookPayload;
			} catch {
				throw new WebhookVerificationError("The webhook's payload is not valid JSON");
			}
		}
	}
	throw new WebhookVerificationError("The webhook's signature doesn't match");
}
