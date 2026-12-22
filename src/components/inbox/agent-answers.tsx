import { useEffect, useState } from "react";
import { AnswerMark, AnswerSources, dollars, LookedUp, WHY } from "@/components/ai-answer";
import type { getConversationFn } from "@/functions/inboxes";
import { formatAgo } from "@/lib/format";

type Run = Awaited<ReturnType<typeof getConversationFn>>["ai"]["runs"][number];

const DID: Record<string, string> = {
	answered: "Answered",
	drafted: "Wrote a draft",
	handed_over: "Handed it to the team",
	nothing: "Saw nothing to answer",
};

/** What the AI agent did with this conversation: from what, after looking where, and why. */
export function AgentAnswers({ runs, canMark }: { runs: Run[]; canMark: boolean }) {
	const [latest, ...earlier] = runs;
	if (!latest) return null;
	return (
		<section className="flex flex-col gap-2.5 border-t border-border pt-4">
			<h3 className="eyebrow">AI agent</h3>
			<Answer
				key={latest.id}
				run={latest}
				canMark={canMark}
			/>
			{earlier.length > 0 && (
				<details className="text-xs">
					<summary className="w-fit cursor-default rounded-sm text-muted-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
						Earlier ({earlier.length})
					</summary>
					<div className="mt-3 flex flex-col gap-4">
						{earlier.map((r) => (
							<Answer
								key={r.id}
								run={r}
								canMark={canMark}
							/>
						))}
					</div>
				</details>
			)}
		</section>
	);
}

function Answer({ run: r, canMark }: { run: Run; canMark: boolean }) {
	const [mark, setMark] = useState(r.mark);
	useEffect(() => setMark(r.mark), [r.mark]);
	return (
		<div className="flex flex-col gap-2">
			<div>
				<p className="flex items-baseline justify-between gap-2 text-sm font-medium">
					{DID[r.outcome ?? ""] ?? "Looked at it"}
					<span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
						{formatAgo(r.created_at)}
					</span>
				</p>
				{r.cause && (
					<p className="text-xs break-words text-muted-foreground">
						{[WHY[r.cause], r.reason].filter(Boolean).join(" ")}
					</p>
				)}
				{r.told_customer && (
					<p className="text-xs text-muted-foreground">
						The customer was told a person will answer.
					</p>
				)}
			</div>
			<AnswerSources sources={r.sources} />
			<LookedUp steps={r.steps} />
			<div className="flex items-center justify-between gap-2">
				{canMark && r.reply ? (
					<AnswerMark
						id={r.id}
						mark={mark}
						onMark={setMark}
					/>
				) : (
					<span />
				)}
				{r.cost_usd !== null && (
					<span
						className="text-xs text-muted-foreground tabular-nums"
						title={`${r.model}, ${(r.tokens.input + r.tokens.output).toLocaleString()} tokens`}
					>
						{dollars(r.cost_usd)}
					</span>
				)}
			</div>
		</div>
	);
}
