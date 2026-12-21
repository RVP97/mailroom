import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { docsHead } from "@/components/developers/guide";
import { ReferenceIndex } from "@/components/developers/reference";

const docs = getRouteApi("/developers");

export const Route = createFileRoute("/developers/api/")({
	ssr: true,
	head: () => docsHead("Every endpoint", "Every endpoint of the Mailroom API."),
	component: Index,
});

function Index() {
	return <ReferenceIndex base={docs.useLoaderData().origin} />;
}
