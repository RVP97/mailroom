import { Link, useRouter } from "@tanstack/react-router";
import {
	FlaskConical,
	MessageCircleQuestion,
	Play,
	RotateCcw,
	Sparkles,
	Square,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AnswerMark, AnswerSources, dollars, LookedUp, WHY } from "@/components/ai-answer";
import type { AiConfig } from "@/components/ai-settings-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
	aiAgentPageFn,
	aiDraftHelpArticleFn,
	closeAgentGapFn,
	continueAiTestFn,
	estimateAiTestFn,
	startAiTestFn,
	stopAiTestFn,
} from "@/functions/ai";
import { saveArticleFn } from "@/functions/help-center";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { useMe } from "@/lib/me";
import { allows } from "@/lib/permissions";
import { Ph, useSketching } from "@/lib/sketch";

type PageData = Awaited<ReturnType<typeof aiAgentPageFn>>;
type Test = NonNullable<PageData["test"]>;
type Run = Test["runs"][number];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Tests on past conversations, and what the agent couldn't answer in them or for real. */
export function AiTrials({ config, canEdit }: { config: AiConfig | null; canEdit: boolean }) {
	const sketching = useSketching();
	const [data, setData] = useState<PageData | null>(null);
	const load = useCallback(async () => {
		try {
			setData(await aiAgentPageFn());
		} catch (error) {
			toast.error(await errorMessage(error));
		}
	}, []);
	useEffect(() => {
		if (!sketching) void load();
	}, [load, sketching]);
	return (
		<>
			<TestsCard
				config={config}
				canEdit={canEdit}
				loaded={data !== null}
				test={data?.test ?? null}
				setTest={(next) => setData((d) => d && { ...d, test: next(d.test) })}
				// What it couldn't answer in the test joins the list below.
				onFinished={load}
			/>
			<GapsCard
				configured={Boolean(config?.configured)}
				gaps={data?.gaps ?? null}
				onDismissed={(id) =>
					setData((d) => d && { ...d, gaps: d.gaps.filter((g) => g.id !== id) })
				}
			/>
		</>
	);
}

/** The agent on conversations the team already resolved, before it answers anyone. */
function TestsCard({
	config,
	canEdit,
	loaded,
	test,
	setTest,
	onFinished,
}: {
	config: AiConfig | null;
	canEdit: boolean;
	loaded: boolean;
	test: Test | null;
	setTest: (next: (t: Test | null) => Test | null) => void;
	onFinished: () => Promise<void>;
}) {
	const me = useMe();
	const canMark = allows(me.active?.access, "inbox:reply");
	const [asking, setAsking] = useState<"new" | "again" | null>(null);
	const [show, setShow] = useState<"all" | "answered" | "handed_over" | "bad">("all");
	const [shown, setShown] = useState(5);
	const latest = useRef({ setTest, onFinished });
	latest.current = { setTest, onFinished };

	// It goes on only while this is open: each answer asks for the next few.
	const running = canEdit && test?.status === "running" ? test.id : null;
	useEffect(() => {
		if (!running) return;
		let stop = false;
		void (async () => {
			while (!stop) {
				try {
					const next = await continueAiTestFn({ data: { id: running } });
					if (stop) return;
					latest.current.setTest((t) =>
						t?.id === running && t.status === "running" ? next : t,
					);
					if (next.status !== "running") return void latest.current.onFinished();
					// Everything left is with another tab: look again in a moment.
					await new Promise((r) => setTimeout(r, 1500));
				} catch (error) {
					if (!stop) toast.error(await errorMessage(error));
					return;
				}
			}
		})();
		return () => {
			stop = true;
		};
	}, [running]);

	const s = test?.summary;
	const runs = (test?.runs ?? []).filter(
		(r) =>
			r.status === "done" &&
			(show === "all" || (show === "bad" ? r.mark === "bad" : r.outcome === show)),
	);
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<FlaskConical className="size-4 text-muted-foreground" />
					Try it on past conversations
				</CardTitle>
				<CardDescription>
					See what it would have said in conversations your team resolved, next to what
					the person said. Nothing is sent, and nothing is changed in your app.
				</CardDescription>
				{canEdit && (
					<CardAction>
						{test?.status === "running" ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={async () => {
									try {
										const stopped = await stopAiTestFn({
											data: { id: test.id },
										});
										setTest(() => stopped);
									} catch (error) {
										toast.error(await errorMessage(error));
									}
								}}
							>
								<Square />
								Stop
							</Button>
						) : (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!config?.configured || !loaded}
								onClick={() => setAsking("new")}
							>
								<Play />
								Test it
							</Button>
						)}
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{!test || !s ? (
					<p className="text-sm text-muted-foreground">
						<Ph>
							{!loaded || !config
								? "Loading…"
								: config.configured
									? "No test yet. You see what it costs before it starts."
									: "Connect a provider first."}
						</Ph>
					</p>
				) : (
					<>
						<dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
							<Stat
								label="Would have answered"
								value={s.answered}
								before={test.before?.answered}
							/>
							<Stat
								label="Handed over"
								value={s.handed_over}
								before={test.before?.handed_over}
							/>
							<Stat
								label="Marked wrong"
								value={s.marked_bad}
								before={test.before?.marked_bad}
							/>
							<Stat
								label={`Spent of ${dollars(test.limit_usd)}`}
								value={dollars(s.spent_usd)}
							/>
						</dl>
						<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
							<p
								role="status"
								className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
							>
								{test.status === "running" && <Spinner className="shrink-0" />}
								{test.status === "running"
									? `${s.done} of ${plural(s.conversations, "conversation")}. Keep this page open.`
									: test.status === "stopped"
										? `Stopped after ${s.done} of ${s.conversations}. ${test.stopped_why ?? ""}`
										: `${plural(s.done, "conversation")}, ${formatRelative(test.created_at)}, with ${test.model}.`}
							</p>
							{canEdit && test.status !== "running" && config?.configured && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setAsking("again")}
								>
									<RotateCcw />
									Run the same ones again
								</Button>
							)}
						</div>
						{s.done > 0 && (
							<>
								<Select
									value={show}
									onValueChange={(v) => {
										setShow(v as typeof show);
										setShown(5);
									}}
								>
									<SelectTrigger
										aria-label="Which conversations"
										className="w-full sm:w-56"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="all">All ({s.done})</SelectItem>
										<SelectItem value="answered">
											Would have answered ({s.answered})
										</SelectItem>
										<SelectItem value="handed_over">
											Handed over ({s.handed_over})
										</SelectItem>
										<SelectItem value="bad">
											Marked wrong ({s.marked_bad})
										</SelectItem>
									</SelectContent>
								</Select>
								<ul className="flex flex-col gap-3">
									{runs.slice(0, shown).map((r) => (
										<SideBySide
											key={r.id}
											run={r}
											canMark={canMark}
											onMark={(mark) =>
												setTest((t) => t && marked(t, r.id, mark))
											}
										/>
									))}
								</ul>
								{runs.length === 0 && (
									<p className="text-sm text-muted-foreground">None.</p>
								)}
								{runs.length > shown && (
									<Button
										type="button"
										variant="outline"
										size="sm"
										className="self-center"
										onClick={() => setShown((n) => n + 10)}
									>
										Show {Math.min(10, runs.length - shown)} more
									</Button>
								)}
							</>
						)}
					</>
				)}
			</CardContent>
			{asking && (
				<StartDialog
					again={asking === "again" ? test : null}
					onClose={() => setAsking(null)}
					onStarted={(t) => {
						setTest(() => t);
						setShow("all");
						setShown(5);
						setAsking(null);
					}}
				/>
			)}
		</Card>
	);
}

/** The test with one answer marked, and its counts right. */
function marked(t: Test, id: string, mark: Run["mark"]): Test {
	const runs = t.runs.map((r) => (r.id === id ? { ...r, mark } : r));
	return {
		...t,
		runs,
		summary: {
			...t.summary,
			marked_good: runs.filter((r) => r.mark === "good").length,
			marked_bad: runs.filter((r) => r.mark === "bad").length,
		},
	};
}

function Stat({
	label,
	value,
	before,
}: {
	label: string;
	value: number | string;
	before?: number;
}) {
	return (
		<div className="flex flex-col-reverse justify-end">
			<dt className="text-xs text-muted-foreground">{label}</dt>
			<dd className="text-xl font-semibold tabular-nums">
				{value}
				{before !== undefined && (
					<span className="ml-1.5 text-xs font-normal text-muted-foreground">
						was {before}
					</span>
				)}
			</dd>
		</div>
	);
}

function SideBySide({
	run: r,
	canMark,
	onMark,
}: {
	run: Run;
	canMark: boolean;
	onMark: (mark: Run["mark"]) => void;
}) {
	return (
		<li className="flex flex-col gap-3 rounded-lg border p-3.5">
			<div className="flex items-start justify-between gap-3">
				<p className="line-clamp-4 min-w-0 text-sm font-medium break-words whitespace-pre-line">
					{r.question || r.subject || "(only files)"}
				</p>
				<Button
					variant="ghost"
					size="xs"
					asChild
				>
					<Link
						to="/received/$id"
						params={{ id: r.conversation_id }}
					>
						Open
					</Link>
				</Button>
			</div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<div className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/50 p-3">
					<p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
						AI agent
						{r.outcome === "handed_over" && (
							<Badge variant="outline">Handed over</Badge>
						)}
						{r.outcome === "nothing" && (
							<Badge variant="outline">Nothing to answer</Badge>
						)}
						{r.before?.mark === "bad" && (
							<span className="font-normal text-muted-foreground">
								marked wrong last time
							</span>
						)}
					</p>
					{r.outcome !== "answered" && (
						<p className="text-sm break-words text-muted-foreground">
							{WHY[r.cause ?? ""] ?? null} {r.reason}
						</p>
					)}
					{r.reply && r.outcome !== "nothing" && (
						<p className="text-sm break-words whitespace-pre-line">{r.reply}</p>
					)}
					<AnswerSources sources={r.sources} />
					<LookedUp steps={r.steps} />
				</div>
				<div className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/50 p-3">
					<p className="text-xs font-medium">Your team</p>
					<p className="line-clamp-[12] text-sm break-words whitespace-pre-line">
						{r.person_answer}
					</p>
				</div>
			</div>
			{canMark && (
				<AnswerMark
					id={r.id}
					mark={r.mark}
					onMark={onMark}
				/>
			)}
		</li>
	);
}

type Estimate = Awaited<ReturnType<typeof estimateAiTestFn>>;

/** What it costs, the most it may cost, and Start. */
function StartDialog({
	again,
	onClose,
	onStarted,
}: {
	again: Test | null;
	onClose: () => void;
	onStarted: (t: Test) => void;
}) {
	const [count, setCount] = useState("20");
	const [estimate, setEstimate] = useState<Estimate | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [limit, setLimit] = useState("");
	const [typed, setTyped] = useState(false);
	const [busy, setBusy] = useState(false);
	const againId = again?.id;
	const choice = useCallback(
		() => (againId ? { rerun_of: againId } : { conversations: Number(count) }),
		[againId, count],
	);
	useEffect(() => {
		let stop = false;
		setEstimate(null);
		setFailed(null);
		estimateAiTestFn({ data: choice() })
			.then((e) => !stop && setEstimate(e))
			.catch(async (error) => {
				const text = await errorMessage(error);
				if (!stop) setFailed(text);
			});
		return () => {
			stop = true;
		};
	}, [choice]);
	const usd = estimate?.estimate_usd ?? null;
	// Room for conversations that take more than usual.
	const suggested = usd == null ? "" : Math.max(0.1, Math.ceil(usd * 20) / 10).toFixed(2);
	const value = typed ? limit : suggested;
	const ready = usd != null && !!estimate?.conversations && Number(value) > 0;
	return (
		<Dialog
			open
			onOpenChange={(o) => !o && onClose()}
		>
			<DialogContent className="sm:max-w-md">
				<form
					className="contents"
					onSubmit={async (e) => {
						e.preventDefault();
						if (busy) return;
						setBusy(true);
						try {
							onStarted(
								await startAiTestFn({
									data: { ...choice(), limit_usd: Number(value) },
								}),
							);
						} catch (error) {
							toast.error(await errorMessage(error));
						} finally {
							setBusy(false);
						}
					}}
				>
					<DialogHeader>
						<DialogTitle>
							{again ? "Run the same ones again" : "Test the AI agent"}
						</DialogTitle>
						<DialogDescription>
							{again
								? "The same questions, with the instructions and articles as they are now."
								: "It answers your latest resolved conversations. No customer sees anything."}
						</DialogDescription>
					</DialogHeader>
					<DialogBody className="gap-5">
						{!again && (
							<Field>
								<FieldLabel htmlFor="test-count">Conversations</FieldLabel>
								<Select
									value={count}
									onValueChange={setCount}
								>
									<SelectTrigger
										id="test-count"
										className="w-full"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{["5", "10", "20", "50"].map((n) => (
											<SelectItem
												key={n}
												value={n}
											>
												The latest {n}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						)}
						<p
							role="status"
							className="min-h-10 text-sm"
						>
							{failed ? (
								<span className="text-destructive">{failed}</span>
							) : !estimate ? (
								<span className="text-muted-foreground">Working out the cost…</span>
							) : !estimate.conversations ? (
								"There are no resolved conversations that a person answered yet."
							) : usd == null ? (
								`Mailroom doesn't know what ${estimate.model} costs. Write its price under AI provider first.`
							) : (
								<>
									About <strong>{dollars(usd)}</strong> for{" "}
									{plural(estimate.conversations, "conversation")} with{" "}
									{estimate.model}. Your provider bills it.
								</>
							)}
						</p>
						<Field>
							<FieldLabel htmlFor="test-limit">Spend at most (US dollars)</FieldLabel>
							<Input
								id="test-limit"
								type="number"
								min={0.01}
								max={100}
								step={0.01}
								inputMode="decimal"
								value={value}
								onChange={(e) => {
									setTyped(true);
									setLimit(e.target.value);
								}}
							/>
							<FieldDescription>
								It stops when the next conversation wouldn't fit.
							</FieldDescription>
						</Field>
					</DialogBody>
					<DialogFooter>
						<Button
							type="submit"
							disabled={!ready || busy}
						>
							{busy && <Spinner />}
							Start
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** What it couldn't answer, each one an article to write. */
function GapsCard({
	configured,
	gaps,
	onDismissed,
}: {
	configured: boolean;
	gaps: PageData["gaps"] | null;
	onDismissed: (id: string) => void;
}) {
	const router = useRouter();
	const me = useMe();
	const canWrite = allows(me.active?.access, "help:edit");
	const [busy, setBusy] = useState<string | null>(null);

	const act = async (key: string, work: () => Promise<unknown>) => {
		setBusy(key);
		try {
			await work();
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setBusy(null);
		}
	};
	const write = async (
		brand: string,
		fields: {
			title: string;
			description?: string | null;
			category?: string | null;
			html?: string;
		},
	) => {
		const a = await saveArticleFn({ data: { brand, fields: { ...fields, status: "draft" } } });
		await router.navigate({ to: "/articles/$id", params: { id: a.id } });
	};
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<MessageCircleQuestion className="size-4 text-muted-foreground" />
					What it couldn't answer
				</CardTitle>
				<CardDescription>
					Questions from the last 90 days and from tests that nothing it knows covers, the
					most asked first. An article answers the next one.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{gaps?.length ? (
					<ul className="divide-y rounded-lg border">
						{gaps.map((g) => (
							<li
								key={g.id}
								className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center"
							>
								<div className="min-w-0 flex-1">
									<p className="text-sm font-medium break-words">{g.question}</p>
									<p className="text-xs text-muted-foreground">
										{plural(g.times, "conversation")} ·{" "}
										{formatRelative(g.last_at)}
									</p>
								</div>
								{canWrite && (
									<div className="flex flex-wrap gap-2">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={busy !== null}
											onClick={() =>
												void act(`w${g.id}`, () =>
													write(g.brand_id, {
														title: g.question.slice(0, 160),
													}),
												)
											}
										>
											{busy === `w${g.id}` && <Spinner />}
											Write an article
										</Button>
										{configured && (
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={busy !== null}
												onClick={() =>
													void act(`d${g.id}`, async () => {
														const d = await aiDraftHelpArticleFn({
															data: {
																brand: g.brand_id,
																question: g.question,
															},
														});
														await write(g.brand_id, {
															title: d.title,
															description: d.description,
															category: d.category,
															html: d.html,
														});
														toast.success(
															"Check the draft before you publish it",
														);
													})
												}
											>
												{busy === `d${g.id}` ? <Spinner /> : <Sparkles />}
												Draft with AI
											</Button>
										)}
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy !== null}
											onClick={() =>
												void act(`x${g.id}`, async () => {
													await closeAgentGapFn({ data: { id: g.id } });
													onDismissed(g.id);
												})
											}
										>
											Dismiss
										</Button>
									</div>
								)}
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-muted-foreground">
						<Ph>{gaps ? "Nothing yet." : "Loading…"}</Ph>
					</p>
				)}
			</CardContent>
		</Card>
	);
}
