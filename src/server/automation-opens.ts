import { schema } from "./db";

/**
 * Whether an email was opened, for automations: their "opened the last email?" checks, the numbers
 * on each step and the people behind them all read it here. To count another kind of open, change
 * this one column (and emails_automation_idx, which covers it).
 */
export const openedAt = schema.emails.opened_at;

/** Opened, or clicked (a click without its open: images were blocked). */
export const wasOpened = (e: { opened: string | null; clicked: string | null } | undefined) =>
	!!(e?.opened || e?.clicked);
