import { useEffect } from "react";

const TOUCHED = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** By then the cards above have loaded; a later change is theirs, not the page still opening. */
const SETTLE_MS = 3000;

/**
 * Brings a card into view when the address ends in its #id. The router does it once, as the page
 * opens, which is too early for a card that isn't drawn yet, or one the cards above push down as
 * they load. So it's held in place for a moment, or until you scroll, click or type.
 */
export function useHashScroll(id: string) {
	useEffect(() => {
		const card = document.getElementById(id);
		if (window.location.hash !== `#${id}` || !card?.parentElement) return;
		// Runs once at the start too.
		const sizes = new ResizeObserver(() => card.scrollIntoView({ block: "start" }));
		sizes.observe(card.parentElement);
		const stop = () => {
			sizes.disconnect();
			clearTimeout(timer);
			for (const type of TOUCHED) window.removeEventListener(type, stop);
		};
		const timer = setTimeout(stop, SETTLE_MS);
		for (const type of TOUCHED) window.addEventListener(type, stop, { passive: true });
		return stop;
	}, [id]);
}
