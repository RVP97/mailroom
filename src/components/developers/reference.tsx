import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Method } from "@/components/api-method";
import { CodeBlock, CodeTabs } from "@/components/code-block";
import { C, Coded, PageTitle, SpecText } from "@/components/developers/parts";
import { API_GROUPS } from "@/lib/api-operations";
import type { DocField, DocGroup, DocOperation } from "@/lib/api-reference";
import { pretty, snippets } from "@/lib/api-snippets";

/** Fields and what each is, their own fields folded under them. */
function Fields({ fields }: { fields: DocField[] }) {
	return (
		<ul className="divide-y divide-border/70">
			{fields.map((f) => (
				<li
					key={f.name}
					className="py-2.5 first:pt-0 last:pb-0"
				>
					<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
						<code className="font-mono text-[13px] font-medium break-all text-foreground">
							{f.name}
						</code>
						<span className="min-w-0 font-mono text-xs break-words text-faint">
							{f.type}
						</span>
						{f.required && <span className="text-xs text-warning">required</span>}
					</div>
					{f.about && (
						<SpecText
							text={f.about}
							className="mt-0.5 text-sm text-muted-foreground text-pretty"
						/>
					)}
					{f.fields && (
						<Fold title={`Fields of ${f.name}`}>
							<Fields fields={f.fields} />
						</Fold>
					)}
				</li>
			))}
		</ul>
	);
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
	return (
		<details className="group/fold mt-1.5">
			<summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
				<ChevronRight className="size-3.5 transition-transform duration-150 group-open/fold:rotate-90" />
				{title}
			</summary>
			<div className="mt-2.5 mb-1 border-l border-border pl-4">{children}</div>
		</details>
	);
}

const Label = ({ children }: { children: ReactNode }) => (
	<h3 className="mb-2.5 text-sm font-medium">{children}</h3>
);

function Operation({ o, base }: { o: DocOperation; base: string }) {
	const params = (where: DocOperation["parameters"][number]["in"]) =>
		o.parameters.filter((p) => p.in === where);
	const groups = [
		["In the path", params("path")],
		["In the URL", params("query")],
		["Headers", params("header")],
	] as const;
	const tabs = snippets(`${base}/api`, {
		title: o.summary,
		method: o.method,
		path: o.path,
		...(o.body ? { body: JSON.parse(o.body.example) } : {}),
	});
	return (
		<section
			id={o.id}
			className="grid scroll-mt-28 gap-x-10 gap-y-6 border-t border-border/70 pt-8 lg:scroll-mt-16 xl:grid-cols-[minmax(0,1fr)_minmax(0,27rem)]"
		>
			<div className="flex min-w-0 flex-col gap-6">
				<div>
					<h2 className="text-[17px] font-semibold tracking-[-0.01em]">
						<a href={`#${o.id}`}>{o.summary}</a>
					</h2>
					<p className="mt-2 flex min-w-0 items-start gap-2.5">
						<Method m={o.method} />
						<code className="min-w-0 font-mono text-[13px] leading-5 break-words">
							{o.path}
						</code>
					</p>
					<div className="mt-3 flex flex-col gap-2 text-sm leading-relaxed text-muted-foreground text-pretty empty:hidden">
						{o.about && <SpecText text={o.about} />}
						{o.raw && (
							<p>
								The body is the message itself, as <C>{o.raw}</C>.
							</p>
						)}
					</div>
				</div>
				{groups.map(
					([title, list]) =>
						list.length > 0 && (
							<div key={title}>
								<Label>{title}</Label>
								<Fields fields={list} />
							</div>
						),
				)}
				{o.body && (
					<div>
						<Label>
							{o.body.list ? "Each item in the body" : "Body"}
							{o.body.optional && (
								<span className="font-normal text-muted-foreground">
									, optional
								</span>
							)}
						</Label>
						<Fields fields={o.body.fields} />
					</div>
				)}
				{o.answer.fields.length > 0 && (
					<Fold title="Fields of the answer">
						<Fields fields={o.answer.fields} />
					</Fold>
				)}
			</div>
			<div className="flex min-w-0 flex-col gap-3 xl:sticky xl:top-20 xl:max-h-[calc(100svh-6rem)] xl:self-start xl:overflow-y-auto [&>*]:shrink-0">
				<CodeTabs tabs={tabs} />
				{o.answer.example ? (
					<CodeBlock
						title={`Answer · ${o.answer.status}`}
						lang="json"
						code={pretty(JSON.parse(o.answer.example))}
					/>
				) : (
					<p className="text-sm text-muted-foreground">
						Answers {o.answer.status} with <C>{o.answer.type}</C>.
					</p>
				)}
			</div>
		</section>
	);
}

export function ReferenceGroup({ group, base }: { group: DocGroup; base: string }) {
	return (
		<article className="flex max-w-5xl flex-col gap-8">
			<PageTitle title={group.name}>
				<Coded text={group.about} />
			</PageTitle>
			{group.operations.length > 1 && (
				<ul className="-mx-2 grid gap-x-4 sm:grid-cols-2">
					{group.operations.map((o) => (
						<li key={o.id}>
							<a
								href={`#${o.id}`}
								className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<Method m={o.method} />
								<span className="truncate">{o.summary}</span>
							</a>
						</li>
					))}
				</ul>
			)}
			{group.operations.map((o) => (
				<Operation
					key={o.id}
					o={o}
					base={base}
				/>
			))}
		</article>
	);
}

/** Every endpoint on one page, each linked to its place in the reference. */
export function ReferenceIndex({ base }: { base: string }) {
	return (
		<article className="flex max-w-4xl flex-col gap-8">
			<PageTitle title="Every endpoint">
				All under <C>{`${base}/api`}</C>, with an API key as a bearer token. The same
				reference as an{" "}
				<a
					href="/api/openapi.json"
					className="font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground"
				>
					OpenAPI 3.1 file
				</a>
				, for code generators and API clients.
			</PageTitle>
			{API_GROUPS.map((g) => (
				<section
					key={g.slug}
					className="border-t border-border/70 pt-6"
				>
					<h2 className="text-[17px] font-semibold tracking-[-0.01em]">
						<Link
							to="/developers/api/$group"
							params={{ group: g.slug }}
						>
							{g.name}
						</Link>
					</h2>
					<p className="mt-0.5 text-sm text-muted-foreground text-pretty">
						<Coded text={g.about} />
					</p>
					<ul className="-mx-2 mt-3">
						{g.operations.map((o) => (
							<li key={o.id}>
								<Link
									to="/developers/api/$group"
									params={{ group: g.slug }}
									hash={o.id}
									className="grid gap-x-6 gap-y-0.5 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-accent sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center"
								>
									<span className="flex min-w-0 items-center gap-2.5">
										<Method m={o.method} />
										<code className="min-w-0 truncate font-mono text-xs">
											{o.path}
										</code>
									</span>
									<span className="truncate text-muted-foreground max-sm:pl-[4.125rem]">
										{o.summary}
									</span>
								</Link>
							</li>
						))}
					</ul>
				</section>
			))}
		</article>
	);
}
