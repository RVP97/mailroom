import { createFileRoute, notFound } from "@tanstack/react-router";
import { docsHead, GuidePage } from "@/components/developers/guide";
import { GUIDES } from "@/lib/developer-guides";

export const Route = createFileRoute("/developers/$guide")({
	ssr: true,
	loader: ({ params }) => {
		const guide = GUIDES.find((g) => g.slug && g.slug === params.guide);
		if (!guide) throw notFound();
		return guide;
	},
	head: ({ loaderData }) =>
		loaderData ? docsHead(loaderData.title, loaderData.about) : { meta: [] },
	component: Guide,
});

function Guide() {
	return <GuidePage slug={Route.useLoaderData().slug} />;
}
