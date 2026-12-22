import { searchWords, wordsIn } from "@/server/ai-search";

/**
 * A stand-in for the AI provider, in the browser: it looks something up once, then answers with
 * the part of what it was given that says most of the question's words, or hands over when none
 * says at least two. No real model is asked.
 */

type Body = {
	tools?: unknown[];
	tool_choice?: { type: string };
	messages: { role: string; content: unknown }[];
};

const plain = (s: string) =>
	s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();

/** The sentences under the heading that best matches what was asked. */
function best(docs: { id: string; text: string }[], asked: string) {
	const words = searchWords(asked);
	let found = { score: 1, id: "", reply: "" };
	for (const { id, text } of docs) {
		const parts: { heading: string; said: string[] }[] = [{ heading: "", said: [] }];
		for (const line of text.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim())) {
			if (!line) continue;
			if (/[.!?]$/.test(line)) parts.at(-1)?.said.push(line);
			else parts.push({ heading: line, said: [] });
		}
		for (const { heading, said } of parts) {
			const has = new Set(wordsIn(`${heading} ${said.join(" ")}`));
			const score = words.filter((w) => has.has(w)).length;
			if (said.length && score > found.score)
				found = { score, id, reply: said.slice(0, 3).join(" ") };
		}
	}
	return found.id ? found : null;
}

export async function demoModel(request: Request): Promise<Response> {
	const body = (await request.json()) as Body;
	const said = body.messages
		.map((m) =>
			typeof m.content === "string"
				? m.content
				: (m.content as { content?: unknown }[]).map((c) => c.content ?? "").join("\n"),
		)
		.join("\n");
	const asked = plain(
		[...said.matchAll(/<customer_message[^>]*>\n([\s\S]*?)\n<\/customer_message>/g)].at(
			-1,
		)?.[1] ?? "",
	);
	const docs = [
		...said.matchAll(
			/<(help_article|guide|saved_reply) id="(A\d+)"[^>]*>\n([\s\S]*?)\n<\/\1>/g,
		),
	].map((m) => ({ id: m[2] ?? "", text: plain(m[3] ?? "") }));
	const read = best(docs, asked.split("\n")[0] ?? "");
	const answer = (content: unknown[], stop_reason: string) =>
		Response.json({
			content,
			stop_reason,
			usage: {
				input_tokens: Math.ceil(JSON.stringify(body).length / 4),
				output_tokens: 240,
			},
		});
	if (body.tools?.length && body.messages.length === 1 && body.tool_choice?.type !== "none")
		return answer(
			[
				{
					type: "tool_use",
					id: `toolu_demo_${crypto.randomUUID().slice(0, 8)}`,
					name: "search_knowledge",
					input: { query: asked.split(/\s+/).slice(0, 8).join(" ") || "help" },
				},
			],
			"tool_use",
		);
	const text = body.tools?.length
		? JSON.stringify(
				read
					? {
							confident: true,
							reply: read.reply,
							sources: [read.id],
							reason: "The article covers it.",
							question: asked.split("\n")[0]?.slice(0, 160),
						}
					: {
							confident: false,
							cause: "no_answer",
							reply: "",
							sources: [],
							reason: "No article mentions it.",
							question: asked.split("\n")[0]?.slice(0, 160),
						},
			)
		: "ready";
	return answer([{ type: "text", text }], "end_turn");
}
