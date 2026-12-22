import { z } from "zod";
import { API_ALIASES, API_GROUPS, type ApiOperation } from "../lib/api-operations";
import { EMAIL_FILTERS } from "../lib/email-status";
import { PROVIDERS } from "../lib/providers";
import { ARCHIVE_KINDS } from "./archive";
import { PRIORITIES } from "./inbox-workflow";
import { API_BODIES, BODY_OF, type BodyName, PARTIAL } from "./openapi-bodies";
import generated from "./openapi-responses.json";
import { SUPPRESSION_REASONS } from "./queries";
import { WEBHOOK_EVENTS } from "./webhooks";

/**
 * The OpenAPI 3.1 specification of the HTTP API, public at GET /api/openapi.json. Nothing in it
 * is written twice: operations come from src/lib/api-operations.ts, bodies from the handlers' own
 * Zod schemas (openapi-bodies.ts), answers and query parameters from the handlers' types
 * (openapi-responses.json, made by `bun run api:generate`). test/openapi.test.ts fails when a
 * route and the spec disagree.
 */

export type JsonSchema = {
	$ref?: string;
	type?: string | string[];
	description?: string;
	enum?: unknown[];
	const?: unknown;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	items?: JsonSchema;
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
	allOf?: JsonSchema[];
	additionalProperties?: JsonSchema | boolean;
	[key: string]: unknown;
};

export interface OpenApiParameter {
	name: string;
	in: "query" | "path" | "header";
	required?: boolean;
	description?: string;
	schema: JsonSchema;
	explode?: boolean;
	style?: string;
}

export interface OpenApiOperation {
	operationId: string;
	summary: string;
	description?: string;
	tags: string[];
	deprecated?: boolean;
	security: Record<string, string[]>[];
	parameters?: OpenApiParameter[];
	requestBody?: {
		required: boolean;
		content: Record<string, { schema: JsonSchema; example?: unknown }>;
	};
	responses: Record<
		string,
		{ description?: string; content?: Record<string, { schema: JsonSchema }>; $ref?: string }
	>;
}

type Generated = {
	components: Record<string, JsonSchema>;
	operations: Record<
		string,
		{
			full: boolean;
			query: Record<string, string>;
			responses: Record<string, JsonSchema>;
		}
	>;
};
const GENERATED = generated as unknown as Generated;

const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

const SEARCH_TEXT =
	'Words anyone wrote, `"exact phrases"` and operators: `from:`, `to:`, `tag:`, `inbox:`, `is:open`, `is:snoozed`, `is:resolved`, `is:unread`, `assigned:me`, `assigned:nobody`, `after:2026-03-01`, `before:2026-04-01`, `has:attachment`.';

/** Query parameters by name; `<operation> <name>` overrides one. */
const QUERY: Record<string, string> = {
	brand: "Only this brand: its id, slug or external id.",
	after: "The id of the last item you have: answers the older ones after it.",
	before: "The id of the first item you have: answers the newer ones before it. Not with `after`.",
	limit: "How many to answer.",
	offset: "How many to skip.",
	search: "Text to look for.",
	q: "Text to look for.",
	status: `One of ${EMAIL_FILTERS.map((s) => `\`${s}\``).join(", ")}.`,
	provider: `The recipient's mailbox provider: ${PROVIDERS.map((s) => `\`${s}\``).join(", ")}.`,
	day: "Only this day (`2026-05-31`).",
	domain: "Only this domain.",
	tag: "Only with this tag.",
	unsubscribed: "`true` or `false`.",
	segment_id: "Only this segment's.",
	audience_id: "Resend's older name for `segment_id`.",
	event: "Only this event.",
	reason: `Why: ${SUPPRESSION_REASONS.map((s) => `\`${s}\``).join(", ")}.`,
	origin: "Resend's name for `reason`.",
	group: "Only this unsubscribe group.",
	plan: "Only companies on this plan.",
	days: "How many days back, up to 90. 30 by default.",
	kind: `What it holds: ${ARCHIVE_KINDS.map((s) => `\`${s}\``).join(", ")}.`,
	cursor: "The `cursor` of the page before.",
	key: "The file's `key`.",
	move_domains_to: "The brand that gets its domains.",
	inbox: "An inbox's id or address.",
	unread: "Only those you haven't read, or have.",
	assignee: "`me`, `none`, `anyone` or an assignee's id.",
	priority: `One of ${PRIORITIES.map((s) => `\`${s}\``).join(", ")}.`,
	sla: "`due` or `breached`.",
	held: "Only those with mail held for a person, or without.",
	html: "Answer the messages' HTML too.",
	mark_read: "Mark it read for you.",
	full: "Answer the messages whole, without cutting quoted text.",
	since: "Only after this ISO 8601 time.",
	timeout: "Seconds to wait, up to 25. 20 by default.",
	from: "Only from this sender.",
	to: "The end.",
	has_attachments: "Only with attachments, or without.",
	content: "Answer the file's bytes in base64 too, up to 2 MB.",
	"GET /inboxes/report from": "The first day (`2026-05-01`).",
	"GET /inboxes/report to": "The last day (`2026-05-31`).",
	"GET /conversations status": "`open` (the default), `snoozed`, `resolved` or `all`.",
	"GET /inboxes/{id}/conversations status":
		"`open` (the default), `snoozed`, `resolved` or `all`.",
	"GET /conversations search": SEARCH_TEXT,
	"GET /inboxes/{id}/conversations search": SEARCH_TEXT,
	"GET /messages q": SEARCH_TEXT,
	"GET /messages/search q": SEARCH_TEXT,
	"GET /contacts/{id}/events before": "Only those before this time: the page's `next`.",
	"GET /contacts/{id}/timeline before": "Only what's before this time: the page's `next`.",
	"GET /conversations/{id} before": "Only messages before this time, for older pages.",
	"GET /inboxes/{id}/activity before": "Only what's before this time.",
	"GET /emails/receiving domain":
		"Only mail to this domain, or `mailroom` for Mailroom addresses.",
	"POST /emails/receiving to": "An envelope recipient. Repeat it for more, up to 50.",
	"POST /emails/receiving from": "The envelope sender.",
	"POST /emails/receiving spf": "The receiver's SPF result: `PASS`, `FAIL`…",
	"POST /emails/receiving dkim": "The receiver's DKIM result.",
	"POST /emails/receiving dmarc": "The receiver's DMARC result.",
	"POST /emails/receiving spam": "The receiver's spam verdict.",
	"DELETE /suppressions/{email} brand": "Only off this brand's list. Every brand's by default.",
	"DELETE /unsubscribes/{group}/{email} brand": "Only for this brand. Every brand by default.",
};
const OF_BRAND = "The brand it's for: its id, slug or external id.";
/** Lists that only go on to older items: they refuse `before`. */
const NO_BEFORE = new Set(["GET /emails/receiving", "GET /suppressions"]);

/** Path parameters that aren't just the thing's id. */
const PATH: Record<string, string> = {
	email: "An email address.",
	group: "The unsubscribe group.",
	segment: "The segment's id.",
	attachment: "The attachment's id.",
	note: "The note's id.",
	rule: "The rule's id.",
	cid: "The credential's id.",
	"/contacts/{id}": "The contact's id or email address.",
	"/templates/{id}": "The template's id or alias.",
	"/brands/{id}": "The brand's id, slug or external id.",
	"/inboxes/{id}": "The inbox's id or address.",
};

const ERRORS: Record<string, string> = {
	Unauthorized: "No API key, one that doesn't work, or one that may not do this.",
	NotFound: "There's no such thing in this organization.",
	Conflict: "It can't be done as things are now. `name` says why.",
	Invalid: "Something in the request isn't right. `message` names the field.",
	RateLimited: "Too many requests. Try again after `retry-after` seconds.",
};
const ERROR_STATUS = {
	Unauthorized: 401,
	NotFound: 404,
	Conflict: 409,
	Invalid: 422,
	RateLimited: 429,
};

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** A JSON schema from Zod as the spec shows it: without its own $schema, or a camelCase twin. */
function tidy(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(tidy);
	if (!node || typeof node !== "object") return node;
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
		if (k === "$schema" || k === "$id" || k === "~standard") continue;
		if (k === "properties") {
			const props = v as Record<string, unknown>;
			// replyTo and reply_to are the same field; the spec names one.
			out.properties = Object.fromEntries(
				Object.entries(props)
					.filter(([name]) => name === snake(name) || !(snake(name) in props))
					.map(([name, s]) => [name, tidy(s)]),
			);
			continue;
		}
		// Zod's guard for integers says nothing to a reader.
		if (
			(k === "minimum" || k === "maximum") &&
			Math.abs(v as number) >= Number.MAX_SAFE_INTEGER
		)
			continue;
		out[k] = tidy(v);
	}
	return out;
}

let bodies: Record<string, JsonSchema> | null = null;

/** Every request body as a named schema. */
export function bodySchemas(): Record<string, JsonSchema> {
	if (bodies) return bodies;
	const registry = z.registry<{ id: string }>();
	for (const [id, b] of Object.entries(API_BODIES)) registry.add(b.schema, { id });
	const { schemas } = z.toJSONSchema(registry, {
		io: "input",
		unrepresentable: "any",
		uri: (id) => `#/components/schemas/${id}`,
	});
	const out: Record<string, JsonSchema> = {};
	for (const [name, raw] of Object.entries(schemas)) out[name] = tidy(raw) as JsonSchema;
	for (const [name, b] of Object.entries(API_BODIES)) {
		const s = out[name] as JsonSchema;
		if (b.required) s.required = b.required;
		if (s.properties) {
			delete s.properties.template_id;
			for (const [field, text] of Object.entries(b.help ?? {})) {
				const p = s.properties[field];
				if (!p) throw new Error(`${name} has no field ${field}`);
				p.description = text;
			}
		}
	}
	bodies = out;
	return out;
}

const pathParameter = (path: string, name: string): OpenApiParameter => {
	const first = /^\/[a-z-]+\/\{id\}/.exec(path)?.[0] ?? "";
	return {
		name,
		in: "path",
		required: true,
		description: (name === "id" && PATH[first]) || PATH[name] || "Its id.",
		schema: { type: "string" },
	};
};

function queryParameter(key: string, name: string, type: string): OpenApiParameter {
	const description =
		QUERY[`${key} ${name}`] ??
		(name === "brand" && !key.startsWith("GET ") ? OF_BRAND : QUERY[name]);
	if (!description) throw new Error(`${key}: no description for ?${name}=`);
	return {
		name,
		in: "query",
		description,
		...(key === "POST /emails/receiving" && name === "to" ? { required: true } : {}),
		schema: type === "array" ? { type: "array", items: { type: "string" } } : { type },
	};
}

/** The agent's credential works on these; the rest need an API key. */
const forAgents = (key: string) => {
	const path = key.split(" ")[1] ?? "";
	if (/^\/(conversations|messages|drafts|replies|articles)(\/|$)/.test(path)) return true;
	if (/^GET \/saved-replies/.test(key)) return true;
	return [
		"GET /inboxes",
		"GET /inboxes/{id}",
		"GET /inboxes/{id}/conversations",
		"GET /inboxes/{id}/activity",
	].includes(key);
};

const IDEMPOTENT =
	/^POST \/(emails(\/batch)?|conversations\/\{id\}\/(reply|drafts|notes)|drafts\/\{id\}\/send)$/;

function operationOf(op: ApiOperation, group: string): OpenApiOperation {
	const { key } = op;
	if (key === "GET /openapi.json")
		return {
			operationId: op.id,
			summary: op.summary,
			description: op.about,
			tags: [group],
			security: [],
			responses: {
				"200": {
					description: "OK",
					content: { "application/json": { schema: { type: "object" } } },
				},
			},
		};
	const made = GENERATED.operations[key];
	if (!made) throw new Error(`${key} isn't in openapi-responses.json: run bun run api:generate`);
	const names = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
	const parameters = [
		...names.map((n) => pathParameter(op.path, n)),
		...Object.entries(made.query)
			.filter(([n]) => !(n === "before" && NO_BEFORE.has(key)))
			.map(([n, t]) => queryParameter(key, n, t)),
		...(IDEMPOTENT.test(key)
			? [
					{
						name: "Idempotency-Key",
						in: "header" as const,
						description:
							"Any text of yours that names this request. The same one again answers what the first did.",
						schema: { type: "string" },
					},
				]
			: []),
	];
	const name = BODY_OF[key];
	const body = name && API_BODIES[name];
	const schema: JsonSchema | null =
		key === "POST /emails/batch"
			? { type: "array", minItems: 1, maxItems: 100, items: ref("SendEmailRequest") }
			: name
				? ref(PARTIAL.has(key) ? `Update${name}` : name)
				: null;
	const example =
		key === "POST /emails/batch" ? [API_BODIES.SendEmailRequest.example] : body?.example;
	const errors: (keyof typeof ERROR_STATUS)[] = [
		"Unauthorized",
		...(names.length ? (["NotFound"] as const) : []),
		...(op.method !== "GET" ? (["Conflict"] as const) : []),
		"Invalid",
		"RateLimited",
	];
	const file = key === "GET /archive/file";
	const description = [
		op.about,
		made.full ? null : "A key with sending access can do this.",
		forAgents(key) ? "An inbox credential (`mri_…`) can do this in its inbox." : null,
	]
		.filter(Boolean)
		.join("\n\n");
	return {
		operationId: op.id,
		summary: op.summary,
		...(description ? { description } : {}),
		tags: [group],
		security: [{ bearerAuth: [] }, ...(forAgents(key) ? [{ inboxCredential: [] }] : [])],
		...(parameters.length ? { parameters } : {}),
		...(key === "POST /emails/receiving"
			? {
					requestBody: {
						required: true,
						content: {
							"message/rfc822": { schema: { type: "string", format: "binary" } },
						},
					},
				}
			: schema
				? {
						requestBody: {
							required: !body?.optional,
							content: {
								"application/json": {
									schema,
									...(example !== undefined ? { example } : {}),
								},
							},
						},
					}
				: {}),
		responses: {
			...(file
				? {
						"200": {
							description: "The file.",
							content: {
								"application/gzip": {
									schema: { type: "string", format: "binary" },
								},
							},
						},
					}
				: Object.fromEntries(
						Object.entries(made.responses).map(([status, s]) => [
							status,
							{
								description:
									status === "201"
										? "Created"
										: status === "202"
											? "Accepted"
											: "OK",
								content: { "application/json": { schema: s } },
							},
						]),
					)),
			...Object.fromEntries(
				errors.map((e) => [
					String(ERROR_STATUS[e]),
					{ $ref: `#/components/responses/${e}` },
				]),
			),
		},
	};
}

const DESCRIPTION = `Email over Amazon SES: sending, broadcasts, contacts, automations and shared inboxes. It follows Resend's API where both have the same thing, so Resend's SDKs work with this base URL.

Authenticate with an API key: \`Authorization: Bearer mr_…\`. A full key can act on one of its organization's brands with the \`Mailroom-Brand\` header. A test key (\`mr_test_…\`) only sends and reads test emails, which reach nobody.

Fields are in snake_case; the camelCase names Resend's SDKs use work in bodies too.`;

export function buildOpenApiSpec(serverOrigin: string) {
	const base = `${serverOrigin.replace(/\/$/, "")}/api`;
	const schemas: Record<string, JsonSchema> = {
		Error: {
			type: "object",
			description: "What every error answers.",
			properties: {
				statusCode: { type: "integer" },
				name: {
					type: "string",
					description: "What went wrong, for code: `validation_error`.",
				},
				message: { type: "string", description: "What went wrong, for people." },
			},
			required: ["statusCode", "name", "message"],
		},
		...bodySchemas(),
		...GENERATED.components,
	};
	for (const key of PARTIAL) {
		const name = BODY_OF[key] as BodyName;
		const { required: _all, ...rest } = schemas[name] as JsonSchema;
		schemas[`Update${name}`] = rest;
	}
	const paths: Record<string, Record<string, OpenApiOperation>> = {};
	const add = (path: string, method: string, op: OpenApiOperation) => {
		paths[path] = { ...paths[path], [method.toLowerCase()]: op };
	};
	for (const g of API_GROUPS)
		for (const op of g.operations) add(op.path, op.method, operationOf(op, g.name));
	for (const [old, now] of Object.entries(API_ALIASES))
		for (const g of API_GROUPS)
			for (const op of g.operations) {
				if (op.path !== `/${now}` && !op.path.startsWith(`/${now}/`)) continue;
				const path = op.path.replace(`/${now}`, `/${old}`);
				const made = GENERATED.operations[`${op.method} ${path}`];
				if (!made) continue;
				const modern = operationOf(op, g.name);
				add(path, op.method, {
					...modern,
					operationId: `${op.id}_${old}`,
					deprecated: true,
					description: `The same as \`${op.method} ${op.path}\`, under its older name.`,
					responses: {
						...modern.responses,
						...Object.fromEntries(
							Object.entries(made.responses).map(([status, schema]) => [
								status,
								{
									description: "OK",
									content: { "application/json": { schema } },
								},
							]),
						),
					},
				});
			}
	return {
		openapi: "3.1.0",
		info: {
			title: "Mailroom API",
			version: "1.0.0",
			description: DESCRIPTION,
			license: { name: "MIT", url: "https://github.com/RVP97/mailroom/blob/main/LICENSE" },
		},
		servers: [{ url: base }],
		security: [{ bearerAuth: [] }] as Record<string, string[]>[],
		tags: API_GROUPS.map((g) => ({ name: g.name, description: g.about })),
		paths,
		webhooks: {
			event: {
				post: {
					operationId: "webhookEvent",
					summary: "What Mailroom posts to your webhooks",
					description:
						"Signed with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`, and the same as `svix-*`).",
					requestBody: {
						required: true,
						content: { "application/json": { schema: ref("WebhookPayload") } },
					},
					responses: { "200": { description: "Any 2xx says you have it." } },
				},
			},
		},
		components: {
			securitySchemes: {
				bearerAuth: {
					type: "http",
					scheme: "bearer",
					description: "An API key (`mr_…`) from API keys in the dashboard.",
				},
				inboxCredential: {
					type: "http",
					scheme: "bearer",
					description: "An agent's credential (`mri_…`), for one inbox or a few.",
				},
			},
			responses: Object.fromEntries(
				Object.entries(ERRORS).map(([name, description]) => [
					name,
					{
						description,
						...(name === "RateLimited"
							? {
									headers: {
										"retry-after": {
											description: "Seconds to wait.",
											schema: { type: "integer" },
										},
									},
								}
							: {}),
						content: { "application/json": { schema: ref("Error") } },
					},
				]),
			),
			schemas: {
				...schemas,
				WebhookPayload: {
					type: "object",
					properties: {
						type: { type: "string", enum: [...WEBHOOK_EVENTS] },
						created_at: { type: "string", format: "date-time" },
						data: {
							type: "object",
							description:
								"What happened. Email events carry `email_id`, `from`, `to`, `subject` and `tags`.",
							additionalProperties: true,
						},
					},
					required: ["type", "created_at", "data"],
				} as JsonSchema,
			},
		},
	};
}

export type OpenApiSpec = ReturnType<typeof buildOpenApiSpec>;
