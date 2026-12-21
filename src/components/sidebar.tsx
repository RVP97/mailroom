import { Link, useLocation, useRouter } from "@tanstack/react-router";
import {
	ChevronRight,
	ChevronsUpDown,
	LogOut,
	Monitor,
	Moon,
	PanelLeft,
	Search,
	Sun,
	UserRound,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useCommandMenu } from "@/components/command-menu";
import { UserAvatar } from "@/components/org-avatar";
import { OrgSwitcher } from "@/components/org-switcher";
import { useTheme } from "@/components/theme-provider";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RepoLink } from "@/components/update-notice";
import { authClient } from "@/lib/auth-client";
import { forgetMe, forgetRememberedMe, type Me } from "@/lib/me";
import {
	activeItem,
	BOTTOM,
	GROUPS,
	groupOpen,
	type NavGroup,
	type NavItem,
	navItems,
	TOP,
} from "@/lib/nav";
import { useMenuState } from "@/lib/nav-state";
import { Ph } from "@/lib/sketch";
import { cn } from "@/lib/utils";

/**
 * The dashboard's menu: the organization, search, the pages in groups that open and close, and the
 * person. On wide screens it also draws as a rail of icons (the `rail:` variant in styles.css: one
 * markup for both, so the server's first paint is right whatever the window's width); on phones
 * it's the drawer's content.
 */
export function Sidebar({
	me,
	railed = false,
	onToggleRail,
	onPicked,
}: {
	me: Me;
	/** Only icons show: their names go in tooltips. */
	railed?: boolean;
	onToggleRail?: () => void;
	/** A link was picked (the phone's drawer closes itself). */
	onPicked?: () => void;
}) {
	const { open } = useCommandMenu();
	const { pathname } = useLocation();
	const { menu, change } = useMenuState(me.user.id);
	const unread = useUnread(me);
	const active = activeItem(pathname, navItems(me.isAdmin));
	const nav = useRef<HTMLElement>(null);
	// The page's link is in view even when the menu is taller than the window.
	// biome-ignore lint/correctness/useExhaustiveDependencies: on every page change
	useEffect(() => {
		nav.current?.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest" });
	}, [active?.to]);
	const link = (item: NavItem) => (
		<NavLink
			key={item.to}
			item={item}
			active={item === active}
			railed={railed}
			badge={item.to === "/received" ? unread : undefined}
		/>
	);
	return (
		<div className="flex h-full w-full flex-col gap-2.5 px-3 pt-2.5 pb-2">
			<OrgSwitcher
				me={me}
				onPicked={onPicked}
			/>
			<Hint
				show={railed}
				label="Search"
				keys={["⌘K"]}
			>
				<button
					type="button"
					onClick={open}
					aria-label="Search"
					className="flex h-8 w-full shrink-0 items-center gap-2 rounded-md bg-background px-2.5 text-sm text-faint shadow-button transition-colors hover:text-muted-foreground rail:justify-center rail:px-0 dark:bg-white/[0.04]"
				>
					<Search
						className="size-3.5"
						strokeWidth={2}
					/>
					<span className="flex-1 text-left rail:hidden">Search</span>
					<Kbd className="hidden md:inline-flex rail:hidden">⌘K</Kbd>
				</button>
			</Hint>
			<nav
				ref={nav}
				aria-label="Pages"
				className="-mx-3 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-3 rail:[scrollbar-width:none]"
			>
				<div className="flex flex-col">{TOP.map(link)}</div>
				{GROUPS.map((group) => {
					const items = group.items.filter((i) => me.isAdmin || !i.admin);
					const isOpen = groupOpen(menu, group);
					return (
						<Group
							key={group.id}
							group={group}
							items={items}
							open={isOpen}
							railed={railed}
							onToggle={() => change({ groups: { [group.id]: !isOpen } })}
						>
							{/* A closed group still shows the page you're on. */}
							{items.filter((i) => isOpen || i === active).map(link)}
						</Group>
					);
				})}
			</nav>
			<div className="flex shrink-0 flex-col">
				{BOTTOM.map(link)}
				<div className="flex items-center gap-1 rail:flex-col-reverse rail:gap-0">
					<div className="min-w-0 flex-1 rail:w-full">
						<RepoLink me={me} />
					</div>
					{onToggleRail && (
						<Hint
							show
							label={railed ? "Expand the menu" : "Collapse the menu"}
							keys={["⌘B"]}
						>
							<button
								type="button"
								onClick={onToggleRail}
								aria-label={railed ? "Expand the menu" : "Collapse the menu"}
								className="flex size-7 shrink-0 items-center justify-center rounded-md text-faint transition-colors hover:bg-accent hover:text-foreground rail:w-full"
							>
								<PanelLeft
									className="size-4"
									strokeWidth={1.75}
								/>
							</button>
						</Hint>
					)}
				</div>
				<UserMenu me={me} />
			</div>
		</div>
	);
}

/** Unread conversations: what the page loaded with, then what the inbox says as it changes. */
function useUnread(me: Me) {
	const [unread, setUnread] = useState(me.inboxUnread ?? 0);
	useEffect(() => setUnread(me.inboxUnread ?? 0), [me.inboxUnread]);
	useEffect(() => {
		const onUnread = (e: Event) => {
			const detail = (e as CustomEvent<{ count?: number; delta?: number }>).detail;
			if (typeof detail?.count === "number") setUnread(Math.max(0, detail.count));
			else if (typeof detail?.delta === "number") {
				const delta = detail.delta;
				setUnread((n) => Math.max(0, n + delta));
			}
		};
		window.addEventListener("mailroom:inbox-unread", onUnread);
		return () => window.removeEventListener("mailroom:inbox-unread", onUnread);
	}, []);
	return unread;
}

/** What an icon is, beside it, with its keys. Nothing while its name already shows. */
function Hint({
	show,
	label,
	keys,
	children,
}: {
	show: boolean;
	label: string;
	keys?: string[];
	children: ReactNode;
}) {
	return (
		<Tooltip
			delayDuration={200}
			// Moving on closes it at once: there's nothing in it to reach for.
			disableHoverableContent
		>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			{show && (
				<TooltipContent
					side="right"
					className="flex items-center gap-2"
				>
					{label}
					{keys && (
						<span className="flex gap-0.5">
							{keys.map((k, i) => (
								// "G G" (Campaigns) has the same key twice.
								<Kbd key={`${i}${k}`}>{k}</Kbd>
							))}
						</span>
					)}
				</TooltipContent>
			)}
		</Tooltip>
	);
}

/**
 * A group and its pages. In the rail its name becomes a hairline, and a closed one is a single icon
 * whose menu has its pages.
 */
function Group({
	group,
	items,
	open,
	railed,
	onToggle,
	children,
}: {
	group: NavGroup;
	items: NavItem[];
	open: boolean;
	railed: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col rail:border-t rail:border-border rail:pt-1.5">
			<button
				type="button"
				aria-expanded={open}
				onClick={onToggle}
				className="group/head eyebrow flex h-6 items-center gap-1 rounded-md px-2 text-left transition-colors hover:text-foreground rail:hidden pointer-coarse:h-9"
			>
				{group.label}
				<ChevronRight
					className={cn(
						"size-3 transition-[opacity,transform] duration-150 ease-out",
						// Open groups keep it quiet until the pointer (or a finger's screen) needs it.
						open &&
							"rotate-90 opacity-0 group-hover/head:opacity-100 group-focus-visible/head:opacity-100 pointer-coarse:opacity-100",
					)}
				/>
			</button>
			{!open && (
				<DropdownMenu>
					<Hint
						show={railed}
						label={group.label}
					>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								aria-label={group.label}
								className="hidden h-7 items-center justify-center rounded-md text-faint transition-colors hover:bg-accent hover:text-muted-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground rail:flex"
							>
								<group.icon
									className="size-4"
									strokeWidth={1.75}
								/>
							</button>
						</DropdownMenuTrigger>
					</Hint>
					<DropdownMenuContent
						side="right"
						align="start"
						sideOffset={8}
					>
						<DropdownMenuLabel>{group.label}</DropdownMenuLabel>
						{items.map((item) => (
							<DropdownMenuItem
								key={item.to}
								asChild
							>
								<Link to={item.to}>
									<item.icon strokeWidth={1.75} />
									{item.label}
								</Link>
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{children}
		</div>
	);
}

function NavLink({
	item,
	active,
	railed,
	badge,
}: {
	item: NavItem;
	active: boolean;
	railed: boolean;
	badge?: number;
}) {
	return (
		<Hint
			show={railed}
			label={item.label}
			keys={item.key ? ["G", item.key.toUpperCase()] : undefined}
		>
			<Link
				to={item.to}
				aria-current={active ? "page" : undefined}
				className={cn(
					"group relative flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-100 lg:h-7 rail:justify-center rail:px-0 pointer-coarse:h-9",
					active
						? "bg-[oklch(0.2_0.01_265/0.065)] font-medium text-foreground dark:bg-white/[0.07]"
						: "text-muted-foreground hover:bg-accent hover:text-foreground",
				)}
			>
				<item.icon
					className={cn(
						"size-4 shrink-0 transition-colors duration-100",
						active ? "text-foreground" : "text-faint group-hover:text-muted-foreground",
					)}
					strokeWidth={1.75}
				/>
				<span className="min-w-0 flex-1 truncate rail:sr-only">{item.label}</span>
				{badge !== undefined && badge > 0 && (
					// In the rail, a dot on the icon's corner.
					<span className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-brand-foreground tabular-nums rail:absolute rail:top-0.5 rail:right-1 rail:size-2 rail:min-w-0 rail:overflow-hidden rail:p-0 rail:text-[0px] rail:shadow-[0_0_0_2px_var(--canvas)]">
						<Ph>{badge > 99 ? "99+" : badge}</Ph>
						<span className="sr-only"> unread</span>
					</span>
				)}
			</Link>
		</Hint>
	);
}

function UserMenu({ me }: { me: Me }) {
	const { theme, setTheme } = useTheme();
	const router = useRouter();
	const name = me.user.name || me.user.email.split("@")[0];
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-accent data-[state=open]:bg-accent rail:justify-center rail:px-0"
				>
					<UserAvatar name={me.user.name || me.user.email} />
					<span className="min-w-0 flex-1 rail:sr-only">
						<span className="block truncate text-sm font-medium">
							<Ph>{name}</Ph>
						</span>
					</span>
					<ChevronsUpDown className="size-3.5 shrink-0 text-faint rail:hidden" />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				side="top"
				align="start"
				className="w-60"
			>
				<DropdownMenuLabel className="truncate font-normal">
					{me.user.email}
				</DropdownMenuLabel>
				<DropdownMenuItem asChild>
					<Link to="/account">
						<UserRound />
						Account & passkeys
					</Link>
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<div className="flex items-center justify-between gap-2 px-2 py-1">
					<span className="text-sm">Theme</span>
					<div className="flex rounded-md bg-[oklch(0.2_0.01_265/0.055)] p-0.5 dark:bg-white/[0.06]">
						{(
							[
								["light", "Light", Sun],
								["dark", "Dark", Moon],
								["system", "System", Monitor],
							] as const
						).map(([value, label, Icon]) => (
							<button
								key={value}
								type="button"
								aria-label={label}
								title={label}
								onClick={() => setTheme(value)}
								className={cn(
									"flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:text-foreground",
									theme === value &&
										"bg-background text-foreground shadow-[0_0_0_1px_var(--border),0_1px_1px_var(--shadow-color)] dark:bg-white/[0.12]",
								)}
							>
								<Icon className="size-3.5" />
							</button>
						))}
					</div>
				</div>
				<DropdownMenuSeparator />
				<DropdownMenuItem
					onSelect={async () => {
						await authClient.signOut();
						forgetMe();
						forgetRememberedMe();
						router.clearCache();
						await router.navigate({ to: "/login" });
					}}
				>
					<LogOut />
					Sign out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
