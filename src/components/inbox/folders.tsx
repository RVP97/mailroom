import { Link } from "@tanstack/react-router";
import {
	BarChart3,
	Bot,
	type LucideIcon,
	MessageCircle,
	Route as RouteIcon,
	Zap,
} from "lucide-react";
import { SavedViewsSection } from "@/components/inbox/saved-views-rail";
import { type InboxTag, TagChip } from "@/components/inbox-triage";
import { Ph, useSketching } from "@/lib/sketch";
import { cn } from "@/lib/utils";

export const VIEWS = [
	"open",
	"mine",
	"unassigned",
	"snoozed",
	"overdue",
	"held",
	"resolved",
	"all",
] as const;
export type View = (typeof VIEWS)[number];
export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

export type Queue = {
	id: View;
	label: string;
	icon: LucideIcon;
	count?: number;
	tone?: "danger" | "warn";
	hideWhenZero?: boolean;
};

/** The part of the Inbox's address the folders read and change. */
export type FolderSearch = {
	q?: string;
	brand?: string;
	inbox?: string;
	view?: View;
	status?: "open" | "resolved" | "all";
	unread?: boolean;
	tag?: string;
	priority?: (typeof PRIORITIES)[number];
	assignee?: string;
};

const CONFIGURE = [
	{ to: "/received/inboxes", label: "Inboxes", icon: Bot },
	{ to: "/received/chat", label: "Website chat", icon: MessageCircle },
	{ to: "/received/rules", label: "Rules", icon: RouteIcon },
	{ to: "/received/replies", label: "Saved replies", icon: Zap },
	{ to: "/received/reports", label: "Reports", icon: BarChart3 },
] as const;

/**
 * Where a conversation can be looked for: queues, saved views, inboxes, tags, and the pages that
 * set the Inbox up. A column on a wide Inbox, a popover on a narrow one (received.index.tsx).
 */
export function InboxFolders({
	queues,
	view,
	search,
	inboxes,
	tags,
	filtered,
	canAgents,
	onChange,
}: {
	queues: Queue[];
	view: View;
	search: FolderSearch;
	inboxes: { id: string; name: string }[];
	tags: InboxTag[];
	filtered: boolean;
	canAgents: boolean;
	onChange: (patch: Partial<FolderSearch>) => void;
}) {
	const sketching = useSketching();
	return (
		<>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
				<div className="flex flex-col gap-0.5">
					{queues
						.filter((q) => !q.hideWhenZero || (q.count ?? 0) > 0 || view === q.id)
						.map((q) => {
							const active = view === q.id;
							return (
								<button
									key={q.id}
									type="button"
									aria-current={active || undefined}
									onClick={() =>
										onChange({
											// A search looks everywhere unless a folder is chosen.
											view: q.id === "open" && !search.q ? undefined : q.id,
											status: undefined,
											...(q.id === "mine" || q.id === "unassigned"
												? { assignee: undefined }
												: {}),
										})
									}
									className={cn(
										"flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors",
										active
											? "bg-background font-medium text-foreground shadow-button dark:bg-white/[0.08]"
											: "text-muted-foreground hover:bg-accent hover:text-foreground",
									)}
								>
									<q.icon
										className={cn(
											"size-3.5 shrink-0",
											q.tone === "danger"
												? "text-destructive"
												: q.tone === "warn"
													? "text-warning"
													: active
														? "text-foreground"
														: "text-faint",
										)}
									/>
									<span className="min-w-0 flex-1 truncate">{q.label}</span>
									{q.count !== undefined && q.count > 0 && (
										<span
											className={cn(
												"text-xs tabular-nums",
												q.tone === "danger"
													? "font-medium text-destructive"
													: "text-muted-foreground",
											)}
										>
											<Ph>{q.count}</Ph>
										</span>
									)}
								</button>
							);
						})}
				</div>

				{!sketching && (
					<SavedViewsSection
						currentFilters={{
							view: view !== "open" || search.q ? view : undefined,
							brand: search.brand,
							inbox: search.inbox,
							tag: search.tag,
							priority: search.priority,
							assignee: search.assignee,
							unread: search.unread,
							q: search.q,
						}}
						hasActiveFilters={filtered}
						onApply={(f) =>
							onChange({
								view: f.view as View | undefined,
								status: undefined,
								brand: f.brand,
								inbox: f.inbox,
								tag: f.tag,
								priority: f.priority as FolderSearch["priority"],
								assignee: f.assignee,
								unread: f.unread,
								q: f.q,
							})
						}
					/>
				)}

				{inboxes.length > 0 && (
					<div className="flex flex-col gap-0.5">
						<p className="eyebrow px-2 pb-1">Inboxes</p>
						{[{ id: undefined, name: "All inboxes" }, ...inboxes].map((i) => (
							<button
								key={i.id ?? "all"}
								type="button"
								onClick={() =>
									onChange({ inbox: search.inbox === i.id ? undefined : i.id })
								}
								className={cn(
									"flex h-7 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
									search.inbox === i.id
										? "bg-muted font-medium text-foreground"
										: "text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
							>
								{i.id && <Bot className="size-3 shrink-0 text-faint" />}
								<span className="min-w-0 flex-1 truncate">{i.name}</span>
							</button>
						))}
					</div>
				)}

				{tags.length > 0 && (
					<div className="flex flex-col gap-1">
						<p className="eyebrow px-2">Tags</p>
						<div className="flex flex-wrap gap-1 px-1">
							{tags.slice(0, 12).map((t) => (
								<button
									key={t.name}
									type="button"
									onClick={() =>
										onChange({
											tag: search.tag === t.name ? undefined : t.name,
										})
									}
									className={cn(
										"rounded-md transition-opacity",
										search.tag && search.tag !== t.name && "opacity-50",
									)}
								>
									<TagChip
										tag={t.name}
										catalog={tags}
									/>
								</button>
							))}
						</div>
					</div>
				)}
			</div>

			<div className="mt-2 flex shrink-0 flex-col gap-0.5 border-t border-border pt-2">
				<p className="eyebrow px-2 pb-1">Configure</p>
				{CONFIGURE.map((item) => (
					<Link
						key={item.to}
						to={item.to}
						className="flex h-7 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<item.icon className="size-3.5 shrink-0 text-faint" />
						<span className="truncate">
							{item.to === "/received/inboxes" && canAgents
								? "Agent inboxes"
								: item.label}
						</span>
					</Link>
				))}
			</div>
		</>
	);
}
