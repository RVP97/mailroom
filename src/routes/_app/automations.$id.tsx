import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import {
	ArrowLeft,
	FlaskConical,
	ListChecks,
	MoreHorizontal,
	Pause,
	Play,
	Redo2,
	RotateCcw,
	Settings2,
	Trash2,
	Undo2,
	Upload,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { ApiDrawer } from "@/components/api-drawer";
import {
	AutomationCanvas,
	AutomationList,
	type CanvasHandle,
	type CanvasProps,
	PATH_LABELS,
	STEP_KINDS,
	stepIcon,
	stepTone,
	TRIGGER_ICON,
} from "@/components/automation-canvas";
import { DryRunDialog } from "@/components/automation-dry-run";
import { EventInput, StepFields, TriggerFields } from "@/components/automation-fields";
import {
	type Ask,
	hasNumbers,
	numbersOf,
	RANGES,
	StepNumbersList,
	Strip,
} from "@/components/automation-numbers";
import { AutomationPeople, RunBadge, type Showing } from "@/components/automation-people";
import { type Check, ReadyDialog } from "@/components/automation-ready";
import { AutomationStatus, triggerLabel } from "@/components/automation-status";
import {
	type AutomationData as Data,
	describeStep,
	describeTrigger,
} from "@/components/automation-words";
import { isTyping } from "@/components/command-menu";
import { Confirm } from "@/components/confirm";
import { DraftGuard, DraftStatus } from "@/components/draft-status";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	automationStatsFn,
	deleteAutomationFn,
	discardAutomationDraftFn,
	getAutomationFn,
	pauseAutomationFn,
	publishAutomationFn,
	saveAutomationDraftFn,
} from "@/functions/automations";
import {
	blank,
	type Form,
	findStep,
	formOf,
	insertStep,
	removeStep,
	type SavedStep,
	type SavedTrigger,
	type Step,
	stepAtPath,
	toFields,
	updateStep,
} from "@/lib/automation-form";
import { STATS_DAYS } from "@/lib/automation-steps";
import {
	changeKey,
	type EditHistory,
	newHistory,
	record,
	redo as redoStep,
	undo as undoStep,
} from "@/lib/edit-history";
import { errorMessage } from "@/lib/errors";
import { formatAgo, formatStamp } from "@/lib/format";
import { useMe } from "@/lib/me";
import { allows } from "@/lib/permissions";
import {
	ago,
	listedRow,
	Ph,
	pick,
	rememberedRows,
	Sketch,
	sample,
	usePage,
	useRememberRows,
} from "@/lib/sketch";
import { useDraft } from "@/lib/use-draft";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/automations/$id")({
	loader: ({ params }) => getAutomationFn({ data: { id: params.id } }),
	head: ({ loaderData }) => ({
		meta: [{ title: `${loaderData?.automation.name ?? "Automation"} · Mailroom` }],
	}),
	component: AutomationPage,
	pendingComponent: AutomationSketch,
});

const NO_ONE = {
	goal: 0,
	unsubscribed: 0,
	failed: 0,
	exited: 0,
	canceled: 0,
	deleted: 0,
	total: 0,
};

/** Whether the last automation opened had numbers to show. */
const COUNTED = "automation:numbers";

function AutomationSketch() {
	const { params } = usePage(Route);
	const row = listedRow<
		Data["automation"] & { counts?: { active: number; done: number; exited: number } }
	>("automations", params.id);
	const id = params.id ?? "";
	const { active = 0, done = 0, exited = 0 } = row?.counts ?? {};
	/** Whether contacts went through it. Not known, as the last one opened: often the same, reloaded. */
	const ran = row ? active + done + exited > 0 : rememberedRows(COUNTED, 1) > 0;
	return (
		<Sketch
			data={
				{
					automation: {
						object: "automation",
						id,
						brand_id: row?.brand_id ?? "",
						name: row?.name ?? "Automation",
						status: row?.status ?? (ran ? "active" : "draft"),
						trigger: row?.trigger ?? { type: "contact.created" },
						steps: row?.steps ?? [],
						reentry: false,
						goal_event: row?.goal_event ?? null,
						draft: row?.draft ?? null,
						created_at: ago(60 * 24),
						updated_at: ago(60),
					},
					brand: null,
					counts: {
						active,
						done,
						exited,
						failed: 0,
						canceled: 0,
						converted: 0,
					},
					stats: {
						object: "automation_stats",
						id,
						from: null,
						to: null,
						counted_since: null,
						emails_kept_days: 90,
						runs: { started: 120, active: 12, finished: 90, left: NO_ONE, goal: 0 },
						steps: [],
					},
					revenue: [],
					runs: ran
						? sample(6, (i) => ({
								id: String(i),
								contact_id: "",
								email: pick(i, [
									"ana@example.com",
									"li.wei@example.com",
									"joao@mail.example.com",
								]),
								status: "done" as const,
								step: 0,
								path: null,
								next_at: null,
								error: null,
								created_at: ago(60),
								updated_at: ago(60),
							}))
						: [],
					segments: [],
					topics: [],
					properties: [],
					broadcasts: [],
					templates: [],
					forms: [],
					newsletters: [],
					inboxes: [],
					team: [],
					events: [],
				} satisfies Data
			}
		>
			<AutomationPage />
		</Sketch>
	);
}

type Saved = Parameters<typeof formOf>[0];
/** The steps in order, with those of every "no" side. */
const flat = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...flat(s.no)]);

/** Whether the side panel has no column of its own: it opens over the page. */
const WIDE = "(min-width: 1024px)";
const watchWide = (done: () => void) => {
	const m = matchMedia(WIDE);
	m.addEventListener("change", done);
	return () => m.removeEventListener("change", done);
};
const useWide = () =>
	useSyncExternalStore(
		watchWide,
		() => matchMedia(WIDE).matches,
		() => true,
	);

function AutomationPage() {
	const { data } = usePage(Route);
	const saved = data.automation;
	const router = useRouter();
	const me = useMe();
	const canEdit = allows(me.active?.access, "automations:edit");
	const canActivate = allows(me.active?.access, "automations:activate");
	const on = saved.status === "active";

	// ── The draft: it saves itself. What's on isn't touched until it's published. ──
	const turnOn = useRef(false);
	const editing = useDraft({
		id: saved.id,
		at: saved.updated_at,
		form: () => formOf(((canEdit && saved.draft) || saved) as Saved),
		toFields,
		editable: canEdit,
		automatic: canEdit,
		send: ({ id, fields, seen, publish }) => {
			const data = { id, fields: fields as unknown as SentFields, seen };
			return publish
				? publishAutomationFn({ data: { ...data, turnOn: turnOn.current } })
				: saveAutomationDraftFn({ data });
		},
		reload: false,
	});
	const { form, setForm, settle } = editing;
	const live = useMemo(() => formOf(saved as Saved), [saved]);
	const words = useMemo(() => JSON.stringify(toFields(form)), [form]);
	/** Changes contacts don't get yet. */
	const changed = saved.status !== "draft" && words !== JSON.stringify(toFields(live));

	// ── Undo and redo ──
	const history = useRef<EditHistory<Form>>(newHistory());
	const formRef = useRef(form);
	const wordsRef = useRef(words);
	const [, bump] = useState(0);
	useEffect(() => {
		// Another version was loaded over this one: there's no going back past it.
		if (form !== formRef.current && words !== wordsRef.current) {
			history.current = newHistory();
			bump((n) => n + 1);
		}
		formRef.current = form;
		wordsRef.current = words;
	}, [form, words]);
	const show = (next: Form) => {
		formRef.current = next;
		bump((n) => n + 1);
		setForm(next);
	};
	/** A change to keep a step for; ones with the same key close together are one (typing). */
	const change = (fn: (f: Form) => Form, key: string | null = null) => {
		const next = fn(formRef.current);
		if (next === formRef.current) return;
		history.current = record(history.current, formRef.current, key);
		show(next);
	};
	const step = (go: typeof undoStep) => {
		const to = canEdit && go(history.current, formRef.current);
		if (!to) return;
		history.current = to.history;
		show(to.doc);
	};
	const set = <K extends keyof Form>(k: K, v: Form[K]) =>
		change((f) => (f[k] === v ? f : { ...f, [k]: v }), `form:${String(k)}`);
	const setStep = (key: string, patch: Partial<Step>) =>
		change((f) => ({ ...f, steps: updateStep(f.steps, key, patch) }), changeKey(key, patch));

	// ── What's open ──
	const wide = useWide();
	const canvas = useRef<CanvasHandle>(null);
	const panel = useRef<HTMLElement>(null);
	const [selected, setSelected] = useState<string | null>(null);
	/** Its own settings, over the page where the panel has no column. */
	const [settings, setSettings] = useState(false);
	/** Which side of a step its panel shows, kept from one step to the next. */
	const [tab, setTab] = useState("settings");
	const [full, setFull] = useState(false);
	const [ready, setReady] = useState<"on" | "publish" | "check" | null>(null);
	const [showing, setShowing] = useState<Showing | null>(null);
	const [dry, setDry] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [discarding, setDiscarding] = useState(false);
	const [pausing, setPausing] = useState(false);
	const current = selected && selected !== "trigger" ? findStep(form.steps, selected) : null;
	const select = (key: string | null, keyboard = false) => {
		setSelected(key);
		if (key && keyboard && wide) requestAnimationFrame(() => panel.current?.focus());
	};
	const closePanel = () => {
		const was = selected;
		setSelected(null);
		setSettings(false);
		if (was) canvas.current?.focus(was);
	};

	const keys = useRef({ undo: () => {}, redo: () => {}, idle: true });
	keys.current = {
		undo: () => step(undoStep),
		redo: () => step(redoStep),
		idle: !ready && !showing && !dry,
	};
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented) return;
			// While typing, the field's own.
			if (isTyping(e.target) || !keys.current.idle) return;
			const key = e.key.toLowerCase();
			if (key === "z") keys.current[e.shiftKey ? "redo" : "undo"]();
			else if (key === "y" && e.ctrlKey) keys.current.redo();
			else return;
			e.preventDefault();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// ── Numbers ──
	const counted = hasNumbers(data);
	useRememberRows(COUNTED, counted ? 1 : 0);
	const [days, setDays] = useState<number | null>(STATS_DAYS);
	const [other, setOther] = useState<{ days: number | null; stats: Data["stats"] } | null>(null);
	const [counting, setCounting] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: again when the page loads again
	useEffect(() => {
		if (days === STATS_DAYS) return setOther(null);
		let gone = false;
		setCounting(true);
		automationStatsFn({ data: { id: saved.id, days } })
			.then((stats) => !gone && setOther({ days, stats }))
			.catch(async (error) => {
				const why = await errorMessage(error);
				if (gone) return;
				toast.error(why);
				setDays(other?.days ?? STATS_DAYS);
			})
			.finally(() => !gone && setCounting(false));
		return () => {
			gone = true;
			setCounting(false);
		};
	}, [days, saved.id, data.stats]);
	const stats = days === STATS_DAYS ? data.stats : (other?.stats ?? data.stats);
	const numbers = useMemo(
		() => (counted ? numbersOf(stats, flat(form.steps)) : null),
		[counted, stats, form.steps],
	);
	const range = RANGES.find((r) => r.days === days)?.label ?? "";
	const ask = (a: Ask) => setShowing({ ask: a.step === null ? { ...a, title: form.name } : a });

	// ── What the last check found, until something changes ──
	const [checked, setChecked] = useState<{ words: string; check: Check } | null>(null);
	const problems: CanvasProps["problems"] = useMemo(() => {
		const out: CanvasProps["problems"] = new Map();
		if (checked?.words === words)
			for (const p of checked.check.problems) {
				const at = p.step_id ?? (p.code.startsWith("trigger") ? "trigger" : null);
				if (at && !out.has(at)) out.set(at, p);
			}
		return out;
	}, [checked, words]);

	const describe = (s: Step) => describeStep(s, data);
	const titleOf = (id: string) => {
		const s = findStep(form.steps, id) ?? findStep(live.steps, id);
		return s && describe(s).title;
	};

	const go = async (action: "on" | "publish") => {
		turnOn.current = action === "on";
		const ok = await editing.save(true);
		turnOn.current = false;
		if (ok)
			toast.success(
				action === "on" ? "On: it starts for contacts from now" : "Changes published",
			);
		return ok;
	};
	const pause = async () => {
		setPausing(true);
		try {
			await editing.flush();
			await pauseAutomationFn({ data: { id: saved.id } });
			toast.success("Paused: nobody goes on until you turn it on again");
			await router.invalidate();
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setPausing(false);
		}
	};

	const remove = (key: string) => {
		change((f) => ({ ...f, steps: removeStep(f.steps, key) }));
		if (selected === key) setSelected(null);
	};
	const flow: CanvasProps = {
		form,
		selected,
		onSelect: select,
		onInsert: (at, index, kind) => {
			const added = { ...blank(kind.type), action: kind.action ?? "add" };
			change((f) => ({ ...f, steps: insertStep(f.steps, at, index, added) }));
			select(added.key);
		},
		onRemove: remove,
		describe,
		trigger: describeTrigger(form, data),
		editable: canEdit,
		numbers,
		onPeople: ask,
		problems,
	};

	const inPanel =
		selected === "trigger" ? (
			<Panel
				icon={TRIGGER_ICON[form.trigger]}
				tone={stepTone("trigger").tile}
				eyebrow="Trigger"
				title="What starts it"
				onClose={closePanel}
			>
				<TriggerFields
					form={form}
					set={set}
					data={data}
					disabled={!canEdit}
				/>
			</Panel>
		) : current ? (
			<StepPanel
				key={current.key}
				s={current}
				data={data}
				canEdit={canEdit}
				numbers={numbers}
				tab={tab}
				onTab={setTab}
				live={!!findStep(live.steps, current.key)}
				title={describe(current).title}
				setStep={(patch) => setStep(current.key, patch)}
				onClose={closePanel}
				onRemove={() => remove(current.key)}
				onPeople={ask}
			/>
		) : (
			<Overview
				form={form}
				set={set}
				disabled={!canEdit}
				data={data}
				changed={changed && canEdit}
				live={live}
				onDiscard={() => setDiscarding(true)}
				onRun={(run) => setShowing({ run })}
				onClose={wide ? undefined : closePanel}
			/>
		);

	return (
		<div
			className={cn(
				"flex flex-col bg-background",
				full
					? "fixed inset-0 z-40"
					: "min-h-[calc(100dvh-3rem)] sm:h-[calc(100dvh-3rem)] lg:h-[calc(100svh-1rem)]",
			)}
			onKeyDown={(e) => {
				if (e.key === "Escape" && full && !selected && !e.defaultPrevented) setFull(false);
			}}
		>
			<header className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-border/70 px-3 py-2.5 sm:flex-nowrap lg:rounded-t-xl">
				<div className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
					<Button
						asChild
						size="icon"
						variant="ghost"
						className="shrink-0"
					>
						<Link
							to="/automations"
							aria-label="All automations"
							title="All automations"
						>
							<ArrowLeft />
						</Link>
					</Button>
					<h1
						className="truncate text-base font-semibold"
						title={form.name}
					>
						<Ph>{form.name.trim() || "Untitled"}</Ph>
					</h1>
					<Ph className="shrink-0">
						<AutomationStatus status={saved.status} />
					</Ph>
					{canEdit && (
						<span className="ml-1 flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
							<Ph>
								<DraftStatus draft={editing} />
							</Ph>
							{changed && editing.view.state === "saved" && (
								<span title="Contacts get the version published before, until you publish this one.">
									· not live yet
								</span>
							)}
						</span>
					)}
				</div>
				<div className="flex items-center gap-1.5 max-sm:w-full">
					{canEdit && (
						<div className="mr-1 flex">
							<Button
								size="icon"
								variant="ghost"
								aria-label="Undo"
								title="Undo"
								disabled={!history.current.past.length}
								onClick={() => step(undoStep)}
							>
								<Undo2 />
							</Button>
							<Button
								size="icon"
								variant="ghost"
								aria-label="Redo"
								title="Redo"
								disabled={!history.current.future.length}
								onClick={() => step(redoStep)}
							>
								<Redo2 />
							</Button>
						</div>
					)}
					<Button
						size="icon"
						variant="outline"
						className="lg:hidden"
						aria-label="Settings and latest contacts"
						title="Settings and latest contacts"
						onClick={() => {
							setSelected(null);
							setSettings(true);
						}}
					>
						<Settings2 />
					</Button>
					<Button
						variant="outline"
						className="max-xl:hidden"
						onClick={() => setDry(true)}
					>
						<FlaskConical />
						Dry run
					</Button>
					<span className="max-md:hidden">
						<ApiDrawer
							title="This automation in the API"
							description="Needs a full-access key."
							calls={[
								...(saved.trigger.type === "event"
									? [
											{
												title: "Start it",
												method: "POST" as const,
												path: "/events",
												body: {
													event: saved.trigger.event,
													email: "ana@example.com",
													data: { room: "204" },
												},
											},
										]
									: []),
								{
									title: "Its runs",
									method: "GET",
									path: `/automations/${saved.id}/runs`,
								},
							]}
						/>
					</span>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="outline"
								size="icon"
								aria-label="More"
							>
								<MoreHorizontal />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem onSelect={() => setReady("check")}>
								<ListChecks /> Check for problems
							</DropdownMenuItem>
							<DropdownMenuItem
								className="xl:hidden"
								onSelect={() => setDry(true)}
							>
								<FlaskConical /> Dry run
							</DropdownMenuItem>
							{canEdit && (
								<>
									<DropdownMenuItem
										disabled={!changed}
										onSelect={() => setDiscarding(true)}
									>
										<RotateCcw /> Discard changes
									</DropdownMenuItem>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										variant="destructive"
										onSelect={() => setDeleting(true)}
									>
										<Trash2 /> Delete automation
									</DropdownMenuItem>
								</>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
					<span className="flex-1 sm:hidden" />
					{on && canActivate && (
						<Ph className="flex">
							<Button
								variant="outline"
								disabled={pausing}
								onClick={pause}
							>
								{pausing ? <Spinner /> : <Pause />}
								Pause
							</Button>
						</Ph>
					)}
					{changed && canEdit && (
						<Button
							variant={on ? "default" : "outline"}
							onClick={() => setReady("publish")}
						>
							<Upload />
							Publish
						</Button>
					)}
					{!on && canActivate && (
						<Ph className="flex">
							<Button onClick={() => setReady("on")}>
								<Play />
								Turn on
							</Button>
						</Ph>
					)}
				</div>
			</header>

			{counted && (
				<div className="flex flex-col border-b border-border/70 sm:flex-row sm:items-center">
					<Strip
						stats={stats}
						goal={!!live.goal_event}
						loading={counting}
						onPeople={ask}
					/>
					<div className="shrink-0 px-3 max-sm:pb-3">
						<Select
							value={String(days)}
							onValueChange={(v) => setDays(v === "null" ? null : Number(v))}
						>
							<SelectTrigger
								aria-label="Days counted"
								className="sm:w-36"
							>
								<SelectValue>
									{RANGES.find((r) => r.days === days)?.label}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{RANGES.map((r) => (
									<SelectItem
										key={r.label}
										value={String(r.days)}
									>
										{r.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				</div>
			)}

			<div className="flex min-h-0 flex-1">
				<AutomationCanvas
					ref={canvas}
					{...flow}
					full={full}
					onFull={() => setFull(!full)}
					className="flex-1 max-sm:hidden"
				/>
				<AutomationList
					{...flow}
					className="flex-1 sm:hidden"
				/>
				<aside
					ref={panel}
					tabIndex={-1}
					aria-label={selected ? "Step" : "Automation"}
					className="flex w-[360px] shrink-0 flex-col border-l border-border/70 outline-none max-lg:hidden xl:w-[380px]"
					onKeyDown={(e) => {
						if (e.key !== "Escape" || !selected || e.defaultPrevented) return;
						e.stopPropagation();
						closePanel();
					}}
				>
					{wide && inPanel}
				</aside>
			</div>

			<Sheet
				open={!wide && (!!selected || settings)}
				onOpenChange={(v) => !v && closePanel()}
			>
				<SheetContent
					showCloseButton={false}
					onOpenAutoFocus={(e) => e.preventDefault()}
				>
					<SheetTitle className="sr-only">
						{selected ? "Step" : "This automation"}
					</SheetTitle>
					<SheetDescription className="sr-only">
						{selected ? "Its settings and numbers" : "Its settings and latest contacts"}
					</SheetDescription>
					{!wide && inPanel}
				</SheetContent>
			</Sheet>
			<AutomationPeople
				automation={saved.id}
				days={days}
				range={range}
				showing={showing}
				onClose={() => setShowing(null)}
				titleOf={titleOf}
				canStop={canActivate}
			/>
			<ReadyDialog
				automation={saved.id}
				action={ready}
				changes={changed}
				underWay={stats.runs.active}
				settle={settle}
				onChecked={(check) => setChecked({ words: wordsRef.current, check })}
				onGo={go}
				onPick={(key) => {
					setReady(null);
					select(key);
					if (!key) setSettings(true);
				}}
				onClose={() => setReady(null)}
				titleOf={titleOf}
			/>
			<DryRunDialog
				automation={saved.id}
				open={dry}
				onOpenChange={setDry}
				settle={settle}
			/>
			<Confirm
				open={discarding}
				onOpenChange={setDiscarding}
				title="Discard the changes?"
				description="It goes back to the version contacts get now."
				action="Discard changes"
				onConfirm={async () => {
					try {
						await editing.flush();
						await discardAutomationDraftFn({ data: { id: saved.id } });
						await editing.takeTheirs();
					} catch (error) {
						toast.error(await errorMessage(error));
					}
				}}
			/>
			<Confirm
				open={deleting}
				onOpenChange={setDeleting}
				title="Delete this automation?"
				description="Runs under way stop. Emails already sent stay in the log."
				action="Delete automation"
				onConfirm={async () => {
					try {
						await deleteAutomationFn({ data: { id: saved.id } });
						editing.drop();
						toast.success("Automation deleted");
						await router.navigate({ to: "/automations" });
					} catch (error) {
						toast.error(await errorMessage(error));
					}
				}}
			/>
			<DraftGuard draft={editing} />
		</div>
	);
}

type SentFields = Parameters<typeof saveAutomationDraftFn>[0]["data"]["fields"];

function Panel({
	icon: Icon,
	tone,
	eyebrow,
	title,
	onClose,
	onRemove,
	children,
}: {
	icon: React.ComponentType<{ className?: string }>;
	tone: string;
	eyebrow: string;
	title: string;
	onClose: () => void;
	onRemove?: () => void;
	children: ReactNode;
}) {
	return (
		<>
			<div className="flex items-start gap-3 border-b border-border/70 px-5 py-4">
				<span
					className={cn(
						"flex size-9 shrink-0 items-center justify-center rounded-lg",
						tone,
					)}
				>
					<Icon className="size-[18px]" />
				</span>
				<div className="min-w-0 flex-1">
					<p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
						{eyebrow}
					</p>
					<h2 className="truncate text-sm font-semibold">{title}</h2>
				</div>
				<div className="-mr-2 flex items-center">
					{onRemove && (
						<Button
							size="icon"
							variant="ghost"
							className="size-8 text-muted-foreground hover:text-destructive"
							aria-label="Remove step"
							title="Remove step"
							onClick={onRemove}
						>
							<Trash2 />
						</Button>
					)}
					<Button
						size="icon"
						variant="ghost"
						className="size-8"
						aria-label="Close"
						onClick={onClose}
					>
						<X />
					</Button>
				</div>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5">
				{children}
			</div>
		</>
	);
}

/** A step: what it does, and its numbers once it has run. */
function StepPanel({
	s,
	data,
	canEdit,
	numbers,
	tab,
	onTab,
	live,
	title,
	setStep,
	onClose,
	onRemove,
	onPeople,
}: {
	s: Step;
	data: Data;
	canEdit: boolean;
	numbers: CanvasProps["numbers"];
	tab: string;
	onTab: (tab: string) => void;
	/** It's in the version contacts get. */
	live: boolean;
	title: string;
	setStep: (patch: Partial<Step>) => void;
	onClose: () => void;
	onRemove: () => void;
	onPeople: (ask: Ask) => void;
}) {
	const n = numbers?.by.get(s.key);
	const fields = (
		<StepFields
			s={s}
			setStep={setStep}
			data={data}
			disabled={!canEdit}
		/>
	);
	return (
		<Panel
			icon={stepIcon(s)}
			tone={stepTone(s.type).tile}
			eyebrow={
				STEP_KINDS.find(
					(k) => k.type === s.type && (k.type !== "segment" || k.action === s.action),
				)?.label ?? ""
			}
			title={title}
			onClose={onClose}
			onRemove={canEdit ? onRemove : undefined}
		>
			{numbers && n ? (
				<Tabs
					value={tab}
					onValueChange={onTab}
					className="gap-5"
				>
					<TabsList className="w-full *:flex-1">
						<TabsTrigger value="settings">Settings</TabsTrigger>
						<TabsTrigger value="numbers">Numbers</TabsTrigger>
					</TabsList>
					<TabsContent
						value="settings"
						className="flex flex-col gap-5"
					>
						{fields}
					</TabsContent>
					<TabsContent value="numbers">
						<StepNumbersList
							n={n}
							title={title}
							sides={PATH_LABELS[s.type]}
							stats={numbers.stats}
							draft={!live}
							onPeople={onPeople}
						/>
					</TabsContent>
				</Tabs>
			) : (
				fields
			)}
		</Panel>
	);
}

/** The automation itself: its name and goal, and who went through it last. */
function Overview({
	form,
	set,
	disabled,
	data,
	changed,
	live,
	onDiscard,
	onRun,
	onClose,
}: {
	form: Form;
	set: <K extends keyof Form>(k: K, v: Form[K]) => void;
	disabled: boolean;
	data: Data;
	/** It has changes contacts don't get yet. */
	changed: boolean;
	/** The version contacts get. */
	live: Form;
	onDiscard: () => void;
	onRun: (run: string) => void;
	onClose?: () => void;
}) {
	const { automation } = data;
	const starts = triggerLabel(
		automation.trigger as SavedTrigger,
		(id) => data.segments.find((s) => s.id === id)?.name,
		(id) => data.broadcasts.find((b) => b.id === id)?.name,
	);
	const steps = live.steps as Step[] & SavedStep[];
	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
			<div className="flex flex-col gap-4 border-b border-border/70 px-5 py-5">
				{onClose && (
					<div className="-mt-1 -mr-2 flex items-center justify-between">
						<h2 className="text-sm font-semibold">Settings</h2>
						<Button
							size="icon"
							variant="ghost"
							className="size-8"
							aria-label="Close"
							onClick={onClose}
						>
							<X />
						</Button>
					</div>
				)}
				{changed && (
					<div className="flex flex-col items-start gap-2 rounded-lg bg-muted/60 p-3.5 text-xs text-muted-foreground">
						<p>
							Your changes are saved, but contacts still get the version published
							before. Publish them when they're ready.
						</p>
						<button
							type="button"
							onClick={onDiscard}
							className="cursor-pointer rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							Discard changes
						</button>
					</div>
				)}
				<Field>
					<FieldLabel htmlFor="a-name">Name</FieldLabel>
					<Input
						id="a-name"
						disabled={disabled}
						value={form.name}
						onChange={(e) => set("name", e.target.value)}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor="a-goal">Goal</FieldLabel>
					<EventInput
						id="a-goal"
						disabled={disabled}
						value={form.goal_event}
						onChange={(v) => set("goal_event", v)}
						events={data.events}
						placeholder="purchase (optional)"
					/>
					<FieldDescription>
						When the contact does this event, they've reached the goal: their run ends
						and it counts as a conversion.
					</FieldDescription>
				</Field>
				<p className="text-xs text-muted-foreground">
					<Ph>{starts}</Ph>. Select a step to change it, or + on a line to add one.
				</p>
			</div>
			<div className="flex h-11 shrink-0 items-center justify-between border-b border-border/70 px-5">
				<h2 className="text-sm font-semibold">Latest contacts</h2>
			</div>
			{data.runs.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-1 px-8 py-12 text-center">
					<p className="text-sm font-medium">No one yet</p>
					<p className="text-xs text-muted-foreground">
						{automation.status === "active"
							? "It starts for contacts from when it was turned on."
							: "Turn it on and contacts start going through it."}
					</p>
				</div>
			) : (
				<ul className="flex flex-col p-2">
					{data.runs.map((run) => {
						const at =
							run.status === "active"
								? stepAtPath(steps, run.path?.length ? run.path : [run.step])
								: null;
						return (
							<li key={run.id}>
								<button
									type="button"
									onClick={() => onRun(run.id)}
									className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
								>
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate">
											<Ph>{run.email ?? "Deleted contact"}</Ph>
										</span>
										<span
											className="truncate text-xs text-muted-foreground"
											title={run.error ?? undefined}
										>
											<Ph>
												{run.status === "active"
													? [
															at
																? `Next: ${describeStep(at, data).title}`
																: "About to finish",
															run.next_at &&
																Date.parse(run.next_at) >
																	Date.now() &&
																formatStamp(run.next_at),
														]
															.filter(Boolean)
															.join(" · ")
													: (run.error ?? formatAgo(run.updated_at))}
											</Ph>
										</span>
									</span>
									<Ph className="shrink-0">
										<RunBadge status={run.status} />
									</Ph>
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
