import { createServerFn } from "@tanstack/react-start";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { maskDigits, maskHeaders } from "@/lib/roles";
import { brandIn, viewScope } from "@/server/brands";
import { sendReply } from "@/server/conversations";
import { db, schema } from "@/server/db";
import { kickDispatcher, rateGate } from "@/server/dispatcher";
import { ApiError } from "@/server/errors";
import {
	attachmentsView,
	getReceived,
	parsedMessage,
	receivedView,
	setUpReceiving,
} from "@/server/inbound";
import {
	createRule,
	deleteRule,
	getRule,
	listRules,
	ruleView,
	updateRule,
} from "@/server/inbound-rules";
import { sender } from "@/server/inbox-api";
import { personOf } from "@/server/inboxes";
import { adminMiddleware, can, orgMiddleware } from "@/server/middleware";
import { inScope } from "@/server/queries";
import { brandForSend, createEmails, parseSend } from "@/server/send";
import { testReport } from "@/server/test-report";
import { call } from "./call";

/** The Received pages: what the brands received, and turning receiving on. */

const textOnly = (html: string) =>
	html.replace(/>([^<]+)</g, (_, t: string) => `>${maskDigits(t)}<`);

export const getReceivedFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string() }))
	.handler(async ({ data, context }) => {
		const { scope, brands } = await viewScope(context.organizationId);
		const row = await getReceived(scope, data.id);
		if (!row) throw new Response("Email not found", { status: 404 });
		const [view, attachments, answers] = await Promise.all([
			receivedView(row),
			attachmentsView(row),
			row.answers_email_id
				? db
						.select({ id: schema.emails.id, subject: schema.emails.subject })
						.from(schema.emails)
						.where(
							and(
								eq(schema.emails.id, row.answers_email_id),
								inScope(schema.emails.organization_id, scope),
							),
						)
						.get()
				: null,
		]);
		const dots = context.masked;
		return {
			email: {
				...view,
				headers: dots ? maskHeaders(view.headers) : view.headers,
				subject: dots ? maskDigits(view.subject) : view.subject,
				html: dots && view.html ? textOnly(view.html) : view.html,
				text: dots && view.text ? maskDigits(view.text) : view.text,
			},
			attachments,
			answers: answers
				? { ...answers, subject: dots ? maskDigits(answers.subject) : answers.subject }
				: null,
			brand: brands.find((b) => b.id === row.organization_id) ?? null,
			conversationId: row.conversation_id,
		};
	});

/** An answer from the dashboard, in the same thread (In-Reply-To and References). */
export const replyReceivedFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:reply")])
	.validator(
		z.object({
			id: z.string(),
			from: z.string(),
			to: z.string(),
			cc: z.string().optional(),
			subject: z.string(),
			text: z.string().min(1).max(100_000),
		}),
	)
	.handler(({ data, context }) =>
		call(async () => {
			const { scope } = await viewScope(context.organizationId);
			const row = await getReceived(scope, data.id);
			if (!row) throw new Response("Email not found", { status: 404 });
			// In its conversation: recorded there, threaded, and their answer joins it.
			if (row.conversation_id) {
				const r = await sendReply(
					await personOf(context),
					row.conversation_id,
					{
						from: data.from,
						to: data.to,
						cc: data.cc,
						subject: data.subject,
						text: data.text,
					},
					sender({ source: "dashboard" }),
				);
				return { id: r.email_id };
			}
			const list = (v?: string) =>
				(v ?? "")
					.split(/[,;]+/)
					.map((a) => a.trim())
					.filter(Boolean);
			const parent = row.message_id ? `<${row.message_id.replace(/^<|>$/g, "")}>` : null;
			const escaped = data.text
				.replace(/&/g, "&amp;")
				.replace(/</g, "&lt;")
				.replace(/>/g, "&gt;");
			const quoted = `On ${new Date(row.created_at).toUTCString()}, ${row.from} wrote: "${row.subject}"`;
			const input = parseSend({
				brand: row.organization_id,
				from: data.from,
				to: list(data.to),
				...(list(data.cc).length ? { cc: list(data.cc) } : {}),
				subject: data.subject,
				text: `${data.text}\n\n${quoted}`,
				html: `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">${escaped}</div>`,
				...(parent ? { headers: { "In-Reply-To": parent, References: parent } } : {}),
				tags: [{ name: "reply_to_received", value: row.id }],
			});
			const brand = await brandForSend(context.organizationId, [input]);
			const [r] = await createEmails(brand, [input], {
				source: "dashboard",
				kick: kickDispatcher,
				gate: rateGate,
			});
			if (r?.error) throw r.error;
			return { id: r?.id ?? null };
		}),
	);

export const setUpReceivingFn = createServerFn({ method: "POST" })
	.middleware([adminMiddleware])
	.validator(z.object({}).optional())
	.handler(async () => {
		try {
			return await setUpReceiving();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Response(message, { status: error instanceof ApiError ? error.status : 502 });
		}
	});

export const listRulesFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { brands } = await viewScope(context.organizationId);
		const ids = brands.length ? brands.map((b) => b.id) : [context.organizationId];
		return { brands, rules: (await listRules(ids)).map(ruleView) };
	});

const ruleFields = z.object({
	brand: z.string().nullish(),
	name: z.string(),
	match_to: z.string(),
	match_from: z.string().nullable(),
	match_subject: z.string().nullable(),
	action: z.enum(["forward", "drop"]),
	forward_to: z.string().nullable(),
	continue: z.boolean(),
	enabled: z.boolean(),
});

export const saveRuleFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:rules")])
	.validator(z.object({ id: z.string().optional(), fields: ruleFields }))
	.handler(({ data, context }) =>
		call(async () => {
			const { brand: named, ...f } = data.fields;
			const fields = { ...f, match_to: f.match_to.trim() || "*" };
			if (data.id) {
				const { brands } = await viewScope(context.organizationId);
				const ids = brands.length ? brands.map((b) => b.id) : [context.organizationId];
				const x = await getRule(ids, data.id);
				return ruleView(await updateRule(x.organization_id, x.id, fields));
			}
			const brand = named
				? await brandIn(context.organizationId, named)
				: context.organizationId;
			return ruleView(await createRule(brand, fields));
		}),
	);

export const deleteRuleFn = createServerFn({ method: "POST" })
	.middleware([can("inbox:rules")])
	.validator(z.object({ id: z.string() }))
	.handler(({ data, context }) =>
		call(async () => {
			const { brands } = await viewScope(context.organizationId);
			const ids = brands.length ? brands.map((b) => b.id) : [context.organizationId];
			const x = await getRule(ids, data.id);
			await deleteRule(x.organization_id, x.id);
			return { ok: true };
		}),
	);

/** A received email's deliverability report (src/server/test-report.ts), when its tab opens. */
export const receivedReportFn = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(z.object({ id: z.string() }))
	.handler(async ({ data, context }) => {
		const { scope } = await viewScope(context.organizationId);
		const row = await getReceived(scope, data.id);
		if (!row) throw new Response("Email not found", { status: 404 });
		const parsed = await parsedMessage(row).catch(() => null);
		return testReport({
			from: row.from,
			subject: row.subject,
			verdicts: {
				spam: row.spam,
				virus: row.virus,
				spf: row.spf,
				dkim: row.dkim,
				dmarc: row.dmarc,
			},
			parsed,
		});
	});
