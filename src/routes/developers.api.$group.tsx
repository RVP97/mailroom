import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";
import { docsHead } from "@/components/developers/guide";
import { ReferenceGroup } from "@/components/developers/reference";
import { referenceGroupFn } from "@/functions/developers";

const docs = getRouteApi("/developers");

export const Route = createFileRoute("/developers/api/$group")({
	ssr: true,
	loader: async ({ params }) => {
		const group = await referenceGroupFn({ data: { slug: params.group } });
		if (!group) throw notFound();
		return group;
	},
	// It only changes with a new version of Mailroom.
	staleTime: Number.POSITIVE_INFINITY,
	head: ({ loaderData }) =>
		loaderData ? docsHead(`${loaderData.name} API`, loaderData.about) : { meta: [] },
	component: Group,
});

function Group() {
	return (
		<ReferenceGroup
			group={Route.useLoaderData()}
			base={docs.useLoaderData().origin}
		/>
	);
}
