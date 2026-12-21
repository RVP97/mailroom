import { API_GROUPS, type ApiGroup } from "../lib/api-operations";
import type { DocField, DocGroup, DocOperation } from "../lib/api-reference";
import {
	buildOpenApiSpec,
	type JsonSchema,
	type OpenApiOperation,
	type OpenApiSpec,
} from "./openapi";

/**
 * The public reference's pages (/developers/api/<group>), read from the OpenAPI spec: its
 * schemas flattened into fields to show and examples to copy. It says what openapi.json says and
 * nothing more, so the two can't disagree.
 */

/** How deep an object's own objects are written out. */
const DEPTH = 3;

type Schemas = Record<string, JsonSchema>;

const refName = (s: JsonSchema) => s.$ref?.split("/").at(-1);

/** A schema with its reference followed; a description beside the reference wins. */
function follow(s: JsonSchema, all: Schemas): JsonSchema {
	const name = refName(s);
	if (!name) return s;
	const target = follow(all[name] ?? {}, all);
	return s.description ? { ...target, description: s.description } : target;
}

const isNull = (s: JsonSchema) => s.type === "null";

/** The types a value may have, as TypeScript writes them: `string | null`, `"open" | "closed"`. */
function typeOf(raw: JsonSchema, all: Schemas): string {
	const s = follow(raw, all);
	if ("const" in s) return JSON.stringify(s.const);
	if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
	const either = s.anyOf ?? s.oneOf;
	if (either) return [...new Set(either.map((o) => typeOf(o, all)))].join(" | ") || "any";
	const types = [s.type ?? (s.properties ? "object" : "any")].flat();
	return types
		.map((t) => {
			if (t !== "array") return t === "integer" ? "number" : t;
			const of = s.items ? typeOf(s.items, all) : "any";
			return of.includes(" | ") ? `(${of})[]` : `${of}[]`;
		})
		.join(" | ");
}

/** The object a schema holds, inside a list or beside null too: what its fields are of. */
function objectIn(raw: JsonSchema, all: Schemas): JsonSchema | null {
	const s = follow(raw, all);
	if (s.properties) return s;
	if (s.items) return objectIn(s.items, all);
	const either = (s.anyOf ?? s.oneOf ?? []).filter((o) => !isNull(follow(o, all)));
	const objects = either.map((o) => objectIn(o, all)).filter((o) => o !== null);
	if (objects.length < 2) return objects[0] ?? null;
	// Several shapes: every field any of them has, required only where all of them do.
	const properties: Schemas = {};
	for (const o of objects)
		for (const [name, p] of Object.entries(o.properties ?? {})) {
			const had = properties[name];
			properties[name] =
				had && JSON.stringify(had) !== JSON.stringify(p) ? { anyOf: [had, p] } : p;
		}
	return {
		type: "object",
		properties,
		required: Object.keys(properties).filter((k) =>
			objects.every((o) => o.required?.includes(k)),
		),
	};
}

/** `sent`: fields the caller gives, where being required matters. An answer always has them. */
function fieldsOf(raw: JsonSchema, all: Schemas, depth = DEPTH, sent = true): DocField[] {
	const o = depth > 0 ? objectIn(raw, all) : null;
	const required = new Set(sent ? o?.required : []);
	return Object.entries(o?.properties ?? {}).map(([name, p]) => {
		const s = follow(p, all);
		const fields = fieldsOf(p, all, depth - 1, sent);
		return {
			name,
			type: typeOf(p, all),
			...(required.has(name) ? { required: true } : {}),
			...(s.description ? { about: s.description } : {}),
			...(fields.length ? { fields } : {}),
		};
	});
}

/** A made-up value for a field, told by its name; anything unknown is "…". */
function sample(name: string): string {
	if (/(^|_)(at|until|date|day)$|^(before|next)$/.test(name)) return "2026-05-31T15:00:00Z";
	if (name === "id" || /_id$/.test(name)) return "5f0c1e8a-3b7d-4c52-9a61-2d8e7f401b93";
	if (/email|address|recipient|^(to|cc|bcc|from|reply_to)$/.test(name)) return "ana@example.com";
	if (/url|endpoint|website/.test(name)) return "https://example.com";
	if (/domain|host/.test(name)) return "example.com";
	return "…";
}

function exampleOf(raw: JsonSchema, all: Schemas, name = "", depth = DEPTH): unknown {
	const s = follow(raw, all);
	if ("const" in s) return s.const;
	if (s.enum) return s.enum.includes("delivered") ? "delivered" : s.enum[0];
	const either = (s.anyOf ?? s.oneOf)?.filter((o) => !isNull(follow(o, all)));
	if (either) return either[0] ? exampleOf(either[0], all, name, depth) : null;
	const type = [s.type ?? (s.properties ? "object" : "null")].flat().find((t) => t !== "null");
	if (type === "array") {
		const item = s.items && depth > 0 ? exampleOf(s.items, all, name, depth - 1) : null;
		return item === null ? [] : [item];
	}
	if (type === "object") {
		if (depth <= 0) return {};
		return Object.fromEntries(
			Object.entries(s.properties ?? {}).map(([k, p]) => [
				k,
				exampleOf(p, all, k, depth - (s.properties ? 1 : 0)),
			]),
		);
	}
	if (type === "string") return sample(name);
	if (type === "number" || type === "integer") return 1;
	if (type === "boolean") return !/^(has_more|test|paused|unsubscribed|deleted)$/.test(name);
	return null;
}

function operationDoc(spec: OpenApiSpec, group: ApiGroup, i: number): DocOperation {
	const o = group.operations[i] as ApiGroup["operations"][number];
	const op = spec.paths[o.path]?.[o.method.toLowerCase()] as OpenApiOperation;
	const all = spec.components.schemas as Schemas;
	const [bodyType, body] = Object.entries(op.requestBody?.content ?? {})[0] ?? [];
	const [status, answer] =
		Object.entries(op.responses).find(([code]) => code.startsWith("2")) ?? [];
	const [answerType, returned] = Object.entries(answer?.content ?? {})[0] ?? [];
	const isJson = answerType === "application/json";
	return {
		id: o.id,
		method: o.method,
		path: o.path,
		summary: op.summary,
		about: op.description ?? "",
		open: op.security.length === 0,
		parameters: (op.parameters ?? []).map((p) => ({
			name: p.name,
			in: p.in,
			type: typeOf(p.schema, all),
			...(p.required ? { required: true } : {}),
			...(p.description ? { about: p.description } : {}),
		})),
		body:
			body && bodyType === "application/json"
				? {
						list: follow(body.schema, all).type === "array",
						optional: !op.requestBody?.required,
						fields: fieldsOf(body.schema, all),
						example: JSON.stringify(body.example ?? exampleOf(body.schema, all)),
					}
				: null,
		raw: bodyType && bodyType !== "application/json" ? bodyType : null,
		answer: {
			status: Number(status),
			type: answerType ?? "application/json",
			fields: returned && isJson ? fieldsOf(returned.schema, all, 2, false) : [],
			example:
				// The spec itself: its own file shows it better.
				returned && isJson && o.path !== "/openapi.json"
					? JSON.stringify(exampleOf(returned.schema, all))
					: null,
		},
	};
}

const made = new Map<string, DocGroup>();

/** One group's page, or null when there's no such group. */
export function referenceGroup(slug: string): DocGroup | null {
	const known = made.get(slug);
	if (known) return known;
	const group = API_GROUPS.find((g) => g.slug === slug);
	if (!group) return null;
	const spec = buildOpenApiSpec("https://mailroom.example.com");
	const doc: DocGroup = {
		slug,
		name: group.name,
		about: group.about,
		operations: group.operations.map((_, i) => operationDoc(spec, group, i)),
	};
	made.set(slug, doc);
	return doc;
}
