import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { referenceGroup } from "@/server/api-reference";

/**
 * The public developer docs (/developers): no session, and nothing about the deployment but the
 * address they were asked at, as /api/openapi.json.
 */

export const docsOriginFn = createServerFn({ method: "GET" }).handler(() => ({
	origin: new URL(getRequest().url).origin,
}));

/** A reference page's operations; null for one that doesn't exist. */
export const referenceGroupFn = createServerFn({ method: "GET" })
	.validator(z.object({ slug: z.string().max(60) }))
	.handler(({ data }) => referenceGroup(data.slug));
