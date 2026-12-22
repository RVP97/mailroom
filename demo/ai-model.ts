/**
 * A stand-in for the AI provider, in the browser: it looks something up once, then answers with
 * the first words of what it was given, or hands over when that was nothing. No real model is asked.
 */

type Body = {
	tools?: unknown[];
	tool_choice?: { type: string };
	messages: { role: string; content: unknown }[];
};

const plain = (s: string) =>
	s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();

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
	const read = [
		...said.matchAll(
			/<(help_article|guide|saved_reply) id="(A\d+)"[^>]*>\n([\s\S]*?)\n<\/\1>/g,
		),
	][0];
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
							reply: plain(read[3] ?? "")
								.split(/(?<=[.!?])\s+/)
								.slice(0, 2)
								.join(" "),
							sources: [read[2]],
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
