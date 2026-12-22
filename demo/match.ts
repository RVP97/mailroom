/**
 * Search in the demo. SQLite in the browser (sql.js) comes without FTS5, so `message_search` is a
 * plain table there (demo/migrate.ts) and this is its MATCH: the part of FTS5's language that
 * src/server/inbox-search.ts writes (columns, phrases, beginnings, AND, OR), over a few hundred
 * messages.
 */

const COLUMNS = ["scope", "subject", "sender", "recipients", "body", "codes"];

/** The plain table in FTS5's place. `message_search MATCH …` reads the column of that name. */
export const PLAIN_TABLE = `CREATE TABLE message_search (rowid INTEGER PRIMARY KEY, ${COLUMNS.map(
	(c) => `${c} TEXT`,
).join(
	", ",
)}, rank REAL DEFAULT 0, message_search TEXT GENERATED ALWAYS AS (json_array(${COLUMNS.join(", ")})) VIRTUAL);`;

type Doc = string[][];
type Test = (doc: Doc, columns: number[]) => boolean;

const words = (s: string | null) =>
	(s ?? "")
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.match(/[\p{L}\p{N}\p{Co}]+/gu) ?? [];

function parse(pattern: string): Test {
	const parts = pattern.match(/\{[^}]*\}|"[^"]*"\*?|\(|\)|:|AND|OR/g) ?? [];
	let at = 0;
	const either = (): Test => {
		const tests = [both()];
		while (parts[at] === "OR") {
			at++;
			tests.push(both());
		}
		return (d, c) => tests.some((t) => t(d, c));
	};
	const both = (): Test => {
		const tests = [one()];
		while (parts[at] === "AND") {
			at++;
			tests.push(one());
		}
		return (d, c) => tests.every((t) => t(d, c));
	};
	const one = (): Test => {
		const part = parts[at++] ?? "";
		if (part === "(") {
			const inside = either();
			at++;
			return inside;
		}
		if (part.startsWith("{")) {
			const only = part
				.slice(1, -1)
				.split(" ")
				.map((c) => COLUMNS.indexOf(c));
			at++;
			const inside = one();
			return (d) => inside(d, only);
		}
		const begins = part.endsWith("*");
		const phrase = words(part);
		return (d, c) =>
			phrase.length > 0 &&
			c.some((i) =>
				(d[i] ?? []).some((_, from) =>
					phrase.every((w, k) => {
						const have = d[i]?.[from + k];
						return begins && k === phrase.length - 1
							? !!have?.startsWith(w)
							: have === w;
					}),
				),
			);
	};
	return either();
}

const ALL = COLUMNS.map((_, i) => i);
let last: { pattern: string; test: Test } | null = null;

/** SQLite's `match(pattern, value)`: what `value MATCH pattern` calls. */
export function match(pattern: string, value: string) {
	if (last?.pattern !== pattern) last = { pattern, test: parse(pattern) };
	const doc = (JSON.parse(value) as (string | null)[]).map(words);
	return last.test(doc, ALL) ? 1 : 0;
}
