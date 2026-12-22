import {
	BellRing,
	CalendarDays,
	CircleCheck,
	ClipboardCheck,
	Clock,
	Gauge,
	GitBranch,
	Hash,
	Hourglass,
	Keyboard,
	type LucideIcon,
	Mail,
	MailOpen,
	MailX,
	Maximize,
	Maximize2,
	MessageSquareCheck,
	MessagesSquare,
	Minimize2,
	Minus,
	MousePointerClick,
	Newspaper,
	PenLine,
	Plus,
	Snowflake,
	Split as SplitIcon,
	Star,
	TagIcon,
	UserMinus,
	UserPlus,
	Users,
	Webhook,
	Zap,
} from "lucide-react";
import {
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type Ask,
	dropped,
	money,
	type Numbers,
	type StepNumbers,
	share,
} from "@/components/automation-numbers";
import type { Words } from "@/components/automation-words";
import { isTyping } from "@/components/command-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Form, ListPath, Step, StepType, TriggerType } from "@/lib/automation-form";
import { stepNeeds, triggerNeeds } from "@/lib/automation-form";
import { Ph, useSketching } from "@/lib/sketch";
import { cn } from "@/lib/utils";

/**
 * An automation drawn as a flow: the trigger at the top, each step a card, a branching step
 * splitting into its two paths, and a + on every line to add a step there. Once it has run, each
 * card says how many people reached it, are there and left, and what its email did; every number
 * opens the people behind it. It pans, zooms and works from the keyboard; on a phone it's a list.
 */

export type Tone = { tile: string; ring: string };

const TONES = {
	trigger: { tile: "bg-amber-500/12 text-amber-600 dark:text-amber-400", ring: "ring-amber-500" },
	send: { tile: "bg-blue-500/12 text-blue-600 dark:text-blue-400", ring: "ring-blue-500" },
	wait: {
		tile: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
		ring: "ring-violet-500",
	},
	condition: {
		tile: "bg-orange-500/12 text-orange-600 dark:text-orange-400",
		ring: "ring-orange-500",
	},
	segment: {
		tile: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
		ring: "ring-emerald-500",
	},
	property: { tile: "bg-teal-500/12 text-teal-600 dark:text-teal-400", ring: "ring-teal-500" },
	team: { tile: "bg-pink-500/12 text-pink-600 dark:text-pink-400", ring: "ring-pink-500" },
} satisfies Record<string, Tone>;

const TONE_OF: Record<StepType, keyof typeof TONES> = {
	send: "send",
	email: "send",
	wait: "wait",
	wait_event: "wait",
	condition: "condition",
	split: "condition",
	segment: "segment",
	topic: "segment",
	newsletter: "segment",
	property: "property",
	score: "property",
	notify: "team",
	conversation: "team",
	webhook: "team",
};

export const TRIGGER_ICON: Record<TriggerType, LucideIcon> = {
	"contact.created": UserPlus,
	"segment.joined": Users,
	event: Webhook,
	"email.opened": MailOpen,
	"email.clicked": MousePointerClick,
	"form.submitted": ClipboardCheck,
	unsubscribed: MailX,
	"topic.changed": Hash,
	"property.changed": TagIcon,
	date: CalendarDays,
	inactive: Snowflake,
	"conversation.opened": MessagesSquare,
	"conversation.resolved": MessageSquareCheck,
	"conversation.rated": Star,
};

export function stepIcon(s: Pick<Step, "type" | "action">): LucideIcon {
	if (s.type === "segment") return s.action === "remove" ? UserMinus : UserPlus;
	return {
		wait: Clock,
		send: Mail,
		email: PenLine,
		condition: GitBranch,
		wait_event: Hourglass,
		split: SplitIcon,
		property: TagIcon,
		score: Gauge,
		segment: Users,
		topic: Hash,
		newsletter: Newspaper,
		notify: BellRing,
		conversation: MessagesSquare,
		webhook: Webhook,
	}[s.type];
}

export const stepTone = (t: StepType | "trigger"): Tone =>
	t === "trigger" ? TONES.trigger : TONES[TONE_OF[t]];

export type StepKind = {
	type: StepType;
	action?: "add" | "remove";
	label: string;
	hint: string;
	group: string;
};

export const STEP_KINDS: StepKind[] = [
	{ type: "send", label: "Send a template", hint: "A published template", group: "Email" },
	{
		type: "email",
		label: "Write a quick email",
		hint: "Plain words, no template",
		group: "Email",
	},
	{ type: "wait", label: "Wait", hint: "Minutes, hours or days", group: "Timing and paths" },
	{
		type: "wait_event",
		label: "Wait for something they do",
		hint: "An event, or time runs out",
		group: "Timing and paths",
	},
	{
		type: "condition",
		label: "If / else",
		hint: "Split into yes and no",
		group: "Timing and paths",
	},
	{ type: "split", label: "Random split", hint: "A/B test two paths", group: "Timing and paths" },
	{
		type: "segment",
		action: "add",
		label: "Add to a segment",
		hint: "Tag the contact",
		group: "The contact",
	},
	{
		type: "segment",
		action: "remove",
		label: "Remove from a segment",
		hint: "Untag them",
		group: "The contact",
	},
	{ type: "property", label: "Set a property", hint: "Update the contact", group: "The contact" },
	{ type: "score", label: "Add to a score", hint: "A number property", group: "The contact" },
	{ type: "topic", label: "Change a topic", hint: "Opt in or out", group: "The contact" },
	{
		type: "newsletter",
		label: "Subscribe to a newsletter",
		hint: "Or take them off one",
		group: "The contact",
	},
	{ type: "notify", label: "Tell the team", hint: "An email to teammates", group: "Team" },
	{
		type: "conversation",
		label: "Update their conversation",
		hint: "Tag, prioritize, assign",
		group: "Team",
	},
	{ type: "webhook", label: "Call a webhook", hint: "Post to your app", group: "Team" },
];

/** What a branching step's two paths are called. */
export const PATH_LABELS: Partial<Record<StepType, [string, string]>> = {
	condition: ["Yes", "No"],
	wait_event: ["Did it", "Time ran out"],
	split: ["A", "B"],
};

type StepKindOf = (typeof STEP_KINDS)[number];

export type CanvasProps = {
	form: Form;
	selected: string | null;
	/** `keyboard`: picked with Enter, so the panel takes the focus. */
	onSelect: (key: string | null, keyboard?: boolean) => void;
	onInsert: (at: ListPath, index: number, kind: StepKindOf) => void;
	onRemove: (key: string) => void;
	describe: (s: Step) => Words;
	trigger: Words;
	editable: boolean;
	/** Null: it never ran, so there's nothing to count. */
	numbers: Numbers | null;
	onPeople: (ask: Ask) => void;
	/** What the last check found, by step ("trigger" for what starts it). */
	problems: Map<string, { level: "error" | "warning"; message: string }>;
};

export type CanvasHandle = { focus: (key: string) => void };

// ── Pan and zoom ────────────────────────────────────────────────────────────

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 1.5;
/** The smallest it opens at: smaller, the cards can't be read. */
const OPEN_ZOOM = 0.6;
const PAD = 24;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

type View = { x: number; y: number; k: number };

/** Before it's measured (the server's page): in the middle, from the top. show() takes over. */
const UNMEASURED = { left: "50%", transform: `translate(-50%, ${PAD}px)` };

/** Where something in the content is laid out, whatever the view (and while it's moving). */
function placeIn(content: HTMLElement, el: HTMLElement) {
	const at = { x: 0, y: 0 };
	for (let e: HTMLElement | null = el; e && e !== content; e = e.offsetParent as HTMLElement) {
		at.x += e.offsetLeft;
		at.y += e.offsetTop;
	}
	return at;
}

/**
 * The canvas's view, kept out of React: a wheel or a finger moves it many times a second. The
 * content is moved by a transform and the dots behind it by their position.
 */
function useView() {
	const frame = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const view = useRef<View>({ x: 0, y: 0, k: 1 });
	const opened = useRef(false);
	/** How wide it was: kept here, as React may run the effect below again. */
	const width = useRef(0);
	const [zoom, setZoom] = useState(1);

	const show = (next: View, smooth = false) => {
		const [f, c] = [frame.current, content.current];
		if (!f || !c) return;
		const k = clamp(next.k, MIN_ZOOM, MAX_ZOOM);
		// Some of it always stays in sight.
		const [w, h, edge] = [c.offsetWidth * k, c.offsetHeight * k, 96];
		const x = clamp(next.x, edge - w, f.clientWidth - edge);
		const y = clamp(next.y, edge - h, f.clientHeight - edge);
		view.current = { x, y, k };
		c.style.left = "0";
		c.style.transition = smooth ? "transform 200ms var(--ease-out)" : "";
		c.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
		f.style.backgroundPosition = `${x}px ${y}px`;
		f.style.backgroundSize = `${18 * k}px ${18 * k}px`;
		setZoom(k);
	};

	/** All of it, or (as it opens) as much as still reads well, from the top. */
	const fitView = (whole: boolean, smooth = whole) => {
		const [f, c] = [frame.current, content.current];
		if (!f?.clientWidth || !c) return;
		const wide = (f.clientWidth - 2 * PAD) / c.offsetWidth;
		const tall = (f.clientHeight - 2 * PAD) / c.offsetHeight;
		const k = clamp(Math.min(1, wide, whole ? tall : 1), whole ? MIN_ZOOM : OPEN_ZOOM, 1);
		let x = (f.clientWidth - c.offsetWidth * k) / 2;
		const start = c.querySelector<HTMLElement>("[data-node=trigger]");
		if (x < PAD && start) {
			// Wider than the canvas: from where it starts.
			const middle = placeIn(c, start).x + start.offsetWidth / 2;
			x = clamp(f.clientWidth / 2 - middle * k, f.clientWidth - c.offsetWidth * k - PAD, PAD);
		}
		show({ x, y: PAD, k }, smooth);
	};

	const zoomTo = (k: number, at?: { x: number; y: number }, smooth = false) => {
		const f = frame.current;
		if (!f) return;
		const v = view.current;
		const next = clamp(k, MIN_ZOOM, MAX_ZOOM);
		const p = at ?? { x: f.clientWidth / 2, y: f.clientHeight / 2 };
		const by = next / v.k;
		show({ x: p.x - (p.x - v.x) * by, y: p.y - (p.y - v.y) * by, k: next }, smooth);
	};

	/** Moves just enough for this to be in sight. */
	const reveal = (el: Element | null | undefined) => {
		const [f, c] = [frame.current, content.current];
		if (!f?.clientWidth || !c || !(el instanceof HTMLElement)) return;
		// The browser scrolls to what gets the focus; here the view moves instead.
		f.scrollTop = 0;
		f.scrollLeft = 0;
		const { x, y, k } = view.current;
		const at = placeIn(c, el);
		const over = (from: number, size: number, room: number) =>
			from < PAD
				? PAD - from
				: from + size > room
					? Math.max(room - from - size, PAD - from)
					: 0;
		const dx = over(x + at.x * k, el.offsetWidth * k, f.clientWidth - PAD);
		// Clear of the buttons at the bottom.
		const dy = over(y + at.y * k, el.offsetHeight * k, f.clientHeight - PAD - 48);
		if (dx || dy) show({ x: x + dx, y: y + dy, k }, true);
	};

	const now = useRef({ show, fitView, zoomTo });
	now.current = { show, fitView, zoomTo };

	useLayoutEffect(() => {
		const f = frame.current;
		if (!f) return;
		// Hidden on a phone, it has no size until the window grows.
		const open = () => {
			if (!f.clientWidth) return;
			// Wider or narrower (full screen), what was in the middle stays there.
			const by = f.clientWidth - width.current;
			width.current = f.clientWidth;
			if (!opened.current) now.current.fitView(false);
			else if (by) now.current.show({ ...view.current, x: view.current.x + by / 2 });
			opened.current = true;
		};
		open();
		const watch = new ResizeObserver(open);
		watch.observe(f);
		// Not React's: those can't stop the page from scrolling or zooming.
		const wheel = (e: WheelEvent) => {
			e.preventDefault();
			const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? f.clientHeight : 1;
			const [dx, dy] = [e.deltaX * unit, e.deltaY * unit];
			if (e.ctrlKey || e.metaKey) {
				const box = f.getBoundingClientRect();
				const at = { x: e.clientX - box.left, y: e.clientY - box.top };
				now.current.zoomTo(view.current.k * Math.exp(-clamp(dy, -25, 25) * 0.01), at);
				return;
			}
			const v = view.current;
			const side = e.shiftKey && !dx;
			now.current.show({ ...v, x: v.x - (side ? dy : dx), y: v.y - (side ? 0 : dy) });
		};
		f.addEventListener("wheel", wheel, { passive: false });
		return () => {
			watch.disconnect();
			f.removeEventListener("wheel", wheel);
		};
	}, []);

	// Dragging pans, from anywhere (a card too); two fingers zoom.
	const fingers = useRef(new Map<number, { x: number; y: number }>());
	const dragged = useRef(false);
	const drag = {
		onPointerDown: (e: ReactPointerEvent) => {
			const f = frame.current;
			if (!f?.contains(e.target as Node) || (e.pointerType === "mouse" && e.button > 1))
				return;
			if (e.isPrimary) {
				fingers.current.clear();
				dragged.current = false;
			}
			fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
		},
		onPointerMove: (e: ReactPointerEvent) => {
			const f = frame.current;
			const was = fingers.current.get(e.pointerId);
			if (!f || !was) return;
			// Let go where the canvas couldn't see it (over a menu it opened).
			if (e.pointerType === "mouse" && !e.buttons) {
				fingers.current.delete(e.pointerId);
				return;
			}
			const to = { x: e.clientX, y: e.clientY };
			// A click wobbles a little.
			if (!dragged.current && Math.hypot(to.x - was.x, to.y - was.y) < 4) return;
			if (!dragged.current) {
				dragged.current = true;
				f.setPointerCapture(e.pointerId);
			}
			const v = view.current;
			const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
			fingers.current.set(e.pointerId, to);
			if (!other) {
				show({ ...v, x: v.x + to.x - was.x, y: v.y + to.y - was.y });
				return;
			}
			const box = f.getBoundingClientRect();
			const apart = (p: { x: number; y: number }) =>
				Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
			zoomTo((v.k * apart(to)) / apart(was), {
				x: (to.x + other.x) / 2 - box.left,
				y: (to.y + other.y) / 2 - box.top,
			});
		},
		onPointerUp: (e: ReactPointerEvent) => fingers.current.delete(e.pointerId),
		onPointerCancel: (e: ReactPointerEvent) => fingers.current.delete(e.pointerId),
		// The click that ends a drag isn't one.
		onClickCapture: (e: React.MouseEvent) => {
			if (!dragged.current) return;
			dragged.current = false;
			e.preventDefault();
			e.stopPropagation();
		},
	};
	/** The browser scrolled to something in it (found on the page): the view moves by as much. */
	const onScroll = () => {
		const f = frame.current;
		if (!f || (!f.scrollTop && !f.scrollLeft)) return;
		const { x, y, k } = view.current;
		const to = { x: x - f.scrollLeft, y: y - f.scrollTop, k };
		f.scrollTop = 0;
		f.scrollLeft = 0;
		show(to);
	};
	return { frame, content, zoom, fitView, zoomTo, reveal, drag: { ...drag, onScroll } };
}

/** The card nearest to this one that way. */
function nearest(frame: Element, from: Element, key: string) {
	const middle = (e: Element) => {
		const r = e.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	};
	const a = middle(from);
	let best: { el: HTMLElement; far: number } | null = null;
	for (const el of frame.querySelectorAll<HTMLElement>("[data-node]")) {
		if (el === from) continue;
		const b = middle(el);
		const [dx, dy] = [b.x - a.x, b.y - a.y];
		const [along, across] =
			key === "ArrowDown"
				? [dy, dx]
				: key === "ArrowUp"
					? [-dy, dx]
					: key === "ArrowRight"
						? [dx, dy]
						: [-dx, dy];
		if (along < 8) continue;
		const far = along + 2 * Math.abs(across);
		if (!best || far < best.far) best = { el, far };
	}
	return best?.el ?? null;
}

const focusNode = (node: Element | null | undefined) =>
	node?.querySelector<HTMLElement>("[data-pick]")?.focus({ preventScroll: true });

export function AutomationCanvas({
	full,
	onFull,
	ref,
	className,
	...p
}: CanvasProps & {
	full: boolean;
	onFull: () => void;
	ref?: React.Ref<CanvasHandle>;
	className?: string;
}) {
	const { frame, content, zoom, fitView, zoomTo, reveal, drag } = useView();
	const nodeOf = (key: string) =>
		frame.current?.querySelector(`[data-node="${CSS.escape(key)}"]`) ?? null;
	useImperativeHandle(ref, () => ({ focus: (key) => focusNode(nodeOf(key)) }));
	// A step just added, or picked from the check, comes into sight.
	// biome-ignore lint/correctness/useExhaustiveDependencies: when another step is picked
	useEffect(() => {
		if (p.selected) reveal(nodeOf(p.selected));
	}, [p.selected]);

	const onKeyDown = (e: React.KeyboardEvent) => {
		const f = frame.current;
		// Menus opened from here are elsewhere on the page.
		if (!f?.contains(e.target as Node) || isTyping(e.target)) return;
		if (e.key === "Escape") return p.onSelect(null);
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const node = (e.target as Element).closest("[data-node]");
		if (e.key.startsWith("Arrow")) {
			e.preventDefault();
			const to = node
				? nearest(f, node, e.key)
				: (p.selected && nodeOf(p.selected)) || nodeOf("trigger");
			focusNode(to);
			return;
		}
		const key = node?.getAttribute("data-node");
		if (
			(e.key === "Delete" || e.key === "Backspace") &&
			p.editable &&
			key &&
			key !== "trigger"
		) {
			e.preventDefault();
			// The focus goes to what's before it, not to the top of the page.
			focusNode(nearest(f, node as Element, "ArrowUp") ?? nodeOf("trigger"));
			p.onRemove(key);
			return;
		}
		if (e.key === "+" || e.key === "=") zoomTo(zoom * 1.25, undefined, true);
		else if (e.key === "-") zoomTo(zoom / 1.25, undefined, true);
		else if (e.key === "0") fitView(true);
		else if (e.key === "1") zoomTo(1, undefined, true);
		else return;
		e.preventDefault();
	};

	return (
		<section
			aria-label="Canvas"
			className={cn("relative min-h-0 min-w-0", className)}
		>
			<div
				ref={frame}
				data-canvas
				// Pressed anywhere, it takes the keys.
				tabIndex={-1}
				className="absolute inset-0 outline-none cursor-grab touch-none overflow-hidden bg-muted/40 [background-image:radial-gradient(var(--border-strong)_1px,transparent_1px)] [background-size:18px_18px] select-none active:cursor-grabbing"
				onKeyDown={onKeyDown}
				onFocus={(e) => {
					if ((e.target as Element).matches(":focus-visible"))
						reveal((e.target as Element).closest("[data-node]") ?? e.target);
				}}
				onClick={(e) => {
					const at = e.target as Element;
					// A menu's clicks come here too, from elsewhere on the page.
					if (frame.current?.contains(at) && !at.closest("button, [data-node]"))
						p.onSelect(null);
				}}
				{...drag}
			>
				<div
					ref={content}
					style={UNMEASURED}
					className="absolute top-0 flex w-max origin-top-left flex-col items-center px-4 pt-4 pb-12"
				>
					<Start {...p} />
					<Flow
						{...p}
						list={p.form.steps}
						at={[]}
						from={0}
					/>
				</div>
			</div>
			{p.numbers && <Legend goal={p.numbers.stats.runs.goal > 0} />}
			<div className="absolute right-3 bottom-3 flex items-center gap-px rounded-lg bg-card p-0.5 shadow-raised">
				<Tool
					label="Zoom out"
					keys="−"
					onClick={() => zoomTo(zoom / 1.25, undefined, true)}
				>
					<Minus />
				</Tool>
				<button
					type="button"
					title="Zoom to 100% (1)"
					onClick={() => zoomTo(1, undefined, true)}
					className="h-7 w-11 rounded-md text-center text-xs text-muted-foreground tabular-nums outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					{Math.round(zoom * 100)}%
				</button>
				<Tool
					label="Zoom in"
					keys="+"
					onClick={() => zoomTo(zoom * 1.25, undefined, true)}
				>
					<Plus />
				</Tool>
				<Tool
					label="Fit it all"
					keys="0"
					onClick={() => fitView(true)}
				>
					<Maximize />
				</Tool>
				<Tool
					label={full ? "Leave full screen" : "Full screen"}
					onClick={onFull}
				>
					{full ? <Minimize2 /> : <Maximize2 />}
				</Tool>
				<Keys editable={p.editable} />
			</div>
		</section>
	);
}

function Tool({
	label,
	keys,
	onClick,
	children,
}: {
	label: string;
	keys?: string;
	onClick?: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-label={label}
			title={keys ? `${label} (${keys})` : label}
			onClick={onClick}
			className={TOOL}
		>
			{children}
		</button>
	);
}
const TOOL =
	"flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent [&_svg]:size-3.5";

const mac = () => typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform);

function Keys({ editable }: { editable: boolean }) {
	const mod = mac() ? "⌘" : "Ctrl ";
	const list: [string, string][] = [
		["Move between steps", "← ↑ ↓ →"],
		["Open a step", "Enter"],
		...(editable
			? ([
					["Remove a step", "Delete"],
					["Undo, redo", `${mod}Z, ${mod === "⌘" ? "⇧⌘Z" : "Ctrl Y"}`],
				] as [string, string][])
			: []),
		["Pan", "Drag or scroll"],
		["Zoom", `${mod}scroll, + and −`],
		["Fit it all", "0"],
	];
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					aria-label="Keyboard shortcuts"
					title="Keyboard shortcuts"
					className={TOOL}
				>
					<Keyboard />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				side="top"
				className="w-64 p-3"
			>
				<dl className="flex flex-col gap-1.5 text-xs">
					{list.map(([what, keys]) => (
						<div
							key={what}
							className="flex items-center justify-between gap-4"
						>
							<dt className="text-muted-foreground">{what}</dt>
							<dd className="font-medium">{keys}</dd>
						</div>
					))}
				</dl>
			</PopoverContent>
		</Popover>
	);
}

/** What the bar under each card shows. */
function Legend({ goal }: { goal: boolean }) {
	return (
		<div className="pointer-events-none absolute bottom-3 left-3 flex h-8 items-center gap-3 rounded-lg bg-card px-3 text-xs text-muted-foreground shadow-raised max-md:hidden">
			{(
				[
					["Went on", BAR.on],
					["There now", BAR.waiting],
					...(goal ? [["Reached the goal", BAR.goal]] : []),
					["Left", BAR.left],
				] as [string, string][]
			).map(([label, color]) => (
				<span
					key={label}
					className="flex items-center gap-1.5"
				>
					<span className={cn("size-2 rounded-full", color)} />
					{label}
				</span>
			))}
		</div>
	);
}

// ── On a phone ──────────────────────────────────────────────────────────────

/** The same as a list: a branch's second path indented under it, its first going on below. */
export function AutomationList({ className, ...p }: CanvasProps & { className?: string }) {
	return (
		<div className={cn("flex flex-col bg-muted/40 px-4 pt-6 pb-10", className)}>
			<Start
				{...p}
				wide
			/>
			<Rows
				{...p}
				list={p.form.steps}
				at={[]}
			/>
		</div>
	);
}

function Rows(p: CanvasProps & { list: Step[]; at: ListPath }) {
	const line = (index: number) => (
		<div className="ml-6 flex w-px justify-center">
			<Line
				short
				editable={p.editable}
				onAdd={(kind) => p.onInsert(p.at, index, kind)}
			/>
		</div>
	);
	return (
		<>
			{p.list.map((s, i) => {
				const labels = PATH_LABELS[s.type];
				const n = p.numbers?.by.get(s.key);
				return (
					<div
						key={s.key}
						className="contents"
					>
						{line(i)}
						<StepNode
							{...p}
							s={s}
							wide
						/>
						{labels && (
							<>
								<div className="mt-6 ml-1 flex flex-col border-l-2 border-border-strong pl-3">
									<div className="flex">
										<Side
											side="no"
											s={s}
											label={labels[1]}
											n={n}
											onPeople={p.onPeople}
											describe={p.describe}
										/>
									</div>
									<Rows
										{...p}
										list={s.no}
										at={[...p.at, i]}
									/>
								</div>
								<div className="mt-5 ml-1 flex">
									<Side
										side="yes"
										s={s}
										label={labels[0]}
										n={n}
										onPeople={p.onPeople}
										describe={p.describe}
									/>
								</div>
							</>
						)}
					</div>
				);
			})}
			{line(p.list.length)}
			<div className="flex">
				<End after={p.form.steps.length} />
			</div>
		</>
	);
}

// ── The tree ────────────────────────────────────────────────────────────────

function Start(p: CanvasProps & { wide?: boolean }) {
	const runs = p.numbers?.stats.runs;
	const what = p.trigger.title;
	return (
		<Node
			id="trigger"
			wide={p.wide}
			eyebrow="Trigger"
			icon={TRIGGER_ICON[p.form.trigger]}
			tone={stepTone("trigger")}
			title={p.trigger.title}
			detail={p.trigger.detail}
			needs={triggerNeeds(p.form)}
			problem={p.problems.get("trigger")}
			selected={p.selected === "trigger"}
			onSelect={(keyboard) => p.onSelect("trigger", keyboard)}
			cells={
				runs && [
					{
						label: "Started",
						value: runs.started.toLocaleString(),
						n: runs.started,
						ask: { step: null, of: "entered", label: "Started", title: what },
					},
				]
			}
			onPeople={p.onPeople}
			trigger
		/>
	);
}

function Flow(p: CanvasProps & { list: Step[]; at: ListPath; from: number }) {
	const out: ReactNode[] = [];
	for (let i = p.from; i < p.list.length; i++) {
		const s = p.list[i] as Step;
		out.push(
			<Line
				key={`l-${s.key}`}
				editable={p.editable}
				onAdd={(kind) => p.onInsert(p.at, i, kind)}
			/>,
			<StepNode
				key={s.key}
				{...p}
				s={s}
			/>,
		);
		const labels = PATH_LABELS[s.type];
		if (labels) {
			const n = p.numbers?.by.get(s.key);
			const side = (which: "yes" | "no") => (
				<Side
					side={which}
					s={s}
					label={labels[which === "yes" ? 0 : 1]}
					n={n}
					onPeople={p.onPeople}
					describe={p.describe}
				/>
			);
			out.push(
				<Paths
					key={`split-${s.key}`}
					yesLabel={side("yes")}
					noLabel={side("no")}
					yes={
						<Flow
							{...p}
							list={p.list}
							at={p.at}
							from={i + 1}
						/>
					}
					no={
						<Flow
							{...p}
							list={s.no}
							at={[...p.at, i]}
							from={0}
						/>
					}
				/>,
			);
			return <>{out}</>;
		}
	}
	out.push(
		<Line
			key="l-end"
			editable={p.editable}
			onAdd={(kind) => p.onInsert(p.at, p.list.length, kind)}
		/>,
		<End
			key="end"
			after={p.form.steps.length}
		/>,
	);
	return <>{out}</>;
}

export const STEP_EYEBROW: Record<StepType, string> = {
	send: "Send email",
	email: "Quick email",
	wait: "Wait",
	wait_event: "Wait for",
	condition: "If / else",
	split: "Random split",
	segment: "Segment",
	property: "Property",
	score: "Score",
	topic: "Topic",
	newsletter: "Newsletter",
	notify: "Tell the team",
	conversation: "Conversation",
	webhook: "Webhook",
};

type Cell = {
	label: string;
	value: string;
	/** How many people it stands for: with none, there's no one to show. */
	n: number;
	ask: Ask;
};

/** A step's own numbers: what its email did, or who came and went on. */
function cellsOf(n: StepNumbers, title: string): Cell[] {
	const cell = (of: Ask["of"], label: string, count: number, value = count.toLocaleString()) => ({
		label,
		value,
		n: count,
		ask: { step: n.id, of, label, title },
	});
	const e = n.email;
	if (e) {
		const earned = e.revenue[0];
		return [
			cell("sent", "Sent", e.sent),
			cell("opened", "Opened", e.opened, share(e.opened, e.sent)),
			cell("clicked", "Clicked", e.clicked, share(e.clicked, e.sent)),
			cell("bought", "Earned", earned?.purchases ?? 0, earned ? money(e.revenue) : "—"),
		];
	}
	return [
		cell("entered", "Reached", n.entered),
		...(n.went_no === null ? [cell("went_on", "Went on", n.went_on)] : []),
	];
}

function StepNode({ s, wide, ...p }: CanvasProps & { s: Step; wide?: boolean }) {
	const { title, detail } = p.describe(s);
	const n = p.numbers?.by.get(s.key);
	return (
		<Node
			id={s.key}
			wide={wide}
			eyebrow={STEP_EYEBROW[s.type]}
			icon={stepIcon(s)}
			tone={stepTone(s.type)}
			title={title}
			detail={detail}
			needs={stepNeeds(s)}
			problem={p.problems.get(s.key)}
			selected={p.selected === s.key}
			onSelect={(keyboard) => p.onSelect(s.key, keyboard)}
			cells={n && cellsOf(n, title)}
			bar={n && { n, of: p.numbers?.most ?? 0 }}
			waiting={n?.waiting}
			left={n && dropped(n.left)}
			onPeople={p.onPeople}
		/>
	);
}

/** A card. Its numbers are buttons of their own, so the one that opens the step lies under them. */
function Node({
	id,
	wide,
	eyebrow,
	icon: Icon,
	tone,
	title,
	detail,
	needs,
	problem,
	selected,
	onSelect,
	cells,
	bar,
	waiting,
	left,
	onPeople,
	trigger,
}: {
	id: string;
	wide?: boolean;
	eyebrow: string;
	icon: LucideIcon;
	tone: Tone;
	title: string;
	detail: string;
	needs: string | null;
	problem?: { level: "error" | "warning"; message: string };
	selected: boolean;
	onSelect: (keyboard: boolean) => void;
	cells?: Cell[];
	bar?: { n: StepNumbers; of: number };
	waiting?: number;
	left?: number;
	onPeople: (ask: Ask) => void;
	trigger?: boolean;
}) {
	const wrong = needs ?? problem?.message;
	const red = !needs && problem?.level === "error";
	const people = (of: Ask["of"], label: string) => () => onPeople({ step: id, of, label, title });
	return (
		<div
			data-node={id}
			className={cn(
				"group relative rounded-xl bg-card text-left shadow-[0_0_0_1px_var(--border-strong),0_1px_2px_var(--shadow-color),0_4px_12px_-4px_var(--shadow-color)] transition-shadow hover:shadow-[0_0_0_1px_var(--border-strong),0_2px_4px_var(--shadow-color),0_10px_24px_-8px_var(--shadow-color-strong)]",
				wide ? "w-full" : "w-[272px]",
				selected && cn("ring-2 ring-offset-2 ring-offset-background", tone.ring),
			)}
		>
			<button
				type="button"
				data-pick
				aria-pressed={selected}
				aria-label={[`${eyebrow}: ${title}`, wrong ?? detail].filter(Boolean).join(". ")}
				onClick={(e) => onSelect(e.detail === 0)}
				className="absolute inset-0 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
			/>
			{trigger && (
				<span className="pointer-events-none absolute -top-2.5 left-3.5 flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-white uppercase shadow-sm">
					<Zap className="size-2.5 fill-current" />
					Start
				</span>
			)}
			<div className="pointer-events-none relative flex items-start gap-3 p-3.5">
				<span
					className={cn(
						"flex size-9 shrink-0 items-center justify-center rounded-lg",
						tone.tile,
					)}
				>
					<Icon className="size-[18px]" />
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
						{eyebrow}
					</span>
					<span className="truncate text-sm font-medium">
						<Ph>{title}</Ph>
					</span>
					{wrong ? (
						<span
							className={cn(
								"flex items-start gap-1.5 text-xs",
								red ? "text-destructive" : "text-amber-700 dark:text-amber-400",
							)}
						>
							<span
								className={cn(
									"mt-1.5 size-1.5 shrink-0 rounded-full",
									red ? "bg-destructive" : "bg-amber-500",
								)}
							/>
							<span className="line-clamp-2">{wrong}</span>
						</span>
					) : (
						detail && (
							<span className="truncate text-xs text-muted-foreground">
								<Ph>{detail}</Ph>
							</span>
						)
					)}
				</span>
			</div>
			{cells && (
				<div className="pointer-events-none relative flex border-t border-border/70 px-1.5 py-1">
					{cells.map((c) => (
						<CellButton
							key={c.label}
							c={c}
							onPeople={onPeople}
						/>
					))}
				</div>
			)}
			{bar && (
				<Bar
					n={bar.n}
					of={bar.of}
				/>
			)}
			{!!waiting && (
				<button
					type="button"
					onClick={people("waiting", "There now")}
					aria-label={`${waiting.toLocaleString()} there now: see who`}
					className="absolute -top-2.5 -right-2 flex h-5 cursor-pointer items-center gap-1 rounded-full bg-foreground px-2 text-[11px] font-semibold text-background tabular-nums shadow-sm outline-none before:absolute before:-inset-2 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
				>
					{waiting.toLocaleString()}
					<span className="font-normal opacity-70">there now</span>
				</button>
			)}
			{!!left && (
				<button
					type="button"
					onClick={people("dropped", "Left here")}
					aria-label={`${left.toLocaleString()} left here: see who`}
					className="absolute top-full right-1 mt-0.5 flex h-[18px] cursor-pointer items-center rounded-sm px-1.5 text-[11px] font-medium text-destructive tabular-nums outline-none before:absolute before:-inset-x-1 before:-top-1 before:-bottom-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
				>
					{left.toLocaleString()} left
				</button>
			)}
		</div>
	);
}

function CellButton({ c, onPeople }: { c: Cell; onPeople: (ask: Ask) => void }) {
	const inner = (
		<>
			<span
				className={cn(
					"text-xs font-semibold tabular-nums",
					!c.n && "font-normal text-muted-foreground",
				)}
			>
				<Ph>{c.value}</Ph>
			</span>
			<span className="text-[11px] leading-4 text-muted-foreground">{c.label}</span>
		</>
	);
	const look = "flex min-w-0 flex-1 flex-col rounded-md px-2 py-1 text-left";
	return c.n ? (
		<button
			type="button"
			onClick={() => onPeople(c.ask)}
			aria-label={`${c.label}: ${c.value}. See who`}
			className={cn(
				look,
				"pointer-events-auto cursor-pointer outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
			)}
		>
			{inner}
		</button>
	) : (
		<span className={look}>{inner}</span>
	);
}

const BAR = {
	on: "bg-brand/70",
	waiting: "bg-violet-500",
	goal: "bg-success",
	left: "bg-destructive/80",
};

/** How many of everyone got here, and what became of them: the steps read as a funnel. */
function Bar({ n, of }: { n: StepNumbers; of: number }) {
	const on = n.went_on + (n.went_no ?? 0);
	const width = (x: number) => ({ width: `${of ? (x / of) * 100 : 0}%` });
	return (
		<div
			aria-hidden
			data-ph
			className="pointer-events-none relative mx-3.5 mb-2.5 flex h-1 gap-px overflow-hidden rounded-full bg-muted"
		>
			<span
				className={BAR.on}
				style={width(on)}
			/>
			<span
				className={BAR.waiting}
				style={width(Math.max(0, n.entered - on - n.left.total))}
			/>
			<span
				className={BAR.goal}
				style={width(n.left.goal)}
			/>
			<span
				className={BAR.left}
				style={width(dropped(n.left))}
			/>
		</div>
	);
}

function Line({
	editable,
	onAdd,
	short,
}: {
	editable: boolean;
	short?: boolean;
	onAdd: (kind: (typeof STEP_KINDS)[number]) => void;
}) {
	return (
		<div
			className={cn(
				"relative flex w-px shrink-0 flex-col items-center justify-center bg-border-strong",
				short ? "h-12" : "h-14",
			)}
		>
			{editable && (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							aria-label="Add a step here"
							className="absolute flex size-6 cursor-pointer items-center justify-center rounded-full bg-card text-muted-foreground shadow-[0_0_0_1px_var(--border-strong),0_1px_2px_var(--shadow-color)] transition-[transform,background-color,color,box-shadow] outline-none before:absolute before:-inset-2 hover:scale-110 hover:bg-brand hover:text-brand-foreground hover:shadow-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:scale-110 data-[state=open]:bg-brand data-[state=open]:text-brand-foreground"
						>
							<Plus className="size-3.5" />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="center"
						// Never over the button: letting go of it would pick what's under the pointer.
						className="max-h-[min(560px,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
					>
						{STEP_KINDS.map((k, i) => {
							const Icon = stepIcon({ type: k.type, action: k.action ?? "add" });
							const first = STEP_KINDS[i - 1]?.group !== k.group;
							return (
								<div key={k.label}>
									{first && i > 0 && <DropdownMenuSeparator />}
									{first && (
										<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
											{k.group}
										</DropdownMenuLabel>
									)}
									<DropdownMenuItem
										onSelect={() => onAdd(k)}
										className="h-auto min-h-0 items-center gap-3 py-1.5"
									>
										<span
											className={cn(
												"flex size-7 items-center justify-center rounded-md",
												stepTone(k.type).tile,
											)}
										>
											<Icon className="size-4" />
										</span>
										<span className="flex flex-col gap-0.5 py-0.5 leading-tight">
											<span className="text-sm">{k.label}</span>
											<span className="text-xs text-muted-foreground">
												{k.hint}
											</span>
										</span>
									</DropdownMenuItem>
								</div>
							);
						})}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
}

function Paths({
	yes,
	no,
	yesLabel,
	noLabel,
}: {
	yes: ReactNode;
	no: ReactNode;
	yesLabel: ReactNode;
	noLabel: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center">
			<div className="h-6 w-px bg-border-strong" />
			<div className="flex items-start">
				<Branch
					side="yes"
					label={yesLabel}
				>
					{yes}
				</Branch>
				<Branch
					side="no"
					label={noLabel}
				>
					{no}
				</Branch>
			</div>
		</div>
	);
}

function Branch({
	side,
	label,
	children,
}: {
	side: "yes" | "no";
	label: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="relative flex flex-col items-center px-5 pt-5">
			<span
				className={cn(
					"pointer-events-none absolute top-0 h-5 border-t border-border-strong",
					side === "yes"
						? "right-0 left-1/2 rounded-tl-xl border-l"
						: "right-1/2 left-0 rounded-tr-xl border-r",
				)}
			/>
			{label}
			{children}
		</div>
	);
}

/** One side of a branch: its name, and how many took it. */
function Side({
	side,
	s,
	label,
	n,
	onPeople,
	describe,
}: {
	side: "yes" | "no";
	s: Step;
	label: string;
	n?: StepNumbers;
	onPeople: (ask: Ask) => void;
	describe: (s: Step) => Words;
}) {
	const count = n ? (side === "yes" ? n.went_on : (n.went_no ?? 0)) : 0;
	const all = n ? n.went_on + (n.went_no ?? 0) : 0;
	const look = cn(
		"z-10 flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums shadow-[0_0_0_1px_var(--border-strong)]",
		side === "yes"
			? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
			: "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
	);
	const inner = (
		<>
			{label}
			{n && (
				<span className="font-normal">
					{count.toLocaleString()}
					{all > 0 && ` · ${share(count, all)}`}
				</span>
			)}
		</>
	);
	if (!count) return <span className={look}>{inner}</span>;
	return (
		<button
			type="button"
			onClick={() =>
				onPeople({
					step: s.key,
					of: side === "yes" ? "went_on" : "went_no",
					label,
					title: describe(s).title,
				})
			}
			aria-label={`${label}: ${count.toLocaleString()}. See who`}
			className={cn(
				look,
				"relative cursor-pointer outline-none before:absolute before:-inset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring",
			)}
		>
			{inner}
		</button>
	);
}

function End({ after }: { after: number }) {
	// A skeleton that doesn't know the steps can't say where they end.
	if (useSketching() && !after) return null;
	return (
		<span className="flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-[0_0_0_1px_var(--border-strong)]">
			<CircleCheck className="size-3.5" />
			End
		</span>
	);
}
