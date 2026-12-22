import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { marked, matches, parseQuery, type Range, type Term } from "@/lib/inbox-query";
import { cn } from "@/lib/utils";

/**
 * The words a search found, marked where they're shown: in the results, and in the conversation
 * opened from them, which scrolls to the message that matched.
 */

/** What a conversation was found with: what was typed, and the message that has it. */
export type Find = { q: string; message?: string | null };

const NONE: { terms: Term[]; message: string | null } = { terms: [], message: null };
const Ctx = createContext(NONE);

export function FindProvider({ find, children }: { find?: Find | null; children: ReactNode }) {
	const q = find?.q ?? "";
	const message = find?.message ?? null;
	const value = useMemo(
		() => (q || message ? { terms: parseQuery(q).terms, message } : NONE),
		[q, message],
	);
	return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useFind = () => useContext(Ctx);

export const MARK =
	"rounded-[3px] bg-amber-300/60 px-px text-inherit dark:bg-amber-400/35 dark:text-foreground";

function Mark({ children, className }: { children: ReactNode; className?: string }) {
	return <mark className={cn(MARK, className)}>{children}</mark>;
}

/** A text with the words being looked for marked (`terms`, or those the conversation is open with). */
export function Found({
	text,
	terms,
	className,
}: {
	text: string;
	terms?: readonly Term[];
	className?: string;
}) {
	const open = useFind().terms;
	const wanted = terms ?? open;
	const parts = useMemo(() => (wanted.length ? marked(text, wanted) : null), [text, wanted]);
	if (!parts) return text;
	return parts.map((p, i) =>
		p.hit ? (
			// The parts of one fixed text: their order is their identity.
			<Mark
				key={i}
				className={className}
			>
				{p.text}
			</Mark>
		) : (
			p.text
		),
	);
}

/** A result's words around the match, with the server's own highlights. */
export function Snippet({ text, highlights }: { text: string; highlights: readonly Range[] }) {
	const out: ReactNode[] = [];
	let at = 0;
	for (const [start, end] of highlights) {
		out.push(text.slice(at, start), <Mark key={start}>{text.slice(start, end)}</Mark>);
		at = end;
	}
	return (
		<>
			{out}
			{text.slice(at)}
		</>
	);
}

/** On the message a search found, so it stands out among the others. */
export const useIsFound = (id: string) => useFind().message === id;
export const FOUND_RING = "ring-2 ring-amber-400/70 dark:ring-amber-400/50";

/**
 * Scrolls `scroller` to the message that matched, once it's there: to its first marked word, as
 * the message may be taller than the screen. Once for each search and message.
 */
export function useJump(scroller: RefObject<HTMLElement | null>, conversation: string) {
	const { message, terms } = useFind();
	const done = useRef("");
	const key = `${conversation}:${message ?? ""}:${terms.map((t) => t.tokens.join(" ")).join(",")}`;
	// After each render: the message may be on a page that's still loading.
	useEffect(() => {
		const box = scroller.current;
		if (!box || !message || done.current === key) return;
		const card = box.querySelector<HTMLElement>(`[data-message="${CSS.escape(message)}"]`);
		if (!card) return;
		done.current = key;
		const el = card.querySelector("mark") ?? card;
		const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
		box.scrollTop += top - box.clientHeight / 3;
	});
}

/** An email's HTML with the words marked. It only ever goes in a sandboxed frame. */
export function markHtml(html: string, terms: readonly Term[]) {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
	const texts: Text[] = [];
	while (walk.nextNode()) texts.push(walk.currentNode as Text);
	let any = false;
	for (const node of texts) {
		if (node.parentElement?.closest("style, script, title")) continue;
		// From the end, so the places before stay where they are.
		for (const [start, end] of matches(node.data, terms).reverse()) {
			const hit = node.splitText(start);
			hit.splitText(end - start);
			const mark = doc.createElement("mark");
			mark.style.cssText = "background:#fde68a;color:inherit;border-radius:3px";
			mark.textContent = hit.data;
			hit.replaceWith(mark);
			any = true;
		}
	}
	return any ? doc.documentElement.outerHTML : html;
}
