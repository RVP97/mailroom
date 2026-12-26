import { zonedInstant, zoneOffset } from "./zoned";

/**
 * When a send is scheduled for, as Resend takes it: an ISO 8601 date, or a phrase like
 * "in 1 hour", "tomorrow at 9am" or "Friday at 3pm ET". A phrase that names no time zone is UTC.
 */

const UNITS: Record<string, number> = {
	s: 1000,
	m: 60_000,
	h: 3_600_000,
	d: 86_400_000,
	w: 7 * 86_400_000,
};
const UNIT = "(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?)(?![a-z])";
const AMOUNT = `(?:\\d+(?:\\.\\d+)?|an?)\\s*${UNIT}`;
const RELATIVE = new RegExp(`^in\\s+(${AMOUNT}(?:(?:\\s*,\\s*|\\s+and\\s+|\\s+)${AMOUNT})*)$`);

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Zone names people write; the two-letter ones follow daylight saving. */
const ZONES: Record<string, string> = {
	utc: "UTC",
	gmt: "UTC",
	z: "UTC",
	et: "America/New_York",
	ct: "America/Chicago",
	mt: "America/Denver",
	pt: "America/Los_Angeles",
	est: "Etc/GMT+5",
	edt: "Etc/GMT+4",
	cst: "Etc/GMT+6",
	cdt: "Etc/GMT+5",
	mst: "Etc/GMT+7",
	mdt: "Etc/GMT+6",
	pst: "Etc/GMT+8",
	pdt: "Etc/GMT+7",
	bst: "Etc/GMT-1",
	cet: "Etc/GMT-1",
	cest: "Etc/GMT-2",
};

function zoneOf(name: string | undefined): string | null {
	if (!name) return "UTC";
	const known = Object.hasOwn(ZONES, name) ? ZONES[name] : undefined;
	if (known) return known;
	if (!name.includes("/")) return null;
	try {
		return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

/** "9am", "9:30 pm", "15:00", "noon": minutes into the day, or null. */
function minutesOf(text: string): number | null {
	if (text === "noon") return 12 * 60;
	if (text === "midnight") return 0;
	const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text);
	if (!m || (!m[2] && !m[3])) return null;
	let hour = Number(m[1]);
	const minute = Number(m[2] ?? 0);
	if (m[3]) {
		if (hour < 1 || hour > 12) return null;
		hour = (hour % 12) + (m[3] === "pm" ? 12 : 0);
	}
	return hour > 23 || minute > 59 ? null : hour * 60 + minute;
}

const TIME = "noon|midnight|\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)|\\d{1,2}:\\d{2}";
const DAY = `today|tomorrow|(?:next\\s+|this\\s+|on\\s+)?(?:${DAYS.join("|")})`;
const ZONE = "[a-z]+(?:/[a-z_+\\-0-9]+)*";
const DAY_FIRST = new RegExp(`^(${DAY})(?:,?\\s+at|,)?\\s+(${TIME})(?:\\s+(${ZONE}))?$`);
const TIME_FIRST = new RegExp(`^(?:at\\s+)?(${TIME})(?:\\s+(?!on\\s)(${ZONE}))?\\s+(${DAY})$`);

const pad = (n: number) => String(n).padStart(2, "0");

function onDay(day: string, time: string, zone: string | undefined, now: number): number | null {
	const minutes = minutesOf(time);
	const tz = zoneOf(zone);
	if (minutes === null || !tz) return null;
	// The calendar day it is now in that zone, held as a UTC date.
	const here = new Date(now + zoneOffset(now, tz));
	const at = (ahead: number) => {
		const d = new Date(
			Date.UTC(here.getUTCFullYear(), here.getUTCMonth(), here.getUTCDate() + ahead),
		);
		return zonedInstant(
			`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`,
			tz,
		);
	};
	if (day === "today") return at(0);
	if (day === "tomorrow") return at(1);
	const [, next, name = ""] = /^(next\s+)?(?:this\s+|on\s+)?(\w+)$/.exec(day) ?? [];
	const ahead = (DAYS.indexOf(name) - here.getUTCDay() + 7) % 7;
	// Named on that same weekday: today while the time is still ahead, else a week on.
	return ahead === 0 && (next || at(0) <= now) ? at(7) : at(ahead);
}

const MAX_DATE_MS = 8.64e15;

/** The moment `value` names, in ms, or null when it isn't a date Mailroom understands. */
export function parseWhen(value: string, now = Date.now()): number | null {
	const text = value.trim().toLowerCase().replace(/\s+/g, " ");
	if (text === "now") return now;
	const relative = RELATIVE.exec(text)?.[1];
	if (relative) {
		let ms = 0;
		for (const [, n, unit] of relative
			.replace(/\band\b/g, " ")
			.matchAll(/(\d+(?:\.\d+)?|an?)\s*([a-z]+)/g))
			ms +=
				(/^a/.test(n as string) ? 1 : Number(n)) * (UNITS[(unit as string)[0] ?? ""] ?? 0);
		const target = now + ms;
		return Number.isFinite(target) && Math.abs(target) <= MAX_DATE_MS ? target : null;
	}
	const dayFirst = DAY_FIRST.exec(text);
	if (dayFirst) return onDay(dayFirst[1] as string, dayFirst[2] as string, dayFirst[3], now);
	const timeFirst = TIME_FIRST.exec(text);
	if (timeFirst) return onDay(timeFirst[3] as string, timeFirst[1] as string, timeFirst[2], now);
	// A whole date. Without a year, Date.parse would guess one ("hello 5" is May 2001).
	const at = /\d{4}/.test(text) ? Date.parse(value) : Number.NaN;
	return Number.isFinite(at) && Math.abs(at) <= MAX_DATE_MS ? at : null;
}

/** What to say when parseWhen gives null. */
export const WHEN_HELP =
	'an ISO 8601 date, or a phrase like "in 1 hour", "tomorrow at 9am" or "Friday at 3pm ET" (UTC when it names no zone)';
