import { Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { fold, OPERATORS, type Piece, pieces } from "@/lib/inbox-query";
import { cn } from "@/lib/utils";

/**
 * The Inbox's search field. It searches as you type; its panel shows the operators while it's
 * empty and what fits after one (`tag:` your tags, `inbox:` your inboxes), so nobody has to know
 * them. Otherwise the arrows move through the results and Enter opens one.
 */

export type SearchChoices = { tags: string[]; inboxes: string[]; people: string[] };

type Option = { label: string; hint?: string; insert: string };

const quoted = (s: string) => (/[\s"“”]/.test(s) ? `"${s.replace(/["“”]/g, "")}"` : s);

const fits = (value: string, typed: string) => {
	const t = fold(typed.trim());
	return !t || fold(value).includes(t);
};

/** What can go where the cursor is: `from` where the options go in. */
function optionsFor(q: string, cursor: number, c: SearchChoices) {
	const at = pieces(q).find((p) => cursor > p.start && cursor <= p.end);
	if (!q.trim())
		return {
			start: 0,
			end: q.length,
			named: false,
			title: "Narrow it down",
			options: OPERATORS.map(
				(o): Option => ({ label: `${o.op}:`, hint: o.hint, insert: `${o.op}:` }),
			),
		};
	if (!at) return null;
	if (at.op) return valuesFor(at, c);
	// The beginning of an operator's name: "ass" for assigned:
	const word = at.value.trim().toLowerCase();
	if (at.quoted || word.length < 2) return null;
	const options = OPERATORS.filter((o) => o.op.startsWith(word)).map(
		(o): Option => ({ label: `${o.op}:`, hint: o.hint, insert: `${o.op}:` }),
	);
	return options.length
		? { start: at.start, end: at.end, named: true, title: null, options }
		: null;
}

function valuesFor(at: Piece, c: SearchChoices) {
	const values: Record<string, { value: string; hint?: string }[]> = {
		is: [{ value: "open" }, { value: "unread" }, { value: "snoozed" }, { value: "resolved" }],
		assigned: [{ value: "me" }, { value: "nobody" }, ...c.people.map((value) => ({ value }))],
		has: [{ value: "attachment" }],
		tag: c.tags.map((value) => ({ value })),
		inbox: c.inboxes.map((value) => ({ value })),
		after: [
			{ value: "today" },
			{ value: "7d", hint: "7 days ago" },
			{ value: "30d", hint: "30 days ago" },
			{ value: "1y", hint: "A year ago" },
		],
		before: [
			{ value: "today" },
			{ value: "30d", hint: "30 days ago" },
			{ value: "1y", hint: "A year ago" },
		],
	};
	const typed = at.value.trim();
	const options = (values[at.op ?? ""] ?? [])
		.filter((v) => fits(v.value, typed) && fold(v.value) !== fold(typed))
		.slice(0, 7)
		.map(
			(v): Option => ({
				label: v.value,
				hint: v.hint,
				insert: `${at.op}:${quoted(v.value)} `,
			}),
		);
	return options.length
		? { start: at.start, end: at.end, named: false, title: null, options }
		: null;
}

export function InboxSearchField({
	value,
	onChange,
	choices,
	busy = false,
	onMove,
	onOpen,
	className,
}: {
	value: string;
	onChange: (q: string) => void;
	choices: SearchChoices;
	/** Results on their way. */
	busy?: boolean;
	/** Arrow keys: the next or previous result. */
	onMove: (by: 1 | -1) => void;
	/** Enter: opens the result it's on, or the first. */
	onOpen: () => void;
	className?: string;
}) {
	const [q, setQ] = useState(value);
	const [cursor, setCursor] = useState(value.length);
	const [focused, setFocused] = useState(false);
	const [closed, setClosed] = useState(false);
	const [active, setActive] = useState(-1);
	const ref = useRef<HTMLInputElement>(null);
	const list = useId();
	const latest = useRef(onChange);
	latest.current = onChange;
	/** What was last asked for from here: an older answer doesn't undo what's typed since. */
	const asked = useRef(value);
	const typed = q.trim();

	useEffect(() => {
		if (value === asked.current) return;
		asked.current = value;
		setQ(value);
	}, [value]);
	const ask = (next: string) => {
		if (next === asked.current) return;
		asked.current = next;
		latest.current(next);
	};
	const askRef = useRef(ask);
	askRef.current = ask;
	useEffect(() => {
		if (typed === asked.current) return;
		const t = setTimeout(() => askRef.current(typed), 180);
		return () => clearTimeout(t);
	}, [typed]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement | null;
			if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
			if (t?.closest("input, textarea, select, [contenteditable=true], [role=dialog]"))
				return;
			e.preventDefault();
			ref.current?.focus();
			ref.current?.select();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	const panel = useMemo(
		() => (focused && !closed ? optionsFor(q, cursor, choices) : null),
		[focused, closed, q, cursor, choices],
	);
	const options = panel?.options ?? [];
	const on = active < options.length ? active : -1;

	const type = (next: string, at = next.length) => {
		setQ(next);
		setCursor(at);
		setClosed(false);
		setActive(-1);
	};
	const choose = (o: Option) => {
		if (!panel) return;
		const next = q.slice(0, panel.start) + o.insert + q.slice(panel.end).trimStart();
		const at = panel.start + o.insert.length;
		type(next, at);
		requestAnimationFrame(() => {
			ref.current?.focus();
			ref.current?.setSelectionRange(at, at);
		});
	};
	const clear = () => {
		type("");
		ask("");
	};

	const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		// Choosing a character (Japanese, accents) isn't choosing a result.
		if (e.nativeEvent.isComposing) return;
		const down = e.key === "ArrowDown";
		if (down || e.key === "ArrowUp") {
			e.preventDefault();
			if (panel && !panel.named)
				setActive(down ? (on + 1) % options.length : (on <= 0 ? options.length : on) - 1);
			else onMove(down ? 1 : -1);
		} else if (e.key === "Enter") {
			e.preventDefault();
			const o = options[on];
			if (o) return choose(o);
			if (!typed) return;
			setClosed(true);
			// Results for what was typed before aren't the ones to open.
			if (typed !== asked.current || busy) return ask(typed);
			onOpen();
		} else if (e.key === "Tab" && !e.shiftKey && panel && typed) {
			const o = options[Math.max(0, on)];
			if (!o) return;
			e.preventDefault();
			choose(o);
		} else if (e.key === "Escape") {
			e.preventDefault();
			if (panel && typed) setClosed(true);
			else {
				clear();
				e.currentTarget.blur();
			}
		}
	};

	return (
		<div className={cn("relative min-w-0", className)}>
			<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
			<Input
				ref={ref}
				value={q}
				onChange={(e) =>
					type(e.target.value, e.target.selectionStart ?? e.target.value.length)
				}
				onSelect={(e) => setCursor(e.currentTarget.selectionStart ?? 0)}
				onFocus={() => {
					setFocused(true);
					setClosed(false);
					setActive(-1);
				}}
				onBlur={() => setFocused(false)}
				onKeyDown={onKeyDown}
				placeholder="Search messages…"
				aria-label="Search messages"
				role="combobox"
				aria-autocomplete="list"
				aria-expanded={!!panel}
				aria-controls={panel ? list : undefined}
				aria-activedescendant={on >= 0 ? `${list}-${on}` : undefined}
				autoComplete="off"
				autoCorrect="off"
				autoCapitalize="none"
				spellCheck={false}
				enterKeyHint="search"
				className="pr-9 pl-8"
			/>
			{busy ? (
				<Spinner className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-faint" />
			) : q ? (
				<button
					type="button"
					aria-label="Clear search"
					onClick={() => {
						clear();
						ref.current?.focus();
					}}
					className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-faint hover:bg-accent hover:text-foreground"
				>
					<X className="size-3.5" />
				</button>
			) : (
				<Kbd className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 sm:inline-flex">
					/
				</Kbd>
			)}
			{panel && (
				<div className="absolute inset-x-0 top-[calc(100%+0.25rem)] z-30 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-popover">
					{panel.title && (
						<p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">
							Finds any word in a message, reply or note. Put a phrase in “quotes”.
						</p>
					)}
					<div
						id={list}
						role="listbox"
						aria-label="Ways to narrow the search"
					>
						{options.map((o, i) => (
							<div
								key={o.label}
								id={`${list}-${i}`}
								role="option"
								tabIndex={-1}
								aria-selected={i === on}
								// The field keeps the focus.
								onPointerDown={(e) => e.preventDefault()}
								onClick={() => choose(o)}
								onKeyDown={() => {}}
								className={cn(
									"flex min-h-7 cursor-default items-baseline gap-3 rounded-md px-2 py-1 text-xs hover:bg-accent pointer-coarse:min-h-9 pointer-coarse:py-2",
									i === on && "bg-accent",
								)}
							>
								<span className="min-w-0 shrink-0 truncate font-medium">
									{o.label}
								</span>
								{o.hint && (
									<span className="min-w-0 flex-1 truncate text-muted-foreground">
										{o.hint}
									</span>
								)}
								{typed && i === Math.max(0, on) && (
									<Kbd className="ml-auto hidden sm:inline-flex">Tab</Kbd>
								)}
							</div>
						))}
					</div>
				</div>
			)}
		</div>
	);
}
