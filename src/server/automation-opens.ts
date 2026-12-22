import { clickedByPerson, openedByPerson } from "./human";

/**
 * Whether a person opened or clicked an email, for automations: their "opened the last email?"
 * checks, the numbers on each step and the people behind them all read it here. What a mail app or
 * a scanner opened on its own doesn't count (human.ts). emails_automation_idx covers the columns
 * these read.
 */
export const openedAt = openedByPerson;
export const clickedAt = clickedByPerson;

/** Opened, or clicked (a click without its open: images were blocked). */
export const wasOpened = (e: { opened: string | null; clicked: string | null } | undefined) =>
	!!(e?.opened || e?.clicked);
