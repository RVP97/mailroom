import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { GUIDES, type GuideSlug } from "@/lib/developer-guides";
import { cn } from "@/lib/utils";

/** What the public developer docs' pages are made of. */

/** Inline code in running text. */
export const C = ({ children }: { children: ReactNode }) => (
	<code className="rounded bg-muted px-1 py-px font-mono text-[0.9em] break-words text-foreground shadow-[inset_0_0_0_1px_var(--border)]">
		{children}
	</code>
);

/** Text from the API's spec: paragraphs with `code` in them. */
export function SpecText({ text, className }: { text: string; className?: string }) {
	return text.split("\n\n").map((p) => (
		<p
			key={p}
			className={className}
		>
			<Coded text={p} />
		</p>
	));
}

/** One line of text with `code` in it. */
export const Coded = ({ text }: { text: string }) =>
	text.split("`").map((part, i) => (i % 2 ? <C key={i}>{part}</C> : part));

export const LINK =
	"font-medium text-foreground underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground";

/** A link to another page of the docs. */
export const To = ({
	page,
	hash,
	children,
}: {
	page: GuideSlug;
	hash?: string;
	children: ReactNode;
}) => (
	<Link
		{...(page ? { to: "/developers/$guide", params: { guide: page } } : { to: "/developers" })}
		hash={hash}
		className={LINK}
	>
		{children}
	</Link>
);

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
	return (
		<header>
			<h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">{title}</h1>
			{children && (
				<div className="mt-2 text-[15px] leading-relaxed text-muted-foreground text-pretty">
					{children}
				</div>
			)}
		</header>
	);
}

/** A part of a guide, with a link to itself on its heading. */
export function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
	return (
		<section
			id={id}
			className="flex scroll-mt-32 flex-col gap-4 border-t border-border/70 pt-8 text-[15px] leading-relaxed text-muted-foreground lg:scroll-mt-20 [&>p]:text-pretty"
		>
			<h2 className="text-[17px] font-semibold tracking-[-0.01em] text-foreground">
				<a href={`#${id}`}>{title}</a>
			</h2>
			{children}
		</section>
	);
}

export function List({ children }: { children: ReactNode }) {
	return (
		<ul className="flex flex-col gap-2 text-pretty [&>li]:relative [&>li]:pl-4 [&>li]:before:absolute [&>li]:before:top-[0.68em] [&>li]:before:left-0.5 [&>li]:before:size-1 [&>li]:before:rounded-full [&>li]:before:bg-border-strong">
			{children}
		</ul>
	);
}

/** Names and what each means, one to a row; on a phone the meaning goes under the name. */
export function Facts({
	rows,
	className,
}: {
	rows: [name: ReactNode, means: ReactNode][];
	className?: string;
}) {
	return (
		<dl
			className={cn(
				"divide-y divide-border/70 overflow-hidden rounded-xl border border-border/70 bg-card text-sm",
				className,
			)}
		>
			{rows.map(([name, means], i) => (
				<div
					key={i}
					className="grid gap-x-6 gap-y-1 px-4 py-3 sm:grid-cols-[15rem_minmax(0,1fr)]"
				>
					<dt className="min-w-0 font-mono text-xs leading-5 break-words text-foreground">
						{name}
					</dt>
					<dd className="min-w-0 text-pretty">{means}</dd>
				</div>
			))}
		</dl>
	);
}

/** The guides before and after this one. */
export function NextGuides({ slug }: { slug: GuideSlug }) {
	const at = GUIDES.findIndex((g) => g.slug === slug);
	const [before, after] = [GUIDES[at - 1], GUIDES[at + 1]];
	const link = "group flex min-w-0 flex-1 items-center gap-2 py-1 text-foreground";
	return (
		<nav
			aria-label="More guides"
			className="flex justify-between gap-6 border-t border-border/70 pt-6 text-sm font-medium"
		>
			{before ? (
				<GuideLink
					slug={before.slug}
					className={link}
				>
					<ArrowLeft className="size-4 shrink-0 text-faint transition-colors group-hover:text-foreground" />
					<span className="truncate">{before.title}</span>
				</GuideLink>
			) : (
				<span />
			)}
			{after ? (
				<GuideLink
					slug={after.slug}
					className={cn(link, "justify-end")}
				>
					<span className="truncate">{after.title}</span>
					<ArrowRight className="size-4 shrink-0 text-faint transition-colors group-hover:text-foreground" />
				</GuideLink>
			) : (
				<Link
					to="/developers/api"
					className={cn(link, "justify-end")}
				>
					<span className="truncate">API reference</span>
					<ArrowRight className="size-4 shrink-0 text-faint transition-colors group-hover:text-foreground" />
				</Link>
			)}
		</nav>
	);
}

export function GuideLink({
	slug,
	className,
	children,
}: {
	slug: GuideSlug;
	className?: string;
	children: ReactNode;
}) {
	const exact = { exact: true };
	return slug ? (
		<Link
			to="/developers/$guide"
			params={{ guide: slug }}
			activeOptions={exact}
			className={className}
		>
			{children}
		</Link>
	) : (
		<Link
			to="/developers"
			activeOptions={exact}
			className={className}
		>
			{children}
		</Link>
	);
}
