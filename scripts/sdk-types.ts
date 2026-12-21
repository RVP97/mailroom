/**
 * The SDK's types (sdk/types.ts), written from the API's own OpenAPI spec so they say what the
 * API takes and answers. Run with Bun (`bun run api:generate`); `--check` writes nothing and
 * fails when the file is behind.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { plugin } from "bun";
import type { JsonSchema } from "../src/server/openapi";

// The spec is Worker code: Cloudflare's modules aren't here, and making a spec doesn't use them.
class Nothing {}
plugin({
	name: "cloudflare",
	setup(build) {
		for (const name of ["cloudflare:workers", "cloudflare:email", "cloudflare:sockets"])
			build.module(name, () => ({
				loader: "object",
				exports: {
					env: {},
					waitUntil: () => {},
					connect: () => {},
					DurableObject: Nothing,
					WorkerEntrypoint: Nothing,
					EmailMessage: Nothing,
				},
			}));
	},
});

const root = resolve(import.meta.dir, "..");
const OUT = join(root, "sdk/types.ts");
const { buildOpenApiSpec } = await import("../src/server/openapi");
const spec = buildOpenApiSpec("https://mail.example.com");
const schemas = spec.components.schemas as Record<string, JsonSchema>;

const nameOf = (ref: string) => ref.split("/").at(-1) as string;
const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
const doc = (text?: string) => (text ? `/** ${text.replaceAll("*/", "*\\/")} */\n` : "");
const list = (parts: string[]) => [...new Set(parts)].join(" | ");

function type(s: JsonSchema | boolean | undefined): string {
	if (!s || s === true) return "unknown";
	if (s.$ref) return nameOf(s.$ref);
	if ("const" in s) return JSON.stringify(s.const);
	if (s.enum) return list(s.enum.map((v) => JSON.stringify(v)));
	const either = s.anyOf ?? s.oneOf;
	if (either) return list(either.map(type));
	if (s.allOf) return s.allOf.map((x) => `(${type(x)})`).join(" & ");
	const types = s.type ? [s.type].flat() : [];
	if (!types.length) return "unknown";
	return list(
		types.map((t) => {
			if (t === "integer") return "number";
			if (t === "array") return `Array<${type(s.items)}>`;
			if (t === "object") return object(s);
			return t;
		}),
	);
}

function object(s: JsonSchema): string {
	const required = new Set(s.required ?? []);
	const fields = Object.entries(s.properties ?? {}).map(
		([k, v]) => `${doc(v.description)}${key(k)}${required.has(k) ? "" : "?"}: ${type(v)};`,
	);
	const extra = s.additionalProperties;
	if (!fields.length) return `{ [key: string]: ${extra ? type(extra) : "unknown"} }`;
	if (extra) return `{\n${fields.join("\n")} } & Record<string, unknown>`;
	return `{\n${fields.join("\n")} }`;
}

const out = [
	"/**",
	" * What the API takes and answers, written from its OpenAPI spec (`bun run api:generate`).",
	" * Don't edit it by hand.",
	" */",
	"",
	...Object.entries(schemas)
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([name, s]) => `${doc(s.description)}export type ${name} = ${type(s)};\n`),
	"/** Every operation: its query, body and answer. */",
	"export interface Operations {",
];
for (const [path, methods] of Object.entries(spec.paths))
	for (const [method, op] of Object.entries(methods)) {
		if (op.deprecated) continue;
		const query = (op.parameters ?? []).filter((p) => p.in === "query");
		const body = Object.entries(op.requestBody?.content ?? {})[0];
		const answers = Object.entries(op.responses)
			.filter(([status]) => status.startsWith("2"))
			.map(([, r]) => Object.entries(r.content ?? {})[0])
			.map((c) => (c?.[0] === "application/json" ? type(c[1].schema) : "ArrayBuffer"));
		out.push(
			`${JSON.stringify(`${method.toUpperCase()} ${path}`)}: {`,
			`query: ${
				query.length
					? `{ ${query
							.map((p) => `${key(p.name)}${p.required ? "" : "?"}: ${type(p.schema)}`)
							.join("; ")} }`
					: "Record<string, never>"
			};`,
			`body: ${body ? (body[0] === "application/json" ? type(body[1].schema) : "Uint8Array") : "undefined"};`,
			`answer: ${list(answers)};`,
			"};",
		);
	}
out.push("}", "");

const formatted = execFileSync(
	join(root, "node_modules/.bin/biome"),
	["format", "--stdin-file-path=sdk/types.ts"],
	{ cwd: root, input: out.join("\n"), encoding: "utf8", maxBuffer: 64 << 20 },
);
if (process.argv.includes("--check")) {
	let now = "";
	try {
		now = readFileSync(OUT, "utf8");
	} catch {}
	if (now !== formatted) {
		console.error("sdk/types.ts is behind the API's spec. Run: bun run api:generate");
		process.exit(1);
	}
	console.log("The SDK's types match the spec.");
} else {
	writeFileSync(OUT, formatted);
	console.log(`${Object.keys(schemas).length} types → ${OUT}`);
}
// Something the Worker's modules started would keep the process alive.
process.exit(0);
