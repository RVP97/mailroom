import type { ReactNode } from "react";
import type { AutomationData } from "@/components/automation-words";
import { formatMoney } from "@/lib/format";
import { Ph } from "@/lib/sketch";
import { cn } from "@/lib/utils";
import type { AutomationStats, PeopleOf, StepNumbers } from "@/server/automation-stats";

/** An automation's numbers: the strip over the canvas and a step's own, each opening its people. */

export type { StepNumbers };

/** The people someone asked for: whose number, and what it was called there. */
export type Ask = {
	/** Null: the automation's own number. */
	step: string | null;
	of: PeopleOf;
	label: string;
	title: string;
};

export type Numbers = {
	stats: AutomationStats;
	by: Map<string, StepNumbers>;
	/** The most people any step had: what the bars are measured against. */
	most: number;
};

const NONE = { goal: 0, unsubscribed: 0, failed: 0, exited: 0, canceled: 0, deleted: 0, total: 0 };

/** The numbers by step, with zeros for a step nobody has reached (one not published yet). */
export function numbersOf(
	stats: AutomationStats,
	steps: { key: string; type: StepNumbers["type"] }[],
): Numbers {
	const by = new Map(stats.steps.map((s) => [s.id, s]));
	for (const { key: id, type } of steps) {
		if (by.has(id)) continue;
		const branch = type === "condition" || type === "wait_event" || type === "split";
		const email = type === "send" || type === "email";
		by.set(id, {
			id,
			type,
			path: null,
			entered: 0,
			waiting: 0,
			went_on: 0,
			went_no: branch ? 0 : null,
			left: NONE,
			skipped: 0,
			email: email
				? {
						sent: 0,
						delivered: 0,
						opened: 0,
						clicked: 0,
						bounced: 0,
						unsubscribed: 0,
						revenue: [],
					}
				: null,
		});
	}
	const most = Math.max(stats.runs.started, ...stats.steps.map((s) => s.entered));
	return { stats, by, most };
}

/** Who left without reaching the goal: the ones it lost. */
export const dropped = (left: StepNumbers["left"]) => left.total - left.goal;

/** A part of a whole: 48%, 0.4%, or — of nothing. */
export function share(n: number, of: number) {
	if (!of) return "—";
	const v = (n / of) * 100;
	return `${v > 0 && v < 1 ? v.toFixed(1) : Math.round(v)}%`;
}

type Money = NonNullable<StepNumbers["email"]>["revenue"];
/** What was earned, in the currency most of it came in (+ when there's more in others). */
export const money = (m: Money) =>
	m[0] ? `${formatMoney(m[0].total, m[0].currency, true)}${m.length > 1 ? " +" : ""}` : "—";

/** Every email's earnings together, each currency apart. */
function earned(stats: AutomationStats): Money {
	const by = new Map<string | null, Money[number]>();
	for (const s of stats.steps)
		for (const m of s.email?.revenue ?? []) {
			const was = by.get(m.currency);
			by.set(m.currency, {
				currency: m.currency,
				total: (was?.total ?? 0) + m.total,
				purchases: (was?.purchases ?? 0) + m.purchases,
			});
		}
	return [...by.values()].sort((a, b) => b.total - a.total);
}

/** The automation's own numbers, over the canvas. */
export function Strip({
	stats,
	goal,
	loading,
	onPeople,
}: {
	stats: AutomationStats;
	/** It has a goal. */
	goal: boolean;
	loading: boolean;
	onPeople: (ask: Ask) => void;
}) {
	const { runs } = stats;
	const income = earned(stats);
	const cells: { label: string; value: string; note?: string; ask?: Ask["of"]; n?: number }[] = [
		{ label: "Started", value: runs.started.toLocaleString(), ask: "entered", n: runs.started },
		{ label: "Under way", value: runs.active.toLocaleString(), ask: "waiting", n: runs.active },
		{
			label: "Finished",
			value: runs.finished.toLocaleString(),
			note: runs.started ? share(runs.finished, runs.started) : undefined,
			ask: "went_on",
			n: runs.finished,
		},
		{
			label: "Left early",
			value: dropped(runs.left).toLocaleString(),
			note: runs.started ? share(dropped(runs.left), runs.started) : undefined,
			ask: "dropped",
			n: dropped(runs.left),
		},
		// Always there, so the strip keeps its shape from one automation to the next.
		{
			label: "Reached the goal",
			value: goal || runs.goal ? runs.goal.toLocaleString() : "—",
			note: !(goal || runs.goal)
				? "None set"
				: runs.started
					? share(runs.goal, runs.started)
					: undefined,
			ask: "goal",
			n: runs.goal,
		},
		{
			label: "Earned",
			value: money(income),
			note: income[0]
				? `${income[0].purchases.toLocaleString()} ${income[0].purchases === 1 ? "purchase" : "purchases"}`
				: undefined,
		},
	];
	return (
		<dl
			className={cn(
				"grid min-w-0 flex-1 grid-cols-3 gap-y-1 px-2 py-2 transition-opacity sm:flex",
				loading && "opacity-50",
			)}
			aria-busy={loading || undefined}
		>
			{cells.map((c) => {
				const { ask } = c;
				const inner = (
					<>
						<dt className="truncate text-xs text-muted-foreground">{c.label}</dt>
						<dd className="flex items-baseline gap-1.5 text-base font-semibold tabular-nums">
							<Ph>{c.value}</Ph>
							{c.note && (
								<span className="truncate text-xs font-normal text-muted-foreground">
									<Ph>{c.note}</Ph>
								</span>
							)}
						</dd>
					</>
				);
				const look =
					"relative flex min-w-0 flex-col rounded-lg px-2.5 py-1.5 sm:flex-1 sm:px-3";
				return (
					<div
						key={c.label}
						className={cn(look, ask && c.n && "hover:bg-accent")}
					>
						{inner}
						{ask && !!c.n && (
							<button
								type="button"
								aria-label={`${c.label}: ${c.value}. See who`}
								className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() =>
									onPeople({ step: null, of: ask, label: c.label, title: "" })
								}
							/>
						)}
					</div>
				);
			})}
		</dl>
	);
}

/** Why someone left, as the panel and the people list say it. */
export const WHY: Record<string, string> = {
	goal: "Reached the goal",
	unsubscribed: "Unsubscribed",
	failed: "Failed",
	exited: "Ended here",
	canceled: "Stopped by hand",
	deleted: "Contact deleted",
};

/** All of a step's numbers, in its panel. */
export function StepNumbersList({
	n,
	title,
	sides,
	stats,
	draft,
	onPeople,
}: {
	n: StepNumbers;
	title: string;
	/** What a branching step's sides are called. */
	sides?: [string, string];
	stats: AutomationStats;
	/** The step isn't published yet: nobody can have reached it. */
	draft: boolean;
	onPeople: (ask: Ask) => void;
}) {
	const row = (label: string, of: PeopleOf, count: number, whole?: number, sub?: boolean) => (
		<Row
			key={of}
			label={label}
			value={count.toLocaleString()}
			note={whole === undefined ? "" : share(count, whole)}
			sub={sub}
			onClick={count ? () => onPeople({ step: n.id, of, label, title }) : undefined}
		/>
	);
	const e = n.email;
	return (
		<div className="flex flex-col gap-5">
			{draft && (
				<p className="text-xs text-muted-foreground">
					Not published yet, so nobody has reached this step.
				</p>
			)}
			<Group title="People">
				{row("Reached it", "entered", n.entered)}
				{row("There now", "waiting", n.waiting)}
				{sides ? (
					<>
						{row(sides[0], "went_on", n.went_on, n.entered)}
						{row(sides[1], "went_no", n.went_no ?? 0, n.entered)}
					</>
				) : (
					row("Went on", "went_on", n.went_on, n.entered)
				)}
				{e &&
					n.skipped > 0 &&
					row("Got no email (paused or quiet)", "skipped", n.skipped, n.entered, true)}
				{row("Left here", "left", n.left.total, n.entered)}
				{(["goal", "unsubscribed", "failed", "exited", "canceled", "deleted"] as const).map(
					(k) => n.left[k] > 0 && row(WHY[k] as string, k, n.left[k], n.entered, true),
				)}
			</Group>
			{e && (
				<Group title="Email">
					{row("Sent", "sent", e.sent)}
					{row("Delivered", "delivered", e.delivered, e.sent)}
					{row("Opened", "opened", e.opened, e.sent)}
					{row("Clicked", "clicked", e.clicked, e.sent)}
					{row("Unsubscribed from it", "opted_out", e.unsubscribed, e.sent)}
					{row("Bounced", "bounced", e.bounced, e.sent)}
				</Group>
			)}
			{e && e.revenue.length > 0 && (
				<Group title="Earned">
					{e.revenue.map((m) => (
						<Row
							key={m.currency}
							label={`${m.purchases.toLocaleString()} ${m.purchases === 1 ? "purchase" : "purchases"}`}
							value={formatMoney(m.total, m.currency)}
							note=""
							onClick={() =>
								onPeople({ step: n.id, of: "bought", label: "Bought", title })
							}
						/>
					))}
				</Group>
			)}
			<Footnote
				stats={stats}
				email={!!e}
			/>
		</div>
	);
}

function Footnote({ stats, email }: { stats: AutomationStats; email: boolean }) {
	const days = stats.from
		? Math.round((Date.now() - Date.parse(stats.from)) / 86_400_000)
		: Number.POSITIVE_INFINITY;
	const since = stats.counted_since;
	const notes = [
		stats.from ? "Counts who reached it in these days, and what they did since." : null,
		since && (!stats.from || since.slice(0, 10) > stats.from)
			? `Steps are counted since ${new Date(since).toLocaleDateString(undefined, { dateStyle: "medium" })}.`
			: null,
		email && days > stats.emails_kept_days
			? `Emails are kept ${stats.emails_kept_days} days, so older ones aren't in these numbers.`
			: null,
	].filter(Boolean);
	return notes.length ? <p className="text-xs text-muted-foreground">{notes.join(" ")}</p> : null;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col">
			<h3 className="pb-1 text-xs font-medium text-muted-foreground">{title}</h3>
			<ul className="-mx-2 flex flex-col">{children}</ul>
		</section>
	);
}

function Row({
	label,
	value,
	note,
	sub,
	onClick,
}: {
	label: string;
	value: string;
	note: string;
	sub?: boolean;
	onClick?: () => void;
}) {
	const inner = (
		<>
			<span className={cn("min-w-0 flex-1 truncate", sub && "pl-3 text-muted-foreground")}>
				{label}
			</span>
			<span className={cn("tabular-nums", sub ? "text-muted-foreground" : "font-medium")}>
				{value}
			</span>
			<span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
				{note}
			</span>
		</>
	);
	const look = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm";
	return (
		<li>
			{onClick ? (
				<button
					type="button"
					onClick={onClick}
					className={cn(
						look,
						"cursor-pointer outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
					)}
				>
					{inner}
				</button>
			) : (
				<span className={cn(look, "text-muted-foreground [&>*]:font-normal")}>{inner}</span>
			)}
		</li>
	);
}

/** The days the numbers can count. */
export const RANGES: { days: number | null; label: string }[] = [
	{ days: 7, label: "Last 7 days" },
	{ days: 30, label: "Last 30 days" },
	{ days: 90, label: "Last 90 days" },
	{ days: 365, label: "Last 12 months" },
	{ days: null, label: "All time" },
];

/** Whether it has anything to count: it's been on, or someone has gone through it. */
export const hasNumbers = (x: AutomationData) =>
	x.automation.status !== "draft" || Object.values(x.counts).some((n) => (n ?? 0) > 0);
