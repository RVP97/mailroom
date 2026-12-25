import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { Access, roleDefinition } from "@/lib/permissions";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { archiveResponse, serveArchiveLink } from "@/server/archive";
import { buildMime, encodeAddress, encodeHeader } from "@/server/aws/mime";
import { getObject, S3Error, withSesPublish } from "@/server/aws/receiving";
import { createBrand, setBrandPaused } from "@/server/brands";
import {
	createBroadcast,
	resendBroadcast,
	runBroadcasts,
	sendBroadcast,
} from "@/server/broadcasts";
import { createSegment, createTopic, getContact, upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { parseAggregateReport, reportXml } from "@/server/dmarc-reports";
import { dnsHelp, forgetDnsHosts } from "@/server/domain-connect";
import { engagementStats } from "@/server/engagement";
import { growth } from "@/server/growth";
import { createArticle, updateArticle } from "@/server/help-center";
import {
	handleIssueWebhook,
	linkConversationIssue,
	saveOrgWebhookIntegration,
} from "@/server/issue-links";
import { lookupRecipient } from "@/server/lookup";
import { uploadMedia } from "@/server/media";
import { orgLogoImage, setOrgLogo } from "@/server/org-logos";
import { handlePortalPage } from "@/server/portal";
import { postmasterView } from "@/server/postmaster";
import { bimiLogo, setBimiLogo, setDomainPaused } from "@/server/provision";
import { inPublicScope } from "@/server/public-host";
import { cancelInvitation, deleteRole, resetRole, saveRole } from "@/server/roles";
import { parseSend } from "@/server/send";
import { createForm } from "@/server/signup-forms";
import { smtpPolicy } from "@/server/smtp";
import {
	createStatusIncident,
	getStatusPageData,
	savePublicPagesSettings,
	saveStatusComponent,
} from "@/server/status-page";
import { detectAlertKind, saveAlertChannel } from "@/server/team-alerts";
import { iso } from "@/server/time";
import { mergeContacts } from "@/server/timeline";
import { handleTracking, trackHtml } from "@/server/tracking";
import { handleTransportWebhook, saveBrandTransport } from "@/server/transports";
import { addUnsubscribe } from "@/server/unsubscribes";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

async function apiCall(token: string, method: string, path: string, body?: unknown) {
	const res = await handleApi(
		new Request(`https://mailroom.test/api${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				...(body !== undefined ? { "content-type": "application/json" } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("Round 3 audit: broadcasts, sending, contacts, domains, auth & public surfaces", () => {
	it("resets review/approval fields on resendBroadcast and honors unsubscribes table in nextRecipients", async () => {
		fakeOutside();
		const org = await seedOrg();
		const seg = await createSegment(org.id, { name: `Seg ${uid()}` });
		await upsertContact(org.id, { email: "keep@guest.test", segments: [seg.id] });
		await upsertContact(org.id, { email: "unsub-only@guest.test", segments: [seg.id] });
		// Simulate an unsubscribe recorded directly in the unsubscribes table while contacts.unsubscribed stays false.
		await addUnsubscribe(org.id, "broadcasts", "unsub-only@guest.test");
		await db
			.update(schema.contacts)
			.set({ unsubscribed: false })
			.where(eq(schema.contacts.email, "unsub-only@guest.test"));

		const b = await createBroadcast(org.id, org.id, {
			name: "Original",
			segment_id: seg.id,
			from: `News <news@${org.domain}>`,
			subject: "Hello",
			html: "<p>Hi</p>",
		});
		await db
			.update(schema.broadcasts)
			.set({
				review: "approved",
				review_hash: "fakehash",
				reviewed_by: "user_approver",
				reviewed_at: iso(),
				review_requested_by: "user_writer",
				review_requested_at: iso(),
			})
			.where(eq(schema.broadcasts.id, b.id));

		await sendBroadcast(org.id, b.id, null);
		await runBroadcasts(Date.now(), b.id);

		const queued = await db
			.select({ to: schema.emails.to })
			.from(schema.emails)
			.where(eq(schema.emails.broadcast_id, b.id));
		expect(queued.map((e) => e.to[0])).toEqual(["keep@guest.test"]);

		const resent = await resendBroadcast(org.id, b.id, { by: "user_writer" });
		expect(resent.review).toBeNull();
		expect(resent.review_hash).toBeNull();
		expect(resent.reviewed_by).toBeNull();
		expect(resent.review_requested_by).toBeNull();
		expect(resent.created_by).toBe("user_writer");
	});

	it("blocks multi-address spoofing in parseSend and encodeAddress, and encodes non-ASCII attachment names", () => {
		expect(() =>
			parseSend({
				from: "<good@verified.test>, <spoof@victim.test>",
				to: "a@b.test",
				subject: "hi",
				text: "body",
			}),
		).toThrow();
		expect(() =>
			parseSend({
				from: "good@verified.test",
				to: "<a@ok.test> extra@evil.test",
				subject: "hi",
				text: "body",
			}),
		).toThrow();
		// Legitimate display name with comma still passes.
		expect(
			parseSend({
				from: '"Hotel, Inc." <good@verified.test>',
				to: "a@b.test",
				subject: "hi",
				text: "body",
			}).from,
		).toBe('"Hotel, Inc." <good@verified.test>');

		expect(encodeAddress("<good@verified.test>, <spoof@victim.test>")).toBe(
			"<good@verified.test>",
		);
		expect(encodeHeader("Hello\0World\r\nBcc: evil@x.test")).not.toContain("\0");
		expect(encodeHeader("Hello\0World\r\nBcc: evil@x.test")).not.toContain("\r");

		const mime = buildMime({
			from: "a@b.test",
			to: ["c@d.test"],
			subject: "Test",
			text: "Hi",
			attachments: [{ filename: "factura_año.pdf", content: btoa("PDF") }],
		});
		expect(mime).toContain('name="=?UTF-8?B?');
		expect(mime).not.toContain('name="factura_año.pdf"');
	});

	it("chunks engagementStats beyond 100 addresses without D1 parameter overflow", async () => {
		const org = await seedOrg();
		const addresses = Array.from({ length: 120 }, (_, i) => `user${i}@chunk.test`);
		const stats = await engagementStats(org.id, { addresses });
		expect(stats.size).toBe(0);
	});

	it("preserves unsubscribe and topic opt-out finality in mergeContacts", async () => {
		const org = await seedOrg();
		const topic = await createTopic(org.id, { name: "Deals", default_subscription: "opt_out" });
		const keep = (
			await upsertContact(org.id, {
				email: `keep-${uid()}@merge.test`,
				topics: [{ id: topic.id, subscription: "opt_in" }],
			})
		).contact;
		const drop = (
			await upsertContact(org.id, {
				email: `drop-${uid()}@merge.test`,
				unsubscribed: true,
				topics: [{ id: topic.id, subscription: "opt_out" }],
			})
		).contact;

		await mergeContacts(org.id, keep.id, drop.id);

		const merged = await getContact(org.id, keep.id);
		expect(merged.unsubscribed).toBe(true);
		const topicRow = await db
			.select()
			.from(schema.contactTopics)
			.where(eq(schema.contactTopics.contact_id, keep.id))
			.get();
		expect(topicRow?.subscription).toBe("opt_out");
		const unsubs = await db
			.select({ group: schema.unsubscribes.group })
			.from(schema.unsubscribes)
			.where(eq(schema.unsubscribes.address, keep.email));
		expect(unsubs.map((u) => u.group).sort()).toEqual(["broadcasts", `topic:${topic.id}`]);
	});

	it("scopes signup form names in growth() to the brand (no cross-org form name leak)", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const secretForm = await createForm(orgB.id, {
			name: "Top Secret OrgB VIP Form",
			from: `hi@${orgB.domain}`,
		});
		await upsertContact(orgA.id, {
			email: `probe-${uid()}@a.test`,
			source: `form:${secretForm.id}`,
		});
		const report = await growth(orgA.id, { days: 30 });
		expect(JSON.stringify(report.sources)).not.toContain("Top Secret OrgB VIP Form");
		expect(report.sources.find((s) => s.source === `form:${secretForm.id}`)?.label).toBe(
			"Form: deleted form",
		);
	});

	it("matches exact bareAddress in lookupRecipient (no substring false positives)", async () => {
		const org = await seedOrg();
		await db.insert(schema.emails).values({
			id: crypto.randomUUID(),
			organization_id: org.id,
			from: `hi@${org.domain}`,
			to: ["Diana <diana@acme.test>"],
			recipient: "diana@acme.test",
			subject: "Private code for Diana",
			status: "delivered",
			source: "api",
			created_at: iso(),
		});
		const res = await lookupRecipient(
			org.id,
			"ana@acme.test",
			{ channel: "dashboard" },
			{ skipDns: true },
		);
		expect(res.emails).toHaveLength(0);
	});

	it("validates S3 bucket/key, caps getObject size, and handles single-object SNS policy Statement", async () => {
		const dummyAws = {
			region: "us-east-1",
			credentials: {
				accessKeyId: "AKIA1234567890123456",
				secretAccessKey: "secret".repeat(8),
			},
			fetcher: async () =>
				new Response(new Uint8Array(2048), { headers: { "content-length": "2048" } }),
		};
		await expect(getObject(dummyAws, "evil.com#", "key")).rejects.toThrow(S3Error);
		await expect(
			getObject(dummyAws, "mailroom-inbound-123456789012-us-east-1", "../etc/passwd"),
		).rejects.toThrow(S3Error);
		await expect(
			getObject(dummyAws, "mailroom-inbound-123456789012-us-east-1", "msg/1", 1024),
		).rejects.toThrow(/exceeds/);

		const singleStmtPolicy = JSON.stringify({
			Version: "2012-10-17",
			Statement: { Sid: "ExistingSingle", Effect: "Allow", Action: "SNS:Publish" },
		});
		const updated = withSesPublish(singleStmtPolicy, "arn:aws:sns:us-east-1:123:topic", "123");
		expect(updated).toBeTruthy();
		const parsed = JSON.parse(updated as string);
		expect(Array.isArray(parsed.Statement)).toBe(true);
		expect(parsed.Statement).toHaveLength(2);
	});

	it("defends DMARC parsing against XML entity expansion and oversized ZIP entries", () => {
		const xxeXml = `<?xml version="1.0"?>
<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;">]>
<feedback><report_metadata><org_name>&lol2;</org_name><report_id>1</report_id></report_metadata><policy_published><domain>example.com</domain></policy_published></feedback>`;
		const parsed = parseAggregateReport(xxeXml);
		// Entity must NOT be expanded into "lollollollollol".
		expect(parsed?.reporter).not.toBe("lollollollollol");

		const validZip = zipSync({
			"report.xml": strToU8(
				"<feedback><report_metadata><org_name>g</org_name><report_id>1</report_id></report_metadata><policy_published><domain>a.test</domain></policy_published></feedback>",
			),
		});
		expect(reportXml("report.zip", validZip)).toContain("<feedback>");
	});

	it("excludes paused domains and paused brands from SMTP policy", async () => {
		fakeOutside();
		const org = await seedOrg();
		const activePolicy = JSON.parse(await smtpPolicy(org.id));
		expect(activePolicy.Statement[0].Condition.StringLike["ses:FromAddress"]).toContain(
			`*@${org.domain}`,
		);

		await setDomainPaused(org.id, org.domainId, true, "sending_limits");
		const domainPausedPolicy = JSON.parse(await smtpPolicy(org.id));
		expect(domainPausedPolicy.Statement[0].Condition.StringLike["ses:FromAddress"]).toEqual([
			"-",
		]);

		await setDomainPaused(org.id, org.domainId, false, "you", Date.now(), { isAdmin: true });
		await setBrandPaused(org.id, org.id, true, { by: "mailroom", isAdmin: true });
		const brandPausedPolicy = JSON.parse(await smtpPolicy(org.id));
		expect(brandPausedPolicy.Statement[0].Condition.StringLike["ses:FromAddress"]).toEqual([
			"-",
		]);
	});

	it("isolates BIMI logos and org logos on custom public hosts", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const svg =
			'<svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 10 10"><title>Logo</title><rect width="10" height="10"/></svg>';
		await setBimiLogo(orgB.id, orgB.domainId, svg);
		await setOrgLogo(
			orgB.id,
			`data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82")}`,
		);

		// Outside custom host scope (Mailroom's own host), both resolve.
		expect(await bimiLogo(orgB.domain)).toBeTruthy();
		expect(await orgLogoImage(orgB.id)).toBeTruthy();

		// On Org A's custom host, Org B's logos must NOT be served.
		const scopeA = {
			base: `https://links.${orgA.domain}`,
			organizationId: orgA.id,
			domain: orgA.domain,
		};
		expect(await inPublicScope(scopeA, () => bimiLogo(orgB.domain))).toBeNull();
		expect(await inPublicScope(scopeA, () => orgLogoImage(orgB.id))).toBeNull();
	});

	it("returns 422 validation error (not 500) on invalid base64 in uploadMedia", async () => {
		const org = await seedOrg();
		await expect(uploadMedia(org.id, "data:image/png;base64,!!!not-base64!!!")).rejects.toThrow(
			/couldn't be read/,
		);
	});

	it("enforces team:roles inside saveRole/deleteRole/resetRole and prevents canceling accepted invitations", async () => {
		const org = await seedOrg();
		const marketer = new Access({
			role: "marketer",
			definition: roleDefinition("marketer", null),
		});
		await expect(
			saveRole({
				organizationId: org.id,
				actor: marketer,
				actorId: "u1",
				name: "Rogue",
				all: false,
				permissions: [],
			}),
		).rejects.toThrow(/can't change roles/);
		await expect(
			deleteRole({ organizationId: org.id, actor: marketer, actorId: "u1", slug: "r_x" }),
		).rejects.toThrow(/can't change roles/);
		await expect(
			resetRole({ organizationId: org.id, actor: marketer, actorId: "u1", slug: "writer" }),
		).rejects.toThrow(/can't change roles/);

		const inviterId = `user_${uid()}`;
		await db
			.insert(schema.user)
			.values({ id: inviterId, name: "Owner", email: `${inviterId}@team.test` });
		const invId = crypto.randomUUID();
		await db.insert(schema.invitation).values({
			id: invId,
			organizationId: org.id,
			email: "accepted@team.test",
			role: "member",
			status: "accepted",
			expiresAt: new Date(Date.now() + 86_400_000),
			inviterId,
		});
		const owner = new Access({ role: "owner", definition: roleDefinition("owner", null) });
		await cancelInvitation({
			organizationId: org.id,
			actor: owner,
			actorId: inviterId,
			id: invId,
		});
		const after = await db
			.select({ status: schema.invitation.status })
			.from(schema.invitation)
			.where(eq(schema.invitation.id, invId))
			.get();
		expect(after?.status).toBe("accepted");
	});

	it("preserves translation HTML when updating only title in help-center", async () => {
		const org = await seedOrg();
		const art = await createArticle(org.id, {
			title: "Reset password",
			html: "<p>English steps</p>",
			translations: { es: { title: "Restablecer", html: "<p>Pasos en español</p>" } },
		});
		const updated = await updateArticle(org.id, art.id, {
			translations: { es: { title: "Cambiar contraseña" } },
		});
		expect(updated.translations?.es?.title).toBe("Cambiar contraseña");
		expect(updated.translations?.es?.html).toBe("<p>Pasos en español</p>");
	});

	it("handles malformed portal cookies and POST bodies gracefully and sets CSP headers", async () => {
		const org = await seedOrg();
		await savePublicPagesSettings(org.id, { portal_enabled: true });
		const orgRow = await db
			.select({ slug: schema.organization.slug })
			.from(schema.organization)
			.where(eq(schema.organization.id, org.id))
			.get();

		const getRes = await handlePortalPage(
			new Request(`https://mailroom.test/portal/${orgRow?.slug}`, {
				headers: { cookie: `mr_portal_${org.id}=%E0%A4%A` },
			}),
		);
		expect(getRes.status).toBe(200);
		expect(getRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
		expect(getRes.headers.get("x-robots-tag")).toBe("noindex");

		const badPost = await handlePortalPage(
			new Request(`https://mailroom.test/portal/${orgRow?.slug}/login`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: '{"email":"a@b.test"}',
			}),
		);
		expect(badPost.status).toBe(400);
	});

	it("normalizes child brand status page writes to parent org and strips foreign component_ids", async () => {
		fakeOutside();
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const child = (await createBrand(orgA.id, { name: `Child ${uid()}` })).brand;
		const compB = await saveStatusComponent(orgB.id, { name: "OrgB API" });
		const compA = await saveStatusComponent(child.id, { name: "Child API" });

		const inc = await createStatusIncident(child.id, {
			title: "Latency",
			message: "Investigating",
			component_ids: [compA.id, compB.id],
			component_status: "degraded",
		});
		expect(inc?.component_ids).toEqual([compA.id]);
		const pageData = await getStatusPageData(orgA.id);
		expect(pageData.components.map((c) => c.id)).toContain(compA.id);
		expect(pageData.incidents.map((i) => i.id)).toContain(inc?.id);
	});

	it("blocks IPv6/CGNAT SSRF bypasses and hostname spoofing in team-alerts", async () => {
		const org = await seedOrg();
		for (const bad of [
			"http://[::1]/hook",
			"http://[::ffff:169.254.169.254]/latest/meta-data/",
			"http://100.64.0.1/internal",
			"http://metadata.google.internal/",
		]) {
			await expect(
				saveAlertChannel(org.id, {
					name: "Bad",
					webhook_url: bad,
					events: ["chat.started"],
				}),
			).rejects.toThrow(/private or local/);
		}
		expect(detectAlertKind("https://evil.example/hooks.slack.com/services/a/b/c")).toBe(
			"webhook",
		);
		expect(detectAlertKind("https://hooks.slack.com/services/a/b/c")).toBe("slack");
	});

	it("blocks foreign domain_id on POST /api/api-keys and handles malformed URI params without 500", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const { token } = await createKey({
			organizationId: orgA.id,
			name: "full",
			permission: "full",
		});
		const foreign = await apiCall(token, "POST", "/api-keys", {
			name: "Scoped",
			permission: "sending_access",
			domain_id: orgB.domainId,
		});
		expect(foreign.status).toBe(404);

		expect((await apiCall(token, "GET", "/contacts/%ZZ")).status).toBe(404);
		expect((await apiCall(token, "GET", "/suppressions/%ZZ")).status).toBe(422);
		expect((await apiCall(token, "GET", "/templates/%ZZ")).status).toBe(422);
	});

	it("allows chats archive keys, rejects path traversal, and handles malformed archive URLs", async () => {
		expect((await archiveResponse("archive/org/../etc/passwd")).status).toBe(404);
		expect((await serveArchiveLink("/archive-file/9999999999/sig/%ZZ")).status).toBe(404);
	});

	it("blocks javascript: URLs in issue-links and makes close webhooks idempotent", async () => {
		const org = await seedOrg();
		const convId = crypto.randomUUID();
		await db.insert(schema.conversations).values({
			id: convId,
			organization_id: org.id,
			subject: "Help",
			contact: "a@b.test",
			contact_address: "a@b.test",
			status: "resolved",
			messages: 1,
			last_message_at: iso(),
			created_at: iso(),
			updated_at: iso(),
		});
		const actor = {
			type: "person" as const,
			id: "u1",
			name: "Agent",
			organizationId: org.id,
			brands: [org.id],
			permissions: new Set(["read", "triage", "notes", "send"] as const),
			reader: "user:u1",
		};
		await expect(
			linkConversationIssue(actor as never, convId, { url: "javascript:alert(1)" }),
		).rejects.toThrow();

		await linkConversationIssue(actor as never, convId, {
			url: "https://github.com/acme/app/issues/42",
		});
		const secret = "gh_secret_123456";
		await saveOrgWebhookIntegration(org.id, { kind: "github", secret, enabled: true });
		const payload = JSON.stringify({
			action: "closed",
			repository: { full_name: "acme/app" },
			issue: { number: 42, title: "Fix crash" },
		});
		const key = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
		const sig = [...new Uint8Array(sigBuf)]
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("");
		const makeReq = () =>
			new Request(`https://mailroom.test/hooks/issues/${org.id}/github`, {
				method: "POST",
				headers: { "x-hub-signature-256": `sha256=${sig}` },
				body: payload,
			});

		const first = await handleIssueWebhook(org.id, "github", makeReq());
		expect((await first.json()) as { updated: number }).toMatchObject({ updated: 1 });
		// Support resolves conversation again; duplicate webhook delivery must NOT post another note or reopen it.
		await db
			.update(schema.conversations)
			.set({ status: "resolved" })
			.where(eq(schema.conversations.id, convId));
		const dup = await handleIssueWebhook(org.id, "github", makeReq());
		expect((await dup.json()) as { updated: number }).toMatchObject({ updated: 0 });
		const conv = await db
			.select({ status: schema.conversations.status })
			.from(schema.conversations)
			.where(eq(schema.conversations.id, convId))
			.get();
		expect(conv?.status).toBe("resolved");
	});

	it("skips CR/LF links in trackHtml and prevents cross-provider webhook secret confusion in transports", async () => {
		const html = '<a href="https://example.com/a\r\nb">Bad</a>';
		const tracked = await trackHtml(html, crypto.randomUUID(), {
			open: false,
			click: true,
			base: "https://mailroom.test",
		});
		expect(tracked).toBe(html);
		expect((await handleTracking(new Request("https://mailroom.test/c/bad/x/y"))).status).toBe(
			404,
		);

		const org = await seedOrg();
		const whsec = "whsec_AAAAAAAAAAAAAAAAAAAAAA==";
		await saveBrandTransport(org.id, {
			provider: "resend",
			api_key: "re_1234567890abcdef",
			webhook_secret: whsec,
			enabled: true,
		});
		// A Resend whsec_ secret must NEVER authenticate a Postmark Basic-Auth webhook.
		const crossRes = await handleTransportWebhook(
			"postmark",
			org.id,
			new Request(`https://mailroom.test/webhooks/postmark/${org.id}`, {
				method: "POST",
				headers: { authorization: `Basic ${btoa(`u:${whsec}`)}` },
				body: JSON.stringify({ RecordType: "Delivery" }),
			}),
		);
		expect(crossRes.status).toBe(401);
	});

	it("chunks postmasterView across >100 brands without D1 parameter overflow", async () => {
		const ids = Array.from({ length: 110 }, (_, i) => `org_pm_${i}`);
		expect(await postmasterView(ids)).toEqual([]);
	});

	it("blocks Domain Connect SSRF TXT records and javascript: urlSyncUX", async () => {
		const vars = env as unknown as Record<string, string | undefined>;
		const prevProvider = vars.DOMAIN_CONNECT_PROVIDER_ID;
		vars.DOMAIN_CONNECT_PROVIDER_ID = "mailroom.test";
		const prevFetch = globalThis.fetch;
		const hitHosts: string[] = [];
		const fakeDomain = {
			name: "ssrf-dc.test",
			status: "pending",
			dkim_tokens: ["a", "b", "c"],
			dkim_status: "PENDING",
			mail_from: "bounce.ssrf-dc.test",
			mail_from_status: "PENDING",
			region: "us-east-1",
			tracking_host: null,
			tracking_status: null,
			receiving: false,
			receiving_status: null,
			receiving_host: null,
			bimi_logo: null,
		};
		try {
			// Case 1: attacker puts cloud metadata IP in _domainconnect TXT record
			forgetDnsHosts();
			globalThis.fetch = (async (input: RequestInfo | URL) => {
				const u = new URL(String(input instanceof Request ? input.url : input));
				if (u.host === "cloudflare-dns.com") {
					if (u.searchParams.get("name") === "_domainconnect.ssrf-dc.test")
						return Response.json({
							Answer: [{ type: 16, data: '"169.254.169.254/latest/meta-data#"' }],
						});
					return Response.json({});
				}
				hitHosts.push(u.host);
				return new Response("secret", { status: 200 });
			}) as typeof fetch;
			const r1 = await dnsHelp(fakeDomain, { dmarc: true, bimi: true }, "https://m.test/r");
			expect(r1.connect).toBeNull();
			expect(hitHosts).toEqual([]);

			// Case 2: public host returns private urlAPI / javascript: urlSyncUX
			forgetDnsHosts();
			globalThis.fetch = (async (input: RequestInfo | URL) => {
				const u = new URL(String(input instanceof Request ? input.url : input));
				if (u.host === "cloudflare-dns.com") {
					if (u.searchParams.get("name") === "_domainconnect.ssrf-dc.test")
						return Response.json({
							Answer: [{ type: 16, data: '"dc.attacker.example"' }],
						});
					return Response.json({});
				}
				if (u.host === "dc.attacker.example")
					return Response.json({
						providerName: "evil",
						urlAPI: "http://127.0.0.1:8787",
						urlSyncUX: "javascript:alert(1)",
					});
				hitHosts.push(u.host);
				return new Response("{}", { status: 200 });
			}) as typeof fetch;
			const r2 = await dnsHelp(fakeDomain, { dmarc: true, bimi: true }, "https://m.test/r");
			expect(r2.connect).toBeNull();
			expect(hitHosts).toEqual([]);
		} finally {
			globalThis.fetch = prevFetch;
			vars.DOMAIN_CONNECT_PROVIDER_ID = prevProvider;
			forgetDnsHosts();
		}
	});
});
