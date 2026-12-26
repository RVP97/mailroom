import { Link } from "@tanstack/react-router";
import { ExternalLink, FileText, Lock, ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { markAiAnswerFn } from "@/functions/ai";
import { errorMessage } from "@/lib/errors";

/** The parts of an AI agent's answer, as the inbox and the tests show them. */

type Source = {
	id: string;
	kind: "article" | "source" | "saved" | "action" | "customer";
	ref: string | null;
	title: string;
	url: string | null;
	public: boolean;
	cited: boolean;
};
type Step = { tool: string; input: string; ok: boolean; result: string };

/** Why a person got it (HandoverCause in src/server/ai-agent.ts). */
export const WHY: Record<string, string> = {
	no_answer: "Nothing it knows answers this.",
	asked_person: "The customer asked for a person.",
	upset: "The customer is upset.",
	needs_person: "Someone has to do or decide something.",
	rule: "One of your handover rules.",
};

/** Small amounts to the cent: $0, <$0.01, $1.20. */
export const dollars = (n: number) => (n === 0 ? "$0" : n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);

export function AnswerSources({ sources }: { sources: Source[] }) {
	const cited = sources.filter((s) => s.cited);
	if (!cited.length) return null;
	return (
		<div>
			<p className="text-xs text-muted-foreground">From</p>
			<ul className="mt-1 flex flex-col gap-1">
				{cited.map((s) => (
					<li
						key={s.id}
						className="flex min-w-0 items-center gap-1.5 text-xs"
					>
						{s.public ? (
							<ExternalLink className="size-3 shrink-0 text-muted-foreground" />
						) : s.kind === "article" ? (
							<FileText className="size-3 shrink-0 text-muted-foreground" />
						) : (
							<Lock
								aria-label="Only your team sees this source"
								className="size-3 shrink-0 text-muted-foreground"
							/>
						)}
						<SourceName s={s} />
					</li>
				))}
			</ul>
		</div>
	);
}

function SourceName({ s }: { s: Source }) {
	const className = "min-w-0 truncate underline-offset-2 hover:underline";
	if (s.kind === "article" && s.ref)
		return (
			<Link
				to="/articles/$id"
				params={{ id: s.ref }}
				className={className}
			>
				{s.title}
			</Link>
		);
	if (s.url && /^https?:\/\//i.test(s.url))
		return (
			<a
				href={s.url}
				target="_blank"
				rel="noopener noreferrer"
				className={className}
			>
				{s.title}
			</a>
		);
	return <span className="min-w-0 truncate">{s.title}</span>;
}

const TOOLS: Record<string, string> = {
	search_knowledge: "Searched",
	read_article: "Read",
	customer_details: "Looked up the customer",
};

/** What it asked for on the way, folded. */
export function LookedUp({ steps }: { steps: Step[] }) {
	if (!steps.length) return null;
	return (
		<details className="group text-xs text-muted-foreground">
			<summary className="w-fit cursor-default rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
				What it looked up ({steps.length})
			</summary>
			<ol className="mt-1.5 flex flex-col gap-1.5">
				{steps.map((s, i) => (
					<li
						key={i}
						className="break-words"
					>
						<span className="text-foreground">
							{TOOLS[s.tool] ?? `Ran ${s.tool.replace(/^action_/, "")}`}
							{s.input && s.tool !== "read_article" ? ` “${s.input}”` : ""}
						</span>
						{": "}
						{s.result}
					</li>
				))}
			</ol>
		</details>
	);
}

/** Good or wrong. Pressing the same one again takes it away. */
export function AnswerMark({
	id,
	mark,
	onMark,
}: {
	id: string;
	mark: "good" | "bad" | null;
	onMark: (mark: "good" | "bad" | null) => void;
}) {
	const [busy, setBusy] = useState(false);
	const set = async (next: "good" | "bad") => {
		const to = mark === next ? null : next;
		setBusy(true);
		onMark(to);
		try {
			await markAiAnswerFn({ data: { id, mark: to } });
		} catch (error) {
			onMark(mark);
			toast.error(await errorMessage(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex items-center gap-1.5">
			<Button
				type="button"
				variant={mark === "good" ? "secondary" : "ghost"}
				size="xs"
				aria-pressed={mark === "good"}
				disabled={busy}
				onClick={() => void set("good")}
			>
				<ThumbsUp />
				Good
			</Button>
			<Button
				type="button"
				variant={mark === "bad" ? "secondary" : "ghost"}
				size="xs"
				aria-pressed={mark === "bad"}
				disabled={busy}
				onClick={() => void set("bad")}
			>
				<ThumbsDown />
				Wrong
			</Button>
		</div>
	);
}
