import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { useMemo, useSyncExternalStore } from "react";
import { writeCookie } from "@/lib/cookie";
import { type MenuState, parseMenus, type RailMode, withMenu } from "@/lib/nav";

/**
 * How each person left the menu: collapsed to its icon rail or not, and which groups are open. In
 * a cookie, by person, so the server's first paint already draws it that way and nothing jumps.
 */
const COOKIE = "mailroom_menu";
/** Below this the inbox's three panes need the room: styles.css has the same number. */
const ROOMY = 1500;

const readCookie = createIsomorphicFn()
	.server(() => getCookie(COOKIE) ?? "")
	.client(() => {
		const raw = document.cookie
			.split("; ")
			.find((c) => c.startsWith(`${COOKIE}=`))
			?.slice(COOKIE.length + 1);
		try {
			return raw ? decodeURIComponent(raw) : "";
		} catch {
			return "";
		}
	});

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
	listeners.add(fn);
	return () => void listeners.delete(fn);
};

/** This person's menu, and how to change it. */
export function useMenuState(person: string) {
	const text = useSyncExternalStore(subscribe, readCookie, readCookie);
	const menu = useMemo(() => parseMenus(text)[person] ?? {}, [text, person]);
	return {
		menu,
		change: (next: MenuState) => {
			writeCookie(COOKIE, withMenu(readCookie(), person, next), 31536000);
			for (const fn of listeners) fn();
		},
	};
}

const NARROW = `(width < ${ROOMY}px)`;
const onResize = (fn: () => void) => {
	const m = matchMedia(NARROW);
	m.addEventListener("change", fn);
	return () => m.removeEventListener("change", fn);
};

/** Whether the rail shows now, for what CSS can't do (tooltips, what the button says). */
export function useRailShown(mode: RailMode) {
	const narrow = useSyncExternalStore(
		onResize,
		() => matchMedia(NARROW).matches,
		() => false,
	);
	return mode === "on" || (mode === "auto" && narrow);
}
