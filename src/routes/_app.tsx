import {
	createFileRoute,
	Link,
	notFound,
	Outlet,
	redirect,
	useLocation,
	useMatch,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { Menu, Plus, Search } from "lucide-react";
import {
	type ComponentType,
	type ReactNode,
	Suspense,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { CommandMenu, isTyping, useCommandMenu } from "@/components/command-menu";
import { Mark } from "@/components/logo";
import { NavProgress } from "@/components/nav-progress";
import { NoOrgAccess } from "@/components/no-org-access";
import { OrgSwitchVeil } from "@/components/org-switch-veil";
import { OrgSwitcher } from "@/components/org-switcher";
import { PageMissing as MissingPage, PagePending } from "@/components/route-states";
import { Sidebar } from "@/components/sidebar";
import { StoppedBanner } from "@/components/stopped-banner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SecurityUpdateBanner, UpdateNotice } from "@/components/update-notice";
import { authClient } from "@/lib/auth-client";
import { forgetMe, forgetRememberedMe, frameMe, loadMe, type Me, MeStandIn } from "@/lib/me";
import { navItems, railMode } from "@/lib/nav";
import { useMenuState, useRailShown } from "@/lib/nav-state";
import { useEnteringPage } from "@/lib/pending";
import { Sketch, SketchTarget } from "@/lib/sketch";
import { useSwitchOrg } from "@/lib/switch-org";
import { adoptHandle, isOrgUnavailable, repinFromAddress } from "@/lib/tab-org";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app")({
	// A loader, not beforeLoad: on the first visit it runs alongside the page's own data instead of
	// before it, and afterwards it answers from the browser's copy.
	// An address naming an organization that isn't the person's (someone else's, mistyped, or one
	// they were removed from): a page saying so, never another organization's pages instead. A
	// refusal of the tab's remembered organization while the address names another (or none) is
	// the tab's to fix: it takes the address's and asks once more (repinFromAddress).
	loader: async ({ location }) => {
		try {
			try {
				return await loadMe();
			} catch (error) {
				if (!isOrgUnavailable(error) || !repinFromAddress()) throw error;
				forgetMe();
				return await loadMe();
			}
		} catch (error) {
			if (error instanceof Response && error.status === 401)
				// The address as the browser shows it (with its organization), to come back to.
				throw redirect({ to: "/login", search: { next: location.publicHref } });
			if (isOrgUnavailable(error)) throw notFound({ data: { org: true } });
			throw error;
		}
	},
	notFoundComponent: ({ data }) =>
		(data as { org?: boolean } | undefined)?.org ? <NoOrgAccess /> : <MissingPage />,
	// The dashboard renders in the browser (start.ts), so this is what the first paint shows.
	pendingComponent: AppPending,
	pendingMs: 0,
	component: AppLayout,
});

function AppLayout() {
	const me = Route.useLoaderData();
	const router = useRouter();
	const entering = useEnteringPage();
	// This tab's organization when its address names none (a person's page like /account first).
	adoptHandle(me.active?.handle);

	// Fetch every page's data while the browser is idle, so the first click on each is instant too,
	// and the code of the pages opened from a list (an email, a domain).
	useEffect(() => {
		if (!me.active) return;
		const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 300));
		const handle = idle(() => {
			// Not the AWS account page: only its owner opens it, now and then, and it asks AWS.
			for (const item of navItems(false))
				void router.preloadRoute({ to: item.to as "/" }).catch(() => {});
			for (const id of [
				"/_app/received/$id",
				"/_app/emails/$id",
				"/_app/domains/$id",
				"/_app/logs/$id",
				"/_app/brands/$id",
				"/_app/templates/$id",
				"/_app/contacts/$id",
				"/_app/broadcasts/$id",
				"/_app/automations/$id",
			] as const) {
				const route = router.routesById[id];
				if (route) void router.loadRouteChunk(route)?.catch(() => {});
			}
		});
		return () => (window.cancelIdleCallback ?? clearTimeout)(handle as number);
	}, [router, me.active]);

	if (!me.active)
		return (
			<NoOrganization
				isAdmin={me.isAdmin}
				email={me.user.email}
			/>
		);

	return (
		<Shell me={me}>
			{/* A click answers at once: the menu marks the new page, and if its data isn't here
			    within 60 ms, that page's own skeleton replaces the old page. Keyed by organization,
			    so nothing a page kept in its state follows into another one. */}
			{entering ? <PageSketch /> : <Outlet key={me.active.id} />}
		</Shell>
	);
}

/** The dashboard's frame: the menu, the bar on phones, and the page. */
function Shell({ me, children }: { me: Me; children: ReactNode }) {
	const switchOrg = useSwitchOrg();
	// Standalone conversation view (/received/$id) owns its own mobile top bar with Back button,
	// giving chats +48px of vertical space on phones when the software keyboard is open.
	const inConversation = Boolean(useMatch({ from: "/_app/received/$id", shouldThrow: false }));
	const nav = useMemo(() => navItems(me.isAdmin), [me.isAdmin]);
	const { pathname } = useLocation();
	const { menu, change } = useMenuState(me.user.id);
	const rail = railMode(menu, pathname);
	const railed = useRailShown(rail);
	const toggleRail = () => change({ rail: !railed });
	// ⌘B, as editors have it; while typing it's still bold.
	const toggle = useRef(toggleRail);
	toggle.current = toggleRail;
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
			if (e.key.toLowerCase() !== "b" || e.defaultPrevented || isTyping(e.target)) return;
			if (!matchMedia("(min-width: 1024px)").matches) return;
			e.preventDefault();
			toggle.current();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	return (
		<CommandMenu
			nav={nav}
			me={me}
			onSwitchOrg={switchOrg}
			railed={railed}
			onToggleRail={toggleRail}
		>
			<div
				data-rail={rail}
				className="min-h-dvh bg-canvas"
			>
				<aside className="fixed inset-y-0 left-0 hidden w-60 lg:flex rail:w-14">
					<Sidebar
						me={me}
						railed={railed}
						onToggleRail={toggleRail}
					/>
				</aside>
				{!inConversation && <MobileBar me={me} />}
				<main className="lg:py-2 lg:pr-2 lg:pl-60 lg:rail:pl-14">
					<div
						data-app-frame
						className={cn(
							"relative overflow-x-clip bg-background lg:min-h-[calc(100svh-1rem)] lg:rounded-xl lg:shadow-card",
							inConversation ? "min-h-dvh" : "min-h-[calc(100dvh-3rem)]",
						)}
					>
						<NavProgress />
						<SecurityUpdateBanner me={me} />
						<StoppedBanner me={me} />
						{children}
					</div>
				</main>
			</div>
			<OrgSwitchVeil />
			<UpdateNotice me={me} />
		</CommandMenu>
	);
}

/**
 * The skeleton of the page the address points to, drawn outside its route (the router enters it
 * only once its data is here): the route's own pendingComponent, given the address's search and
 * params. Pages without one get the generic sketch.
 */
function PageSketch() {
	const router = useRouter();
	const location = useRouterState({ select: (s) => s.location });
	const target = useMemo(() => {
		const leaf = router.matchRoutes(location).at(-1);
		const route = leaf
			? router.routesById[leaf.routeId as keyof typeof router.routesById]
			: undefined;
		return {
			Sketch: route?.options.pendingComponent as ComponentType | undefined,
			value: { search: leaf?.search ?? {}, params: leaf?.params ?? {} },
			key: leaf?.routeId ?? "",
		};
	}, [router, location]);
	if (!target.Sketch) return <PagePending />;
	// Its code comes with the page's (one chunk): usually here already (preloaded, or on the first
	// paint). Until it is, the page area stays empty rather than showing a skeleton that isn't the
	// page's.
	return (
		<Suspense fallback={null}>
			<SketchTarget.Provider value={target.value}>
				<target.Sketch key={target.key} />
			</SketchTarget.Provider>
		</Suspense>
	);
}

function MobileBar({ me }: { me: Me }) {
	const [open, setOpen] = useState(false);
	const { open: search } = useCommandMenu();
	const { pathname } = useLocation();
	// biome-ignore lint/correctness/useExhaustiveDependencies: close on navigation
	useEffect(() => setOpen(false), [pathname]);
	return (
		<div className="sticky top-0 z-40 flex min-h-12 items-center gap-2 border-b bg-canvas/85 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:hidden">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Menu"
				onClick={() => setOpen(true)}
			>
				<Menu />
			</Button>
			<OrgSwitcher
				me={me}
				variant="bar"
			/>
			<Button
				variant="ghost"
				size="icon"
				className="ml-auto"
				aria-label="Search"
				onClick={search}
			>
				<Search />
			</Button>
			<Sheet
				open={open}
				onOpenChange={setOpen}
			>
				<SheetContent
					side="left"
					showCloseButton={false}
					className="w-72 bg-canvas"
				>
					<SheetTitle className="sr-only">Menu</SheetTitle>
					<Sidebar
						me={me}
						onPicked={() => setOpen(false)}
					/>
				</SheetContent>
			</Sheet>
		</div>
	);
}

function NoOrganization({ isAdmin, email }: { isAdmin: boolean; email: string }) {
	const router = useRouter();
	return (
		<CenteredShell>
			<Mark className="mb-6 size-10" />
			<h1 className="text-xl font-semibold tracking-[-0.015em]">No organization yet</h1>
			{isAdmin ? (
				<>
					<p className="mt-2 text-base text-muted-foreground">
						An organization is a company: its people, API keys and webhooks, and the
						brands it sends as, each with its own domains and SES reputation.
					</p>
					<Button
						asChild
						className="mt-6"
						size="lg"
					>
						<Link to="/new">
							<Plus />
							Create the first one
						</Link>
					</Button>
				</>
			) : (
				<p className="mt-2 text-base text-muted-foreground">
					{email} isn't in any organization yet. Ask an admin to invite you.
				</p>
			)}
			<Button
				variant="ghost"
				className="mt-3"
				onClick={async () => {
					await authClient.signOut();
					forgetMe();
					forgetRememberedMe();
					router.clearCache();
					await router.navigate({ to: "/login" });
				}}
			>
				Sign out
			</Button>
		</CenteredShell>
	);
}

/**
 * The first paint, while who's signed in and the page's data load: the dashboard's own frame with
 * the menu drawn as it was the last time (or a stand-in), and the page's own skeleton.
 */
function AppPending() {
	// The cookie on the server, the browser's copy in it: both draw the same menu (no hydration
	// mismatch). Signed-out visitors and bots have neither: start blank instead of server-rendering
	// the dashboard shell and Overview skeleton.
	const me = useMemo(() => frameMe(), []);
	if (!me) return null;
	return (
		<MeStandIn.Provider value={me}>
			<Sketch>
				<Shell me={me}>
					<PageSketch />
				</Shell>
			</Sketch>
		</MeStandIn.Provider>
	);
}

/**
 * What the server sends for a dashboard address before the browser's code runs (the dashboard
 * renders in the browser): its frame and the page's own skeleton, with the menu from the frame
 * cookie and the lists' row counts from theirs, so it is what the browser draws next. Anything
 * else (sign-in) starts blank.
 */
export function FirstPaint() {
	const router = useRouter();
	const location = useRouterState({ select: (s) => s.location });
	const matches = router.matchRoutes(location);
	if (!matches.some((m) => m.routeId === "/_app")) return null;
	// Signed-out visitors and bots have no frame cookie (and no localStorage copy in the browser):
	// start blank instead of server-rendering the dashboard shell and Overview skeleton.
	const me = frameMe();
	if (!me) return null;
	const leaf = matches.at(-1);
	const Page = leaf
		? (router.routesById[leaf.routeId as keyof typeof router.routesById]?.options
				.pendingComponent as ComponentType | undefined)
		: undefined;
	return (
		<MeStandIn.Provider value={me}>
			<Sketch>
				<Shell me={me}>
					{/* The skeleton's code comes with the page's: the server waits for it. */}
					<Suspense fallback={null}>
						{Page && leaf ? (
							<SketchTarget.Provider
								value={{ search: leaf.search ?? {}, params: leaf.params ?? {} }}
							>
								<Page />
							</SketchTarget.Provider>
						) : (
							<PagePending />
						)}
					</Suspense>
				</Shell>
			</Sketch>
		</MeStandIn.Provider>
	);
}

export function CenteredShell({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background px-4 py-12 text-center">
			<div className="flex w-full max-w-sm flex-col items-center">{children}</div>
		</div>
	);
}
