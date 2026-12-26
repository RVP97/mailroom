import {
	Activity,
	Archive,
	BarChart3,
	BookOpen,
	Bot,
	Building2,
	CalendarDays,
	ChartColumn,
	ClipboardCheck,
	Cloud,
	Code2,
	Coins,
	Contact as ContactIcon,
	FileText,
	Flag,
	Flame,
	Gauge,
	Globe,
	HeartPulse,
	Inbox,
	KeyRound,
	LayoutTemplate,
	LifeBuoy,
	type LucideIcon,
	Mail,
	MailCheck,
	MailX,
	Megaphone,
	MessageCircle,
	MessagesSquare,
	Newspaper,
	Plug,
	Route as RouteIcon,
	ScrollText,
	Settings,
	Sparkles,
	Store,
	Sun,
	TrendingUp,
	UserRound,
	UserSearch,
	Users,
	Webhook,
	Workflow,
	Zap,
} from "lucide-react";

/** The dashboard's menu: what the sidebar lists, how it's grouped, and what ⌘K adds to it. */

export type NavItem = {
	to: string;
	label: string;
	icon: LucideIcon;
	/** "g" and then this letter opens it. */
	key?: string;
	/** Other paths that belong to it (an inbox's workflow page belongs to Agent inboxes). */
	also?: string[];
	/** Only for the people who run the deployment. */
	admin?: boolean;
	search?: Record<string, string>;
};

export type NavGroup = {
	id: string;
	label: string;
	/** Stands for the group in the icon rail while it's closed. */
	icon: LucideIcon;
	items: NavItem[];
	/** Starts closed, so the rest fits a laptop's screen. */
	closed?: boolean;
};

export const TOP: NavItem[] = [
	{ to: "/today", label: "Today", icon: Sun, key: "z" },
	{ to: "/received", label: "Inbox", icon: Inbox, key: "i" },
	{ to: "/", label: "Overview", icon: Gauge, key: "o" },
];

export const GROUPS: NavGroup[] = [
	{
		id: "inbox",
		label: "Support",
		icon: MessagesSquare,
		closed: true,
		items: [
			{ to: "/received/chat", label: "Website chat", icon: MessageCircle, key: "j" },
			{
				to: "/received/inboxes",
				label: "Agent inboxes",
				icon: Bot,
				key: "x",
				also: ["/received/workflow"],
			},
			{ to: "/articles", label: "Help center", icon: LifeBuoy, key: "y" },
		],
	},
	{
		id: "audience",
		label: "Audience",
		icon: Users,
		items: [
			{ to: "/contacts", label: "Contacts", icon: ContactIcon, key: "c" },
			{ to: "/companies", label: "Companies", icon: Building2 },
			{ to: "/surveys", label: "Surveys", icon: ClipboardCheck, key: "v" },
		],
	},
	{
		id: "campaigns",
		label: "Campaigns",
		icon: Megaphone,
		items: [
			{ to: "/broadcasts", label: "Broadcasts", icon: Megaphone, key: "n" },
			{ to: "/newsletters", label: "Newsletters", icon: Newspaper, key: "p" },
			{ to: "/automations", label: "Automations", icon: Workflow, key: "m" },
			{ to: "/campaigns", label: "Campaigns", icon: Flag, key: "g" },
			{ to: "/calendar", label: "Calendar", icon: CalendarDays, key: "f" },
			{ to: "/templates", label: "Templates", icon: LayoutTemplate, key: "t" },
		],
	},
	{
		id: "sending",
		label: "Sending",
		icon: MailCheck,
		items: [
			{ to: "/emails", label: "Emails", icon: Mail, key: "e" },
			{ to: "/insights", label: "Insights", icon: ChartColumn, key: "h" },
			{ to: "/domains", label: "Domains", icon: Globe, key: "d" },
			{ to: "/suppressions", label: "Suppressions", icon: MailX, key: "u" },
			{ to: "/recipients", label: "Recipients", icon: UserSearch, key: "r" },
		],
	},
	{
		id: "developers",
		label: "Developers",
		icon: Code2,
		closed: true,
		items: [
			{ to: "/api-keys", label: "API keys", icon: KeyRound, key: "k" },
			{ to: "/webhooks", label: "Webhooks", icon: Webhook, key: "w" },
			{ to: "/logs", label: "Logs", icon: ScrollText, key: "l" },
			{ to: "/docs", label: "API & SMTP", icon: BookOpen, key: "a" },
			{ to: "/admin", label: "AWS account", icon: Cloud, admin: true },
		],
	},
];

/** Pinned under the groups. */
export const BOTTOM: NavItem[] = [
	{ to: "/brands", label: "Brands", icon: Store, key: "b" },
	{ to: "/settings", label: "Settings", icon: Settings, key: "s" },
];

/** In the person's own menu. */
export const ACCOUNT: NavItem = { to: "/account", label: "Account & passkeys", icon: UserRound };

/** Everything the menu links to, in its order. */
export const navItems = (isAdmin: boolean): NavItem[] =>
	[...TOP, ...GROUPS.flatMap((g) => g.items), ...BOTTOM, ACCOUNT].filter(
		(i) => isAdmin || !i.admin,
	);

/** Pages inside other pages, which ⌘K finds once something is typed. */
export const DEEPER: NavItem[] = [
	{ to: "/received/rules", label: "Inbox rules", icon: RouteIcon },
	{ to: "/received/replies", label: "Saved replies", icon: Zap },
	{ to: "/received/reports", label: "Inbox report", icon: BarChart3 },
	{ to: "/contacts/forms", label: "Sign-up forms", icon: FileText },
	{ to: "/contacts/growth", label: "Audience growth", icon: TrendingUp },
	{ to: "/contacts/engagement", label: "Engagement", icon: HeartPulse },
	{ to: "/contacts/leads", label: "Leads", icon: Flame },
	{ to: "/insights/revenue", label: "Revenue", icon: Coins },
	{ to: "/activity", label: "Activity", icon: Activity },
	{ to: "/settings", search: { tab: "team" }, label: "Settings: Team", icon: Users },
	{ to: "/settings", search: { tab: "sending" }, label: "Settings: Sending", icon: MailCheck },
	{ to: "/settings", search: { tab: "ai" }, label: "Settings: AI", icon: Sparkles },
	{
		to: "/settings",
		search: { tab: "integrations" },
		label: "Settings: Integrations",
		icon: Plug,
	},
	{
		to: "/settings",
		search: { tab: "data" },
		label: "Settings: Reports and data",
		icon: Archive,
	},
];

/** The item the address belongs to: the most specific one that has it. */
export function activeItem(pathname: string, items: NavItem[]): NavItem | null {
	const under = (to: string) =>
		to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`);
	let best: NavItem | null = null;
	let depth = -1;
	for (const item of items)
		for (const to of [item.to, ...(item.also ?? [])])
			if (under(to) && to.length > depth) {
				best = item;
				depth = to.length;
			}
	return best;
}

/** How a person left the menu (kept in a cookie: src/lib/nav-state.ts). */
export type MenuState = {
	/** Collapsed to the rail; undefined until the person picks. */
	rail?: boolean;
	/** The groups opened or closed by hand. */
	groups?: Record<string, boolean>;
};

/** People remembered in one browser. */
const MAX_PEOPLE = 4;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Everyone's menus in the cookie's text; empty when it isn't one we wrote. */
export function parseMenus(text: string): Record<string, MenuState> {
	try {
		const all = text ? JSON.parse(text) : {};
		if (!all || typeof all !== "object" || Array.isArray(all)) return {};
		const out: Record<string, MenuState> = {};
		for (const [person, m] of Object.entries(all as Record<string, MenuState | null>)) {
			if (UNSAFE_KEYS.has(person) || !m || typeof m !== "object" || Array.isArray(m))
				continue;
			const groups = Object.entries(m.groups ?? {}).filter(
				([k, v]) => !UNSAFE_KEYS.has(k) && typeof v === "boolean",
			);
			out[person] = {
				...(typeof m.rail === "boolean" ? { rail: m.rail } : {}),
				...(groups.length ? { groups: Object.fromEntries(groups) } : {}),
			};
		}
		return out;
	} catch {
		return {};
	}
}

/** `text` with one person's menu changed, the latest person last. */
export function withMenu(text: string, person: string, change: MenuState) {
	const parsed = parseMenus(text);
	const before = Object.hasOwn(parsed, person) ? parsed[person] : undefined;
	const { [person]: _ignored, ...others } = parsed;
	const kept = Object.entries(others).slice(-(MAX_PEOPLE - 1));
	const menu = {
		...before,
		...change,
		groups: { ...before?.groups, ...change.groups },
	};
	return JSON.stringify({ ...Object.fromEntries(kept), [person]: menu });
}

export const groupOpen = (menu: MenuState, group: NavGroup): boolean =>
	menu.groups && Object.hasOwn(menu.groups, group.id)
		? (menu.groups[group.id] ?? !group.closed)
		: !group.closed;

/**
 * How the menu is drawn: `on` (the rail), `off` (whole), or `auto`, until the person picks: whole,
 * but the rail in the inbox when the window is narrow. CSS decides that one (the `rail:` variant in
 * styles.css), since the server doesn't know the window's width.
 */
export type RailMode = "on" | "off" | "auto";
export const railMode = (menu: MenuState, pathname: string): RailMode => {
	if (menu.rail !== undefined) return menu.rail ? "on" : "off";
	return pathname === "/received" || pathname.startsWith("/received/") ? "auto" : "off";
};
