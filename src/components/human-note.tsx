import { formatDay, formatNumber } from "@/lib/format";
import { useMe } from "@/lib/me";
import { Ph } from "@/lib/sketch";
import { cn } from "@/lib/utils";

/**
 * What the opens and clicks beside it leave out, in a line: how many emails only a machine opened
 * or clicked (src/server/human.ts) and, when the numbers start before Mailroom told them apart,
 * from which day it does.
 */
export function HumanNote({
	stats,
	from,
	className,
}: {
	stats: { opened: number; clicked: number; human_opened: number; human_clicked: number };
	/** When the numbers start: an ISO time, or how many days back. */
	from: string | number | null;
	className?: string;
}) {
	const opened = Math.max(0, stats.opened - stats.human_opened);
	const clicked = Math.max(0, stats.clicked - stats.human_clicked);
	const since = useSplitAfter(from);
	// All of it from before: nothing was left out, and it isn't all people's either.
	if (since && !opened && !clicked)
		return (
			<p className={cn("text-xs text-muted-foreground", className)}>
				Every open and click counts here, automatic ones too: Mailroom tells them apart
				since {since}.
			</p>
		);
	return (
		<p className={cn("text-xs text-muted-foreground", className)}>
			Opens and clicks are people's. Left out:{" "}
			<span className="tabular-nums">
				<Ph>{formatNumber(opened)}</Ph>
			</span>{" "}
			{opened === 1 ? "email" : "emails"} only opened automatically and{" "}
			<span className="tabular-nums">
				<Ph>{formatNumber(clicked)}</Ph>
			</span>{" "}
			only clicked automatically, by Apple Mail's privacy protection or security scanners.
			<SplitSince from={from} />
		</p>
	);
}

/** The day the split starts, when the numbers go back further than it. */
export function SplitSince({ from }: { from: string | number | null }) {
	const since = useSplitAfter(from);
	return since && <> Before {since} every open and click counts.</>;
}

/** The day the split starts, if that's after `from`. */
function useSplitAfter(from: string | number | null) {
	const since = useMe()?.humanSplitAt;
	const start =
		typeof from === "number" ? Date.now() - from * 86_400_000 : Date.parse(from ?? "");
	return since && start < Date.parse(since) ? formatDay(since.slice(0, 10)) : null;
}
