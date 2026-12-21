import { getRouteApi } from "@tanstack/react-router";
import { GUIDE_PAGES } from "@/components/developers/guides";
import { NextGuides, PageTitle } from "@/components/developers/parts";
import { GUIDES, type GuideSlug } from "@/lib/developer-guides";

const docs = getRouteApi("/developers");

/** One guide, with its title and the ones beside it. */
export function GuidePage({ slug }: { slug: GuideSlug }) {
	const { origin } = docs.useLoaderData();
	const guide = GUIDES.find((g) => g.slug === slug);
	const Body = GUIDE_PAGES[slug];
	return (
		<article className="flex max-w-3xl flex-col gap-8">
			<PageTitle title={guide?.title ?? ""}>{guide?.about}</PageTitle>
			<Body url={origin} />
			<NextGuides slug={slug} />
		</article>
	);
}

/** A docs page's <head>. */
export const docsHead = (title: string, description: string) => ({
	meta: [
		{ title: `${title} · Mailroom developers` },
		{ name: "description", content: description },
	],
});
