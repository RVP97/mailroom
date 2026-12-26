import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CodeXml } from "lucide-react";
import { useEffect, useState } from "react";
import { Method } from "@/components/api-method";
import { CodeTabs } from "@/components/code-block";
import { Button } from "@/components/ui/button";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Call, snippets } from "@/lib/api-snippets";

/**
 * The «</>» button on a page: what that page does, as API calls ready to paste, in the reader's
 * language (remembered across pages).
 */

export function ApiDrawer({
	title,
	description,
	calls,
}: {
	title: string;
	description?: string;
	calls: Call[];
}) {
	const [base, setBase] = useState("https://mailroom.example.com/api");
	useEffect(() => setBase(`${window.location.origin}/api`), []);
	return (
		<Sheet>
			<Tooltip>
				<TooltipTrigger asChild>
					<SheetTrigger asChild>
						<Button
							variant="outline"
							size="icon"
							aria-label="API"
						>
							<CodeXml />
						</Button>
					</SheetTrigger>
				</TooltipTrigger>
				<TooltipContent>Do this with the API</TooltipContent>
			</Tooltip>
			<SheetContent className="sm:max-w-xl">
				<SheetHeader>
					<SheetTitle>{title}</SheetTitle>
					<SheetDescription>
						{description ??
							"Authenticate with an API key. Resend's SDKs work too, pointed at Mailroom."}
					</SheetDescription>
				</SheetHeader>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-7 overflow-y-auto px-5 py-5">
					{calls.map((c) => (
						<section
							key={`${c.method}${c.path}${c.title}`}
							className="flex min-w-0 flex-col gap-2.5"
						>
							<div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
								<h3 className="text-sm font-medium whitespace-nowrap">{c.title}</h3>
								<span className="flex min-w-0 items-center gap-1.5 sm:ml-auto">
									<Method m={c.method} />
									<code className="truncate font-mono text-xs text-muted-foreground">
										{c.path}
									</code>
								</span>
							</div>
							<CodeTabs tabs={snippets(base, c)} />
						</section>
					))}
					<div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground [&>a]:inline-flex [&>a]:items-center [&>a]:gap-1 [&>a]:transition-colors [&>a]:hover:text-foreground">
						<a
							href="/developers/api"
							target="_blank"
							rel="noopener noreferrer"
						>
							API reference
							<ArrowUpRight className="size-3.5" />
						</a>
						<Link to="/docs">SMTP and webhooks</Link>
					</div>
				</div>
			</SheetContent>
		</Sheet>
	);
}
