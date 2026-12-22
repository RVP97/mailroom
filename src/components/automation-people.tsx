import { Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PATH_LABELS, STEP_EYEBROW, stepIcon, stepTone } from "@/components/automation-canvas";
import { type Ask, WHY } from "@/components/automation-numbers";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { automationPeopleFn, automationRunFn, cancelRunFn } from "@/functions/automations";
import type { StepType } from "@/lib/automation-form";
import { errorMessage } from "@/lib/errors";
import { formatAgo, formatDateTime, formatStamp } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Who's behind a number of an automation, and one person's path through it. */

type People = Awaited<ReturnType<typeof automationPeopleFn>>;
type Person = People["data"][number];
type Path = Awaited<ReturnType<typeof automationRunFn>>;

export const RUN_BADGE: Record<string, { status: string; label: string }> = {
	active: { status: "sending", label: "Under way" },
	done: { status: "delivered", label: "Finished" },
	exited: { status: "canceled", label: "Left" },
	failed: { status: "failed", label: "Failed" },
	canceled: { status: "canceled", label: "Stopped" },
};

export function RunBadge({ status, goal }: { status: string; goal?: boolean }) {
	const b = goal
		? { status: "delivered", label: "Reached the goal" }
		: (RUN_BADGE[status] ?? { status, label: status });
	return (
		<StatusBadge
			status={b.status}
			label={b.label}
		/>
	);
}

const nameOf = (p: { first_name: string | null; last_name: string | null }) =>
	[p.first_name, p.last_name].filter(Boolean).join(" ");

/** What the sheet shows: the people of a number, or one run (picked from the latest). */
export type Showing = { ask: Ask } | { run: string };

export function AutomationPeople({
	automation,
	days,
	range,
	showing,
	onClose,
	titleOf,
	canStop,
}: {
	automation: string;
	/** The days the numbers count; null: all. */
	days: number | null;
	/** The same in words. */
	range: string;
	showing: Showing | null;
	onClose: () => void;
	/** A step's title now; null when it's not in the automation any more. */
	titleOf: (step: string) => string | null;
	canStop: boolean;
}) {
	// What it showed stays while it closes.
	const [last, setLast] = useState(showing);
	if (showing && showing !== last) setLast(showing);
	const [run, setRun] = useState<string | null>(null);
	useEffect(() => setRun(showing && "run" in showing ? showing.run : null), [showing]);
	const ask = last && "ask" in last ? last.ask : null;
	const waiting = ask?.of === "waiting";
	return (
		<Sheet
			open={!!showing}
			onOpenChange={(v) => !v && onClose()}
		>
			<SheetContent>
				{/* Both stay, so going back finds the list where it was. */}
				{ask && (
					<div className={cn("flex min-h-0 flex-1 flex-col", run && "hidden")}>
						<SheetHeader>
							<SheetTitle>{ask.label}</SheetTitle>
							<SheetDescription className="truncate">
								{[ask.title, waiting ? "Everyone there now" : range]
									.filter(Boolean)
									.join(" · ")}
							</SheetDescription>
						</SheetHeader>
						<PeopleList
							key={`${ask.step}-${ask.of}-${days}`}
							automation={automation}
							ask={ask}
							days={days}
							onPick={setRun}
						/>
					</div>
				)}
				{run && (
					<PathView
						key={run}
						automation={automation}
						run={run}
						onBack={ask ? () => setRun(null) : undefined}
						titleOf={titleOf}
						canStop={canStop}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}

function PeopleList({
	automation,
	ask,
	days,
	onPick,
}: {
	automation: string;
	ask: Ask;
	days: number | null;
	onPick: (run: string) => void;
}) {
	const [people, setPeople] = useState<Person[] | null>(null);
	const [next, setNext] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const gone = useRef(false);
	const load = async (before: string | null) => {
		setBusy(true);
		setError(null);
		try {
			const page = await automationPeopleFn({
				data: { id: automation, step: ask.step, of: ask.of, days, before },
			});
			if (gone.current) return;
			setPeople((was) => [...(before ? (was ?? []) : []), ...page.data]);
			setNext(page.next);
		} catch (e) {
			const why = await errorMessage(e);
			if (!gone.current) setError(why);
		} finally {
			if (!gone.current) setBusy(false);
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: once; another number is another list (its key)
	useEffect(() => {
		gone.current = false;
		void load(null);
		return () => {
			gone.current = true;
		};
	}, []);

	if (error && !people)
		return (
			<Notice>
				<p>{error}</p>
				<Button
					variant="outline"
					onClick={() => load(null)}
				>
					Try again
				</Button>
			</Notice>
		);
	if (!people)
		return (
			<Notice>
				<Spinner />
			</Notice>
		);
	if (!people.length)
		return <Notice>No one to show: their contact or their run was deleted since.</Notice>;
	return (
		<div className="min-h-0 flex-1 overflow-y-auto">
			<ul className="flex flex-col p-2">
				{people.map((p) => {
					const name = nameOf(p);
					const left = p.outcome && p.outcome !== "on" && p.outcome !== "no";
					return (
						<li key={`${p.run_id}-${p.at}`}>
							<button
								type="button"
								onClick={() => onPick(p.run_id)}
								className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
							>
								<span className="flex min-w-0 flex-1 flex-col">
									<span className="truncate text-sm font-medium">
										{name || p.email || "Deleted contact"}
									</span>
									<span className="truncate text-xs text-muted-foreground">
										{[
											name && p.email,
											ask.of === "dropped" || ask.of === "left"
												? left && WHY[p.outcome as string]
												: null,
										]
											.filter(Boolean)
											.join(" · ") || RUN_BADGE[p.status]?.label}
									</span>
								</span>
								<time
									dateTime={p.at}
									title={formatDateTime(p.at)}
									className="shrink-0 text-xs text-muted-foreground tabular-nums"
								>
									{formatAgo(p.at)}
								</time>
								<ChevronRight className="size-3.5 shrink-0 text-faint" />
							</button>
						</li>
					);
				})}
			</ul>
			{(next || error) && (
				<div className="flex flex-col items-center gap-2 px-4 pb-4">
					{error && <p className="text-xs text-destructive">{error}</p>}
					<Button
						variant="outline"
						disabled={busy}
						onClick={() => load(next)}
					>
						{busy && <Spinner />}
						Show more
					</Button>
				</div>
			)}
		</div>
	);
}

const Notice = ({ children }: { children: ReactNode }) => (
	<div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 py-16 text-center text-sm text-muted-foreground">
		{children}
	</div>
);

/** How a step ended for them, in words: on a branching step, the side they took. */
function outcomeOf(type: StepType, outcome: string | null) {
	const sides = PATH_LABELS[type];
	// Its "no" side without steps ends the run there.
	if (sides && (outcome === "on" || outcome === "no" || outcome === "exited"))
		return `Took “${sides[outcome === "on" ? 0 : 1]}”`;
	return outcome === "on" ? "Went on" : (WHY[outcome ?? ""] ?? null);
}

/** The time between two moments: 3 min, 2 h, 4 days. */
function after(from: string, to: string) {
	const s = (Date.parse(to) - Date.parse(from)) / 1000;
	if (s < 60) return null;
	if (s < 3600) return `${Math.round(s / 60)} min`;
	if (s < 86_400 * 2) return `${Math.round(s / 3600)} h`;
	return `${Math.round(s / 86_400)} days`;
}

function PathView({
	automation,
	run,
	onBack,
	titleOf,
	canStop,
}: {
	automation: string;
	run: string;
	onBack?: () => void;
	titleOf: (step: string) => string | null;
	canStop: boolean;
}) {
	const router = useRouter();
	const [path, setPath] = useState<Path | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [stopping, setStopping] = useState(false);
	const load = () =>
		automationRunFn({ data: { id: automation, run } })
			.then(setPath)
			.catch(async (e) => setError(await errorMessage(e)));
	// biome-ignore lint/correctness/useExhaustiveDependencies: once; another person is another view (its key)
	useEffect(() => void load(), []);
	const back = useRef<HTMLButtonElement>(null);
	useEffect(() => back.current?.focus(), []);
	const name = path && (nameOf(path.contact) || path.contact.email || "Deleted contact");
	const stop = async () => {
		setStopping(true);
		try {
			await cancelRunFn({ data: { automation, run } });
			await Promise.all([load(), router.invalidate()]);
		} catch (e) {
			toast.error(await errorMessage(e));
		} finally {
			setStopping(false);
		}
	};
	return (
		<>
			<SheetHeader>
				<div className="flex items-center gap-2">
					{onBack && (
						<Button
							ref={back}
							size="icon"
							variant="ghost"
							className="-ml-2 size-7"
							aria-label="Back to the list"
							onClick={onBack}
						>
							<ArrowLeft />
						</Button>
					)}
					<SheetTitle className="min-w-0 truncate">{name ?? "Their path"}</SheetTitle>
				</div>
				<SheetDescription className="truncate">
					{path?.contact.first_name || path?.contact.last_name
						? path.contact.email
						: "Their path through it"}
				</SheetDescription>
			</SheetHeader>
			{error ? (
				<Notice>{error}</Notice>
			) : !path ? (
				<Notice>
					<Spinner />
				</Notice>
			) : (
				<div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
					<div className="flex flex-wrap items-center gap-2 pb-4">
						<RunBadge
							status={path.status}
							goal={!!path.converted_at}
						/>
						<span className="text-xs text-muted-foreground">
							Started {formatStamp(path.created_at)}
						</span>
						<span className="ml-auto flex gap-2">
							{path.contact.email && (
								<Button
									asChild
									size="sm"
									variant="outline"
								>
									<Link
										to="/contacts/$id"
										params={{ id: path.contact.id }}
									>
										Contact
									</Link>
								</Button>
							)}
							{canStop && path.status === "active" && (
								<Button
									size="sm"
									variant="outline"
									disabled={stopping}
									onClick={stop}
								>
									{stopping ? <Spinner /> : <X />}
									Stop
								</Button>
							)}
						</span>
					</div>
					{path.error && path.status !== "done" && (
						<p className="pb-4 text-sm text-muted-foreground">{path.error}</p>
					)}
					{path.partial && (
						<p className="pb-4 text-xs text-muted-foreground">
							They started before Mailroom kept each step, so the first ones may be
							missing.
						</p>
					)}
					<ol className="flex flex-col">
						{path.steps.map((s, i) => {
							const kind = { type: s.type, action: "add" as const };
							const Icon = stepIcon(kind);
							const title = titleOf(s.step_id);
							const took = s.left_at && after(s.entered_at, s.left_at);
							const here = !s.left_at && path.status === "active";
							const left =
								s.outcome &&
								s.outcome !== "on" &&
								s.outcome !== "no" &&
								!(PATH_LABELS[s.type] && s.outcome === "exited");
							return (
								<li
									key={`${s.step_id}-${s.entered_at}`}
									className="relative flex gap-3 pb-5 last:pb-0"
								>
									{i < path.steps.length - 1 && (
										<span className="absolute top-8 bottom-1 left-[13.5px] w-px bg-border-strong" />
									)}
									<span
										className={cn(
											"flex size-7 shrink-0 items-center justify-center rounded-md",
											stepTone(s.type).tile,
										)}
									>
										<Icon className="size-3.5" />
									</span>
									<div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
										<div className="flex items-baseline justify-between gap-3">
											<span className="min-w-0 truncate text-sm font-medium">
												{title ?? STEP_EYEBROW[s.type]}
											</span>
											<time
												dateTime={s.entered_at}
												title={formatDateTime(s.entered_at)}
												className="shrink-0 text-xs text-muted-foreground tabular-nums"
											>
												{formatStamp(s.entered_at)}
											</time>
										</div>
										<span
											className={cn(
												"text-xs text-muted-foreground",
												left && s.outcome !== "goal" && "text-destructive",
											)}
										>
											{here
												? path.next_at &&
													Date.parse(path.next_at) > Date.now()
													? `Here now, until ${formatStamp(path.next_at)}${s.type === "wait_event" ? " at the latest" : ""}`
													: "Here now"
												: [
														outcomeOf(s.type, s.outcome),
														took && `after ${took}`,
														!title && "this step was removed since",
													]
														.filter(Boolean)
														.join(" · ")}
										</span>
										{s.email && (
											<Link
												to="/emails/$id"
												params={{ id: s.email.id }}
												disabled={s.email.subject === null}
												className="mt-1 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs shadow-[0_0_0_1px_var(--border)] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-disabled:pointer-events-none"
											>
												<span className="min-w-0 flex-1 truncate">
													{s.email.subject ??
														"This email was deleted since"}
												</span>
												<span className="shrink-0 text-muted-foreground">
													{s.email.clicked_at
														? `Clicked ${formatStamp(s.email.clicked_at)}`
														: s.email.opened_at
															? `Opened ${formatStamp(s.email.opened_at)}`
															: s.email.status === "bounced"
																? "Bounced"
																: s.email.sent_at
																	? "Not opened"
																	: ""}
												</span>
											</Link>
										)}
									</div>
								</li>
							);
						})}
					</ol>
					{path.status !== "active" && (
						<p className="flex items-center gap-3 pt-5 text-xs text-muted-foreground">
							<span className="flex size-7 shrink-0 items-center justify-center">
								<span className="size-1.5 rounded-full bg-faint" />
							</span>
							{path.converted_at
								? `Reached the goal ${formatStamp(path.converted_at)}`
								: `${RUN_BADGE[path.status]?.label ?? "Ended"} ${formatStamp(path.updated_at)}`}
						</p>
					)}
				</div>
			)}
		</>
	);
}
