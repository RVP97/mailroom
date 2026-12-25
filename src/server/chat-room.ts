import { DurableObject, env } from "cloudflare:workers";
import { isTransient } from "./db/retry";

/**
 * One website chat's live line (src/server/chat.ts): the open WebSockets of the visitor's tabs
 * and of the team's dashboards. The Worker writes every message to D1 first and then tells the
 * room, which pushes it to whoever is connected; the sockets themselves only carry "typing…" and
 * "seen". It stores nothing (D1 is the record), and idle sockets hibernate, so a chat left open
 * costs nothing while nobody writes.
 */

export type ChatRole = "visitor" | "team";

interface Attached {
	role: ChatRole;
	/** Who it is, for "Ana is typing…" (a team member's first name; the visitor's own name). */
	name: string;
	/** A team member's user id (for collision detection across teammates). */
	userId?: string | null;
	/** A team member's photo (https), shown by "typing…" and viewer avatars. */
	avatar?: string | null;
	conversation: string;
	/** Which conversation this team member currently has open (in the org inbox hub). */
	viewing?: string | null;
	/** Which conversation this team member is actively typing a reply in. */
	typingIn?: string | null;
	/** A team member without emails:unmasked: runs of 4+ digits in text arrive as dots. */
	masked?: boolean;
}

const dots = (s: string) => s.replace(/\d{4,}/g, (m) => "•".repeat(m.length));

/** The event as a masked member gets it: the message's, subject's, snippet's and typing preview's text dotted. */
export function maskedEvent(event: unknown): unknown {
	if (!event || typeof event !== "object") return event;
	const e = event as Record<string, unknown>;
	const out: Record<string, unknown> = { ...e };
	if (typeof e.text === "string") out.text = dots(e.text);
	if (typeof e.subject === "string") out.subject = dots(e.subject);
	if (typeof e.snippet === "string") out.snippet = dots(e.snippet);
	if (e.message && typeof e.message === "object") {
		const m = { ...(e.message as Record<string, unknown>) };
		if (typeof m.text === "string") m.text = dots(m.text);
		if (typeof m.html === "string") m.html = null;
		out.message = m;
	}
	return out;
}

export type RoomEvent =
	| { type: "message"; message: unknown; team?: unknown }
	| { type: "conversation"; status: string }
	| { type: "deleted" }
	| { type: string; [k: string]: unknown };

const PING = '{"type":"ping"}';
const PONG = '{"type":"pong"}';

export class ChatRoom extends DurableObject {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Keep-alives are answered without waking the object.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
	}

	private sockets(role?: ChatRole, except?: WebSocket) {
		return this.ctx
			.getWebSockets(role)
			.filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN);
	}

	private send(list: WebSocket[], event: unknown) {
		const data = JSON.stringify(event);
		let dotted: string | undefined;
		for (const ws of list) {
			try {
				const me = ws.deserializeAttachment() as Attached | null;
				if (me?.masked) {
					dotted ??= JSON.stringify(maskedEvent(event));
					ws.send(dotted);
				} else ws.send(data);
			} catch {}
		}
	}

	private teamViewers(except?: WebSocket) {
		const byUser = new Map<
			string,
			{
				userId: string;
				name: string;
				avatar: string | null;
				viewing: string | null;
				typingIn: string | null;
			}
		>();
		for (const ws of this.sockets("team", except)) {
			try {
				const a = ws.deserializeAttachment() as Attached | null;
				if (!a?.userId) continue;
				const prev = byUser.get(a.userId);
				byUser.set(a.userId, {
					userId: a.userId,
					name: a.name || prev?.name || "Teammate",
					avatar: a.avatar ?? prev?.avatar ?? null,
					viewing: a.viewing ?? prev?.viewing ?? null,
					typingIn: a.typingIn ?? prev?.typingIn ?? null,
				});
			} catch {}
		}
		return [...byUser.values()];
	}

	/** A socket of the visitor's or the team's (the Worker checked who it is). */
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
			return new Response("Expected a WebSocket", { status: 426 });
		const role = request.headers.get("x-chat-role") === "team" ? "team" : "visitor";
		const attached: Attached = {
			role,
			userId: role === "team" ? (request.headers.get("x-chat-user") ?? null) : null,
			name: (() => {
				const raw = request.headers.get("x-chat-name") ?? "";
				try {
					return decodeURIComponent(raw).slice(0, 80);
				} catch {
					return raw.slice(0, 80);
				}
			})(),
			avatar: (() => {
				const a = request.headers.get("x-chat-avatar") ?? "";
				return role === "team" && /^https:\/\/\S{1,1000}$/.test(a) ? a : null;
			})(),
			conversation: request.headers.get("x-chat-conversation") ?? "",
			viewing: null,
			typingIn: null,
			masked: role === "team" && request.headers.get("x-chat-masked") !== "0",
		};
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
		this.ctx.acceptWebSocket(server, [role]);
		server.serializeAttachment(attached);
		server.send(
			JSON.stringify({
				type: "hello",
				visitor_online: this.sockets("visitor", server).length > 0,
				team_online: this.sockets("team", server).length > 0,
				...(role === "team" ? { viewers: this.teamViewers() } : {}),
			}),
		);
		if (role === "visitor")
			this.send(this.sockets("team"), { type: "presence", visitor: true });
		else if (attached.userId)
			this.send(this.sockets("team", server), {
				type: "presence.list",
				viewers: this.teamViewers(),
			});
		return new Response(null, { status: 101, webSocket: client });
	}

	/** Pushes an event: the visitor's view to the visitor, the team's to the team. */
	async broadcast(event: RoomEvent, teamEvent?: RoomEvent) {
		this.send(this.sockets("visitor"), event);
		this.send(this.sockets("team"), teamEvent ?? event);
	}

	/** Who is connected now. */
	async presence() {
		return { visitor: this.sockets("visitor").length, team: this.sockets("team").length };
	}

	/** Closes every socket (the chat was deleted, or its key rotated). */
	async closeAll(reason = "closed") {
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.close(4000, reason);
			} catch {}
		}
	}

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
		if (typeof message !== "string" || message.length > 2000) return;
		let m: { type?: unknown; on?: unknown; text?: unknown; conversation?: unknown };
		try {
			m = JSON.parse(message);
		} catch {
			return;
		}
		const me = ws.deserializeAttachment() as Attached | null;
		if (!me) return;
		// Org-level inbox hub: track which conversation each teammate is viewing or replying in.
		if (me.role === "team" && m.type === "view") {
			const conv = typeof m.conversation === "string" ? m.conversation.slice(0, 80) : null;
			const next: Attached = {
				...me,
				viewing: conv,
				typingIn: me.typingIn === conv ? me.typingIn : null,
			};
			ws.serializeAttachment(next);
			this.send(this.sockets("team"), { type: "presence.list", viewers: this.teamViewers() });
			return;
		}
		if (me.role === "team" && m.type === "typing" && typeof m.conversation === "string") {
			const conv = m.conversation.slice(0, 80);
			const next: Attached = {
				...me,
				viewing: conv,
				typingIn: m.on === true ? conv : null,
			};
			ws.serializeAttachment(next);
			this.send(this.sockets("team"), { type: "presence.list", viewers: this.teamViewers() });
			return;
		}
		const other: ChatRole = me.role === "visitor" ? "team" : "visitor";
		if (m.type === "typing") {
			this.send(this.sockets(other), {
				type: "typing",
				role: me.role,
				name: me.name || null,
				...(me.avatar ? { avatar: me.avatar } : {}),
				on: m.on === true,
				// The team sees what the visitor is writing as they write it (Intercom-style).
				...(me.role === "visitor" && typeof m.text === "string"
					? { text: m.text.slice(0, 500) }
					: {}),
			});
			return;
		}
		if (m.type === "seen" && me.role === "visitor" && me.conversation) {
			const { markVisitorSeen } = await import("./chat");
			const at = await markVisitorSeen(me.conversation).catch(() => null);
			if (at) this.send(this.sockets("team"), { type: "seen", at });
		}
	}

	async webSocketClose(ws: WebSocket, code: number, reason: string) {
		try {
			ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
		} catch {}
		const me = ws.deserializeAttachment() as Attached | null;
		if (me?.role === "visitor") {
			const still = this.sockets("visitor", ws).length > 0;
			this.send(this.sockets("team"), { type: "presence", visitor: still });
			if (!still)
				this.send(this.sockets("team"), { type: "typing", role: "visitor", on: false });
		} else if (me?.role === "team" && me.userId) {
			this.send(this.sockets("team", ws), {
				type: "presence.list",
				viewers: this.teamViewers(ws),
			});
		}
	}

	async webSocketError(ws: WebSocket) {
		await this.webSocketClose(ws, 1011, "error");
	}
}

/** The chat's room; null where the binding isn't (some tests). */
export function chatRoom(conversationId: string) {
	const ns = (env as unknown as { CHAT_ROOM?: DurableObjectNamespace<ChatRoom> }).CHAT_ROOM;
	return ns ? ns.get(ns.idFromName(conversationId)) : null;
}

/**
 * Opens a socket on the chat's room. Cloudflare can refuse the room for a moment ("internal
 * error; reference = …": a reset, a move, a storage blip); one more try on a new stub usually
 * reaches it, and otherwise the caller gets a 503 instead of an unhandled error: the widget and
 * the dashboard reconnect on their own, and poll meanwhile.
 */
export async function openRoomSocket(conversationId: string, request: Request): Promise<Response> {
	for (let attempt = 0; ; attempt++) {
		const room = chatRoom(conversationId);
		if (!room) return new Response("Live updates aren't available", { status: 503 });
		try {
			return await room.fetch(request);
		} catch (error) {
			if (attempt === 0) continue;
			console.warn("chat: room unavailable", error);
			return new Response("Live updates are briefly unavailable", {
				status: 503,
				headers: { "retry-after": "5" },
			});
		}
	}
}

/**
 * Tells whoever is connected; never fails the caller (D1 already has it). A room that was reset
 * (a deploy, or Cloudflare moving it) says its error is retryable, and Cloudflare's bare
 * "internal error; reference = …" is a blip too: one more try, on a new stub, reaches it. If the
 * blip lasts, it's only a warning: D1 has it, so the next refresh shows it.
 */
export async function pushToRoom(conversationId: string, event: RoomEvent, teamEvent?: RoomEvent) {
	for (let attempt = 0; ; attempt++) {
		try {
			await chatRoom(conversationId)?.broadcast(event, teamEvent);
			return;
		} catch (error) {
			const transient =
				(error as { retryable?: boolean } | null)?.retryable === true || isTransient(error);
			if (attempt === 0 && transient) {
				await new Promise((r) => setTimeout(r, 100));
				continue;
			}
			if (transient) console.warn("chat: room briefly unavailable, not told", error);
			else console.error("chat: room not told", error);
			return;
		}
	}
}
