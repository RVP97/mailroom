import type { Lang } from "@/lib/highlight";

/** API calls as code to paste, in each language Mailroom shows. */

export type Call = {
	title: string;
	method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	path: string;
	body?: unknown;
};

const indent = (s: string, by: string) => s.replace(/\n/g, `\n${by}`);

/** JSON as a Python literal. */
function py(v: unknown, pad = ""): string {
	if (v === null || v === undefined) return "None";
	if (v === true) return "True";
	if (v === false) return "False";
	if (Array.isArray(v)) {
		if (v.every((x) => typeof x !== "object" || x === null))
			return `[${v.map((x) => py(x)).join(", ")}]`;
		return `[\n${v.map((x) => `${pad}    ${py(x, `${pad}    `)}`).join(",\n")},\n${pad}]`;
	}
	if (typeof v === "object")
		return `{\n${Object.entries(v as Record<string, unknown>)
			.map(([k, x]) => `${pad}    ${JSON.stringify(k)}: ${py(x, `${pad}    `)}`)
			.join(",\n")},\n${pad}}`;
	return JSON.stringify(v);
}

/** JSON indented, with short lists of plain values kept on one line: "to": ["a@b.com"]. */
export const pretty = (v: unknown) =>
	JSON.stringify(v, null, 2).replace(
		/\[\n\s*((?:"[^"\n]*"|[\d.]+|true|false|null)(?:,\n\s*(?:"[^"\n]*"|[\d.]+|true|false|null))*)\n\s*\]/g,
		(_, items: string) => `[${items.replace(/,\n\s*/g, ", ")}]`,
	);

export function snippets(base: string, c: Call) {
	// {id} would be a pattern to curl, and says less than <id>.
	const url = `${base}${c.path.replace(/\{(\w+)\}/g, "<$1>")}`;
	const json = c.body === undefined ? null : pretty(c.body);
	const curl = [
		`curl -X ${c.method} "${url}"`,
		`  -H "Authorization: Bearer $MAILROOM_API_KEY"`,
		...(json ? [`  -H "Content-Type: application/json"`, `  -d '${json}'`] : []),
	].join(" \\\n");
	const node = `const res = await fetch("${url}", {
  method: "${c.method}",
  headers: {
    Authorization: \`Bearer \${process.env.MAILROOM_API_KEY}\`,${json ? `\n    "Content-Type": "application/json",` : ""}
  },${json ? `\n  body: JSON.stringify(${indent(json, "  ")}),` : ""}
});
const data = await res.json();`;
	const python = `import os, requests

r = requests.${c.method.toLowerCase()}(
    "${url}",
    headers={"Authorization": f"Bearer {os.environ['MAILROOM_API_KEY']}"},${c.body === undefined ? "" : `\n    json=${py(c.body, "    ")},`}
)
print(r.json())`;
	return [
		{ label: "cURL", code: curl, lang: "bash" },
		{ label: "Node.js", code: node, lang: "js" },
		{ label: "Python", code: python, lang: "python" },
	] satisfies { label: string; code: string; lang: Lang }[];
}
