import { createFileRoute, Link } from "@tanstack/react-router";
import {
	AlarmClock,
	AtSign,
	CalendarClock,
	Check,
	CheckCircle2,
	Frown,
	Inbox,
	ListTodo,
	type LucideIcon,
	ShieldAlert,
	Stamp as StampIcon,
	Undo2,
	UserX,
} from "lucide-react";
import type { ReactNode } from "react";
import { Page, PageHeader } from "@/components/page";
import { Stamp } from "@/components/record";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { todayFn } from "@/functions/today";
import { formatRelative } from "@/lib/format";
import { useMe } from "@/lib/me";
import {
	ago,
	Ph,
	pick,
	rememberedRows,
	Sketch,
	sample,
	usePage,
	useRememberRows,
	useSketching,
} from "@/lib/sketch";
import {
	isLate,
	packShape,
	restOfMine,
	type SectionKey,
	todaySections,
	unpackShape,
} from "@/lib/today";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/today")({
	loader: () => todayFn(),
	head: () => ({ meta: [{ title: "Today · Mailroom" }] }),
	component: TodayPage,
	pendingComponent: TodaySketch,
});

type Data = Awaited<ReturnType<typeof todayFn>>;

const SHAPE = "today:shape";

/** The sections it had last time, with as many rows. */
function TodaySketch() {
	const me = useMe();
	const { rows, danger, late, overdue, unassigned } = unpackShape(
		rememberedRows(SHAPE, 0, Number.MAX_SAFE_INTEGER),
	);
	const brand = me.brands.length > 1 ? "Brand" : null;
	const id = (i: number) => `sketch-${i}`;
	const subject = (i: number) =>
		pick(i, ["A question about an invoice", "How do I export this?", "Adding more seats"]);
	return (
		<Sketch
			data={
				{
					name: me.user.name || me.user.email,
					day: "",
					timezone: "UTC",
					approvals: sample(rows.approvals, (i) => ({
						id: id(i),
						name: "Monthly product update",
						brand,
						requested_by: "Someone",
						requested_at: ago(60),
					})),
					sent_back: sample(rows.sentBack, (i) => ({
						id: id(i),
						name: "Monthly product update",
						brand,
						reviewed_by: "Someone",
						reviewed_at: ago(60),
					})),
					sla: sample(rows.sla, (i) => ({
						id: id(i),
						subject: subject(i),
						contact: "ana@example.com",
						brand,
						assignee: null,
						priority: null as never,
						breached: late,
						due_at: ago(late ? 90 : -90),
					})),
					mine: {
						count: rows.mine,
						conversations: sample(rows.mine, (i) => ({
							id: `mine-${i}`,
							subject: subject(i),
							contact: "ana@example.com",
							brand,
							priority: null as never,
							channel: null as never,
							last_message_at: ago(120),
						})),
					},
					follow_ups: sample(rows.followUps, (i) => ({
						id: id(i),
						text: "Call them about the renewal",
						due_at: ago(120),
						overdue,
						author: "Someone",
						brand,
						contact: { id: id(i), name: "Ana", email: "ana@example.com" } as never,
					})),
					unassigned: unassigned ? 3 : 0,
					mentions: sample(rows.mentions, (i) => ({
						conversation_id: id(i),
						subject: subject(i),
						author: "Someone",
						text: "Can you take a look at this one?",
						at: ago(60 + i),
					})),
					going_out: sample(rows.goingOut, (i) => ({
						id: id(i),
						name: "Monthly product update",
						brand,
						status: "scheduled" as never,
						scheduled_at: ago(-120),
						queued: 0,
					})),
					unhappy: sample(rows.unhappy, (i) => ({
						survey_id: id(i),
						survey: "How did we do?",
						kind: "nps" as never,
						score: 3,
						comment: null,
						email: "ana@example.com",
						contact_id: null,
						conversation_id: null,
						source: null as never,
						at: ago(60 + i),
					})),
					deliverability: sample(rows.delivery, () => ({
						level: danger ? ("danger" as const) : ("warning" as const),
						brand,
						text: "Marketing email is near the bounce or complaint limit over the last 7 days.",
						link: "/insights",
					})),
				} satisfies Data
			}
		>
			<TodayPage />
		</Sketch>
	);
}

const greeting = () => {
	const h = new Date().getHours();
	return h < 12 ? "Good morning" : h < 19 ? "Good afternoon" : "Good evening";
};

const timeOf = (at: string | null, tz: string) =>
	at
		? new Intl.DateTimeFormat(undefined, {
				timeZone: tz,
				hour: "numeric",
				minute: "2-digit",
			}).format(new Date(at))
		: "";

/** When an SLA is due, said plainly: "in 40 min", "25 min late". */
function dueText(at: string | null, breached: boolean) {
	if (!at) return breached ? "Missed" : "";
	const min = Math.round((Date.parse(at) - Date.now()) / 60_000);
	if (min < 0 || breached) {
		const late = Math.abs(min);
		return late >= 60 ? `${Math.round(late / 60)} h late` : `${late} min late`;
	}
	return min >= 60 ? `in ${Math.round(min / 60)} h` : `in ${min} min`;
}

type Tone = "red" | "amber" | "plain";

/** A section with something in it: what it is, how many, and a row each. */
function Section({
	icon: Icon,
	title,
	hint,
	count,
	note,
	tone = "plain",
	action,
	children,
}: {
	icon: LucideIcon;
	title: string;
	hint?: string;
	count: number;
	/** Beside the count, when some are worse than others ("2 late"). */
	note?: string | null;
	tone?: Tone;
	action?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<Card className="gap-0 overflow-hidden p-0">
			<div className="flex items-center gap-3 px-4 py-3 sm:px-5">
				<Icon
					className={cn(
						"size-4.5 shrink-0",
						tone === "red"
							? "text-destructive"
							: tone === "amber"
								? "text-warning"
								: "text-muted-foreground",
					)}
				/>
				<div className="min-w-0 flex-1">
					<h2 className="flex items-center gap-2 font-medium">
						{title}
						<span className="text-muted-foreground tabular-nums">
							<Ph>{count}</Ph>
						</span>
						{note && (
							<Badge variant="destructive">
								<Ph>{note}</Ph>
							</Badge>
						)}
					</h2>
					{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
				</div>
				{action}
			</div>
			{children && <ul className="divide-y border-t border-border/70">{children}</ul>}
		</Card>
	);
}

function Row({
	to,
	params,
	search,
	title,
	whole,
	meta,
	side,
}: {
	to: string;
	params?: Record<string, string>;
	search?: Record<string, string>;
	title: ReactNode;
	/** Never cut off: a sentence that says what's wrong. */
	whole?: boolean;
	meta?: ReactNode;
	side?: ReactNode;
}) {
	return (
		<li className="relative flex items-center gap-3 px-4 py-3 sm:px-5 hover:bg-accent/30">
			<div className="min-w-0 flex-1">
				<Link
					// biome-ignore lint/suspicious/noExplicitAny: links to several routes
					to={to as any}
					// biome-ignore lint/suspicious/noExplicitAny: their params
					params={params as any}
					// biome-ignore lint/suspicious/noExplicitAny: and their filters
					search={search as any}
					className={cn(
						"block text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
						!whole && "truncate",
					)}
				>
					<Ph>{title}</Ph>
				</Link>
				{meta && (
					<p className="truncate text-xs text-muted-foreground">
						<Ph>{meta}</Ph>
					</p>
				)}
			</div>
			{side && (
				<div
					data-ph
					className="shrink-0 text-right text-xs"
				>
					{side}
				</div>
			)}
		</li>
	);
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** The sections with nothing in them, in one quiet line. */
function ClearLine({ names }: { names: string[] }) {
	return (
		<p className="flex items-start gap-2 px-1 text-sm text-muted-foreground">
			<CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
			<span>
				<span className="font-medium text-foreground">All clear</span> on{" "}
				{list.format(names)}.
			</span>
		</p>
	);
}

/** Nothing needs anyone: a stamp, cancelled with today's postmark, and where to go instead. */
function AllClear({ date }: { date: string }) {
	return (
		<Card className="items-center px-6 py-14 text-center sm:py-20">
			<div className="relative w-[10.25rem]">
				<Stamp
					icon={Check}
					tone="green"
					className="size-16"
				/>
				<Postmark date={date} />
			</div>
			<h2 className="mt-7 text-lg font-semibold tracking-[-0.015em]">All clear</h2>
			<p className="mt-1 max-w-sm text-base text-balance text-muted-foreground">
				Nobody is waiting on you. Late replies, approvals and delivery problems show up here
				when there are any.
			</p>
			<div className="mt-6 flex flex-wrap justify-center gap-2">
				<Button
					asChild
					variant="outline"
				>
					<Link to="/received">Open the inbox</Link>
				</Button>
				<Button
					asChild
					variant="ghost"
				>
					<Link to="/">See the overview</Link>
				</Button>
			</div>
		</Card>
	);
}

/** The mark a post office leaves over a stamp: its round date and the waves that cancel it. */
function Postmark({ date }: { date: string }) {
	return (
		<svg
			viewBox="0 0 120 52"
			aria-hidden="true"
			className="absolute top-3 left-11 w-[7.5rem] -rotate-6 text-foreground/45"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.1"
			strokeLinecap="round"
		>
			<circle
				cx="26"
				cy="26"
				r="22"
			/>
			<circle
				cx="26"
				cy="26"
				r="18.5"
				strokeWidth=".6"
			/>
			<text
				data-ph
				x="26"
				y="29"
				textAnchor="middle"
				fontSize="8.5"
				fontWeight="600"
				letterSpacing=".4"
				fill="currentColor"
				stroke="none"
			>
				{date}
			</text>
			{[14, 22, 30, 38].map((y) => (
				<path
					key={y}
					d={`M${y === 14 || y === 38 ? 46 : 50} ${y}q5 -4 10 0t10 0t10 0t10 0t10 0t10 0`}
				/>
			))}
		</svg>
	);
}

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

const RED = "text-destructive";
const AMBER = "text-[color-mix(in_oklab,var(--warning),var(--foreground)_30%)]";
const ACTION = "shrink-0 text-xs text-muted-foreground transition-colors hover:text-foreground";

function TodayPage() {
	const { data } = usePage(Route);
	const d: Data = data;
	const sketching = useSketching();
	useRememberRows(SHAPE, sketching ? undefined : packShape(d));
	const mine = restOfMine(d);
	const late = d.sla.filter((x) => isLate(x)).length;
	const overdue = d.follow_ups.filter((x) => x.overdue).length;
	const { show, clear } = todaySections(d);
	const now = new Date();
	// The server draws the skeleton in its own hour and language: stand-ins there.
	const date = sketching
		? "Wednesday, November 25"
		: new Intl.DateTimeFormat(undefined, {
				timeZone: d.timezone,
				weekday: "long",
				month: "long",
				day: "numeric",
			}).format(now);
	const postmark = sketching
		? "NOV 25"
		: new Intl.DateTimeFormat("en", { timeZone: d.timezone, month: "short", day: "numeric" })
				.format(now)
				.toUpperCase();
	const first = d.name.split(/[\s@]/)[0];
	const sections: Record<SectionKey, ReactNode> = {
		delivery: (
			<Section
				icon={ShieldAlert}
				title="Delivery"
				hint="Email that's paused, near a limit, or from a domain that fails its checks."
				count={d.deliverability.length}
				tone={d.deliverability.some((x) => x.level === "danger") ? "red" : "amber"}
				action={
					<Link
						to="/"
						className={ACTION}
					>
						Overview
					</Link>
				}
			>
				{d.deliverability.map((x, i) => (
					<Row
						key={`${x.text}-${i}`}
						to={x.link}
						// A paused brand's sending is in Settings › Sending.
						search={x.link === "/settings" ? { tab: "sending" } : undefined}
						title={x.text}
						whole
						meta={x.brand ?? undefined}
						side={
							<Badge variant={x.level === "danger" ? "destructive" : "secondary"}>
								{x.level === "danger" ? "Act now" : "Watch"}
							</Badge>
						}
					/>
				))}
			</Section>
		),
		sla: (
			<Section
				icon={AlarmClock}
				title="Reply times"
				hint="Open conversations past their reply or resolve time, or within 2 hours of it."
				count={d.sla.length}
				note={late ? `${late} late` : null}
				tone={late ? "red" : "amber"}
			>
				{d.sla.map((x) => (
					<Row
						key={x.id}
						to="/received/$id"
						params={{ id: x.id }}
						title={x.subject}
						meta={join(
							x.contact,
							x.brand,
							x.assignee ? `with ${x.assignee}` : "unassigned",
						)}
						side={
							<span className={cn("font-medium", isLate(x) ? RED : AMBER)}>
								{dueText(x.due_at, x.breached)}
							</span>
						}
					/>
				))}
			</Section>
		),
		approvals: (
			<Section
				icon={StampIcon}
				title="Waiting for approval"
				hint={
					d.approvals.length
						? "Broadcasts someone asked you to review."
						: "Your broadcasts, sent back with changes."
				}
				count={d.approvals.length + d.sent_back.length}
				tone="amber"
			>
				{d.approvals.map((x) => (
					<Row
						key={x.id}
						to="/broadcasts/$id"
						params={{ id: x.id }}
						title={x.name}
						meta={join(
							x.requested_by && `${x.requested_by} asked`,
							x.brand,
							x.requested_at && formatRelative(x.requested_at),
						)}
						side={<Badge variant="secondary">Review</Badge>}
					/>
				))}
				{d.sent_back.map((x) => (
					<Row
						key={x.id}
						to="/broadcasts/$id"
						params={{ id: x.id }}
						title={x.name}
						meta={join(
							x.reviewed_by && `${x.reviewed_by} asked for changes`,
							x.brand,
							x.reviewed_at && formatRelative(x.reviewed_at),
						)}
						side={
							<span className={cn("flex items-center gap-1 font-medium", AMBER)}>
								<Undo2 className="size-3.5" />
								Changes
							</span>
						}
					/>
				))}
			</Section>
		),
		follow_ups: (
			<Section
				icon={ListTodo}
				title="Your follow-ups"
				hint="Reminders on contacts, due today or late."
				count={d.follow_ups.length}
				note={overdue ? `${overdue} late` : null}
				tone={overdue ? "red" : "plain"}
			>
				{d.follow_ups.map((f) => (
					<Row
						key={f.id}
						to="/contacts/$id"
						params={{ id: f.contact.id }}
						title={f.text}
						meta={join(f.contact.name ?? f.contact.email, f.brand, `from ${f.author}`)}
						side={
							<span className={cn("font-medium", f.overdue ? RED : AMBER)}>
								{f.overdue ? "Late, " : "Due "}
								{formatRelative(f.due_at)}
							</span>
						}
					/>
				))}
			</Section>
		),
		mentions: (
			<Section
				icon={AtSign}
				title="Notes that mention you"
				hint="On open conversations, the last 3 days."
				count={d.mentions.length}
			>
				{d.mentions.map((m) => (
					<Row
						key={`${m.conversation_id}-${m.at}`}
						to="/received/$id"
						params={{ id: m.conversation_id }}
						title={`${m.author}: “${m.text}”`}
						meta={join(m.subject, formatRelative(m.at))}
					/>
				))}
			</Section>
		),
		unhappy: (
			<Section
				icon={Frown}
				title="Unhappy answers"
				hint="Low scores from your surveys, the last 24 hours."
				count={d.unhappy.length}
			>
				{d.unhappy.map((r, i) => (
					<Row
						key={`${r.survey_id}-${r.at}-${i}`}
						to={
							r.conversation_id
								? "/received/$id"
								: r.contact_id
									? "/contacts/$id"
									: "/surveys/$id"
						}
						params={{
							id: r.conversation_id ?? r.contact_id ?? r.survey_id,
						}}
						title={
							<>
								<span className="mr-2 inline-flex size-6 items-center justify-center rounded bg-destructive/12 text-xs font-semibold text-destructive tabular-nums">
									{r.score}
								</span>
								{r.email ?? "A visitor"}
							</>
						}
						meta={join(
							r.comment ? `“${r.comment}”` : null,
							r.survey,
							formatRelative(r.at),
						)}
					/>
				))}
			</Section>
		),
		mine: (
			<Section
				icon={Inbox}
				title="Assigned to you"
				hint={late ? "Open conversations that aren't late." : "Open conversations."}
				count={mine.count}
				action={
					<Link
						to="/received"
						search={{ view: "mine" }}
						className={ACTION}
					>
						See them all
					</Link>
				}
			>
				{mine.conversations.map((x) => (
					<Row
						key={x.id}
						to="/received/$id"
						params={{ id: x.id }}
						title={x.subject}
						meta={join(x.contact, x.brand, x.channel === "chat" && "chat")}
						side={
							<span className="flex flex-col items-end gap-1">
								{x.priority === "urgent" || x.priority === "high" ? (
									<Badge variant="destructive">{x.priority}</Badge>
								) : null}
								<span className="text-muted-foreground">
									{formatRelative(x.last_message_at)}
								</span>
							</span>
						}
					/>
				))}
			</Section>
		),
		unassigned: (
			<Section
				icon={UserX}
				title="Assigned to nobody"
				hint="Open conversations no one has taken yet."
				count={d.unassigned}
				action={
					<Button
						asChild
						variant="outline"
						size="sm"
					>
						<Link
							to="/received"
							search={{ view: "unassigned" }}
						>
							Pick one up
						</Link>
					</Button>
				}
			/>
		),
		going_out: (
			<Section
				icon={CalendarClock}
				title="Going out today"
				hint="Broadcasts sending now or scheduled before midnight."
				count={d.going_out.length}
			>
				{d.going_out.map((x) => (
					<Row
						key={x.id}
						to="/broadcasts/$id"
						params={{ id: x.id }}
						title={x.name}
						meta={join(
							x.brand,
							x.status === "sending" && `${x.queued.toLocaleString()} queued`,
						)}
						side={
							x.status === "sending" ? (
								<Badge>Sending</Badge>
							) : (
								<span className="font-medium tabular-nums">
									{timeOf(x.scheduled_at, d.timezone)}
								</span>
							)
						}
					/>
				))}
			</Section>
		),
	};
	return (
		<Page className="max-w-4xl">
			<PageHeader
				title={
					<Ph>
						{sketching ? "Good afternoon" : greeting()}, {first}
					</Ph>
				}
				description={
					<>
						<Ph>{date}</Ph>
						{show.length > 0 && ". What needs you, most urgent first."}
					</>
				}
			/>
			{show.length === 0 ? (
				<AllClear date={postmark} />
			) : (
				<div className="flex flex-col gap-4">
					{show.map((k) => (
						<div key={k}>{sections[k]}</div>
					))}
				</div>
			)}
			{show.length > 0 && clear.length > 0 && <ClearLine names={clear} />}
			<p className="px-1 text-xs text-faint">
				Your assistant sees the same list with the MCP tool get_today.
			</p>
		</Page>
	);
}
