import { eq } from "drizzle-orm";
import { claimInput, messageUpdateInput, ruleOrderInput } from "./api-inputs";
import type { KeyAuth } from "./api-keys";
import { brandIds, brandIn } from "./brands";
import {
	type ConversationFilter,
	claimConversation,
	conversationFor,
	deleteDraft,
	draftFor,
	getAttachment,
	getConversation,
	getMessage,
	listConversations,
	listMessages,
	markMessage,
	type Sender,
	saveDraft,
	sendReply,
	unsendReply,
	updateConversation,
} from "./conversations";
import { db, schema } from "./db";
import { kickDispatcher, rateGate } from "./dispatcher";
import { ApiError, validation } from "./errors";
import { searchMessages } from "./inbox-search";
import {
	addNote,
	assignees,
	deleteNote,
	deleteRule,
	deleteSavedReply,
	listNotes,
	listRules,
	listSavedReplies,
	noteView,
	once,
	orderRules,
	PRIORITIES,
	ruleView,
	savedReplyFor,
	savedReplyView,
	saveRule,
	saveSavedReply,
	waitForMessages,
} from "./inbox-workflow";
import {
	ALL_INBOX_PERMISSIONS,
	activityView,
	createCredential,
	createInbox,
	credentialView,
	deleteInbox,
	getCredential,
	type InboxActor,
	inboxActivity,
	inboxFor,
	inboxView,
	listCredentials,
	listInboxes,
	logInbox,
	need,
	revokeCredential,
	rotateCredential,
	updateCredential,
	updateInbox,
} from "./inboxes";
import { createEmails, parseSend, type SendOptions } from "./send";

/**
 * The API's inbox paths (src/server/api.ts hands them over). An agent's credential (Bearer
 * mri_…) reaches only `agentRoutes`, and in them only its inbox; a full API key reaches them for
 * every inbox of its organization (or of the brand it acts on), and also `adminRoutes`, which
 * make inboxes and hand out credentials.
 */

type Handler = (
	req: Request,
	actor: InboxActor,
	params: Record<string, string>,
	url: URL,
) => Promise<Response>;
type AdminHandler = (
	req: Request,
	auth: KeyAuth,
	params: Record<string, string>,
	url: URL,
) => Promise<Response>;

const json = (data: unknown, status = 200) => Response.json(data, { status });

async function body(req: Request): Promise<Record<string, unknown>> {
	const text = await req.text();
	if (!text.trim()) return {};
	try {
		return (JSON.parse(text) ?? {}) as Record<string, unknown>;
	} catch {
		throw validation("The body must be JSON");
	}
}

/**
 * A POST that may carry an Idempotency-Key: the same key again (a retry after a timeout) gets
 * the first answer instead of doing it twice.
 */
async function idempotent(
	req: Request,
	actor: InboxActor,
	url: URL,
	run: (b: Record<string, unknown>) => Promise<unknown>,
	status = 201,
) {
	const raw = await req.text();
	let b: Record<string, unknown> = {};
	if (raw.trim()) {
		try {
			b = (JSON.parse(raw) ?? {}) as Record<string, unknown>;
		} catch {
			throw validation("The body must be JSON");
		}
	}
	const key = req.headers.get("idempotency-key");
	const who = actor.reader ?? `key:${actor.id ?? "app"}`;
	const out = await once(who, key, `${req.method} ${url.pathname}\n${raw}`, async () => ({
		status,
		body: await run(b),
	}));
	return Response.json(out.body, {
		status: out.status,
		headers: out.replayed ? { "idempotent-replayed": "true" } : {},
	});
}

const flag = (url: URL, name: string) => {
	const v = url.searchParams.get(name);
	return v === null ? null : v === "true" || v === "1";
};
const num = (url: URL, name: string) => Number(url.searchParams.get(name)) || undefined;

/** Sends through the brand's queue and limits, like any email of the API's. */
export const sender = (o: Pick<SendOptions, "source" | "apiKeyId">): Sender => ({
	dashboard: o.source === "dashboard",
	send: async (brand, input) => {
		const [r] = await createEmails(brand, [parseSend(input)], {
			...o,
			kick: kickDispatcher,
			gate: rateGate,
		});
		if (!r) throw validation("Nothing to send");
		if (r.error) throw r.error;
		return r.id;
	},
});

const senderOf = (actor: InboxActor) =>
	sender({
		source: actor.type === "agent" ? "agent" : "api",
		apiKeyId: actor.type === "api" ? actor.id : null,
	});

/** A full key as an inbox actor: every inbox of its brands, every permission. */
export async function keyActor(auth: KeyAuth): Promise<InboxActor> {
	const key = await db
		.select({ name: schema.apiKeys.name })
		.from(schema.apiKeys)
		.where(eq(schema.apiKeys.id, auth.id))
		.get();
	return {
		organizationId: auth.organizationId,
		brands: auth.brandId ? [auth.brandId] : await brandIds(auth.organizationId),
		inboxIds: null,
		permissions: ALL_INBOX_PERMISSIONS,
		sendScope: "anyone",
		type: "api",
		id: auth.id,
		name: key?.name ?? "API key",
		reader: null,
	};
}

export const agentRoutes: [string, RegExp, Handler][] = [
	[
		"GET",
		/^\/inboxes$/,
		async (_req, actor) =>
			json({
				object: "list",
				has_more: false,
				data: (await listInboxes(actor)).map(inboxView),
			}),
	],
	[
		"GET",
		/^\/inboxes\/(?<id>[^/]+)$/,
		async (_req, actor, p) => json(inboxView(await inboxFor(actor, p.id as string))),
	],
	[
		"GET",
		/^\/inboxes\/(?<id>[^/]+)\/conversations$/,
		async (_req, actor, p, url) => {
			const inbox = await inboxFor(actor, p.id as string);
			return json({
				object: "list",
				...(await listConversations(actor, filters(url, inbox.id))),
			});
		},
	],
	[
		"GET",
		/^\/conversations$/,
		async (_req, actor, _p, url) =>
			json({
				object: "list",
				...(await listConversations(actor, filters(url, url.searchParams.get("inbox")))),
			}),
	],
	[
		"GET",
		/^\/conversations\/(?<id>[^/]+)$/,
		async (_req, actor, p, url) =>
			json(
				await getConversation(actor, p.id as string, {
					html: flag(url, "html") ?? false,
					markRead: flag(url, "mark_read") ?? false,
					before: url.searchParams.get("before"),
					limit: num(url, "limit"),
					full: flag(url, "full") ?? false,
				}),
			),
	],
	[
		"PATCH",
		/^\/conversations\/(?<id>[^/]+)$/,
		async (req, actor, p) =>
			json(await updateConversation(actor, p.id as string, await body(req))),
	],
	[
		"POST",
		/^\/conversations\/(?<id>[^/]+)\/drafts$/,
		async (req, actor, p, url) =>
			idempotent(req, actor, url, (b) => saveDraft(actor, p.id as string, b)),
	],
	[
		"POST",
		/^\/conversations\/(?<id>[^/]+)\/reply$/,
		async (req, actor, p, url) =>
			idempotent(req, actor, url, (b) =>
				sendReply(actor, p.id as string, b, senderOf(actor)),
			),
	],
	[
		"POST",
		/^\/conversations\/(?<id>[^/]+)\/claim$/,
		async (req, actor, p) => {
			const v = claimInput.parse(await body(req));
			return json(await claimConversation(actor, p.id as string, v));
		},
	],
	[
		"DELETE",
		/^\/conversations\/(?<id>[^/]+)\/claim$/,
		async (_req, actor, p) =>
			json(await claimConversation(actor, p.id as string, { release: true })),
	],
	[
		"GET",
		/^\/conversations\/(?<id>[^/]+)\/notes$/,
		async (_req, actor, p) => {
			if (actor.type === "agent") need(actor, "notes");
			const { c } = await conversationFor(actor, p.id as string);
			const notes = await listNotes(c.id);
			return json({ object: "list", data: notes.map(noteView) });
		},
	],
	[
		"POST",
		/^\/conversations\/(?<id>[^/]+)\/notes$/,
		async (req, actor, p, url) =>
			idempotent(req, actor, url, async (b) => {
				const { c } = await conversationFor(actor, p.id as string);
				return addNote(actor, c, b);
			}),
	],
	[
		"DELETE",
		/^\/conversations\/(?<id>[^/]+)\/notes\/(?<note>[^/]+)$/,
		async (_req, actor, p) => {
			const { c } = await conversationFor(actor, p.id as string);
			await deleteNote(actor, c, p.note as string);
			return json({ object: "note", id: p.note, deleted: true });
		},
	],
	[
		"GET",
		/^\/conversations\/(?<id>[^/]+)\/assignees$/,
		async (_req, actor, p) => {
			const { c } = await conversationFor(actor, p.id as string);
			const inbox = c.inbox_id ? await inboxFor(actor, c.inbox_id).catch(() => null) : null;
			return json({
				object: "list",
				data: (await assignees(actor.organizationId, inbox)).map(
					({ email: _e, ...a }) => a,
				),
			});
		},
	],
	[
		"POST",
		/^\/replies\/(?<id>[^/]+)\/unsend$/,
		async (_req, actor, p) => json(await unsendReply(actor, p.id as string)),
	],
	[
		"GET",
		/^\/saved-replies$/,
		async (_req, actor, _p, url) =>
			json({
				object: "list",
				data: (await listSavedReplies(actor, { inbox: url.searchParams.get("inbox") })).map(
					savedReplyView,
				),
			}),
	],
	[
		"GET",
		/^\/saved-replies\/(?<id>[^/]+)$/,
		async (_req, actor, p) => json(savedReplyView(await savedReplyFor(actor, p.id as string))),
	],
	// The brands' published help center articles: what an agent answers from, and links to.
	[
		"GET",
		/^\/articles$/,
		async (_req, actor, _p, url) => {
			const hc = await import("./help-center");
			const q = (url.searchParams.get("q") ?? "").slice(0, 500);
			const rows = q
				? (
						await Promise.all(
							actor.brands.map(
								async (b) => (await hc.searchArticles(b, q, { limit: 10 })).results,
							),
						)
					).flat()
				: await hc.listArticles(actor.brands, { status: "published" });
			const centers = new Map<string, Awaited<ReturnType<typeof hc.helpCenterOf>>>();
			for (const b of new Set(rows.map((r) => r.organization_id)))
				centers.set(b, await hc.helpCenterOf(b));
			return json({
				object: "list",
				data: rows.map((a) => ({
					...hc.articleView(a, centers.get(a.organization_id) ?? null, false),
					text: a.text.slice(0, 4000),
				})),
			});
		},
	],
	[
		"GET",
		/^\/articles\/(?<id>[^/]+)$/,
		async (_req, actor, p) => {
			const hc = await import("./help-center");
			const a = await hc.getArticle(actor.brands, p.id as string);
			if (a.status !== "published") throw new ApiError(404, "not_found", "Article not found");
			const { design: _d, ...view } = hc.articleView(
				a,
				await hc.helpCenterOf(a.organization_id),
			);
			return json(view);
		},
	],
	[
		"GET",
		/^\/messages\/wait$/,
		async (_req, actor, _p, url) =>
			json(
				await waitForMessages(actor, {
					inbox: url.searchParams.get("inbox"),
					since: url.searchParams.get("since"),
					seconds: Number(url.searchParams.get("timeout") ?? 20),
				}),
			),
	],
	[
		"PATCH",
		/^\/drafts\/(?<id>[^/]+)$/,
		async (req, actor, p) => {
			const d = await draftFor(actor, p.id as string);
			return json(
				await saveDraft(actor, d.conversation_id, await body(req), { draftId: d.id }),
			);
		},
	],
	[
		"DELETE",
		/^\/drafts\/(?<id>[^/]+)$/,
		async (_req, actor, p) => {
			await deleteDraft(actor, p.id as string);
			return json({ object: "draft", id: p.id, deleted: true });
		},
	],
	[
		"POST",
		/^\/drafts\/(?<id>[^/]+)\/send$/,
		async (req, actor, p, url) => {
			const d = await draftFor(actor, p.id as string);
			return idempotent(req, actor, url, (b) =>
				sendReply(actor, d.conversation_id, b, senderOf(actor), { draftId: d.id }),
			);
		},
	],
	// Everything anyone wrote: received emails, replies sent, chat lines and notes.
	[
		"GET",
		/^\/messages\/search$/,
		async (_req, actor, _p, url) => {
			const query = url.searchParams.get("q");
			if (!query?.trim()) throw validation("q: what to look for");
			return json({
				object: "list",
				...(await searchMessages(actor, {
					query,
					inbox: url.searchParams.get("inbox"),
					after: url.searchParams.get("after"),
					limit: num(url, "limit"),
				})),
			});
		},
	],
	[
		"GET",
		/^\/messages$/,
		async (_req, actor, _p, url) =>
			json({
				object: "list",
				...(await listMessages(actor, {
					inbox: url.searchParams.get("inbox"),
					query: url.searchParams.get("q"),
					from: url.searchParams.get("from"),
					since: url.searchParams.get("since"),
					has_attachments: flag(url, "has_attachments"),
					after: url.searchParams.get("after"),
					limit: num(url, "limit"),
				})),
			}),
	],
	[
		"GET",
		/^\/messages\/(?<id>[^/]+)$/,
		async (_req, actor, p, url) =>
			json(
				await getMessage(actor, p.id as string, {
					markRead: flag(url, "mark_read") ?? false,
				}),
			),
	],
	[
		"PATCH",
		/^\/messages\/(?<id>[^/]+)$/,
		async (req, actor, p) => {
			const v = messageUpdateInput.parse(await body(req));
			return json({
				object: "message",
				...(await markMessage(actor, p.id as string, v.read)),
			});
		},
	],
	[
		"GET",
		/^\/messages\/(?<id>[^/]+)\/attachments\/(?<attachment>[^/]+)$/,
		async (_req, actor, p, url) =>
			json(
				await getAttachment(actor, p.id as string, p.attachment as string, {
					content: flag(url, "content") ?? false,
				}),
			),
	],
	[
		"GET",
		/^\/inboxes\/(?<id>[^/]+)\/activity$/,
		async (_req, actor, p, url) => {
			const inbox = await inboxFor(actor, p.id as string);
			const rows = await inboxActivity({
				inboxId: inbox.id,
				before: url.searchParams.get("before") ?? undefined,
				limit: num(url, "limit"),
			});
			return json({ object: "list", data: rows.map(activityView) });
		},
	],
];

function filters(url: URL, inbox: string | null): ConversationFilter {
	const status = url.searchParams.get("status");
	const priority = url.searchParams.get("priority");
	const sla = url.searchParams.get("sla");
	return {
		inbox,
		status: status === "resolved" || status === "all" || status === "snoozed" ? status : "open",
		unread: flag(url, "unread"),
		assignee: url.searchParams.get("assignee"),
		tag: url.searchParams.get("tag"),
		priority: (PRIORITIES as readonly string[]).includes(priority ?? "")
			? (priority as ConversationFilter["priority"])
			: null,
		sla: sla === "due" || sla === "breached" ? sla : null,
		held: flag(url, "held"),
		search: url.searchParams.get("search") ?? url.searchParams.get("q"),
		after: url.searchParams.get("after"),
		limit: num(url, "limit"),
	};
}

/** Making inboxes and their credentials: full keys only (api.ts checks). */
export const adminRoutes: [string, RegExp, AdminHandler][] = [
	[
		"POST",
		/^\/inboxes$/,
		async (req, auth) => {
			const b = await body(req);
			const named = typeof b.brand === "string" ? b.brand : null;
			if (
				auth.brandId &&
				named &&
				(await brandIn(auth.organizationId, named)) !== auth.brandId
			)
				throw validation("`brand` names another brand than the request's");
			const brand =
				auth.brandId ??
				(named ? await brandIn(auth.organizationId, named) : auth.organizationId);
			const actor = await keyActor(auth);
			const inbox = await createInbox(brand, b);
			await logInbox(actor, {
				brandId: brand,
				inboxId: inbox.id,
				action: "inbox.created",
				detail: { address: inbox.address },
			});
			return json(inboxView(inbox), 201);
		},
	],
	[
		"PATCH",
		/^\/inboxes\/(?<id>[^/]+)$/,
		async (req, auth, p) => {
			const actor = await keyActor(auth);
			const inbox = await inboxFor(actor, p.id as string);
			const row = await updateInbox(inbox, await body(req));
			await logInbox(actor, {
				brandId: inbox.organization_id,
				inboxId: inbox.id,
				action: "inbox.updated",
			});
			return json(inboxView(row));
		},
	],
	[
		"DELETE",
		/^\/inboxes\/(?<id>[^/]+)$/,
		async (_req, auth, p) => {
			const actor = await keyActor(auth);
			const inbox = await inboxFor(actor, p.id as string);
			await deleteInbox(inbox);
			await logInbox(actor, {
				brandId: inbox.organization_id,
				inboxId: inbox.id,
				action: "inbox.deleted",
				detail: { address: inbox.address },
			});
			return json({ object: "inbox", id: inbox.id, deleted: true });
		},
	],
	[
		"GET",
		/^\/inboxes\/(?<id>[^/]+)\/credentials$/,
		async (_req, auth, p) => {
			const inbox = await inboxFor(await keyActor(auth), p.id as string);
			return json({
				object: "list",
				data: (await listCredentials(inbox)).map(credentialView),
			});
		},
	],
	[
		"POST",
		/^\/inboxes\/(?<id>[^/]+)\/credentials$/,
		async (req, auth, p) => {
			const actor = await keyActor(auth);
			const inbox = await inboxFor(actor, p.id as string);
			const { credential, token } = await createCredential(inbox, await body(req));
			await logInbox(actor, {
				brandId: inbox.organization_id,
				inboxId: inbox.id,
				action: "credential.created",
				detail: {
					credential_id: credential.id,
					name: credential.name,
					permissions: credential.permissions,
					send_scope: credential.send_scope,
				},
			});
			return json({ ...credentialView(credential), token }, 201);
		},
	],
	[
		"PATCH",
		/^\/inboxes\/(?<id>[^/]+)\/credentials\/(?<cid>[^/]+)$/,
		async (req, auth, p) => {
			const actor = await keyActor(auth);
			const inbox = await inboxFor(actor, p.id as string);
			const c = await updateCredential(
				await getCredential(inbox, p.cid as string),
				await body(req),
			);
			await logInbox(actor, {
				brandId: inbox.organization_id,
				inboxId: inbox.id,
				action: "credential.updated",
				detail: {
					credential_id: c.id,
					permissions: c.permissions,
					send_scope: c.send_scope,
				},
			});
			return json(credentialView(c));
		},
	],
	[
		"POST",
		/^\/inboxes\/(?<id>[^/]+)\/credentials\/(?<cid>[^/]+)\/rotate$/,
		async (_req, auth, p) => {
			const actor = await keyActor(auth);
			const inbox = await inboxFor(actor, p.id as string);
			const { credential, token } = await rotateCredential(
				await getCredential(inbox, p.cid as string),
			);
			await logInbox(actor, {
				brandId: inbox.organization_id,
				inboxId: inbox.id,
				action: "credential.rotated",
				detail: { credential_id: credential.id },
			});
			return json({ ...credentialView(credential), token });
		},
	],
	[
		"DELETE",
		/^\/inboxes\/(?<id>[^/]+)\/credentials\/(?<cid>[^/]+)$/,
		async (_req, auth, p) => {
			const actor = await keyActor(auth);
			const inbox = await inboxFor(actor, p.id as string);
			const c = await revokeCredential(await getCredential(inbox, p.cid as string));
			await logInbox(actor, {
				brandId: inbox.organization_id,
				inboxId: inbox.id,
				action: "credential.revoked",
				detail: { credential_id: c.id },
			});
			return json(credentialView(c));
		},
	],
];

/** Saved replies and inbox rules, and the inbox report: full keys only. */
adminRoutes.push(
	[
		"POST",
		/^\/saved-replies$/,
		async (req, auth) => {
			const b = await body(req);
			const actor = await keyActor(auth);
			const brand =
				typeof b.inbox_id === "string" && b.inbox_id
					? (await inboxFor(actor, b.inbox_id)).organization_id
					: typeof b.brand === "string"
						? await brandIn(auth.organizationId, b.brand)
						: (auth.brandId ?? auth.organizationId);
			if (!actor.brands.includes(brand)) throw validation("`brand` isn't one of the key's");
			return json(savedReplyView(await saveSavedReply(brand, b)), 201);
		},
	],
	[
		"PATCH",
		/^\/saved-replies\/(?<id>[^/]+)$/,
		async (req, auth, p) => {
			const actor = await keyActor(auth);
			const row = await savedReplyFor(actor, p.id as string);
			const b = { ...savedReplyView(row), ...(await body(req)) };
			return json(
				savedReplyView(await saveSavedReply(row.organization_id, b, { id: row.id })),
			);
		},
	],
	[
		"DELETE",
		/^\/saved-replies\/(?<id>[^/]+)$/,
		async (_req, auth, p) => {
			const actor = await keyActor(auth);
			const row = await savedReplyFor(actor, p.id as string);
			await deleteSavedReply(actor.brands, row.id);
			return json({ object: "saved_reply", id: row.id, deleted: true });
		},
	],
	[
		"GET",
		/^\/inboxes\/(?<id>[^/]+)\/rules$/,
		async (_req, auth, p) => {
			const inbox = await inboxFor(await keyActor(auth), p.id as string);
			return json({ object: "list", data: (await listRules(inbox.id)).map(ruleView) });
		},
	],
	[
		"POST",
		/^\/inboxes\/(?<id>[^/]+)\/rules$/,
		async (req, auth, p) => {
			const inbox = await inboxFor(await keyActor(auth), p.id as string);
			return json(ruleView(await saveRule(inbox, await body(req))), 201);
		},
	],
	[
		"PUT",
		/^\/inboxes\/(?<id>[^/]+)\/rules\/order$/,
		async (req, auth, p) => {
			const inbox = await inboxFor(await keyActor(auth), p.id as string);
			const v = ruleOrderInput.parse(await body(req));
			await orderRules(inbox, v.ids);
			return json({ object: "list", data: (await listRules(inbox.id)).map(ruleView) });
		},
	],
	[
		"PATCH",
		/^\/inboxes\/(?<id>[^/]+)\/rules\/(?<rule>[^/]+)$/,
		async (req, auth, p) => {
			const inbox = await inboxFor(await keyActor(auth), p.id as string);
			const current = (await listRules(inbox.id)).find((r) => r.id === p.rule);
			if (!current) throw new ApiError(404, "not_found", "Rule not found");
			const b = { ...ruleView(current), ...(await body(req)) };
			return json(ruleView(await saveRule(inbox, b, { id: current.id })));
		},
	],
	[
		"DELETE",
		/^\/inboxes\/(?<id>[^/]+)\/rules\/(?<rule>[^/]+)$/,
		async (_req, auth, p) => {
			const inbox = await inboxFor(await keyActor(auth), p.id as string);
			await deleteRule(inbox, p.rule as string);
			return json({ object: "inbox_rule", id: p.rule, deleted: true });
		},
	],
	[
		"GET",
		/^\/inboxes\/report$/,
		async (_req, auth, _p, url) => {
			const actor = await keyActor(auth);
			const { inboxReport } = await import("./inbox-reports");
			return json(
				await inboxReport(actor, {
					from: url.searchParams.get("from"),
					to: url.searchParams.get("to"),
					inbox: url.searchParams.get("inbox"),
				}),
			);
		},
	],
);

export const forbiddenForAgents = () =>
	new ApiError(
		403,
		"inbox_credential",
		"An inbox credential only reaches its inbox's paths (/inboxes, /conversations, /messages, /drafts, /replies, /saved-replies)",
	);
