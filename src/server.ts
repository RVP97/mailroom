import { AsyncLocalStorage } from "node:async_hooks";
import { instrumentDurableObjectWithSentry, withSentry } from "@sentry/cloudflare";
import handler from "@tanstack/react-start/server-entry";
import { handleOfPath, isAppSectionPath } from "./lib/org-path";
import { ChatRoom as ChatRoomObject } from "./server/chat-room";
import { Dispatcher as DispatcherObject } from "./server/dispatcher";
import { sentryOptions } from "./server/sentry";

export const Dispatcher = instrumentDurableObjectWithSentry(
	(env: Env) => sentryOptions(env) ?? {},
	DispatcherObject,
);

export const ChatRoom = instrumentDurableObjectWithSentry(
	(env: Env) => sentryOptions(env) ?? {},
	ChatRoomObject,
);

/** The organization handle the requested address names, for the router's links on the server. */
const requestHandle = new AsyncLocalStorage<string | undefined>();
(globalThis as { __requestHandle?: () => string | undefined }).__requestHandle = () =>
	requestHandle.getStore();

const SECURITY_HEADERS: Record<string, string> = {
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"X-Frame-Options": "DENY",
	"Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

/** Common vulnerability-scanner probes: answer 404 immediately before TanStack Start SSR. */
const SCANNER_PATH =
	/^\/(?:\.env(?:[./]|$)|\.git(?:\/|$)|\.svn(?:\/|$)|\.aws(?:\/|$)|\.vscode(?:\/|$)|\.hg(?:\/|$)|\.DS_Store$|wp-login\.php$|wp-admin(?:\/|$)|wp-includes(?:\/|$)|xmlrpc\.php$|actuator(?:\/|$)|telescope(?:\/|$)|server-status$|secrets\.json$|credentials\.json$|terraform\.tfstate$)/i;

function secured(res: Response) {
	if (res.status === 101) return res;
	const out = new Response(res.body, res);
	for (const [k, v] of Object.entries(SECURITY_HEADERS))
		if (!out.headers.has(k)) out.headers.set(k, v);
	return out;
}

/**
 * The pages a reader of an email can land on, on Mailroom's address and on each domain's own
 * host (src/server/public-host.ts); null for any other path.
 */
async function publicPage(request: Request, url: URL): Promise<Response | null> {
	// Each domain's brand logo, which inboxes fetch from its BIMI record.
	const bimi = /^\/bimi\/([a-z0-9.-]+)\.svg$/.exec(url.pathname);
	if (bimi?.[1] && (request.method === "GET" || request.method === "HEAD")) {
		const { bimiLogo } = await import("./server/provision");
		const svg = await bimiLogo(bimi[1]);
		if (!svg) return secured(new Response("Not found", { status: 404 }));
		return secured(
			new Response(request.method === "HEAD" ? null : svg, {
				headers: {
					"content-type": "image/svg+xml",
					"cache-control": "public, max-age=3600",
					"access-control-allow-origin": "*",
					"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
				},
			}),
		);
	}
	// The same logos as PNG, for emails (mail apps don't show SVG): drawn once, then cached.
	const png = /^\/(bimi|logos)\/([A-Za-z0-9_.-]{1,100})\.png$/.exec(url.pathname);
	if (png?.[1] && png[2] && (request.method === "GET" || request.method === "HEAD")) {
		const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
		const key = new Request(url.toString());
		const hit = await cache?.match(key).catch(() => undefined);
		if (hit) return request.method === "HEAD" ? new Response(null, hit) : hit;
		const { logoPng } = await import("./server/org-logos");
		const image = await logoPng(png[1] as "bimi" | "logos", png[2]);
		if (!image) return secured(new Response("Not found", { status: 404 }));
		const res = secured(
			new Response(image, {
				headers: {
					"content-type": "image/png",
					"cache-control": url.searchParams.has("v")
						? "public, max-age=31536000, immutable"
						: "public, max-age=3600",
					"access-control-allow-origin": "*",
					"content-security-policy": "default-src 'none'",
				},
			}),
		);
		await cache?.put(key, res.clone()).catch(() => {});
		return request.method === "HEAD" ? new Response(null, res) : res;
	}
	// Each organization's own logo (the switcher's), uploaded in Settings.
	const logo = /^\/logos\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);
	if (logo?.[1] && (request.method === "GET" || request.method === "HEAD")) {
		const { orgLogoImage } = await import("./server/org-logos");
		const image = await orgLogoImage(logo[1]);
		if (!image) return secured(new Response("Not found", { status: 404 }));
		return secured(
			new Response(request.method === "HEAD" ? null : image.bytes, {
				headers: {
					"content-type": image.type,
					// Its URL changes with each new logo (?v=), so it can be kept long.
					"cache-control": url.searchParams.has("v")
						? "private, max-age=31536000, immutable"
						: "private, max-age=60",
					"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
				},
			}),
		);
	}
	// The rating survey sent after a conversation is resolved (src/server/inbox-workflow.ts).
	if (
		url.pathname.startsWith("/rate/") &&
		(request.method === "GET" || request.method === "POST")
	) {
		const { handleRate } = await import("./server/inbox-workflow");
		return secured(await handleRate(request));
	}
	// Images in emails, uploaded in the email editor (src/server/media.ts).
	if (
		url.pathname.startsWith("/media/") &&
		(request.method === "GET" || request.method === "HEAD")
	) {
		const { serveMedia } = await import("./server/media");
		return secured(await serveMedia(url.pathname, request.method === "HEAD"));
	}
	// Public sign-up forms: a website's newsletter box, and the confirmation link.
	if (url.pathname.startsWith("/subscribe/")) {
		const { handleSubscribe } = await import("./server/signup-forms");
		return secured(await handleSubscribe(request));
	}
	// Newsletters' public archives and every broadcast's web version (src/server/newsletters.ts).
	if (url.pathname.startsWith("/n/") || url.pathname.startsWith("/view/")) {
		const { handleNewsletterPage } = await import("./server/newsletters");
		return secured(await handleNewsletterPage(request));
	}
	// Each brand's help center (src/server/help-center.ts).
	if (url.pathname.startsWith("/help/")) {
		const { handleHelpPage } = await import("./server/help-center");
		return secured(await handleHelpPage(request));
	}
	// Standalone public changelog timeline, RSS feed & reactions (src/server/changelog-public.ts).
	if (url.pathname.startsWith("/changelog/")) {
		const { handleChangelogPage } = await import("./server/changelog-public");
		return secured(await handleChangelogPage(request));
	}
	// Public Status Page, JSON API & RSS feed (src/server/status-page.ts).
	if (url.pathname.startsWith("/status/")) {
		const { handleStatusPage } = await import("./server/status-page");
		return secured(await handleStatusPage(request));
	}
	// B2B Customer Support Portal (src/server/portal.ts).
	if (url.pathname.startsWith("/portal/")) {
		const { handlePortalPage } = await import("./server/portal");
		return secured(await handlePortalPage(request));
	}
	// Surveys: a website's link, an email's answer links (src/server/surveys.ts).
	if (url.pathname.startsWith("/s/") && (request.method === "GET" || request.method === "POST")) {
		const { handleSurveyPage } = await import("./server/surveys");
		return secured(await handleSurveyPage(request));
	}
	// A subscriber's referral link (src/server/referrals.ts).
	const referral = /^\/r\/([A-Za-z0-9]{1,32})$/.exec(url.pathname);
	if (referral?.[1] && request.method === "GET") {
		const { handleReferral } = await import("./server/referrals");
		return secured(await handleReferral(referral[1]));
	}
	// A subscriber's own referral page: their count and rewards (signed, for them only).
	const mine = /^\/r\/([A-Za-z0-9]{1,32})\/me\/([A-Za-z0-9_-]{10,40})$/.exec(url.pathname);
	if (mine?.[1] && mine[2] && request.method === "GET") {
		const { handleReferralPage } = await import("./server/referrals");
		return secured(await handleReferralPage(mine[1], mine[2]));
	}
	// An answer to a poll in a broadcast (src/server/polls.ts).
	if (url.pathname.startsWith("/poll/") && request.method === "GET") {
		const { handlePoll } = await import("./server/polls");
		return secured(await handlePoll(request));
	}
	// One-click unsubscribe from an email sent with an unsubscribe group.
	if (url.pathname === "/unsubscribe") {
		const { handleUnsubscribePage } = await import("./server/unsubscribes");
		return secured(await handleUnsubscribePage(request));
	}
	return null;
}

// Sentry (src/server/sentry.ts) sees what each handler throws.
export default withSentry(sentryOptions, {
	async fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);
		// Lightweight liveness probe for uptime monitors (no D1, no SSR).
		if (url.pathname === "/health" && (request.method === "GET" || request.method === "HEAD"))
			return secured(
				new Response(request.method === "HEAD" ? null : "ok", {
					headers: {
						"content-type": "text/plain; charset=utf-8",
						"cache-control": "no-store",
					},
				}),
			);
		if (SCANNER_PATH.test(url.pathname))
			return secured(new Response("Not found", { status: 404 }));
		// Opens and clicks (src/server/tracking.ts), here and on each domain's links.<domain>.
		if (/^\/[co]\//.test(url.pathname)) {
			const { handleTracking } = await import("./server/tracking");
			return secured(await handleTracking(request, ctx));
		}
		// A domain's own host (any other hostname routed here: links.<domain>, track.<domain>…)
		// serves its readers' pages and nothing else, never the dashboard on someone's domain.
		if (
			url.hostname !== new URL(env.BETTER_AUTH_URL).hostname &&
			!url.hostname.endsWith(".workers.dev") &&
			url.hostname !== "localhost"
		) {
			const { PUBLIC_PATH, inPublicScope, scopeForHost } = await import(
				"./server/public-host"
			);
			const own =
				url.pathname === "/" || PUBLIC_PATH.test(url.pathname)
					? await scopeForHost(url.hostname)
					: null;
			if (!own) return new Response("Not found", { status: 404 });
			if (url.pathname === "/") {
				const { hostHome } = await import("./server/newsletters");
				return secured(await inPublicScope(own, () => hostHome(own)));
			}
			const page = await inPublicScope(own, () => publicPage(request, url));
			return page ?? new Response("Not found", { status: 404 });
		}
		// The MCP server and its OAuth endpoints (the consent page is an app route).
		const { isOAuthPath, REGISTER_PATH } = await import("./server/mcp/paths");
		if (isOAuthPath(url.pathname)) {
			if (url.pathname === REGISTER_PATH) {
				// Anyone may register a client (each is stored): limited per address.
				const { limitIp } = await import("./server/rate-limit");
				try {
					await limitIp(request);
				} catch {
					return new Response("Too many requests", { status: 429 });
				}
			}
			const { handleOAuth } = await import("./server/mcp/oauth");
			return secured(await handleOAuth(request, env, ctx));
		}
		// The public API (Resend-compatible), outside TanStack: no cookies, its own errors.
		if (url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/")) {
			const { handleApi } = await import("./server/api");
			return secured(await handleApi(request));
		}
		// Website chat: the widget's script and endpoints (CORS, by its websites), and the
		// dashboard's live connection to a chat (src/server/chat-public.ts).
		if (url.pathname.startsWith("/chat/")) {
			const { handleChat } = await import("./server/chat-public");
			return secured(await handleChat(request));
		}
		if (url.pathname.startsWith("/chat-live/")) {
			const { handleTeamLive } = await import("./server/chat-public");
			return secured(await handleTeamLive(request));
		}
		if (url.pathname === "/inbox-live") {
			const { handleInboxLive } = await import("./server/inbox-live");
			return secured(await handleInboxLive(request));
		}
		// Inbound billing webhooks (Stripe, Polar, Lemon Squeezy) -> sync contacts, companies & events.
		const billingHook = /^\/hooks\/billing\/([A-Za-z0-9_-]{6,64})$/.exec(url.pathname);
		if (billingHook?.[1]) {
			const { handleBillingWebhook } = await import("./server/billing-connectors");
			return secured(await handleBillingWebhook(billingHook[1], request));
		}
		// Inbound GitHub / Linear issue webhooks -> reopen linked conversations when issues close.
		const issueHook = /^\/hooks\/issues\/([A-Za-z0-9_-]{4,64})\/(github|linear)$/.exec(
			url.pathname,
		);
		if (issueHook?.[1] && issueHook[2]) {
			const { handleIssueWebhook } = await import("./server/issue-links");
			return secured(
				await handleIssueWebhook(
					issueHook[1],
					issueHook[2] as "github" | "linear",
					request,
				),
			);
		}
		// Inbound Slack Events API webhook -> two-way replies into Inbox conversations.
		const slackHook = /^\/hooks\/slack\/([A-Za-z0-9_-]{4,64})$/.exec(url.pathname);
		if (slackHook?.[1]) {
			const { handleSlackInboundWebhook } = await import("./server/issue-links");
			return secured(await handleSlackInboundWebhook(slackHook[1], request));
		}
		// Inbound WhatsApp Business Cloud API & Telegram Bot omnichannel webhooks.
		const waHook = /^\/hooks\/whatsapp\/([A-Za-z0-9_-]{4,64})$/.exec(url.pathname);
		if (waHook?.[1]) {
			const { handleWhatsAppWebhook } = await import("./server/omnichannel");
			return secured(await handleWhatsAppWebhook(waHook[1], request));
		}
		const tgHook = /^\/hooks\/telegram\/([A-Za-z0-9_-]{4,64})$/.exec(url.pathname);
		if (tgHook?.[1]) {
			const { handleTelegramWebhook } = await import("./server/omnichannel");
			return secured(await handleTelegramWebhook(tgHook[1], request));
		}
		const page = await publicPage(request, url);
		if (page) return page;
		// A received email's attachment, from the signed link the API gives (src/server/inbound.ts).
		if (
			/^\/inbound\/[^/]+\/[^/]+\/\d+\/[^/]+$/.test(url.pathname) &&
			request.method === "GET"
		) {
			const { serveAttachment } = await import("./server/inbound");
			return secured(await serveAttachment(url.pathname));
		}
		// A file of the long-term archive, from the dashboard's signed link (src/server/archive.ts).
		if (url.pathname.startsWith("/archive-file/") && request.method === "GET") {
			const { serveArchiveLink } = await import("./server/archive");
			return secured(await serveArchiveLink(url.pathname));
		}
		// Google's answer after an admin connects Gmail Postmaster Tools.
		if (url.pathname === "/postmaster/callback" && request.method === "GET") {
			const { handleCallback } = await import("./server/postmaster");
			return secured(await handleCallback(request));
		}
		// SES's events, posted by SNS.
		if (url.pathname === "/webhooks/ses") {
			if (request.method !== "POST")
				return new Response("Method not allowed", { status: 405 });
			const { handleSns } = await import("./server/events");
			let message: unknown;
			try {
				message = JSON.parse(await request.text());
			} catch {
				return new Response("Bad request", { status: 400 });
			}
			const result = await handleSns(message as never);
			const status = result === "invalid" ? 403 : result === "retry" ? 503 : 200;
			return new Response(result, { status });
		}
		// Resend's and Postmark's events, for a brand that sends through one of them.
		const theirs = /^\/webhooks\/(resend|postmark)\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
		if (theirs) {
			const { handleTransportWebhook } = await import("./server/transports");
			return handleTransportWebhook(
				theirs[1] as "resend" | "postmark",
				theirs[2] as string,
				request,
			);
		}
		// An organization page without its organization (/emails: an old link, a bookmark, an
		// email from before handles): the same page in the one the person last used. Signed out,
		// it goes on to sign-in as before, and comes back to this address after.
		const handle = handleOfPath(url.pathname);
		if (!handle && isAppSectionPath(url.pathname)) {
			const { redirectToLastUsed } = await import("./server/org-handles");
			const moved = await redirectToLastUsed(request);
			if (moved) return secured(moved);
		}
		// Reject malformed `/_serverFn/*` requests with 400 before TanStack Start passes them to
		// Seroval (which throws and logs a 500 on plain JSON like `{}`).
		if (url.pathname === "/_serverFn" || url.pathname.startsWith("/_serverFn/")) {
			const { validateServerFnRequest } = await import("./server/server-fn-guard");
			const bad = await validateServerFnRequest(request, url);
			if (bad) return secured(bad);
		}
		// The first paint's links carry the organization this address names (src/router.tsx).
		return secured(await requestHandle.run(handle, () => handler.fetch(request)));
	},
	// DMARC aggregate reports, routed here by Cloudflare Email Routing (server/dmarc-reports.ts).
	async email(message: ForwardableEmailMessage, _env: Env, _ctx: ExecutionContext) {
		const { dmarcReportsAddress, receiveDmarcEmail } = await import("./server/dmarc-reports");
		if (message.to.toLowerCase() !== dmarcReportsAddress()) {
			message.setReject("No such mailbox");
			return;
		}
		await receiveDmarcEmail(message);
	},
	async scheduled(controller: ScheduledController, _env: Env, ctx: ExecutionContext) {
		const { runCron } = await import("./server/cron");
		ctx.waitUntil(runCron(controller.scheduledTime));
	},
} satisfies ExportedHandler<Env>);
