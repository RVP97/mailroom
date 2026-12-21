/** Which of Today's sections show, and in what order (src/routes/_app/today.tsx). */

/** The part of the server's answer that decides it. */
type Found = {
	approvals: unknown[];
	sent_back: unknown[];
	sla: { id: string; breached: boolean; due_at: string | null }[];
	mine: { count: number; conversations: { id: string }[] };
	unassigned: number;
	mentions: unknown[];
	follow_ups: { overdue: boolean }[];
	going_out: unknown[];
	unhappy: unknown[];
	deliverability: { level: string }[];
};

export type SectionKey =
	| "delivery"
	| "sla"
	| "approvals"
	| "follow_ups"
	| "mentions"
	| "unhappy"
	| "mine"
	| "unassigned"
	| "going_out";

/** What the «All clear» line calls each one, in the order it says them. */
const CLEAR: [SectionKey, string][] = [
	["delivery", "delivery"],
	["sla", "reply times"],
	["approvals", "approvals"],
	["mine", "your conversations"],
	["unassigned", "unassigned conversations"],
	["follow_ups", "follow-ups"],
	["mentions", "mentions"],
	["unhappy", "survey answers"],
	["going_out", "today's broadcasts"],
];

export const isLate = (x: { breached: boolean; due_at: string | null }, now = Date.now()) =>
	x.breached || (x.due_at !== null && Date.parse(x.due_at) < now);

/** Conversations assigned to you that the reply times section doesn't already list. */
export function restOfMine<T extends { id: string }>(d: {
	sla: { id: string }[];
	mine: { count: number; conversations: T[] };
}) {
	const listed = new Set(d.sla.map((x) => x.id));
	const conversations = d.mine.conversations.filter((x) => !listed.has(x.id));
	return {
		conversations,
		count: d.mine.count - (d.mine.conversations.length - conversations.length),
	};
}

/**
 * The sections with something in them, most urgent first (email that isn't going out, people
 * already waiting too long, then people waiting on you, then the rest of the day), and the names of
 * the ones with nothing.
 */
export function todaySections(d: Found, now = Date.now()) {
	const mine = restOfMine(d).count;
	/** Lower is more urgent; null: nothing there. */
	const urgency: Record<SectionKey, number | null> = {
		delivery: d.deliverability.length
			? d.deliverability.some((x) => x.level === "danger")
				? 0
				: 3
			: null,
		sla: d.sla.length ? (d.sla.some((x) => isLate(x, now)) ? 1 : 2) : null,
		approvals: d.approvals.length + d.sent_back.length ? 4 : null,
		follow_ups: d.follow_ups.length ? (d.follow_ups.some((x) => x.overdue) ? 5 : 7) : null,
		mentions: d.mentions.length ? 6 : null,
		unhappy: d.unhappy.length ? 8 : null,
		mine: mine > 0 ? 9 : null,
		unassigned: d.unassigned > 0 ? 10 : null,
		going_out: d.going_out.length ? 11 : null,
	};
	const show = (Object.keys(urgency) as SectionKey[])
		.filter((k) => urgency[k] !== null)
		.sort((a, b) => (urgency[a] ?? 0) - (urgency[b] ?? 0));
	const clear = CLEAR.filter(
		// Yours that are listed under reply times aren't "clear".
		([k]) => urgency[k] === null && !(k === "mine" && d.mine.count > 0),
	).map(([, name]) => name);
	return { show, clear };
}

/**
 * The page's shape as one number, for its next skeleton (src/lib/sketch.tsx keeps numbers): how
 * many rows each list had and whether the ones that move up when late were.
 */
const LISTS = 9;
const BASE = 11;
const FLAGS = 4;

export function packShape(d: Found, now = Date.now()) {
	const rows = [
		d.deliverability.length,
		d.sla.length,
		d.approvals.length,
		d.sent_back.length,
		d.follow_ups.length,
		d.mentions.length,
		d.unhappy.length,
		restOfMine(d).conversations.length,
		d.going_out.length,
	];
	const flags = [
		d.deliverability.some((x) => x.level === "danger"),
		d.sla.some((x) => isLate(x, now)),
		d.follow_ups.some((x) => x.overdue),
		d.unassigned > 0,
	];
	let n = 0;
	for (const r of rows) n = n * BASE + Math.min(r, BASE - 1);
	for (const f of flags) n = n * 2 + (f ? 1 : 0);
	return n;
}

export function unpackShape(n: number) {
	let left = n;
	const flags: boolean[] = [];
	for (let i = 0; i < FLAGS; i++) {
		flags.unshift(left % 2 === 1);
		left = Math.floor(left / 2);
	}
	const rows: number[] = [];
	for (let i = 0; i < LISTS; i++) {
		rows.unshift(left % BASE);
		left = Math.floor(left / BASE);
	}
	const [delivery, sla, approvals, sentBack, followUps, mentions, unhappy, mine, goingOut] =
		rows as [number, number, number, number, number, number, number, number, number];
	const [danger, late, overdue, unassigned] = flags as [boolean, boolean, boolean, boolean];
	return {
		rows: { delivery, sla, approvals, sentBack, followUps, mentions, unhappy, mine, goingOut },
		danger,
		late,
		overdue,
		unassigned,
	};
}
