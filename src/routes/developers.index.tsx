import { createFileRoute } from "@tanstack/react-router";
import { docsHead, GuidePage } from "@/components/developers/guide";
import { GUIDES } from "@/lib/developer-guides";

export const Route = createFileRoute("/developers/")({
	ssr: true,
	head: () => docsHead(GUIDES[0].title, GUIDES[0].about),
	component: () => <GuidePage slug="" />,
});
