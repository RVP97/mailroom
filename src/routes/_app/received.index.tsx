import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import {
	AlertTriangle,
	BarChart3,
	CheckCheck,
	ChevronDown,
	CircleCheck,
	Clock,
	Filter,
	Inbox,
	Mail,
	MailOpen,
	MessageCircle,
	PenLine,
	Plus,
	Route as RouteIcon,
	Search,
	ShieldAlert,
	SlidersHorizontal,
	UserCheck,
	UserX,
	X,
	Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { z } from "zod";
import { BrandFilter } from "@/components/brand-filter";
import {
	type ConversationData,
	ConversationPane,
	REOPEN,
	RESOLVE,
	withChange,
} from "@/components/inbox/conversation-pane";
import {
	type FolderSearch,
	InboxFolders,
	PRIORITIES,
	type Queue,
	VIEWS,
	type View,
} from "@/components/inbox/folders";
import { Found, Snippet } from "@/components/inbox/found";
import { NewConversationDialog } from "@/components/inbox/inbox-dialogs";
import {
	applyRows,
	gather,
	mergeRows,
	neighborsOf,
	nextAfter,
	type Row,
	type RowsChange,
	rangeSelection,
	rowAt,
	type Triage,
} from "@/components/inbox/rows";
import { InboxNotificationToggle } from "@/components/inbox/saved-views-rail";
import { InboxSearchField } from "@/components/inbox/search-field";
import { broadcastUnreadCount, changedIds, useInboxLive } from "@/components/inbox/use-inbox-live";
import { type TriageOptions, useTriage } from "@/components/inbox/use-triage";
import { Avatar, PriorityFlag, SlaText, Stars, TagChip } from "@/components/inbox-triage";
import { CopyText, TablePager } from "@/components/page";
import { RowsPending } from "@/components/route-states";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { conversationRowsFn, getConversationFn, listConversationsFn } from "@/functions/inboxes";
import { errorMessage } from "@/lib/errors";
import { formatAgo, formatDateTime } from "@/lib/format";
import { parseQuery, type Term } from "@/lib/inbox-query";
import { useMe } from "@/lib/me";
import { useOptimisticState } from "@/lib/optimistic";
import { usePendingSearch } from "@/lib/pending";
import { allows } from "@/lib/permissions";
import { rememberOrder } from "@/lib/received-order";
import {
	ago,
	Ph,
	pick,
	rememberedRows,
	Sketch,
	SketchWhile,
	sample,
	useListed,
	usePage,
	useRememberRows,
	useSketching,
} from "@/lib/sketch";
import { cn } from "@/lib/utils";
import type { SearchMatch } from "@/server/inbox-search";

const STATUSES = ["open", "resolved", "all"] as const;
const viewQuery = (view: View) =>
	({
		open: { status: "open" as const },
		mine: { status: "open" as const, assignee: "me" },
		unassigned: { status: "open" as const, assignee: "none" },
		snoozed: { status: "snoozed" as const },
		overdue: { status: "open" as const, sla: "breached" as const },
		held: { status: "all" as const, held: true },
		resolved: { status: "resolved" as const },
		all: { status: "all" as const },
	})[view];

/** The folder: a search without one looks in all of them. */
const viewOf = (s: FolderSearch): View => s.view ?? s.status ?? (s.q ? "all" : "open");

/** What the list asks the server for, from the page's address. */
function filterOf(s: FolderSearch & { after?: string }) {
	const q = viewQuery(viewOf(s));
	return {
		search: s.q,
		brand: s.brand,
		inbox: s.inbox,
		unread: s.unread,
		tag: s.tag,
		priority: s.priority,
		...q,
		assignee: "assignee" in q ? q.assignee : s.assignee,
		after: s.after,
	};
}

export const Route = createFileRoute("/_app/received/")({
	validateSearch: z.object({
		q: z.string().optional(),
		brand: z.string().optional(),
		inbox: z.string().optional(),
		view: z.enum(VIEWS).optional(),
		status: z.enum(STATUSES).optional(),
		unread: z.boolean().optional(),
		tag: z.string().optional(),
		priority: z.enum(PRIORITIES).optional(),
		assignee: z.string().optional(),
		after: z.string().optional(),
		/** Active conversation in the 3-pane desktop Inbox split view. */
		c: z.string().optional(),
	}),
	loaderDeps: ({ search }) => ({
		q: search.q,
		brand: search.brand,
		inbox: search.inbox,
		view: search.view,
		status: search.status,
		unread: search.unread,
		tag: search.tag,
		priority: search.priority,
		assignee: search.assignee,
		after: search.after,
	}),
	pendingMs: Number.POSITIVE_INFINITY,
	loader: ({ deps }) => listConversationsFn({ data: filterOf(deps) }),
	head: () => ({ meta: [{ title: "Inbox · Mailroom" }] }),
	component: InboxWorkspace,
	pendingComponent: InboxSketch,
});

const senderName = (from: string) =>
	/^(.+?)\s*<[^>]+>$/.exec(from)?.[1]?.replace(/^"|"$/g, "") ?? from;

type Page = Awaited<ReturnType<typeof listConversationsFn>>;

/**
 * Conversations opened or loaded ahead (hover, the neighbors of the open one), so going to one is
 * instant. `peeked`: loaded ahead, so the server still has it unread.
 */
const CONV_CACHE_MAX = 25;
const CONV_FRESH_MS = 2_000;
const PEEK_FRESH_MS = 30_000;
type Cached = { data: ConversationData; at: number; peeked: boolean };
const convCache = new Map<string, Cached>();
const convInFlight = new Map<string, Promise<ConversationData>>();

const cacheKey = (orgId: string | undefined, id: string) => `${orgId ?? ""}:${id}`;

function getCachedConv(orgId: string | undefined, id: string) {
	const key = cacheKey(orgId, id);
	const hit = convCache.get(key);
	if (!hit) return null;
	// Refresh LRU position
	convCache.delete(key);
	convCache.set(key, hit);
	return hit;
}

function setCachedConv(key: string, entry: Cached) {
	const now = convCache.get(key);
	// Asked for before the one already here.
	if (now && now.at > entry.at) return;
	convCache.delete(key);
	convCache.set(key, entry);
	if (convCache.size > CONV_CACHE_MAX) {
		const oldest = convCache.keys().next().value;
		if (oldest) convCache.delete(oldest);
	}
}

/**
 * Loads a conversation; opening it (not `peek`) marks it read. Asking twice shares one request,
 * unless it's a refresh (`anew`): one already on its way may have missed what changed.
 */
function fetchConv(
	orgId: string | undefined,
	id: string,
	{ peek = false, anew = false } = {},
): Promise<ConversationData> {
	const key = cacheKey(orgId, id);
	const flight = `${key}:${peek}`;
	const existing = convInFlight.get(flight);
	if (existing && !anew) return existing;
	const at = Date.now();
	const p = getConversationFn({ data: { id, peek } })
		.then((data) => {
			setCachedConv(key, { data, at, peeked: peek });
			return data;
		})
		.finally(() => {
			if (convInFlight.get(flight) === p) convInFlight.delete(flight);
		});
	convInFlight.set(flight, p);
	return p;
}

/** The loaded lists with what changed since: row by row, instead of loading them again. */
const patchedPages = new WeakMap<Page, Page>();

function usePatchedPage(loaded: Page) {
	const [, render] = useReducer((n: number) => n + 1, 0);
	const now = useRef(loaded);
	now.current = loaded;
	const patchPage = useCallback((change: (page: Page) => Page) => {
		const of = now.current;
		patchedPages.set(of, change(patchedPages.get(of) ?? of));
		render();
	}, []);
	return [patchedPages.get(loaded) ?? loaded, patchPage, now] as const;
}

/** More rows than this at once: the list loads again instead. */
const MAX_ROWS = 20;
const nothingToReload = async () => {};
const readRow = (r: Row): Row => ({ ...r, unread: false });
const isWide = () => typeof window !== "undefined" && window.innerWidth >= 1024;
const typingOrMenu = (e: KeyboardEvent) =>
	!!(e.target as HTMLElement | null)?.closest?.(
		"input, textarea, select, [contenteditable=true]",
	) ||
	!!document.querySelector("[role=dialog], [role=menu], [data-radix-popper-content-wrapper]");

function InboxSketch() {
	return (
		<Sketch
			data={{
				has_more: rememberedRows("received:more", 0) > 0,
				address: rememberedRows("received:address", 1)
					? "brand-name@in.mailroom.example.com"
					: null,
				addresses: null,
				addressBrand: "",
				brands: sample(rememberedRows("received:brands", 0), (i) => ({
					id: `brand-${i}`,
					name: "Brand",
				})),
				inboxes: sample(rememberedRows("received:inboxes", 0), (i) => ({
					id: `inbox-${i}`,
					name: "Inbox",
					address: "support@example.com",
					brand_id: "",
				})),
				data: sample(rememberedRows("received", 8), (i) => ({
					object: "conversation" as const,
					id: `sketch-${i}`,
					brand_id: "",
					inbox_id: null,
					channel: "email" as const,
					subject: pick(i, ["Re: Your booking", "Question about check-in", "Invoice"]),
					contact: pick(i, ["Ana López <ana@example.com>", "guest@example.org"]),
					status: "open" as const,
					unread: false,
					messages: 1,
					drafts: 0,
					snippet: "Hello, I wanted to ask about",
					last_message_at: ago(i * 45),
					last_inbound_at: ago(i * 45),
					last_reply_at: null,
					replied_by: null,
					resolved_at: null,
					created_at: ago(i * 45),
					assignee: null,
					tags: [],
					priority: "normal" as const,
					snoozed_until: null,
					first_reply_at: null,
					sla: { reply_due_at: null, resolve_due_at: null, breached: [] },
					csat: null,
					held: false,
					held_at: null,
					match: null,
				})),
				me: "",
				views: { open: 0, mine: 0, unassigned: 0, snoozed: 0, overdue: 0, held: 0 },
				tags: [],
				people: [],
				search: null,
			}}
		>
			<InboxWorkspace />
		</Sketch>
	);
}

/** Who wrote the message that matched, when it isn't the person the conversation is with. */
function MatchedBy({
	match,
	contact,
	terms,
}: {
	match: SearchMatch;
	contact: string;
	terms: readonly Term[];
}) {
	const name = senderName(match.from);
	if (match.kind !== "note" && name === senderName(contact)) return null;
	return (
		<span className="text-foreground/75">
			{match.kind === "note" ? "Note by " : ""}
			<Found
				text={name}
				terms={terms}
			/>
			:{" "}
		</span>
	);
}

/** Above the results: where it looked, what of the search couldn't be used, and what's not in yet. */
function SearchNotes({
	about,
	folder,
	onEverywhere,
}: {
	about: Page["search"];
	folder: string | null;
	onEverywhere: () => void;
}) {
	if (!folder && !about?.problems.length && about?.indexing == null) return null;
	return (
		<div className="flex flex-col gap-1 border-b border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
			{folder && (
				<p>
					Only in {folder}.{" "}
					<button
						type="button"
						onClick={onEverywhere}
						className="font-medium text-brand hover:underline"
					>
						Search everywhere
					</button>
				</p>
			)}
			{about?.problems.map((p) => (
				<p
					key={p}
					className="text-foreground"
				>
					{p}.
				</p>
			))}
			{about?.indexing != null && (
				<p>
					Older messages are still being added to search ({about.indexing}% done). Until
					then those are only found by subject or sender.
				</p>
			)}
		</div>
	);
}

/**
 * Full-bleed Intercom-style 3-pane Inbox workspace on desktop (Queue/Inbox rail + Live
 * conversation list with bulk actions + Active conversation pane with unified sticky composer)
 * and crisp mail-app list on phones.
 */
function InboxWorkspace() {
	const { data: loaded, search: current } = usePage(Route);
	const [savedPage, patchPage, loadedNow] = usePatchedPage(loaded);
	const router = useRouter();
	const navigate = Route.useNavigate();
	const me = useMe();
	const canReply = allows(me.active?.access, "inbox:reply");
	const canAgents = allows(me.active?.access, "inbox:agents");
	const { search, loading } = usePendingSearch(current);
	const sketching = useSketching();
	/** Only the words changed: the results stay until the new ones are here. */
	const typing = loading && !!current.q && !!search.q && current.q !== search.q;

	// The conversation in the desktop split pane, as loaded
	const [active, setActive] = useState<{
		id: string;
		data: ConversationData | null;
		loading: boolean;
		error: string | null;
	}>({ id: "", data: null, loading: false, error: null });

	// The list and the open conversation, with triage actions on them before the server answers
	const scope = useMemo(() => filterOf(current), [current]);
	const mine = loaded.me;
	const saved = useMemo(() => ({ page: savedPage, conv: active.data }), [savedPage, active.data]);
	const apply = useCallback(
		(v: typeof saved, change: RowsChange) => ({
			page: applyRows(v.page, change, scope, mine),
			conv: v.conv && withChange(v.conv, change),
		}),
		[scope, mine],
	);
	const [{ page, conv }, save] = useOptimisticState(saved, apply, nothingToReload);

	useRememberRows("received", loading ? undefined : page.data.length);
	useRememberRows("received:more", loading ? undefined : page.has_more ? 1 : 0);
	useRememberRows("received:brands", page.brands.length);
	useRememberRows("received:inboxes", page.inboxes.length);
	useRememberRows("received:address", page.address ? 1 : 0);
	useListed("received", page.data);

	useEffect(() => {
		if (!loading && !sketching)
			rememberOrder({ ids: page.data.map((r) => r.id), search: current });
	}, [loading, sketching, page.data, current]);

	// Keep sidebar unread pill accurate
	useEffect(() => {
		if (loading || sketching) return;
		const view = viewOf(current);
		if (view === "open" && !current.q && !current.inbox && !current.brand && !current.tag) {
			const unreadCount = page.data.filter((r) => r.unread).length;
			if (!page.has_more) broadcastUnreadCount(unreadCount);
		}
	}, [loading, sketching, page.data, page.has_more, current]);

	const view = viewOf(search);
	const inboxes = useMemo(() => new Map(page.inboxes.map((i) => [i.id, i])), [page.inboxes]);
	const brandNames = useMemo(
		() => new Map(page.brands.map((b) => [b.id, b.name])),
		[page.brands],
	);
	const peopleMap = useMemo(() => new Map(page.people.map((p) => [p.reader, p])), [page.people]);

	// Without one in the address, the first; it stays put when newer mail goes on top of it.
	const first = useRef<string | null>(null);
	if (!page.data.some((r) => r.id === first.current)) first.current = page.data[0]?.id ?? null;
	// Looking for something opens nothing (and marks nothing read) until one is chosen.
	const selectedId = current.c ?? (current.q ? null : first.current);
	/** While searching: what it's with, and the result the arrows are on. */
	const terms = useMemo(() => {
		const q = parseQuery(current.q ?? "");
		return { words: q.terms, people: [...q.terms, ...q.from] };
	}, [current.q]);
	const [cursor, setCursor] = useState<string | null>(null);
	const cursorAt = page.data.findIndex((r) => r.id === cursor);
	const found = page.data.find((r) => r.id === selectedId)?.match?.id;
	const find = useMemo(
		() => (current.q ? { q: current.q, message: found } : null),
		[current.q, found],
	);
	const [composeOpen, setComposeOpen] = useState(false);
	const [foldersOpen, setFoldersOpen] = useState(false);

	// Bulk selection, and where Shift+J/K started it from
	const [checked, setChecked] = useState<Set<string>>(() => new Set());
	const range = useRef<{ anchor: string; base: ReadonlySet<string> } | null>(null);

	const orgId = me.active?.id;
	const activeRef = useRef(active);
	activeRef.current = active;
	const selectedRef = useRef(selectedId);
	selectedRef.current = selectedId;
	/** Marked unread while it's open: refreshing it doesn't mark it read again. */
	const keptUnread = useRef<string | null>(null);
	/** How many times each conversation was saved from here. */
	const written = useRef(new Map<string, number>());

	const preloadConversation = useCallback(
		(id: string) => {
			if (!id || id.startsWith("sketch-")) return;
			if (!isWide()) {
				void router.preloadRoute({ to: "/received/$id", params: { id } }).catch(() => {});
				return;
			}
			const hit = getCachedConv(orgId, id);
			if (hit && Date.now() - hit.at < PEEK_FRESH_MS) return;
			void fetchConv(orgId, id, { peek: true }).catch(() => {});
		},
		[orgId, router],
	);

	/** Loads the open conversation, which marks it read. `silent`: what's shown stays until then. */
	const loadConversation = useCallback(
		async (id: string, silent = false) => {
			if (!id || id.startsWith("sketch-")) return;
			if (!silent)
				setActive((prev) => ({
					id,
					data: prev.id === id ? prev.data : null,
					loading: true,
					error: null,
				}));
			const peek = keptUnread.current === id;
			try {
				const writes = () => written.current.get(id) ?? 0;
				let before = writes();
				let data = await fetchConv(orgId, id, { peek, anew: silent });
				// Something was saved in it while that was on its way: it may be from before.
				while (before !== writes()) {
					before = writes();
					data = await fetchConv(orgId, id, { peek, anew: true });
				}
				// A later request may have answered first.
				const newest = convCache.get(cacheKey(orgId, id))?.data ?? data;
				setActive((prev) =>
					prev.id === id || !prev.id
						? { id, data: newest, loading: false, error: null }
						: prev,
				);
				if (!peek)
					patchPage((p) =>
						p.data.some((r) => r.id === id && r.unread)
							? { ...p, data: p.data.map((r) => (r.id === id ? readRow(r) : r)) }
							: p,
					);
			} catch (error) {
				const msg = await errorMessage(error);
				// A refresh that didn't get through leaves what's shown; a deleted one goes.
				const gone = error instanceof Response && error.status === 404;
				setActive((prev) =>
					prev.id !== id || (prev.data && !gone)
						? prev
						: { id, data: null, loading: false, error: msg },
				);
			}
		},
		[orgId, patchPage],
	);

	useEffect(() => {
		if (sketching || !selectedId || selectedId.startsWith("sketch-")) return;
		// Only the split pane shows it here; phones open its own page.
		if (!isWide()) return;
		keptUnread.current = null;
		const hit = getCachedConv(orgId, selectedId);
		if (!hit) {
			void loadConversation(selectedId);
			// Being loaded ahead already: shown as soon as that lands, if it's first.
			convInFlight
				.get(`${cacheKey(orgId, selectedId)}:true`)
				?.then((data) =>
					setActive((prev) =>
						prev.id === selectedId && !prev.data
							? { id: selectedId, data, loading: false, error: null }
							: prev,
					),
				)
				.catch(() => {});
			return;
		}
		setActive({ id: selectedId, data: hit.data, loading: false, error: null });
		if (!hit.peeked && Date.now() - hit.at < CONV_FRESH_MS) return;
		// Once J or K stops here: the ones passed over stay unread.
		const t = setTimeout(() => void loadConversation(selectedId, true), 150);
		return () => clearTimeout(t);
	}, [selectedId, sketching, orgId, loadConversation]);

	// The ones J and K go to next are loaded before they're pressed.
	const ahead =
		!sketching && !loading && active.data && active.id === selectedId
			? neighborsOf(page.data, active.id).join(" ")
			: "";
	useEffect(() => {
		if (!ahead || !isWide()) return;
		const t = setTimeout(() => {
			for (const id of ahead.split(" ")) preloadConversation(id);
		}, 100);
		return () => clearTimeout(t);
	}, [ahead, preloadConversation]);

	/** Asks for some rows as they are now and puts them in the list. */
	const again = useRef(new Set<string>());
	const refreshRows = useCallback(
		async (ids: string[]) => {
			if (!ids.length) return;
			if (ids.length > MAX_ROWS) {
				await router.invalidate({ filter: (m) => m.routeId === Route.id });
				return;
			}
			const of = loadedNow.current;
			const fresh = await conversationRowsFn({ data: { ...scope, ids } });
			// The list loaded again meanwhile, or is loading and may answer with older rows.
			if (of !== loadedNow.current || router.state.status === "pending")
				for (const id of ids) again.current.add(id);
			if (of === loadedNow.current) patchPage((p) => mergeRows(p, ids, fresh));
		},
		[router, scope, loadedNow, patchPage],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per loaded list
	useEffect(() => {
		const ids = [...again.current];
		again.current.clear();
		refreshRows(ids).catch(() => {});
	}, [loaded]);

	// Live events, a group at a time: only the rows they name are looked up.
	const refreshLater = useRef(refreshRows);
	refreshLater.current = refreshRows;
	const [rowQueue] = useState(() =>
		gather((ids: string[]) => {
			refreshLater.current([...new Set(ids)]).catch(() => {});
		}),
	);
	useEffect(() => () => rowQueue.cancel(), [rowQueue]);

	const { connected, viewers, setTyping } = useInboxLive({
		enabled: !sketching,
		viewing: selectedId && !selectedId.startsWith("sketch-") ? selectedId : null,
		onChange: (events) => {
			const { ids, all } = changedIds(events);
			if (all) void router.invalidate({ filter: (m) => m.routeId === Route.id });
			else refreshRows(ids).catch(() => {});
			if (all) convCache.clear();
			for (const id of ids) if (id !== selectedId) convCache.delete(cacheKey(orgId, id));
			if (!selectedId || !isWide()) return;
			const channel = activeRef.current.data?.conversation.channel;
			const isActiveChat =
				channel === "chat" || channel === "whatsapp" || channel === "telegram";
			const reload = events.some(
				(ev) =>
					(ev.conversation_id === selectedId ||
						(!ev.conversation_id && ev.kind !== "bulk")) &&
					// Live chat lines already stream straight into ChatThread over its WebSocket
					// room; skip re-fetching all 12 conversation queries on every reply!
					!(isActiveChat && (ev.kind === "reply" || ev.kind === "message")),
			);
			if (reload) void loadConversation(selectedId, true);
		},
	});

	const to = (patch: Partial<typeof search>) =>
		navigate({ search: { ...search, ...patch, after: undefined } });
	/** What's typed: one step back takes all of it out, not a letter at a time. */
	const searchFor = (q: string) => {
		setCursor(null);
		void navigate({
			search: { ...search, q: q || undefined, after: undefined },
			replace: !!search.q,
			resetScroll: false,
		});
	};

	const selectRow = useCallback(
		(id: string) => {
			if (typeof window !== "undefined" && window.innerWidth < 1024) {
				const m = page.data.find((r) => r.id === id)?.match?.id;
				void router.navigate({
					to: "/received/$id",
					params: { id },
					search: current.q ? { q: current.q, m } : {},
				});
				return;
			}
			// Going to where it already is would load the whole list again.
			if (id === current.c) return;
			void navigate({
				search: { ...search, c: id },
				replace: true,
				resetScroll: false,
			});
		},
		[navigate, router, search, current.c, current.q, page.data],
	);

	/** After something in the open conversation changed: it, and its row. `list`: every row. */
	const reloadAll = useCallback(
		async (o?: { list?: boolean }) => {
			const id = selectedRef.current;
			if (o?.list || !id) await router.invalidate();
			if (!id || id.startsWith("sketch-")) return;
			await Promise.all([
				o?.list ? undefined : refreshRows([id]).catch(() => {}),
				loadConversation(id, true),
			]);
		},
		[router, refreshRows, loadConversation],
	);

	const runTriage = useTriage({
		save,
		people: page.people,
		listed: page.data,
		onWritten: (ids, change, fresh) => {
			for (const id of ids) {
				written.current.set(id, (written.current.get(id) ?? 0) + 1);
				const key = cacheKey(orgId, id);
				const hit = convCache.get(key);
				if (hit && change)
					convCache.set(key, { ...hit, data: withChange(hit.data, change, fresh) });
				rowQueue.add(id);
			}
			if (!change) return;
			patchPage((p) => applyRows(p, change, scope, mine));
			setActive((prev) =>
				prev.data ? { ...prev, data: withChange(prev.data, change, fresh) } : prev,
			);
		},
		onOpen: (id) => selectRow(id),
	});

	/** Triage from here: the open conversation moves on to the next when it leaves the list. */
	const triage = (rows: readonly Row[], patch: Triage, o: TriageOptions) => {
		const leaving = new Set(
			patch.status === "resolved" || patch.snooze_until ? rows.map((r) => r.id) : [],
		);
		if (selectedId && isWide()) {
			const next =
				leaving.has(selectedId) && !o.stay
					? nextAfter(page.data, selectedId, leaving)
					: undefined;
			if (next) selectRow(next);
			// Kept in the address, so it stays open if this takes it off the list.
			else if (!current.c && rows.some((r) => r.id === selectedId)) selectRow(selectedId);
			if (patch.read === false && rows.some((r) => r.id === selectedId))
				keptUnread.current = selectedId;
		}
		return runTriage(rows, patch, o);
	};

	const toggleChecked = (id: string) => {
		range.current = null;
		setChecked((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};
	const clearChecked = () => {
		range.current = null;
		setChecked(new Set());
	};

	const allChecked = page.data.length > 0 && page.data.every((r) => checked.has(r.id));
	const toggleAll = () => {
		if (allChecked) clearChecked();
		else setChecked(new Set(page.data.map((r) => r.id)));
	};

	const runBulk = (patch: Triage, done: string, o: Omit<TriageOptions, "done">) => {
		const rows = page.data.filter((r) => checked.has(r.id));
		if (!rows.length) return;
		clearChecked();
		void triage(rows, patch, { ...o, done: `${done} (${rows.length})` });
	};
	const resolveChecked = () =>
		runBulk({ status: "resolved" }, "Resolved", { undo: true, failed: "Not resolved" });

	const quickResolve = (row: Row) =>
		row.status === "open"
			? triage([row], { status: "resolved" }, RESOLVE)
			: triage([row], { status: "open" }, REOPEN);

	const quickToggleUnread = (row: Row) =>
		triage(
			[row],
			{ read: row.unread },
			{ failed: row.unread ? "Not marked read" : "Not marked unread" },
		);

	// J/K move through the list, X and Shift+J/K select in it (on the way down, before the
	// conversation's own shortcuts: E is for the selected ones when there are any).
	const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
	const lastG = useRef(0);
	onKey.current = (e) => {
		if (e.metaKey || e.ctrlKey || e.altKey || !isWide() || typingOrMenu(e)) return;
		// G starts a "go to" (G then E opens Emails): its second key isn't ours.
		if (e.key === "g") lastG.current = Date.now();
		if (Date.now() - lastG.current < 1000) return;
		const rows = page.data;
		const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
		const at = rows.findIndex((r) => r.id === selectedId);
		if (key === "j" || key === "k") {
			const next =
				rows[key === "j" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1)];
			if (!next) return;
			e.preventDefault();
			if (e.shiftKey) {
				const here = rows[at]?.id ?? next.id;
				range.current ??= { anchor: here, base: checked };
				setChecked(rangeSelection(rows, range.current.base, range.current.anchor, next.id));
			} else range.current = null;
			if (next.id !== selectedId) selectRow(next.id);
			scrollToRow(next.id);
		} else if (key === "x" && !e.shiftKey && rows[at]) {
			e.preventDefault();
			toggleChecked(rows[at].id);
		} else if (checked.size > 0 && key === "e" && canReply) {
			e.preventDefault();
			resolveChecked();
		} else if (checked.size > 0 && key === "Escape") {
			e.preventDefault();
			clearChecked();
		}
	};
	useEffect(() => {
		const handler = (e: KeyboardEvent) => onKey.current(e);
		window.addEventListener("keydown", handler, true);
		return () => window.removeEventListener("keydown", handler, true);
	}, []);

	// Clicking a browser desktop notification selects that conversation immediately.
	useEffect(() => {
		const onSelect = (e: Event) => {
			const id = (e as CustomEvent<{ conversationId?: string }>).detail?.conversationId;
			if (id) selectRow(id);
		};
		window.addEventListener("mailroom:inbox-select", onSelect);
		return () => window.removeEventListener("mailroom:inbox-select", onSelect);
	}, [selectRow]);

	const scrollToRow = (id: string) =>
		document
			.querySelector(`[data-conversation="${CSS.escape(id)}"]`)
			?.scrollIntoView({ block: "nearest" });
	const moveCursor = (by: 1 | -1) => {
		const next = page.data[Math.max(0, Math.min(page.data.length - 1, cursorAt + by))];
		if (!next) return;
		setCursor(next.id);
		scrollToRow(next.id);
		preloadConversation(next.id);
	};
	const openCursor = () => {
		const row = page.data[Math.max(0, cursorAt)];
		// From here J and K go through the results. On a phone it only puts the keyboard away.
		(document.activeElement as HTMLElement | null)?.blur();
		if (row && isWide()) selectRow(row.id);
	};
	const choices = useMemo(
		() => ({
			tags: page.tags.map((t) => t.name),
			inboxes: page.inboxes.map((i) => i.name),
			people: page.people.filter((p) => p.reader !== page.me).map((p) => p.name),
		}),
		[page.tags, page.inboxes, page.people, page.me],
	);

	const activeFilterCount =
		(search.unread ? 1 : 0) +
		(search.priority ? 1 : 0) +
		(search.tag ? 1 : 0) +
		(search.assignee ? 1 : 0) +
		(search.brand ? 1 : 0) +
		(search.inbox ? 1 : 0);

	const now = Date.now();
	const filtered = Boolean(search.q || activeFilterCount > 0 || view !== "open");

	const queues: Queue[] = [
		{ id: "open", label: "All open", icon: Inbox, count: page.views.open },
		{ id: "mine", label: "Mine", icon: UserCheck, count: page.views.mine },
		{ id: "unassigned", label: "Unassigned", icon: UserX, count: page.views.unassigned },
		{ id: "snoozed", label: "Snoozed", icon: Clock, count: page.views.snoozed },
		{
			id: "overdue",
			label: "Overdue SLA",
			icon: AlertTriangle,
			count: page.views.overdue,
			tone: "danger",
			hideWhenZero: true,
		},
		{
			id: "held",
			label: "Held",
			icon: ShieldAlert,
			count: page.views.held,
			tone: "warn",
			hideWhenZero: true,
		},
		{ id: "resolved", label: "Resolved", icon: CircleCheck },
		{ id: "all", label: "All", icon: MailOpen },
	];

	const folders = (
		<InboxFolders
			queues={queues}
			view={view}
			search={search}
			inboxes={page.inboxes}
			tags={page.tags}
			filtered={filtered}
			canAgents={canAgents}
			onChange={(patch) => {
				setFoldersOpen(false);
				void to(patch);
			}}
		/>
	);

	return (
		<div className="@container/inbox flex min-h-[calc(100dvh-3rem)] w-full overflow-x-clip lg:h-[calc(100svh-1rem)] lg:overflow-hidden lg:rounded-xl">
			{/* PANE 1: Folders, when there's room for them beside the list, the conversation and its
			    details; below that they're the button at the top of the list. */}
			<aside
				aria-label="Folders"
				className="hidden w-52 shrink-0 flex-col border-r border-border bg-muted/15 p-3 @min-[87.5rem]/inbox:flex"
			>
				<div className="flex items-center justify-between gap-2 px-1 pb-2.5">
					<div className="flex items-center gap-1.5">
						<h1 className="text-base font-semibold tracking-tight">Inbox</h1>
						{!sketching && connected && (
							<span
								title="Live updates connected"
								className="size-1.5 rounded-full bg-emerald-500"
							/>
						)}
					</div>
					<div className="flex items-center gap-1">
						{!sketching && <InboxNotificationToggle />}
						{canReply && (
							<Button
								size="icon-sm"
								variant="outline"
								aria-label="New conversation"
								title="New conversation"
								onClick={() => setComposeOpen(true)}
							>
								<Plus className="size-3.5" />
							</Button>
						)}
					</div>
				</div>
				{folders}
			</aside>

			{/* PANE 2: Live Conversation List */}
			<section
				aria-label="Conversations"
				className="flex min-h-0 w-full shrink-0 flex-col border-border lg:w-72 lg:border-r @min-[64rem]/inbox:w-80 @min-[92rem]/inbox:w-[22.5rem]"
			>
				{/* Top List Toolbar */}
				<div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5">
					<div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
						{/* The folders as one button, where they have no column of their own */}
						<Popover
							open={foldersOpen}
							onOpenChange={setFoldersOpen}
						>
							<PopoverTrigger asChild>
								<Button
									size="sm"
									variant="outline"
									className="h-8 max-w-36 shrink-0 gap-1.5 px-2.5 text-xs @min-[87.5rem]/inbox:hidden"
									title="Folders, inboxes and tags"
								>
									<span className="truncate">
										{queues.find((q) => q.id === view)?.label}
									</span>
									<ChevronDown className="size-3.5 opacity-60" />
								</Button>
							</PopoverTrigger>
							<PopoverContent
								align="start"
								collisionPadding={8}
								className="flex max-h-(--radix-popover-content-available-height) w-60 flex-col p-2"
							>
								<div className="flex items-center justify-between gap-2 px-2 pb-1.5">
									<p className="text-sm font-semibold">Inbox</p>
									<InboxNotificationToggle />
								</div>
								{folders}
							</PopoverContent>
						</Popover>

						{/* On its own line where the folders' button takes this one. */}
						<InboxSearchField
							value={search.q ?? ""}
							onChange={searchFor}
							choices={choices}
							busy={typing}
							onMove={moveCursor}
							onOpen={openCursor}
							className="order-last basis-full @min-[87.5rem]/inbox:order-none @min-[87.5rem]/inbox:basis-0 @min-[87.5rem]/inbox:grow"
						/>

						{/* Filters popover */}
						<Popover>
							<PopoverTrigger asChild>
								<Button
									variant={activeFilterCount > 0 ? "secondary" : "outline"}
									size="icon-sm"
									aria-label="Filters"
									title="Filters"
									className="relative ml-auto shrink-0 @min-[87.5rem]/inbox:ml-0"
								>
									<SlidersHorizontal className="size-3.5" />
									{activeFilterCount > 0 && (
										<span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-brand text-[10px] font-semibold text-brand-foreground">
											{activeFilterCount}
										</span>
									)}
								</Button>
							</PopoverTrigger>
							<PopoverContent
								align="end"
								className="flex w-72 flex-col gap-3 p-3"
							>
								<div className="flex items-center justify-between">
									<span className="flex items-center gap-1.5 text-xs font-semibold">
										<Filter className="size-3.5" />
										Filter conversations
									</span>
									{activeFilterCount > 0 && (
										<button
											type="button"
											onClick={() =>
												to({
													unread: undefined,
													priority: undefined,
													tag: undefined,
													assignee: undefined,
													brand: undefined,
													inbox: undefined,
												})
											}
											className="text-xs text-muted-foreground hover:text-foreground"
										>
											Reset
										</button>
									)}
								</div>
								<div className="flex items-center gap-2 text-xs">
									<Checkbox
										id="inbox-unread-only"
										checked={Boolean(search.unread)}
										onCheckedChange={(v) =>
											to({ unread: v === true ? true : undefined })
										}
									/>
									<label htmlFor="inbox-unread-only">Unread only</label>
								</div>
								<BrandFilter
									brands={page.brands}
									value={search.brand}
									onChange={(brand) => to({ brand, inbox: undefined })}
								/>
								{page.inboxes.length > 0 && (
									<Select
										value={search.inbox ?? "all"}
										onValueChange={(v) =>
											to({ inbox: v === "all" ? undefined : v })
										}
									>
										<SelectTrigger className="h-8 text-xs">
											<SelectValue placeholder="All inboxes" />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="all">All inboxes</SelectItem>
											<SelectSeparator />
											{page.inboxes.map((i) => (
												<SelectItem
													key={i.id}
													value={i.id}
												>
													{i.name}
												</SelectItem>
											))}
											<SelectItem value="none">Other addresses</SelectItem>
										</SelectContent>
									</Select>
								)}
								<Select
									value={search.priority ?? "all"}
									onValueChange={(v) =>
										to({
											priority:
												v === "all"
													? undefined
													: (v as (typeof PRIORITIES)[number]),
										})
									}
								>
									<SelectTrigger className="h-8 text-xs">
										<SelectValue placeholder="Any priority" />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="all">Any priority</SelectItem>
										<SelectSeparator />
										{PRIORITIES.map((p) => (
											<SelectItem
												key={p}
												value={p}
											>
												<PriorityFlag
													priority={p}
													label
												/>
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								{page.people.length > 1 && (
									<Select
										value={search.assignee ?? "all"}
										onValueChange={(v) =>
											to({ assignee: v === "all" ? undefined : v })
										}
									>
										<SelectTrigger className="h-8 text-xs">
											<SelectValue>
												{search.assignee
													? (peopleMap.get(search.assignee)?.name ??
														"Someone")
													: "Any owner"}
											</SelectValue>
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="all">Any owner</SelectItem>
											<SelectSeparator />
											{page.people.map((p) => (
												<SelectItem
													key={p.reader}
													value={p.reader}
												>
													{p.name}
													{p.reader === page.me ? " (you)" : ""}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								)}
							</PopoverContent>
						</Popover>

						{canReply && (
							<Button
								size="icon-sm"
								variant="outline"
								className="shrink-0 @min-[87.5rem]/inbox:hidden"
								aria-label="New conversation"
								onClick={() => setComposeOpen(true)}
							>
								<Plus className="size-3.5" />
							</Button>
						)}
					</div>

					{/* Sub-row: select-all + unread quick toggle + mobile config links */}
					<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
						<div className="flex items-center gap-2">
							<Checkbox
								id="inbox-select-all"
								checked={allChecked}
								aria-label="Select all conversations"
								onCheckedChange={toggleAll}
							/>
							<label
								htmlFor="inbox-select-all"
								className="tabular-nums"
							>
								<Ph>{page.data.length}</Ph>
								{search.q && page.has_more ? "+" : ""}{" "}
								{search.q
									? page.data.length === 1
										? "result"
										: "results"
									: page.data.length === 1
										? "thread"
										: "threads"}
							</label>
						</div>
						<div className="flex items-center gap-1">
							<button
								type="button"
								onClick={() => to({ unread: search.unread ? undefined : true })}
								className={cn(
									"rounded-md px-2 py-0.5 text-xs transition-colors",
									search.unread
										? "bg-brand/15 font-medium text-brand"
										: "hover:bg-muted hover:text-foreground",
								)}
							>
								Unread
							</button>
							<Link
								to="/received/inboxes"
								className="rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground lg:hidden"
							>
								Inboxes
							</Link>
							<Link
								to="/received/chat"
								className="rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground lg:hidden"
							>
								Chat
							</Link>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<button
										type="button"
										className="rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground lg:hidden"
									>
										More
									</button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem asChild>
										<Link to="/received/rules">
											<RouteIcon />
											Rules
										</Link>
									</DropdownMenuItem>
									<DropdownMenuItem asChild>
										<Link to="/received/replies">
											<Zap />
											Saved replies
										</Link>
									</DropdownMenuItem>
									<DropdownMenuItem asChild>
										<Link to="/received/reports">
											<BarChart3 />
											Reports
										</Link>
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</div>
				</div>

				{/* Bulk Action Bar */}
				{checked.size > 0 && (
					<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-brand/25 bg-brand/[0.06] px-3 py-2 text-xs">
						<span className="font-medium text-brand tabular-nums">
							{checked.size} selected
						</span>
						<div className="ml-auto flex flex-wrap items-center gap-1">
							{canReply && (
								<>
									<Button
										size="sm"
										variant="outline"
										className="h-6 px-2 text-xs"
										onClick={resolveChecked}
									>
										<CircleCheck className="size-3" />
										Resolve
									</Button>
									<Button
										size="sm"
										variant="outline"
										className="h-6 px-2 text-xs"
										onClick={() =>
											runBulk({ assignee: page.me }, "Assigned to you", {
												undo: true,
												failed: "Not assigned",
											})
										}
									>
										Mine
									</Button>
								</>
							)}
							<Button
								size="sm"
								variant="outline"
								className="h-6 px-2 text-xs"
								onClick={() =>
									runBulk({ read: true }, "Marked read", {
										failed: "Not marked read",
									})
								}
							>
								<CheckCheck className="size-3" />
								Read
							</Button>
							<Button
								size="icon-sm"
								variant="ghost"
								className="size-6"
								aria-label="Clear selection"
								onClick={clearChecked}
							>
								<X className="size-3" />
							</Button>
						</div>
					</div>
				)}

				{/* Scrollable Conversation Rows */}
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
					{search.q && !sketching && (
						<SearchNotes
							about={page.search}
							folder={
								// is:resolved in the search says which itself.
								view === "all" ||
								(["open", "snoozed", "resolved"].includes(view) &&
									/(^|\s)is:(open|snoozed|resolved)\b/i.test(search.q))
									? null
									: (queues.find((x) => x.id === view)?.label ?? null)
							}
							onEverywhere={() => to({ view: undefined, status: undefined })}
						/>
					)}
					{/* Heard, not seen: where the arrows are. */}
					<p
						role="status"
						className="sr-only"
					>
						{cursorAt >= 0
							? `Result ${cursorAt + 1} of ${page.data.length}: ${senderName(page.data[cursorAt]?.contact ?? "")}, ${page.data[cursorAt]?.subject ?? ""}`
							: ""}
					</p>
					<SketchWhile loading={loading && !typing && page.data.length > 0}>
						{loading && page.data.length === 0 ? (
							<RowsPending />
						) : page.data.length === 0 ? (
							<div className="p-4">
								<Empty>
									<EmptyHeader>
										<EmptyMedia variant="icon">
											{filtered ? <Search /> : <Inbox />}
										</EmptyMedia>
										<EmptyTitle>
											{search.q
												? "Nothing found"
												: filtered
													? "No conversations match"
													: "Inbox zero"}
										</EmptyTitle>
										<EmptyDescription>
											{search.q
												? page.search?.indexing != null
													? "It may be in an older message that isn't searchable yet."
													: "Try fewer words, or only the start of one."
												: filtered
													? "Try clearing a filter or changing your search."
													: "New emails and website chats will appear here live."}
										</EmptyDescription>
									</EmptyHeader>
								</Empty>
							</div>
						) : (
							<ul className="divide-y divide-border/70">
								{page.data.map((r) => {
									const isSelected = r.id === selectedId;
									const isChecked = checked.has(r.id);
									const rowInbox = r.inbox_id ? inboxes.get(r.inbox_id) : null;
									const rowViewers = viewers.filter(
										(v) =>
											v.userId !== me.user.id &&
											(v.viewing === r.id || v.typingIn === r.id),
									);
									return (
										<li
											key={r.id}
											data-conversation={r.id}
											className={cn(
												"group relative flex items-start gap-2.5 px-3 py-3 transition-colors duration-100 active:bg-muted/80",
												isSelected
													? "lg:bg-brand/[0.07] lg:dark:bg-white/[0.06]"
													: "hover:bg-muted/50",
												r.id === cursor &&
													!isSelected &&
													"bg-muted/70 ring-1 ring-brand/50 ring-inset",
											)}
										>
											{/* Selection checkbox / unread indicator */}
											<div
												className={cn(
													"mt-0.5 flex-col items-center gap-2",
													checked.size > 0 ? "flex" : "hidden lg:flex",
												)}
											>
												<Checkbox
													checked={isChecked}
													aria-label={`Select ${r.subject || "conversation"}`}
													onCheckedChange={() => toggleChecked(r.id)}
													className={cn(
														"transition-opacity",
														isChecked || checked.size > 0
															? "opacity-100"
															: "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
													)}
												/>
												{r.unread && (
													<span
														className="size-2 rounded-full bg-brand"
														title="Unread"
													/>
												)}
											</div>

											{/* Clickable Row Body */}
											<button
												type="button"
												onClick={() => selectRow(r.id)}
												onPointerEnter={() => preloadConversation(r.id)}
												onTouchStart={() => preloadConversation(r.id)}
												onFocus={() => preloadConversation(r.id)}
												className="min-w-0 flex-1 text-left outline-none"
											>
												<div className="flex items-center gap-1.5">
													{r.unread && (
														<span
															className="size-2 shrink-0 rounded-full bg-brand lg:hidden"
															title="Unread"
														/>
													)}
													<span
														className={cn(
															"min-w-0 flex-1 truncate text-sm",
															r.unread
																? "font-semibold text-foreground"
																: "font-medium text-foreground/90",
														)}
													>
														<Ph>
															<Found
																text={senderName(r.contact)}
																terms={terms.people}
															/>
														</Ph>
													</span>
													{r.messages > 1 && (
														<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
															<Ph>{r.messages}</Ph>
														</span>
													)}
													<span
														className="shrink-0 text-[11px] text-muted-foreground tabular-nums"
														title={formatDateTime(rowAt(r))}
													>
														<Ph>{formatAgo(rowAt(r), now)}</Ph>
													</span>
												</div>

												<div className="mt-0.5 flex items-center gap-1.5">
													<PriorityFlag
														priority={r.priority}
														label={false}
													/>
													{(r.channel === "chat" ||
														r.channel === "whatsapp" ||
														r.channel === "telegram") && (
														<MessageCircle className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
													)}
													<span
														className={cn(
															"min-w-0 flex-1 truncate text-xs",
															r.unread
																? "font-medium text-foreground"
																: "text-foreground/85",
														)}
													>
														<Ph>
															<Found
																text={r.subject || "(no subject)"}
																terms={terms.words}
															/>
														</Ph>
													</span>
												</div>

												<p
													className={cn(
														"mt-0.5 text-xs text-muted-foreground",
														r.match
															? "line-clamp-2 break-words"
															: "truncate",
													)}
												>
													<Ph>
														{rowInbox && !r.match
															? `${rowInbox.name} · `
															: ""}
														{!r.match &&
														brandNames.size > 1 &&
														brandNames.get(r.brand_id)
															? `${brandNames.get(r.brand_id)} · `
															: ""}
														{r.match ? (
															<>
																<MatchedBy
																	match={r.match}
																	contact={r.contact}
																	terms={terms.people}
																/>
																<Snippet
																	text={r.match.snippet}
																	highlights={r.match.highlights}
																/>
															</>
														) : (
															(r.snippet ?? "")
														)}
													</Ph>
												</p>

												{/* Badges, SLA, Assignee & Live Viewers */}
												{(r.drafts > 0 ||
													r.held ||
													r.snoozed_until ||
													r.tags.length > 0 ||
													r.assignee ||
													r.sla.breached.length > 0 ||
													r.csat?.rating ||
													rowViewers.length > 0) && (
													<div className="mt-1.5 flex flex-wrap items-center gap-1.5">
														{r.drafts > 0 && (
															<Badge
																variant="brand"
																className="h-4.5 px-1.5 text-[10px]"
															>
																<PenLine className="size-2.5" />
																Draft
															</Badge>
														)}
														{r.held && <StatusBadge status="held" />}
														{r.snoozed_until && (
															<StatusBadge
																status="snoozed"
																label={`Back ${formatAgo(r.snoozed_until, now)}`}
															/>
														)}
														{r.csat?.rating ? (
															<Stars rating={r.csat.rating} />
														) : null}
														{r.tags.slice(0, 2).map((t) => (
															<TagChip
																key={t}
																tag={t}
																catalog={page.tags}
															/>
														))}
														<span className="ml-auto flex items-center gap-1.5">
															<SlaText
																sla={r.sla}
																status={r.status}
															/>
															{rowViewers.length > 0 && (
																<span
																	title={`${rowViewers.map((v) => v.name).join(", ")} viewing`}
																	className="flex -space-x-1"
																>
																	{rowViewers
																		.slice(0, 2)
																		.map((v) => (
																			<Avatar
																				key={v.userId}
																				name={v.name}
																				className="size-4 text-[9px] ring-2 ring-amber-400"
																			/>
																		))}
																</span>
															)}
															{r.assignee && (
																<Avatar
																	name={r.assignee.name}
																	agent={
																		r.assignee.type === "agent"
																	}
																	className={cn(
																		"size-4.5 text-[10px]",
																		r.assignee.reader ===
																			page.me &&
																			"ring-2 ring-brand/40",
																	)}
																/>
															)}
														</span>
													</div>
												)}
											</button>

											{/* Hover quick actions (desktop only so taps open immediately on touch) */}
											<div className="absolute top-2 right-2 hidden items-center gap-0.5 rounded-md border border-border bg-background/95 p-0.5 shadow-sm lg:group-hover:flex">
												{canReply && (
													<button
														type="button"
														title={
															r.status === "open"
																? "Resolve"
																: "Reopen"
														}
														onClick={(e) => {
															e.stopPropagation();
															void quickResolve(r);
														}}
														className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
													>
														<CircleCheck className="size-3.5" />
													</button>
												)}
												<button
													type="button"
													title={r.unread ? "Mark read" : "Mark unread"}
													onClick={(e) => {
														e.stopPropagation();
														void quickToggleUnread(r);
													}}
													className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
												>
													{r.unread ? (
														<MailOpen className="size-3.5" />
													) : (
														<Mail className="size-3.5" />
													)}
												</button>
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</SketchWhile>

					{(page.has_more || search.after) && (
						<div className="border-t border-border p-2">
							<TablePager
								label={`${page.data.length} shown`}
								previousLabel="Newest"
								nextLabel="Older"
								onPrevious={
									search.after
										? () =>
												navigate({
													search: { ...search, after: undefined },
												})
										: undefined
								}
								onNext={
									page.has_more
										? () =>
												navigate({
													search: {
														...search,
														after: page.data.at(-1)?.id,
													},
												})
										: undefined
								}
							/>
						</div>
					)}
				</div>
			</section>

			{/* PANE 3: Active Conversation Workspace (desktop lg+) */}
			<section
				aria-label="Active conversation"
				className="hidden min-h-0 min-w-0 flex-1 flex-col lg:flex"
			>
				{conv && active.id === selectedId ? (
					<ConversationPane
						data={conv}
						viewers={viewers}
						embedded
						find={find}
						onReload={reloadAll}
						onTriage={triage}
						onMessageUnread={() => {
							keptUnread.current = selectedId;
							rowQueue.add(selectedId);
						}}
						onSelectConversation={selectRow}
						onTypingChange={(on) => setTyping(selectedId, on)}
					/>
				) : active.loading && selectedId ? (
					<div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
						<Spinner />
						Loading conversation…
					</div>
				) : active.error ? (
					<div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
						<p>{active.error}</p>
						{selectedId && (
							<Button
								size="sm"
								variant="outline"
								onClick={() => void loadConversation(selectedId)}
							>
								Try again
							</Button>
						)}
					</div>
				) : (
					<div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
						<span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
							<Inbox className="size-6" />
						</span>
						<div className="max-w-sm">
							<h2 className="text-base font-semibold">
								{search.q
									? "Choose a result"
									: page.data.length === 0
										? "All caught up"
										: "Select a conversation"}
							</h2>
							<p className="mt-1 text-sm text-muted-foreground">
								{search.q
									? "Press the up and down arrows to move through the results and Enter to open one, at the message that matches."
									: page.data.length === 0
										? "Incoming emails and website chats show up here in real time."
										: "Use J and K to move through your queue, R to reply, N for internal notes, and E to resolve."}
							</p>
						</div>
						{page.address && !search.q && (
							<div className="mt-2 flex flex-col items-center gap-1 rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
								<span>Your brand's receiving address:</span>
								<Ph>
									<CopyText
										value={page.address}
										className="text-xs text-foreground"
									/>
								</Ph>
							</div>
						)}
						{canReply && !search.q && (
							<Button
								size="sm"
								variant="outline"
								className="mt-1"
								onClick={() => setComposeOpen(true)}
							>
								<Plus className="size-3.5" />
								Start a new conversation
							</Button>
						)}
					</div>
				)}
			</section>

			<NewConversationDialog
				open={composeOpen}
				onOpenChange={setComposeOpen}
				defaultInbox={search.inbox && search.inbox !== "none" ? search.inbox : undefined}
				onCreated={(id) => {
					void router.invalidate();
					selectRow(id);
				}}
			/>
		</div>
	);
}
