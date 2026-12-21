import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { logActivity } from "@/server/activity";
import { can, orgMiddleware } from "@/server/middleware";
import {
	createTemplate,
	deleteTemplate,
	duplicateTemplate,
	getTemplate,
	listTemplates,
	publishTemplate,
	templateProperties,
	templateView,
	updateTemplate,
} from "@/server/templates";
import { sendTemplateTest } from "@/server/test-sends";
import { recordVersion, snapshotOf } from "@/server/versions";
import { call, saving } from "./call";

/** The Templates pages. */

export const listTemplatesFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const rows = await listTemplates(context.organizationId);
		return rows.map((t) => {
			const v = templateView(t);
			return {
				id: v.id,
				name: v.name,
				alias: v.alias,
				status: v.status,
				has_unpublished_changes: v.has_unpublished_changes,
				subject: v.subject,
				variables: v.variables.length,
				updated_at: v.updated_at,
			};
		});
	});

export const getTemplateFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => templateView(await getTemplate(context.organizationId, data.id))),
	);

/** The contact properties a template can use ({{{contact.<key>}}}), with their fallbacks. */
export const templatePropertiesFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(({ context }) => call(() => templateProperties(context.organizationId)));

const fields = z.object({
	name: z.string(),
	/** Left out: it stays (a save by itself, since sends use the alias at once). */
	alias: z.string().nullable().optional(),
	from: z.string().nullable(),
	subject: z.string().nullable(),
	reply_to: z.string().nullable(),
	html: z.string(),
	text: z.string().nullable(),
	design: z.unknown().nullable().optional(),
	variables: z.array(
		z.object({
			key: z.string(),
			type: z.enum(["string", "number"]),
			fallback_value: z.union([z.string(), z.number()]).nullable().optional(),
		}),
	),
});

/** The dashboard's form: empty fields are no value. */
const fromForm = (f: z.infer<typeof fields>) => ({
	name: f.name,
	...(f.alias !== undefined ? { alias: f.alias?.trim() || null } : {}),
	from: f.from?.trim() || null,
	subject: f.subject || null,
	reply_to: f.reply_to?.trim()
		? f.reply_to
				.split(/[,;\s]+/)
				.map((a) => a.trim())
				.filter(Boolean)
		: null,
	html: f.html,
	text: f.text?.trim() ? f.text : null,
	...(f.design !== undefined ? { design: f.design } : {}),
	variables: f.variables.map((v) => ({
		key: v.key.trim(),
		type: v.type,
		fallback_value:
			v.fallback_value === "" || v.fallback_value === undefined ? null : v.fallback_value,
	})),
});

export const createTemplateFn = createServerFn({ method: "POST" })
	.middleware([can("templates:edit")])
	.validator(z.object({ name: z.string().optional() }).default({}))
	.handler(({ data, context }) =>
		call(async () => {
			const t = await createTemplate(context.organizationId, {
				name: data.name?.trim() || "Untitled template",
				subject: "",
				// Empty: the page offers designs to start from.
				html: "",
				variables: [{ key: "PRODUCT", type: "string", fallback_value: "Mailroom" }],
			});
			await logActivity({
				organizationId: context.organizationId,
				userId: context.userId,
				action: "template.created",
				subject: { type: "template", id: t.id, name: t.name },
			});
			return { id: t.id };
		}),
	);

export const saveTemplateFn = createServerFn({ method: "POST" })
	.middleware([can("templates:edit")])
	.validator(
		z.object({
			id: z.string(),
			fields,
			publish: z.boolean().optional(),
			/** The updated_at of the version it was edited from. */
			seen: z.string().optional(),
		}),
	)
	.handler(({ data, context }) =>
		saving(context.userId, async () => {
			let t = await updateTemplate(context.organizationId, data.id, {
				...fromForm(data.fields),
				if_updated_at: data.seen,
			});
			await recordVersion({
				organizationId: context.organizationId,
				type: "template",
				id: t.id,
				userId: context.userId,
				snapshot: snapshotOf({ ...t.draft, design: t.draft.design ?? null }),
			});
			// What this person just saved, not a colleague's save that landed in between.
			if (data.publish)
				t = await publishTemplate(context.organizationId, t.id, Date.now(), t.updated_at);
			await logActivity({
				organizationId: context.organizationId,
				userId: context.userId,
				action: data.publish ? "template.published" : "template.edited",
				subject: { type: "template", id: t.id, name: t.name },
			});
			return templateView(t);
		}),
	);

export const duplicateTemplateFn = createServerFn({ method: "POST" })
	.middleware([can("templates:edit")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => ({ id: (await duplicateTemplate(context.organizationId, data.id)).id })),
	);

export const deleteTemplateFn = createServerFn({ method: "POST" })
	.middleware([can("templates:edit")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const t = await getTemplate(context.organizationId, data.id);
			await deleteTemplate(context.organizationId, data.id);
			await logActivity({
				organizationId: context.organizationId,
				userId: context.userId,
				action: "template.deleted",
				subject: { type: "template", id: t.id, name: t.name },
			});
			return { ok: true };
		}),
	);

/** The published template, sent to someone (the person by default); a contact gets their own values. */
export const sendTemplateTestFn = createServerFn({ method: "POST" })
	.middleware([can("templates:edit")])
	.validator(
		z.object({
			id: z.string(),
			to: z.string(),
			from: z.string().optional(),
			variables: z.record(z.string(), z.union([z.string(), z.number()])),
		}),
	)
	.handler(({ data, context }) =>
		call(async () => {
			const to = data.to
				.split(/[,;\s]+/)
				.map((a) => a.trim())
				.filter(Boolean);
			const id = await sendTemplateTest(
				context.organizationId,
				{ template: data.id, to, from: data.from, variables: data.variables },
				"dashboard",
			);
			return { id };
		}),
	);
