import { Link, useLocation } from "@tanstack/react-router";
import { ChevronDown, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { GuideLink } from "@/components/developers/parts";
import { Logo } from "@/components/logo";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { API_GROUPS } from "@/lib/api-operations";
import { GUIDES, guidePath } from "@/lib/developer-guides";
import { cn } from "@/lib/utils";

const ITEM =
	"flex h-8 items-center rounded-lg px-2.5 text-sm text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground max-lg:h-10 [&.active]:bg-accent [&.active]:font-medium [&.active]:text-foreground";

function Pages() {
	const heading = "px-2.5 pb-1.5 text-xs font-medium text-faint";
	return (
		<div className="grid gap-6">
			<div>
				<p className={heading}>Guides</p>
				{GUIDES.map((g) => (
					<GuideLink
						key={g.slug}
						slug={g.slug}
						className={ITEM}
					>
						{g.title}
					</GuideLink>
				))}
			</div>
			<div>
				<p className={heading}>API reference</p>
				<Link
					to="/developers/api"
					activeOptions={{ exact: true }}
					className={ITEM}
				>
					Every endpoint
				</Link>
				{API_GROUPS.map((g) => (
					<Link
						key={g.slug}
						to="/developers/api/$group"
						params={{ group: g.slug }}
						className={ITEM}
					>
						{g.name}
					</Link>
				))}
			</div>
		</div>
	);
}

/** The frame of the public developer docs: a bar, the pages at the side (a menu on phones). */
export function DocsShell({ children }: { children: ReactNode }) {
	const { pathname } = useLocation();
	const { resolvedTheme, setTheme } = useTheme();
	const here =
		GUIDES.find((g) => guidePath(g.slug) === pathname)?.title ??
		API_GROUPS.find((g) => pathname === `/developers/api/${g.slug}`)?.name ??
		(pathname === "/developers/api" ? "Every endpoint" : "Pages");
	return (
		<div className="min-h-svh bg-canvas">
			<header className="sticky top-0 z-20 border-b border-border/70 bg-canvas/90 pt-[env(safe-area-inset-top)] backdrop-blur-md">
				<div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6">
					<Link
						to="/developers"
						aria-label="Mailroom developer docs"
						className="flex items-center gap-2.5"
					>
						<Logo />
						<span className="text-sm text-muted-foreground max-sm:hidden">
							Developers
						</span>
					</Link>
					<div className="ml-auto flex items-center gap-1.5">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Switch between light and dark"
							onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
						>
							{/* The class, not the state: the server doesn't know the reader's theme. */}
							<Sun className="hidden dark:block" />
							<Moon className="dark:hidden" />
						</Button>
						<Button
							variant="outline"
							asChild
						>
							<a href="/">Dashboard</a>
						</Button>
					</div>
				</div>
				{/* Closed again on each page. */}
				<details
					key={pathname}
					className="group border-t border-border/70 lg:hidden"
				>
					<summary className="flex h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium sm:px-6 [&::-webkit-details-marker]:hidden">
						<span className="text-muted-foreground">Page</span>
						<span className="min-w-0 truncate">{here}</span>
						<ChevronDown className="ml-auto size-4 text-faint transition-transform duration-150 group-open:rotate-180" />
					</summary>
					<nav
						aria-label="Docs"
						className="max-h-[calc(100svh-7rem)] overflow-y-auto overscroll-contain px-2 pt-2 pb-6 sm:px-4"
					>
						<Pages />
					</nav>
				</details>
			</header>
			<div className="mx-auto flex max-w-7xl lg:px-3.5">
				<nav
					aria-label="Docs"
					className="sticky top-14 h-[calc(100svh-3.5rem)] w-56 shrink-0 overflow-y-auto overscroll-contain py-8 max-lg:hidden"
				>
					<Pages />
				</nav>
				<main className={cn("min-w-0 flex-1 px-4 pt-8 pb-24 sm:px-6 lg:pl-12")}>
					{children}
				</main>
			</div>
		</div>
	);
}
