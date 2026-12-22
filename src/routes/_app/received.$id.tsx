import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { z } from "zod";
import {
	type ConversationData,
	ConversationPane,
	withChange,
} from "@/components/inbox/conversation-pane";
import { useInboxLive } from "@/components/inbox/use-inbox-live";
import { useTriage } from "@/components/inbox/use-triage";
import { getConversationFn } from "@/functions/inboxes";
import { useOptimisticState } from "@/lib/optimistic";
import { readOrder } from "@/lib/received-order";
import { ago, listedRow, Sketch, useOpened, usePage, useSketching } from "@/lib/sketch";

/** Standalone conversation route (mobile taps & direct deep links). */
export const Route = createFileRoute("/_app/received/$id")({
	/** Opened from a search: its words, and the message that has them. */
	validateSearch: z.object({ q: z.string().optional(), m: z.string().optional() }),
	// Loaded ahead (a finger on the list, a link hovered) it stays unread until it's opened.
	loader: ({ params, preload }) =>
		getConversationFn({ data: { id: params.id, peek: preload || undefined } }),
	head: ({ loaderData }) => ({
		meta: [
			{ title: `${loaderData?.conversation.subject || "Conversation"} · Inbox · Mailroom` },
		],
	}),
	component: ConversationPage,
	pendingComponent: ConversationSketch,
});

function ConversationSketch() {
	const { params } = usePage(Route);
	const opened = listedRow<ConversationData & { id: string }>("conversation-page", params.id);
	if (opened)
		return (
			<Sketch data={opened}>
				<ConversationPage />
			</Sketch>
		);
	const listed = listedRow<{
		channel?: "email" | "chat" | "whatsapp" | "telegram";
		subject: string;
		contact: string;
		snippet?: string | null;
		last_message_at: string;
	}>("received", params.id);
	const at = listed?.last_message_at ?? ago(30);
	const channel = listed?.channel ?? "email";
	const isChat = channel === "chat" || channel === "whatsapp" || channel === "telegram";
	const data: ConversationData = {
		conversation: {
			object: "conversation",
			id: params.id ?? "",
			brand_id: "",
			inbox_id: null,
			channel,
			subject: listed?.subject ?? "Question about my booking",
			contact: listed?.contact ?? "guest@example.com",
			status: "open",
			unread: false,
			messages: 1,
			drafts: 0,
			snippet: listed?.snippet ?? null,
			last_message_at: at,
			last_inbound_at: at,
			last_reply_at: null,
			replied_by: null,
			resolved_at: null,
			created_at: at,
			assignee: null,
			tags: [],
			priority: "normal",
			snoozed_until: null,
			first_reply_at: null,
			sla: { reply_due_at: null, resolve_due_at: null, breached: [] },
			csat: null,
			held: false,
			held_at: null,
			has_more: false,
			before: null,
			...(isChat
				? {
						visitor: {
							name: listed?.contact ?? "Visitor",
							email: null,
							page_url: null,
							seen_at: null,
							verified: false,
							user_id: null,
							attributes: null,
							context: null,
						},
					}
				: {}),
			timeline: isChat
				? [
						{
							type: "chat",
							id: "sketch",
							at,
							author: {
								type: "visitor",
								id: null,
								name: listed?.contact ?? "Visitor",
							},
							text: listed?.snippet ?? "Hello, I had a quick question.",
							files: [],
							via: "widget",
							sent_by: null,
							emailed_at: null,
							delivery: null,
						},
					]
				: [
						{
							type: "inbound",
							id: "sketch",
							at,
							unread: false,
							from: listed?.contact ?? "guest@example.com",
							to: ["support@example.com"],
							cc: [],
							reply_to: [],
							subject: listed?.subject ?? "Question",
							message_id: null,
							text: "Hello, I wanted to ask about my booking for next week.",
							new_text: "Hello, I wanted to ask about my booking for next week.",
							quoted: false,
							attachments: [],
							spam: false,
							verdicts: {
								spam: "PASS",
								virus: "PASS",
								spf: "PASS",
								dkim: "PASS",
								dmarc: "PASS",
							},
							flags: null,
							held: false,
						},
					],
		},
		compose: { from: null, to: [], subject: "", fixed_from: false },
		inbox: null,
		brand: null,
		activity: [],
		me: "",
		people: [],
		saved: [],
		articles: [],
		ai: { configured: false, copilot: false, auto_mode: "off", runs: [] },
		variables: [],
		workflow: { tags: [], undo_seconds: 0, signature: false, sla: false },
		contact: null,
	};
	return (
		<Sketch data={data}>
			<ConversationPage />
		</Sketch>
	);
}

function ConversationPage() {
	const { data: loaded, search } = usePage(Route);
	const find = useMemo(
		() => (search.q ? { q: search.q, message: search.m } : null),
		[search.q, search.m],
	);
	const router = useRouter();
	const sketching = useSketching();
	const id = loaded.conversation.id;
	// Going back to the list with it unread: loading it once more would mark it read.
	const leaving = useRef(false);
	const reload = useCallback(async () => {
		if (!leaving.current) await router.invalidate();
	}, [router]);
	const [data, save] = useOptimisticState(loaded, withChange, reload);
	const isChat =
		data.conversation.channel === "chat" ||
		data.conversation.channel === "whatsapp" ||
		data.conversation.channel === "telegram";
	useOpened(
		"conversation-page",
		useMemo(() => ({ ...loaded, id, activity: [] }), [loaded, id]),
	);
	// It was loaded ahead, unread: now it's open.
	const unread = !sketching && loaded.conversation.unread;
	useEffect(() => {
		if (unread) void reload();
	}, [unread, reload]);
	const { viewers, setTyping } = useInboxLive({
		viewing: id,
		onChange: (events) => {
			const about = events.filter(
				(ev) =>
					(ev.conversation_id ? ev.conversation_id === id : ev.kind !== "bulk") &&
					// Live chat lines stream straight into ChatThread over its room WebSocket;
					// skip full route loader reloads on every message sent or received.
					!(isChat && (ev.kind === "reply" || ev.kind === "message")),
			);
			if (about.length) void reload();
		},
	});
	const runTriage = useTriage({
		save,
		people: data.people,
		onWritten: () => {},
	});
	const back = () => {
		leaving.current = true;
		void router.navigate({ to: "/received", search: (find && readOrder()?.search) ?? {} });
	};
	return (
		<ConversationPane
			data={data}
			viewers={viewers}
			find={find}
			onReload={reload}
			onTriage={async (rows, patch, o) => {
				if (patch.read === false) leaving.current = true;
				const saved = await runTriage(rows, patch, o);
				if (patch.read === false) {
					if (saved) back();
					else leaving.current = false;
				}
				return saved;
			}}
			onMessageUnread={back}
			onTypingChange={(on) => setTyping(id, on)}
		/>
	);
}
