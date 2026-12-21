import { createFileRoute, Outlet } from "@tanstack/react-router";
import { DocsShell } from "@/components/developers/shell";
import { docsOriginFn } from "@/functions/developers";

/**
 * The public developer docs: guides and the API reference, drawn on the server, for anyone. They
 * show nothing of the deployment but its own address (as /api/openapi.json). /docs, in the
 * dashboard, is the page with an organization's own values.
 */
export const Route = createFileRoute("/developers")({
	ssr: true,
	loader: () => docsOriginFn(),
	// The address doesn't change while the tab is open.
	staleTime: Number.POSITIVE_INFINITY,
	component: Developers,
});

function Developers() {
	return (
		<DocsShell>
			<Outlet />
		</DocsShell>
	);
}
