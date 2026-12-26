import { describe, expect, it } from "vitest";
import accountSecuritySrc from "@/components/account-security.tsx?raw";
import aiAnswerSrc from "@/components/ai-answer.tsx?raw";
import aiTestsCardSrc from "@/components/ai-tests-card.tsx?raw";
import apiDrawerSrc from "@/components/api-drawer.tsx?raw";
import archiveCardSrc from "@/components/archive-card.tsx?raw";
import awsCostsSrc from "@/components/aws-costs.tsx?raw";
import awsUserCardSrc from "@/components/aws-user-card.tsx?raw";
import chatThreadSrc from "@/components/chat-thread.tsx?raw";
import collabSrc from "@/components/collab.tsx?raw";
import contactNotesSrc from "@/components/contact-notes.tsx?raw";
import contactTimelineSrc from "@/components/contact-timeline.tsx?raw";
import guidesSrc from "@/components/developers/guides.tsx?raw";
import emailBuilderSrc from "@/components/email-builder.tsx?raw";
import errorTrackingCardSrc from "@/components/error-tracking-card.tsx?raw";
import conversationPaneSrc from "@/components/inbox/conversation-pane.tsx?raw";
import emailHtmlFrameSrc from "@/components/inbox/email-html-frame.tsx?raw";
import macrosPopoverSrc from "@/components/inbox/macros-popover.tsx?raw";
import savedViewsRailSrc from "@/components/inbox/saved-views-rail.tsx?raw";
import personActionsSrc from "@/components/person-actions.tsx?raw";
import sendingLimitsSrc from "@/components/sending-limits.tsx?raw";
import setupChecklistSrc from "@/components/setup-checklist.tsx?raw";
import teamSrc from "@/components/team.tsx?raw";
import twoFactorChallengeSrc from "@/components/two-factor-challenge.tsx?raw";
import chartSrc from "@/components/ui/chart.tsx?raw";
import updateNoticeSrc from "@/components/update-notice.tsx?raw";
import v3PlatformCardsSrc from "@/components/v3-platform-cards.tsx?raw";
import automationsFnSrc from "@/functions/automations.ts?raw";
import broadcastsFnSrc from "@/functions/broadcasts.ts?raw";
import chatFnSrc from "@/functions/chat.ts?raw";
import emailsFnSrc from "@/functions/emails.ts?raw";
import inboxesFnSrc from "@/functions/inboxes.ts?raw";
import logsFnSrc from "@/functions/logs.ts?raw";
import platformFnSrc from "@/functions/platform.ts?raw";
import receivedFnSrc from "@/functions/received.ts?raw";
import recipientsFnSrc from "@/functions/recipients.ts?raw";
import securityFnSrc from "@/functions/security.ts?raw";
import settingsFnSrc from "@/functions/settings.ts?raw";
import surveysFnSrc from "@/functions/surveys.ts?raw";
import teamFnSrc from "@/functions/team.ts?raw";
import { cleanRich } from "@/lib/email-doc";
import { chipsHtml } from "@/lib/merge-tags";
import { Access, maskDigits, maskHeaders } from "@/lib/permissions";
import { retrying } from "@/server/db/retry";

describe("R5-M1 server functions security, permissions, masking & D1 reliability", () => {
	it("blocks activity:view bypass when id is passed without type in activityFn", () => {
		const viewer = new Access({ role: "member", definition: { all: false, permissions: [] } });
		expect(viewer.can("activity:view")).toBe(false);

		const block = teamFnSrc.slice(teamFnSrc.indexOf("export const activityFn"));
		// Only one thing's history (type and id) skips activity:view; a type alone doesn't.
		expect(block).toContain(
			"const subject = data.type ? { type: data.type, id: data.id } : undefined;",
		);
		expect(block).toContain('if (!subject?.id && !context.access.can("activity:view"))');
		expect(block).not.toContain('if (!data.id && !context.access.can("activity:view"))');
	});

	it("wraps idempotent direct DB writes in retrying() (Checklist #8)", async () => {
		expect(teamFnSrc).toContain('import { retrying } from "@/server/db/retry"');
		expect(teamFnSrc.slice(teamFnSrc.indexOf("export const renameOrganizationFn"))).toContain(
			"await retrying(() =>",
		);
		expect(settingsFnSrc).toContain('import { retrying } from "@/server/db/retry"');
		expect(
			settingsFnSrc.slice(settingsFnSrc.indexOf("export const restoreSuppressionFn")),
		).toContain("await retrying(() =>");
		expect(securityFnSrc).toContain('import { retrying } from "@/server/db/retry"');
		expect(
			securityFnSrc.slice(securityFnSrc.indexOf("export const removePasswordFn")),
		).toContain("await retrying(() =>");

		// Verify retrying recovers from a transient D1 error on an idempotent write.
		let attempts = 0;
		const res = await retrying(async () => {
			attempts++;
			if (attempts === 1) throw new Error("D1_ERROR: internal error; reference = abc123");
			return "ok";
		});
		expect(res).toBe("ok");
		expect(attempts).toBe(2);
	});

	it("masks email headers and scopes replies in getEmailFn", () => {
		const masked = maskHeaders({
			Subject: "Your login code is 482910",
			"X-Otp": "991234",
			From: "hello@example.com",
		});
		expect(masked?.Subject).toBe("Your login code is ••••••");
		expect(masked?.["X-Otp"]).toBe("••••••");
		expect(masked?.From).toBe("hello@example.com");

		const block = emailsFnSrc.slice(
			emailsFnSrc.indexOf("export const getEmailFn"),
			emailsFnSrc.indexOf("export const sendEmailFn"),
		);
		expect(block).toContain("headers: dots ? maskHeaders(headers) : headers");
		expect(block).toContain("inScope(schema.receivedEmails.organization_id, scope)");
	});

	it("masks answers.subject and scopes answers lookup in getReceivedFn", () => {
		const block = receivedFnSrc.slice(
			receivedFnSrc.indexOf("export const getReceivedFn"),
			receivedFnSrc.indexOf("export const replyReceivedFn"),
		);
		expect(block).toContain("inScope(schema.emails.organization_id, scope)");
		expect(block).toContain("dots ? maskDigits(answers.subject) : answers.subject");
	});

	it("masks broadcast reply subjects/snippets, guards checkLinksFn, and makes post-send runBroadcasts best-effort", () => {
		const getBlock = broadcastsFnSrc.slice(
			broadcastsFnSrc.indexOf("export const getBroadcastFn"),
			broadcastsFnSrc.indexOf("export const emailLogo"),
		);
		expect(getBlock).toContain("subject: maskDigits(l.subject)");
		expect(getBlock).toContain("snippet: l.snippet");
		expect(getBlock).toContain("maskDigits(l.snippet)");

		const sendBlock = broadcastsFnSrc.slice(
			broadcastsFnSrc.indexOf("export const sendBroadcastFn"),
			broadcastsFnSrc.indexOf("export const resendBroadcastFn"),
		);
		expect(sendBlock).toContain("runBroadcasts(Date.now(), row.id).catch(");

		const checkBlock = broadcastsFnSrc.slice(
			broadcastsFnSrc.indexOf("export const checkLinksFn"),
			broadcastsFnSrc.indexOf("export const pollToSegmentFn"),
		);
		expect(checkBlock).toContain('.middleware([can("broadcasts:edit")])');
		expect(checkBlock).not.toContain(".middleware([orgMiddleware])");
	});

	it("masks chat compose.subject and chunks dynamic inArray queries in inboxes.ts", () => {
		expect(inboxesFnSrc).toContain("function chunkIds<T>(items: readonly T[], size = 90)");

		const convBlock = inboxesFnSrc.slice(
			inboxesFnSrc.indexOf("export const getConversationFn"),
			inboxesFnSrc.indexOf("async function contactOf"),
		);
		expect(convBlock).toContain("actor.masked");
		expect(convBlock).toContain('maskDigits(meta.subject ?? "")');
		expect(convBlock).toContain("for (const part of chunkIds(actor.brands))");

		const listBlock = inboxesFnSrc.slice(
			inboxesFnSrc.indexOf("export const listInboxesFn"),
			inboxesFnSrc.indexOf("export const getInboxFn"),
		);
		expect(listBlock).toContain("const idParts = chunkIds(inboxes.map((i) => i.id));");
		expect(listBlock).toContain("const brandParts = chunkIds(actor.brands);");
		expect(listBlock).not.toContain("inArray(schema.inboxCredentials.inbox_id, ids)");
		expect(listBlock).not.toContain("inArray(schema.conversations.inbox_id, ids)");
		expect(listBlock).not.toContain("inArray(schema.chatWidgets.inbox_id, ids)");
	});

	it("validates domainId org ownership in createKeyFn and inputs in restoreSuppressionFn", () => {
		const keyBlock = settingsFnSrc.slice(
			settingsFnSrc.indexOf("export const createKeyFn"),
			settingsFnSrc.indexOf("export const deleteKeyFn"),
		);
		expect(keyBlock).toContain('if (data.permission === "sending" && data.domainId)');
		expect(keyBlock).toContain("await domainBrand(context.organizationId, data.domainId)");

		const restoreBlock = settingsFnSrc.slice(
			settingsFnSrc.indexOf("export const restoreSuppressionFn"),
			settingsFnSrc.indexOf("export const listUnsubscribesFn"),
		);
		expect(restoreBlock).toContain("address: z.string().trim().min(1).max(320)");
		expect(restoreBlock).toContain("created_at: z.string().min(1).max(64)");
	});

	it("enforces contacts:import on importContactsBundleFn", () => {
		const editorOnly = new Access({
			role: "custom",
			definition: { all: false, permissions: ["contacts:edit"] },
		});
		expect(editorOnly.can("contacts:edit")).toBe(true);
		expect(editorOnly.can("contacts:import")).toBe(false);

		const block = platformFnSrc.slice(
			platformFnSrc.indexOf("export const importContactsBundleFn"),
			platformFnSrc.indexOf("export const importHelpArticlesBundleFn"),
		);
		expect(block).toContain('.middleware([can("contacts:import")])');
	});

	it("masks email subjects in automationRunFn and responses in surveyPageFn", () => {
		const runBlock = automationsFnSrc.slice(
			automationsFnSrc.indexOf("export const automationRunFn"),
			automationsFnSrc.indexOf("export const deleteAutomationFn"),
		);
		expect(runBlock).toContain("if (!context.masked) return path;");
		expect(runBlock).toContain("maskDigits(s.email.subject)");

		const surveyBlock = surveysFnSrc.slice(
			surveysFnSrc.indexOf("export const surveyPageFn"),
			surveysFnSrc.indexOf("const surveyFields"),
		);
		expect(surveyBlock).toContain("context.masked");
		expect(surveyBlock).toContain("maskDigits(r.comment)");
		expect(surveyBlock).toContain("maskDigits(r.email)");
		expect(maskDigits("My card ending 4242 failed")).toBe("My card ending •••• failed");
	});

	it("chunks accessLogFn user lookups past 90, scopes getLogFn apiKeys, and returns 422 on invalid chat base64", () => {
		const accessBlock = recipientsFnSrc.slice(
			recipientsFnSrc.indexOf("export const accessLogFn"),
		);
		expect(accessBlock).toContain("for (let i = 0; i < ids.length; i += 90)");
		expect(accessBlock).not.toContain("ids.slice(0, 90)");

		const logBlock = logsFnSrc.slice(logsFnSrc.indexOf("export const getLogFn"));
		expect(logBlock).toContain("eq(schema.apiKeys.organization_id, context.organizationId)");
		// A call with the organization's key may have sent for one of its brands.
		expect(logBlock).toMatch(
			/inScope\(schema\.emails\.organization_id, \{\s*org: context\.organizationId,?\s*\}\)/,
		);

		const chatBlock = chatFnSrc.slice(
			chatFnSrc.indexOf("export const sendChatFileFn"),
			chatFnSrc.indexOf("export const retryChatDeliveryFn"),
		);
		expect(chatBlock).toContain(
			'throw new Response("file: invalid base64 data", { status: 422 })',
		);
	});
});

describe("R5-M1 UI components XSS, URL safety, rel, stale state & double-submit reliability", () => {
	it("sanitizes stored HTML with cleanRich() before innerHTML in email-builder.tsx and blocks unsafe image URLs", () => {
		const payload =
			'<p>Hello {{{FIRST_NAME}}}</p><img src=x onerror="alert(1)"><script>evil()</script><a href="javascript:alert(2)">click</a>';
		const cleaned = chipsHtml(cleanRich(payload));
		expect(cleaned).not.toContain("<script");
		expect(cleaned).not.toContain("onerror");
		expect(cleaned).not.toContain("javascript:");
		expect(cleaned).toContain('data-key="FIRST_NAME"');

		expect(emailBuilderSrc).toContain("el.innerHTML = chipsHtml(cleanRich(html), variables);");
		expect(emailBuilderSrc).not.toContain("el.innerHTML = chipsHtml(html, variables);");
		expect(emailBuilderSrc).toContain("/^data:image\\/(png|jpe?g|gif|webp);base64,/i");
	});

	it("sanitizes CSS identifiers and color values in ChartStyle", () => {
		expect(chartSrc).toContain("const SAFE_CSS_IDENT = /[^a-zA-Z0-9_-]/g");
		expect(chartSrc).toContain("const SAFE_CSS_VALUE = /[{}<>");
		expect(chartSrc).toContain(
			"if (!safeKey || !color || SAFE_CSS_VALUE.test(color)) return null",
		);
	});

	it("enforces rel=noopener noreferrer on all audited target=_blank anchors", () => {
		const files: [string, string][] = [
			["ai-answer.tsx", aiAnswerSrc],
			["api-drawer.tsx", apiDrawerSrc],
			["aws-costs.tsx", awsCostsSrc],
			["aws-user-card.tsx", awsUserCardSrc],
			["chat-thread.tsx", chatThreadSrc],
			["developers/guides.tsx", guidesSrc],
			["email-builder.tsx", emailBuilderSrc],
			["error-tracking-card.tsx", errorTrackingCardSrc],
			["inbox/conversation-pane.tsx", conversationPaneSrc],
			["setup-checklist.tsx", setupChecklistSrc],
			["update-notice.tsx", updateNoticeSrc],
			["v3-platform-cards.tsx", v3PlatformCardsSrc],
		];
		for (const [name, src] of files) {
			for (const m of src.matchAll(/<a\b[^>]*target="_blank"[^>]*>/gs)) {
				expect(m[0], `${name}: ${m[0]}`).toContain("noopener");
				expect(m[0], `${name}: ${m[0]}`).toContain("noreferrer");
			}
		}
	});

	it("validates dynamic external/download URLs against javascript:/data: injection", () => {
		expect(chatThreadSrc).toContain("const safeAssetUrl =");
		expect(conversationPaneSrc).toContain("const safeUrl =");
		expect(archiveCardSrc).toContain("const safeDownloadUrl =");
		expect(updateNoticeSrc).toContain("const safeExternalUrl =");
		expect(setupChecklistSrc).toContain('if (action.kind === "url") {\n\t\tconst safeUrl =');
		expect(guidesSrc).toContain(
			"href={/^https?:\\/\\//i.test(href.trim()) ? href.trim() : undefined}",
		);
	});

	it("awaits errorMessage() in all toast.error calls (never passes a Promise)", () => {
		for (const [name, src] of [
			["contact-notes.tsx", contactNotesSrc],
			["sending-limits.tsx", sendingLimitsSrc],
			["archive-card.tsx", archiveCardSrc],
		] as const) {
			expect(src, name).not.toMatch(/toast\.error\(\s*errorMessage\(/);
		}
	});

	it("resets stale state when switching conversation, brand, contact, or email html", () => {
		// PersonActions resets cached options on conversationId change with sequence guard.
		expect(personActionsSrc).toContain("setOptions(null);");
		expect(personActionsSrc).toContain("[conversationId]");
		expect(personActionsSrc).toContain("if (reqSeq.current === seq)");

		// MacrosPopover resets cached macros on brandId/inboxId change with sequence guard.
		expect(macrosPopoverSrc).toContain("setMacros(null);");
		expect(macrosPopoverSrc).toContain("[brandId, inboxId]");
		expect(macrosPopoverSrc).toContain("if (loadSeq.current === seq)");

		// EmailHtmlFrame resets showImages and height when html changes.
		expect(emailHtmlFrameSrc).toContain("setShowImages(false);");
		expect(emailHtmlFrameSrc).toContain("[html, compact]");

		// ContactTimeline resets older/next when page or brand changes.
		expect(contactTimelineSrc).toContain("setOlder([]);");
		expect(contactTimelineSrc).toContain("setNext(page.next);");
		expect(contactTimelineSrc).toContain("[page, brand]");

		// ContactNotesCard resets draft fields when contactId or brand changes.
		expect(contactNotesSrc).toContain("[brand, contactId, me]");
		expect(contactNotesSrc).toContain("Number.isNaN(parsed.getTime())");
	});

	it("guards critical mutations with try/finally and double-submit prevention", () => {
		expect(twoFactorChallengeSrc).toContain("} finally {\n\t\t\tsetBusy(false);");
		expect(setupChecklistSrc).toContain(
			'if (busy || (action.kind !== "run" && action.kind !== "test")) return;',
		);
		expect(setupChecklistSrc).toContain("} finally {\n\t\t\tsetBusy(null);");
		expect(collabSrc).toContain(
			"const [actionBusy, setActionBusy] = useState<string | null>(null);",
		);
		expect(macrosPopoverSrc).toContain(
			"const [deleting, setDeleting] = useState<string | null>(null);",
		);
		expect(savedViewsRailSrc).toContain(
			"const [deleting, setDeleting] = useState<string | null>(null);",
		);
		expect(chatThreadSrc).toContain("const retryingLines = useRef<Set<string>>(new Set());");
		expect(conversationPaneSrc).toContain("const [rowBusy, setRowBusy] = useState(false);");
		expect(accountSecuritySrc).toContain("if (busy) return;");
		expect(aiTestsCardSrc).toContain("if (busy) return;");
		expect(teamSrc).toContain("if (busy) return;");
	});
});
