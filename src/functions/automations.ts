import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { RECIPES } from "@/lib/automation-recipes";
import { STATS_DAYS } from "@/lib/automation-steps";
import { maskDigits } from "@/lib/roles";
import { AccessError } from "@/server/access";
import { logActivity } from "@/server/activity";
import { checkAutomation } from "@/server/automation-check";
import {
	automationPeople,
	automationStats,
	PEOPLE,
	runCounts,
	runPath,
	today,
} from "@/server/automation-stats";
import {
	automationOptions,
	automationRuns,
	automationView,
	cancelRun,
	createAutomation,
	deleteAutomation,
	discardDraft,
	duplicateAutomation,
	getAutomation,
	listAutomations,
	saveDraft,
	setAutomationStatus,
	simulateAutomation,
	updateAutomation,
} from "@/server/automations";
import { brandIn, viewScope } from "@/server/brands";
import { listBroadcasts } from "@/server/broadcasts";
import { listProperties, listSegments, listTopics } from "@/server/contacts";
import { can, orgMiddleware } from "@/server/middleware";
import { revenueOf } from "@/server/revenue";
import { listTemplates, templateView } from "@/server/templates";
import { lastDays } from "@/server/time";
import { call, saving } from "./call";

/** The Automations pages. */

/** A recipe's From (the brand's first verified domain) and who on the team it tells (you). */
async function recipeContext(brand: string, userId: string) {
	const { orgContext } = await import("@/server/org");
	const { db } = await import("@/server/db");
	const { user } = await import("@/server/db/auth-schema");
	const { eq } = await import("drizzle-orm");
	const ctx = await orgContext(brand);
	const domain = ctx.domains.find((d) => d.verified)?.name;
	const me = await db.select({ email: user.email }).from(user).where(eq(user.id, userId)).get();
	return {
		from: domain ? `hello@${domain}` : "hello@example.com",
		team: me ? [me.email] : [],
	};
}

async function brandsOf(organizationId: string) {
	const { brands } = await viewScope(organizationId);
	return { brands, ids: brands.length ? brands.map((b) => b.id) : [organizationId] };
}

export const listAutomationsFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ brand: z.string().nullish() }))
	.handler(async ({ data, context }) => {
		const { brands, ids } = await brandsOf(context.organizationId);
		const scope = data.brand
			? [await call(() => brandIn(context.organizationId, data.brand as string))]
			: ids;
		const rows = await listAutomations(scope);
		const counts = await runCounts(rows.map((x) => x.id));
		const brandName = new Map(brands.map((b) => [b.id, b.name]));
		return {
			brands,
			automations: rows.map((x) => ({
				...automationView(x),
				brand: brandName.get(x.organization_id) ?? null,
				counts: counts.get(x.id) ?? { active: 0, done: 0, exited: 0 },
			})),
		};
	});

/** The last so many days; null: since it was made. */
const daysInput = z.number().int().min(1).max(3660).nullish();

export const getAutomationFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { brands, ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			const [
				stats,
				runs,
				segments,
				topics,
				templates,
				properties,
				broadcasts,
				more,
				revenue,
			] = await Promise.all([
				automationStats(x, lastDaysOf(STATS_DAYS)),
				automationRuns(x.id, 20),
				listSegments(x.organization_id),
				listTopics(x.organization_id),
				listTemplates(context.organizationId),
				listProperties(x.organization_id),
				listBroadcasts([x.organization_id], { limit: 100 }),
				automationOptions(x.organization_id),
				revenueOf("automation", x.id),
			]);
			return {
				...more,
				/** Purchases credited to its emails, each currency apart. */
				revenue,
				events: more.events.map((e) => e.name),
				automation: automationView(x),
				brand: brands.find((b) => b.id === x.organization_id) ?? null,
				stats,
				...runs,
				segments: segments.map((s) => ({ id: s.id, name: s.name, live: !!s.rules })),
				topics: topics.map((t) => ({ id: t.id, name: t.name })),
				properties: properties.map((p) => ({ key: p.key, type: p.type })),
				broadcasts: broadcasts
					.filter((b) => b.status !== "draft")
					.map((b) => ({ id: b.id, name: b.name, subject: b.subject })),
				templates: templates.map(templateView).map((t) => ({
					id: t.id,
					name: t.name,
					alias: t.alias,
					published: t.status === "published",
					from: t.from,
					subject: t.subject,
				})),
			};
		}),
	);

export const createAutomationFn = createServerFn({ method: "POST" })
	.middleware([can("automations:edit")])
	.validator(z.object({ brand: z.string().nullish(), recipe: z.string().nullish() }))
	.handler(({ data, context }) =>
		call(async () => {
			const brand = data.brand
				? await brandIn(context.organizationId, data.brand)
				: context.organizationId;
			const recipe = data.recipe ? RECIPES.find((r) => r.id === data.recipe) : null;
			const x = await createAutomation(
				brand,
				recipe
					? recipe.build(await recipeContext(brand, context.userId))
					: {
							name: "Untitled automation",
							trigger: { type: "contact.created" },
							steps: [],
						},
			);
			return { id: x.id };
		}),
	);

/** The page's form. Checked in full by the automation's own input when it's published. */
const formFields = z.object({
	name: z.string().max(200),
	trigger: z.record(z.string(), z.unknown()),
	steps: z.array(z.record(z.string(), z.unknown())),
	reentry: z.boolean(),
	goal_event: z.string().nullish(),
});

const logged = (
	context: { organizationId: string; userId: string },
	action: string,
	x: { id: string; name: string },
) =>
	logActivity({
		organizationId: context.organizationId,
		userId: context.userId,
		action,
		subject: { type: "automation", id: x.id, name: x.name },
	});

/** Keeps the page's changes while they're made: what's on isn't touched (server/automations.ts). */
export const saveAutomationDraftFn = createServerFn({ method: "POST" })
	.middleware([can("automations:edit")])
	.validator(z.object({ id: z.string(), fields: formFields, seen: z.string().optional() }))
	.handler(({ data, context }) =>
		saving(context.userId, async () => {
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			const row = await saveDraft(x.organization_id, x.id, data.fields, data.seen);
			await logged(context, "automation.edited", row);
			return automationView(row);
		}),
	);

/** Makes the page's changes the automation, and turns it on when asked to. */
export const publishAutomationFn = createServerFn({ method: "POST" })
	.middleware([can("automations:edit")])
	.validator(
		z.object({
			id: z.string(),
			fields: formFields,
			seen: z.string().optional(),
			turnOn: z.boolean().optional(),
		}),
	)
	.handler(({ data, context }) =>
		saving(context.userId, async () => {
			if (data.turnOn && !context.access.can("automations:activate"))
				throw new AccessError("Your role can't turn automations on and off");
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			const row = await updateAutomation(
				x.organization_id,
				x.id,
				{
					...data.fields,
					...(data.turnOn ? { status: "active" } : {}),
					if_updated_at: data.seen,
				},
				Date.now(),
				{ publish: true },
			);
			await logged(
				context,
				data.turnOn ? "automation.turned_on" : "automation.published",
				row,
			);
			return automationView(row);
		}),
	);

export const discardAutomationDraftFn = createServerFn({ method: "POST" })
	.middleware([can("automations:edit")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			const row = await discardDraft(x.organization_id, x.id);
			await logged(context, "automation.edited", row);
			return automationView(row);
		}),
	);

export const pauseAutomationFn = createServerFn({ method: "POST" })
	.middleware([can("automations:activate")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			const row = await setAutomationStatus(x.organization_id, x.id, "paused");
			await logged(context, "automation.paused", row);
			return automationView(row);
		}),
	);

/** What's wrong with it, with the changes not published yet (src/server/automation-check.ts). */
export const checkAutomationFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			return checkAutomation(await getAutomation(ids, data.id));
		}),
	);

/** The last `days` days, today included; everything without them. */
const lastDaysOf = (days: number | null | undefined) =>
	days ? { from: lastDays(days)[0], to: today() } : {};

/** Its numbers over other days than the page opened with. */
export const automationStatsFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string(), days: daysInput }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			return automationStats(await getAutomation(ids, data.id), lastDaysOf(data.days));
		}),
	);

/** The people behind a number on the canvas. */
export const automationPeopleFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(
		z.object({
			id: z.string(),
			step: z.string().nullish(),
			of: z.enum(PEOPLE),
			days: daysInput,
			before: z.string().nullish(),
		}),
	)
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			return automationPeople(x, {
				step: data.step,
				of: data.of,
				before: data.before,
				...lastDaysOf(data.days),
			});
		}),
	);

/** One person's path through it. */
export const automationRunFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string(), run: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			const { data: _data, ...path } = await runPath(
				await getAutomation(ids, data.id),
				data.run,
			);
			if (!context.masked) return path;
			return {
				...path,
				steps: path.steps.map((s) =>
					s.email?.subject
						? { ...s, email: { ...s.email, subject: maskDigits(s.email.subject) } }
						: s,
				),
			};
		}),
	);

export const deleteAutomationFn = createServerFn({ method: "POST" })
	.middleware([can("automations:edit")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.id);
			await deleteAutomation(x.organization_id, x.id);
			return { ok: true };
		}),
	);

export const duplicateAutomationFn = createServerFn({ method: "POST" })
	.middleware([can("automations:edit")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			return { id: (await duplicateAutomation(ids, data.id)).id };
		}),
	);

export const cancelRunFn = createServerFn({ method: "POST" })
	.middleware([can("automations:activate")])
	.validator(z.object({ automation: z.string(), run: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			const x = await getAutomation(ids, data.automation);
			await cancelRun(x.organization_id, data.run);
			return { ok: true };
		}),
	);

export const simulateAutomationFn = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(z.object({ automation: z.string(), email: z.string().email().max(320) }))
	.handler(({ data, context }) =>
		call(async () => {
			const { ids } = await brandsOf(context.organizationId);
			return simulateAutomation(ids, data.automation, data.email, Date.now(), true);
		}),
	);
