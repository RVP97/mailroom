/**
 * What each API route answers and which query parameters it reads, taken from the handlers' own
 * types: writes src/server/openapi-responses.json, which src/server/openapi.ts puts in the spec.
 * Run it after changing a route or a view (`bun run api:generate`, which also writes the SDK's types); with
 * `--check` it writes nothing and fails when the file is behind the code.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(root, "src/server/openapi-responses.json");
const FILES = ["src/server/api.ts", "src/server/inbox-api.ts"].map((f) => join(root, f));

/**
 * The answers that get a name of their own in the spec, by the operation that gives them; with
 * `[]`, its list's items. The same shape anywhere else then points at it.
 */
const NAMES = {
	Email: "GET /emails/{id}",
	EmailSummary: "GET /emails[]",
	ReceivedEmail: "GET /emails/receiving/{id}",
	ReceivedAttachment: "GET /emails/receiving/{id}/attachments[]",
	Domain: "GET /domains/{id}",
	DomainHealth: "GET /domains/{id}/health",
	ApiKey: "GET /api-keys[]",
	Webhook: "GET /webhooks[]",
	WebhookWithSecret: "GET /webhooks/{id}",
	Suppression: "GET /suppressions/{email}",
	Unsubscribe: "GET /unsubscribes[]",
	Firewall: "GET /firewall",
	Recipient: "GET /recipients/{email}",
	Contact: "GET /contacts/{id}",
	ContactEvent: "GET /contacts/{id}/events[]",
	Segment: "GET /segments/{id}",
	Topic: "GET /topics/{id}",
	ContactProperty: "GET /contact-properties/{id}",
	Broadcast: "GET /broadcasts/{id}",
	BroadcastSummary: "GET /broadcasts[]",
	Automation: "GET /automations/{id}",
	Template: "GET /templates/{id}",
	TemplateSummary: "GET /templates[]",
	Company: "GET /companies[]",
	SignupForm: "GET /signup-forms/{id}",
	InboundRule: "GET /inbound-rules/{id}",
	Inbox: "GET /inboxes/{id}",
	InboxCredential: "GET /inboxes/{id}/credentials[]",
	InboxRule: "GET /inboxes/{id}/rules[]",
	InboxActivity: "GET /inboxes/{id}/activity[]",
	Conversation: "GET /conversations[]",
	ConversationDetail: "GET /conversations/{id}",
	Message: "GET /messages/{id}",
	Note: "GET /conversations/{id}/notes[]",
	Draft: "PATCH /drafts/{id}",
	SavedReply: "GET /saved-replies/{id}",
	Article: "GET /articles/{id}",
	ArticleSummary: "GET /articles[]",
	ArchiveFile: "GET /archive[]",
};

const config = ts.parseJsonConfigFileContent(
	ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile).config,
	ts.sys,
	root,
);
const program = ts.createProgram(
	[...FILES, join(root, "worker-configuration.d.ts"), join(root, "src/server/help-center.ts")],
	config.options,
);
const checker = program.getTypeChecker();

const components = {};
/** The names already given to a type declared in this repo, so it's written once. */
const given = new Map();
const stack = [];

const isFlag = (t, f) => (t.flags & f) !== 0;
const nameOf = (t) => (t.aliasSymbol ?? t.symbol)?.name;

/** The name a type has in this repo's code (`AutomationStep`), or null for one without. */
function declared(t) {
	const s = t.aliasSymbol ?? (t.symbol?.flags & ts.SymbolFlags.Interface ? t.symbol : null);
	const d = s?.declarations?.[0];
	const file = d?.getSourceFile().fileName;
	if (!file?.startsWith(join(root, "src/")) || t.aliasTypeArguments?.length) return null;
	return s.name.replace(/View$/, "");
}

/** Anything big or inside itself is written once under its own name. */
const BIG = 400;
const inUse = new Set();
function named(type, make) {
	const name = declared(type);
	if (!name) return stack.includes(type) ? {} : inside(type, make);
	const ref = { $ref: `#/components/schemas/${name}` };
	if (given.has(type)) return given.get(type) ? ref : inside(type, make);
	if (stack.includes(type)) {
		inUse.add(type);
		return ref;
	}
	const schema = inside(type, make);
	if (!inUse.has(type) && JSON.stringify(schema).length < BIG) {
		given.set(type, false);
		return schema;
	}
	if (components[name] && !same(components[name], schema))
		throw new Error(`Two types are called ${name}: rename one`);
	given.set(type, true);
	components[name] = schema;
	return ref;
}
function inside(type, make) {
	stack.push(type);
	try {
		return make();
	} finally {
		stack.pop();
	}
}

/** The strings an expression can be when it's only literals (`x ? "a" : "b"`), or null. */
function literals(node) {
	if (!node) return null;
	if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
		return literals(node.expression);
	if (ts.isStringLiteral(node)) return [node.text];
	if (ts.isConditionalExpression(node)) {
		const a = literals(node.whenTrue);
		const b = literals(node.whenFalse);
		return a && b ? [...a, ...b] : null;
	}
	return null;
}

/** A property's own value when the code writes it there ("object": "email", deleted: true). */
function written(symbol) {
	const d = symbol.valueDeclaration ?? symbol.declarations?.[0];
	if (!d || !ts.isPropertyAssignment(d)) return null;
	if (d.initializer.kind === ts.SyntaxKind.TrueKeyword && symbol.name === "deleted")
		return { type: "boolean", const: true };
	const values = literals(d.initializer);
	if (!values) return null;
	const unique = [...new Set(values)];
	return unique.length === 1
		? { type: "string", const: unique[0] }
		: { type: "string", enum: unique.sort() };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function union(parts) {
	const out = [];
	for (const p of parts) if (!out.some((o) => same(o, p))) out.push(p);
	const nullable = out.some((p) => p.type === "null");
	let rest = out.filter((p) => p.type !== "null");
	// A list of what a string (or number) can be, as one enum.
	for (const type of ["string", "number"]) {
		const consts = rest.filter((p) => p.type === type && "const" in p);
		if (consts.length > 1)
			rest = [
				...rest.filter((p) => !consts.includes(p)),
				{ type, enum: consts.map((p) => p.const).sort() },
			];
	}
	if (!rest.length) return { type: "null" };
	if (rest.length === 1) {
		const [only] = rest;
		if (!nullable) return only;
		if (typeof only.type === "string" && !("const" in only))
			return {
				...only,
				type: [only.type, "null"],
				...(only.enum ? { enum: [...only.enum, null] } : {}),
			};
		return Object.keys(only).length ? { anyOf: [only, { type: "null" }] } : only;
	}
	// In an order of their own: TypeScript's depends on what it checked first.
	rest.sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1));
	return { anyOf: nullable ? [...rest, { type: "null" }] : rest };
}
/** A type as the JSON the client reads. */
function schemaOf(type, at) {
	const F = ts.TypeFlags;
	if (isFlag(type, F.Any | F.Unknown)) return {};
	if (isFlag(type, F.Null | F.Undefined | F.Void)) return { type: "null" };
	if (isFlag(type, F.StringLiteral)) return { type: "string", const: type.value };
	if (isFlag(type, F.NumberLiteral)) return { type: "number", const: type.value };
	if (isFlag(type, F.BooleanLiteral)) return { type: "boolean" };
	if (type.isUnion()) return named(type, () => union(type.types.map((t) => schemaOf(t, at))));
	if (isFlag(type, F.StringLike)) return { type: "string" };
	if (isFlag(type, F.NumberLike)) return { type: "number" };
	if (isFlag(type, F.BooleanLike)) return { type: "boolean" };
	if (isFlag(type, F.TypeParameter)) {
		const c = checker.getBaseConstraintOfType(type);
		return c ? schemaOf(c, at) : {};
	}
	if (nameOf(type) === "Date") return { type: "string", format: "date-time" };
	if (checker.isTupleType(type)) {
		const args = checker.getTypeArguments(type);
		return { type: "array", items: union(args.map((t) => schemaOf(t, at))) };
	}
	if (checker.isArrayType(type))
		return { type: "array", items: schemaOf(checker.getTypeArguments(type)[0], at) };
	if (isFlag(type, F.Object | F.Intersection | F.NonPrimitive)) {
		return named(type, () => objectOf(type, at));
	}
	return {};
}

function objectOf(type, at) {
	const F = ts.TypeFlags;
	const properties = {};
	const required = [];
	for (const p of checker.getPropertiesOfType(type)) {
		const t = checker.getTypeOfSymbolAtLocation(p, at);
		if (t.getCallSignatures().length || p.name.startsWith("__")) continue;
		const parts = t.isUnion() ? t.types : [t];
		const optional =
			(p.flags & ts.SymbolFlags.Optional) !== 0 || parts.some((x) => isFlag(x, F.Undefined));
		const kept = parts.filter((x) => !isFlag(x, F.Undefined));
		if (!kept.length) continue;
		let s = written(p) ?? union(kept.map((x) => schemaOf(x, at)));
		if (/(^|_)at$/.test(p.name) && (s.type === "string" || same(s.type, ["string", "null"])))
			s = { ...s, format: "date-time" };
		properties[p.name] = s;
		if (!optional) required.push(p.name);
	}
	const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
	return {
		type: "object",
		...(Object.keys(properties).length ? { properties } : {}),
		...(required.length ? { required } : {}),
		...(index ? { additionalProperties: schemaOf(index.type, at) } : {}),
	};
}

const awaited = (type) => checker.getAwaitedType(type) ?? type;

/** The function an identifier names, in the same file. */
function local(id) {
	const s = checker.getSymbolAtLocation(id);
	const d = s?.valueDeclaration;
	if (!d || d.getSourceFile() !== id.getSourceFile()) return null;
	if (ts.isFunctionDeclaration(d)) return d;
	if (ts.isVariableDeclaration(d) && d.initializer) {
		const i = d.initializer;
		if (ts.isArrowFunction(i) || ts.isFunctionExpression(i)) return i;
	}
	return null;
}

function walk(node, visit) {
	visit(node);
	ts.forEachChild(node, (c) => walk(c, visit));
}

/** A `x.searchParams.get("name")` call's argument, or null. */
const searchParam = (n) =>
	ts.isCallExpression(n) &&
	ts.isPropertyAccessExpression(n.expression) &&
	/^get(All)?$/.test(n.expression.name.text) &&
	/searchParams$/.test(n.expression.expression.getText())
		? { arg: n.arguments[0], many: n.expression.name.text === "getAll" }
		: null;

const numeric = (n) => {
	const up = ts.isBinaryExpression(n.parent) ? n.parent.parent : n.parent;
	return ts.isCallExpression(up) && up.expression.getText() === "Number";
};

/** The query parameters a handler reads and whether it asks for a full key, helpers included. */
function readsOf(fn, seen = new Set()) {
	const query = new Map();
	let full = false;
	if (seen.has(fn)) return { query, full };
	seen.add(fn);
	walk(fn, (n) => {
		const p = searchParam(n);
		if (p && ts.isStringLiteral(p.arg))
			query.set(p.arg.text, p.many ? "array" : numeric(n) ? "integer" : "string");
		if (!ts.isCallExpression(n)) return;
		if (!ts.isIdentifier(n.expression)) return;
		if (n.expression.text === "full") full = true;
		const f = local(n.expression);
		if (!f) return;
		// A helper that takes the parameter's name: flag(url, "unread"), num(url, "limit").
		walk(f, (m) => {
			const q = searchParam(m);
			if (!q || !ts.isIdentifier(q.arg)) return;
			const i = f.parameters.findIndex((x) => x.name.getText() === q.arg.text);
			const given = n.arguments[i];
			if (given && ts.isStringLiteral(given)) {
				const t = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(f));
				const kind = checker.typeToString(checker.getNonNullableType(t));
				query.set(
					given.text,
					kind === "number" ? "integer" : kind === "boolean" ? "boolean" : "string",
				);
			}
		});
		const inner = readsOf(f, seen);
		for (const [k, v] of inner.query) if (!query.has(k)) query.set(k, v);
		full ||= inner.full;
	});
	return { query, full };
}

/** What a handler answers, by status. */
function answersOf(fn) {
	const answers = {};
	const add = (status, schema) => {
		answers[status] = answers[status] ? union([answers[status], schema]) : schema;
	};
	walk(fn, (n) => {
		if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
		const [first, second] = n.arguments;
		if (n.expression.text === "json") {
			const schema = schemaOf(awaited(checker.getTypeAtLocation(first)), first);
			const codes = !second
				? [200]
				: ts.isConditionalExpression(second)
					? [Number(second.whenTrue.getText()), Number(second.whenFalse.getText())]
					: [Number(second.getText())];
			for (const c of codes) add(c, schema);
		}
		if (n.expression.text === "idempotent") {
			const run = n.arguments[3];
			const [sig] = checker.getTypeAtLocation(run).getCallSignatures();
			add(201, schemaOf(awaited(checker.getReturnTypeOfSignature(sig)), run));
		}
	});
	return answers;
}

/** The answers with Brand written out, since /organizations changes one of its fields. */
const expand = (node) =>
	Array.isArray(node)
		? node.map(expand)
		: node && typeof node === "object"
			? node.$ref === "#/components/schemas/Brand"
				? components.Brand
				: Object.fromEntries(Object.entries(node).map(([k, v]) => [k, expand(v)]))
			: node;

const operations = {};
const pathOf = (source) =>
	source
		.replace(/^\^|\$$/g, "")
		.replaceAll("\\/", "/")
		.replace(/\(\?<([a-z_]+)>\[\^\/\]\+\)/g, "{$1}");

for (const file of FILES) {
	const source = program.getSourceFile(file);
	walk(source, (n) => {
		if (!ts.isArrayLiteralExpression(n) || n.elements.length !== 3) return;
		const [method, pattern, handler] = n.elements;
		if (!ts.isStringLiteral(method) || !/^(GET|POST|PATCH|PUT|DELETE)$/.test(method.text))
			return;
		let paths = [];
		if (ts.isRegularExpressionLiteral(pattern)) paths = [pathOf(pattern.text.slice(1, -1))];
		else {
			// The routes made for each of two words: new RegExp(`^/${word}$`) in a flatMap.
			let up = n.parent;
			while (up && !(ts.isCallExpression(up) && up.expression.getText().endsWith(".flatMap")))
				up = up.parent;
			const words = [...up.expression.getText().matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
			const template = pattern.arguments[0].getText().slice(1, -1);
			paths = words.map((w) => pathOf(template.replace(/\$\{word\}/, w)));
		}
		const fn = ts.isIdentifier(handler) ? local(handler) : handler;
		const { query, full } = readsOf(fn);
		paths.forEach((path, i) => {
			const responses = answersOf(fn);
			const text = JSON.stringify(responses);
			// segments / audiences and brands / organizations answer their own name; the types only
			// say the newer one.
			const own = i
				? JSON.stringify(expand(responses))
						.replaceAll('"const":"segment"', '"const":"audience"')
						.replaceAll('"const":"brand"', '"const":"organization"')
				: text;
			operations[`${method.text} ${path}`] = {
				full: full || file.endsWith("inbox-api.ts") || /orgLevel/.test(fn.getText()),
				query: Object.fromEntries(query),
				responses: JSON.parse(own),
			};
		});
	});
}

// Name the answers in NAMES, wherever they appear.
const byText = new Map();
for (const [name, where] of Object.entries(NAMES)) {
	const op = operations[where.replace("[]", "")];
	if (!op) throw new Error(`${name}: no operation ${where}`);
	const answer = op.responses[200];
	const schema = where.endsWith("[]") ? answer.properties.data.items : answer;
	if (!schema?.properties && !schema?.anyOf)
		throw new Error(`${name}: ${where} answers ${JSON.stringify(schema)}`);
	if (components[name]) throw new Error(`Two schemas are called ${name}`);
	components[name] = schema;
	if (byText.has(JSON.stringify(schema)))
		throw new Error(`${name} is the same as ${byText.get(JSON.stringify(schema))}`);
	byText.set(JSON.stringify(schema), name);
}
function refer(node, self) {
	if (Array.isArray(node)) return node.map((x) => refer(x));
	if (!node || typeof node !== "object") return node;
	const name = byText.get(JSON.stringify(node));
	if (name && name !== self) return { $ref: `#/components/schemas/${name}` };
	const { type } = node;
	// A nullable one: the object itself, or null.
	if (Array.isArray(type) && type.includes("object")) {
		const named = byText.get(JSON.stringify({ ...node, type: "object" }));
		if (named) return { anyOf: [{ $ref: `#/components/schemas/${named}` }, { type: "null" }] };
	}
	return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, refer(v)]));
}
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const finished = Object.fromEntries(
	Object.entries(components).map(([name, s]) => [name, refer(s, name)]),
);
const all = Object.fromEntries(
	Object.entries(operations).map(([k, o]) => [
		k,
		{
			...o,
			responses: Object.fromEntries(
				Object.entries(o.responses).map(([c, s]) => [c, refer(s)]),
			),
		},
	]),
);
// Only the ones something answers.
const used = new Set();
const use = (text) => {
	for (const m of text.matchAll(/#\/components\/schemas\/(\w+)/g))
		if (!used.has(m[1])) {
			used.add(m[1]);
			use(JSON.stringify(finished[m[1]]));
		}
};
use(JSON.stringify(all));
const text = JSON.stringify({
	components: sorted(Object.fromEntries(Object.entries(finished).filter(([k]) => used.has(k)))),
	operations: sorted(all),
});
const formatted = execFileSync(
	join(root, "node_modules/.bin/biome"),
	["format", "--stdin-file-path=src/server/openapi-responses.json"],
	{ cwd: root, input: text, encoding: "utf8", maxBuffer: 64 << 20 },
);
if (process.argv.includes("--check")) {
	let now = "";
	try {
		now = readFileSync(OUT, "utf8");
	} catch {}
	if (now !== formatted) {
		console.error(
			"src/server/openapi-responses.json is behind the API's code. Run: bun run api:generate",
		);
		process.exit(1);
	}
	console.log("The API spec's responses match the code.");
} else {
	writeFileSync(OUT, formatted);
	console.log(`${Object.keys(all).length} operations, ${used.size} named schemas → ${OUT}`);
}
