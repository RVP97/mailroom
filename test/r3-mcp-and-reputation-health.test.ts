import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	type BrandReputationInput,
	emptyVolume,
	evaluateBrandReputation,
} from "@/lib/reputation-health";
import { createBrand } from "@/server/brands";
import { db, schema } from "@/server/db";
import { gzipJson } from "@/server/gzip";
import { authenticateInbox, createCredential, createInbox } from "@/server/inboxes";
import { INBOX_TOOLS } from "@/server/mcp/inbox-tools";
import { maskHtml } from "@/server/mcp/kit";
import { handleOAuth, hasRequiredMcpScope } from "@/server/mcp/oauth";
import { buildAgentServer, buildServer } from "@/server/mcp/server";
import { type McpContext, memberships } from "@/server/mcp/tools";
import { getReputationHealth } from "@/server/reputation-health";
import { dayOf, iso } from "@/server/time";
import { fakeOutside, seedOrg, uid } from "./helpers";

const PINNED_NOW = Date.UTC(2026, 5, 15, 14, 0, 0); // 2026-06-15T14:00:00.000Z

async function seedUser(organizationId: string, role: string, extra?: { userId?: string }) {
	const userId = extra?.userId ?? `user_${uid()}`;
	const email = `${userId}@cliente.test`;
	if (!extra?.userId) {
		await db.insert(schema.user).values({ id: userId, name: "Person", email });
	}
	await db.insert(schema.member).values({
		id: `mem_${uid()}`,
		organizationId,
		userId,
		role,
		createdAt: new Date(PINNED_NOW),
	});
	return { userId, email };
}

async function connect(userId: string, email: string, isAdmin = false) {
	const ctx: McpContext = { userId, email, isAdmin, organizations: await memberships(userId) };
	const server = buildServer(ctx);
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "r3-test", version: "1.0.0" });
	await Promise.all([server.connect(a), client.connect(b)]);
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const r = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
			content: { text: string }[];
		};
		const text = r.content[0]?.text ?? "";
		if (r.isError) return { failed: text } as Record<string, unknown> & { failed: string };
		return JSON.parse(text);
	};
	return { client, call };
}

describe("R3 MCP security, isolation, masking, and OAuth hardening", () => {
	it("enforces explicit organization selection in tools-ai, tools-platform, and tools-reputation for multi-org users", async () => {
		const orgA = await seedOrg();
		const orgB = await seedOrg();
		const u = await seedUser(orgA.id, "owner");
		await seedUser(orgB.id, "owner", { userId: u.userId });
		const { call } = await connect(u.userId, u.email);

		for (const tool of [
			"get_ai_settings",
			"list_companies",
			"get_status_page",
			"list_knowledge_sources",
			"get_reputation_health",
		]) {
			const missing = await call(tool, {});
			expect(missing.failed, tool).toMatch(/Name the organization/);

			const unknown = await call(tool, { organization: "nonexistent-org-xyz" });
			expect(unknown.failed, tool).toMatch(/No organization/);
			expect(unknown.failed, tool).not.toMatch(/Something went wrong/);
		}
	});

	it("blocks list_activity bypass, Viewer resolve_comment, AI write tools, and contacts:edit-only bundle imports", async () => {
		const org = await seedOrg();
		const owner = await seedUser(org.id, "owner");
		const viewer = await seedUser(org.id, "member");
		const asOwner = await connect(owner.userId, owner.email);
		const asViewer = await connect(viewer.userId, viewer.email);

		const broadcast = await asOwner.call("save_broadcast", {
			name: "News",
			subject: "Hi",
			from: `hello@${org.domain}`,
			html: "<p>Hello</p>",
		});
		const comment = await asOwner.call("add_comment", {
			type: "broadcast",
			id: broadcast.id,
			body: "Check copy",
		});

		// Viewer CANNOT bypass activity:view by passing an arbitrary id or non-broadcast/template type
		expect((await asViewer.call("list_activity", {})).failed).toMatch(/permission/);
		expect((await asViewer.call("list_activity", { id: "anything" })).failed).toMatch(
			/permission/,
		);
		expect(
			(await asViewer.call("list_activity", { type: "organization", id: org.id })).failed,
		).toMatch(/permission/);
		expect(
			(await asViewer.call("list_activity", { type: "domain", id: org.domainId })).failed,
		).toMatch(/permission/);
		// Viewer CAN read a single broadcast's activity history
		const bcActivity = await asViewer.call("list_activity", {
			type: "broadcast",
			id: broadcast.id,
		});
		expect(bcActivity.failed).toBeUndefined();

		// Viewer CANNOT resolve comments
		expect(
			(await asViewer.call("resolve_comment", { comment: comment.id, resolved: true }))
				.failed,
		).toMatch(/permission/);
		// Owner CAN resolve comments
		expect(
			(await asOwner.call("resolve_comment", { comment: comment.id, resolved: true }))
				.resolved,
		).toBe(true);

		// Viewer CANNOT invoke paid AI draft or copywriter endpoints
		expect(
			(await asViewer.call("ai_draft_reply", { conversation_id: "conv_1" })).failed,
		).toMatch(/permission/);
		expect(
			(
				await asViewer.call("ai_email_copy", {
					mode: "subjects",
					body: "Launch email copy",
				})
			).failed,
		).toMatch(/permission/);

		// Role with ONLY contacts:edit (not contacts:import) CANNOT run import_contacts_bundle
		const editorRole = await asOwner.call("save_role", {
			name: "Contact Editor Only",
			permissions: ["contacts:edit"],
		});
		const editorUser = await seedUser(org.id, editorRole.slug);
		const asEditor = await connect(editorUser.userId, editorUser.email);
		expect(
			(
				await asEditor.call("import_contacts_bundle", {
					content: "email\nalice@example.test\n",
				})
			).failed,
		).toMatch(/permission/);

		// Role with ONLY domains:manage (not owner!) CAN call set_inbound_address (TOOL_NEEDS fix)
		await db
			.update(schema.domains)
			.set({ receiving: true, receiving_status: "active", receiving_host: org.domain })
			.where(eq(schema.domains.id, org.domainId));
		const domRole = await asOwner.call("save_role", {
			name: "Domain Mgr",
			permissions: ["domains:manage"],
		});
		const domUser = await seedUser(org.id, domRole.slug);
		const asDomMgr = await connect(domUser.userId, domUser.email);
		const inboundRes = await asDomMgr.call("set_inbound_address", {
			address: `inbox@${org.domain}`,
		});
		expect(inboundRes.failed).toBeUndefined();

		// Viewer CANNOT call OAuth-bridged triage inbox tools (list_assignees, bulk_update_conversations)
		expect(
			(await asViewer.call("list_assignees", { conversation_id: "conv_x" })).failed,
		).toMatch(/permission/);
		expect(
			(
				await asViewer.call("bulk_update_conversations", {
					ids: ["conv_x"],
					status: "resolved",
				})
			).failed,
		).toMatch(/permission/);
	});

	it("confines agent inbox credentials on start_conversation (send_scope and inboxIds) and supports 'notes' permission update", async () => {
		fakeOutside();
		const org = await seedOrg();
		await db
			.update(schema.domains)
			.set({ receiving: true, receiving_status: "active", receiving_host: org.domain })
			.where(eq(schema.domains.id, org.domainId));
		const inbox1 = await createInbox(org.id, {
			name: "Support",
			local_part: "support",
			domain: org.domain,
			send_block: ["blocked.test"],
		});
		const inbox2 = await createInbox(org.id, {
			name: "Sales",
			local_part: "sales",
			domain: org.domain,
		});

		// Credential with send_scope: "replies" MUST NOT see start_conversation and MUST be rejected if invoked directly
		const replyOnly = await createCredential(inbox1, {
			name: "Reply Bot",
			permissions: ["read", "send"],
			send_scope: "replies",
			scope: "inbox",
		});
		const replyActor = await authenticateInbox(`Bearer ${replyOnly.token}`);
		if (!replyActor) throw new Error("Expected replyActor");
		const agentServer = buildAgentServer(replyActor, inbox1.address);
		const [a, b] = InMemoryTransport.createLinkedPair();
		const agentClient = new Client({ name: "agent", version: "1.0.0" });
		await Promise.all([agentServer.connect(a), agentClient.connect(b)]);
		const agentTools = (await agentClient.listTools()).tools.map((t) => t.name);
		expect(agentTools).not.toContain("start_conversation");

		const startTool = INBOX_TOOLS.find((t) => t.name === "start_conversation");
		if (!startTool) throw new Error("Expected start_conversation tool");
		await expect(
			startTool.run(
				{
					from: `support@${org.domain}`,
					to: "stranger@external.test",
					subject: "Cold email",
					text: "Hello",
				},
				replyActor,
			),
		).rejects.toThrow(/send_scope/);

		// Multi-inbox credential MUST specify inbox (cannot omit to bypass inbox send_block)
		const multiCred = await createCredential(inbox1, {
			name: "Multi Bot",
			permissions: ["read", "send"],
			send_scope: "anyone",
			scope: "inboxes",
			inbox_ids: [inbox2.id],
		});
		const multiActor = await authenticateInbox(`Bearer ${multiCred.token}`);
		if (!multiActor) throw new Error("Expected multiActor");
		await expect(
			startTool.run(
				{
					from: `support@${org.domain}`,
					to: "person@external.test",
					subject: "Hi",
					text: "Body",
				},
				multiActor,
			),
		).rejects.toThrow(/specify one of the inboxes/);

		// Single-inbox credential with send_scope: "anyone" auto-binds its inbox and enforces send_block
		const singleCred = await createCredential(inbox1, {
			name: "Single Bot",
			permissions: ["read", "send"],
			send_scope: "anyone",
			scope: "inbox",
		});
		const singleActor = await authenticateInbox(`Bearer ${singleCred.token}`);
		if (!singleActor) throw new Error("Expected singleActor");
		await expect(
			startTool.run(
				{
					from: `support@${org.domain}`,
					to: "victim@blocked.test",
					subject: "Hi",
					text: "Body",
				},
				singleActor,
			),
		).rejects.toThrow(/send block list/);

		// Owner CAN grant 'notes' permission via update_inbox_credential
		const owner = await seedUser(org.id, "owner");
		const asOwner = await connect(owner.userId, owner.email);
		const updatedCred = await asOwner.call("update_inbox_credential", {
			inbox: inbox1.id,
			credential: replyOnly.credential.id,
			permissions: ["read", "notes", "draft"],
		});
		expect(updatedCred.failed).toBeUndefined();
		expect(updatedCred.permissions).toContain("notes");
	});

	it("blocks SSRF, unsafe URL schemes, and CRLF header injection across MCP tools", async () => {
		const org = await seedOrg();
		const owner = await seedUser(org.id, "owner");
		const { call } = await connect(owner.userId, owner.email);

		// Webhook SSRF & non-HTTPS
		for (const badUrl of [
			"http://127.0.0.1/hook",
			"https://169.254.169.254/latest/meta-data",
			"https://localhost/hook",
			"http://example.com/hook",
		]) {
			const res = await call("create_webhook", { url: badUrl });
			expect(res.failed, badUrl).toBeTruthy();
		}

		// AI base_url SSRF
		expect(
			(
				await call("save_ai_settings", {
					provider: "compatible",
					base_url: "https://127.0.0.1:8080/v1",
				})
			).failed,
		).toMatch(/private|loopback|https/i);

		// Newsletter rss_url SSRF
		expect(
			(
				await call("save_newsletter", {
					name: "Evil RSS",
					rss_url: "http://169.254.169.254/feed.xml",
				})
			).failed,
		).toMatch(/private|loopback/i);

		// Sign-up form redirect_url javascript: scheme
		expect(
			(
				await call("save_signup_form", {
					name: "XSS Form",
					from: `news@${org.domain}`,
					redirect_url: "javascript:alert(1)",
				})
			).failed,
		).toMatch(/http/);

		// AI action CRLF in header & private URL
		expect(
			(
				await call("save_ai_action", {
					name: "lookup_order",
					description: "Fetch order details",
					url: "https://api.example.com/orders/{{order_id}}",
					headers: { Authorization: "Bearer ok\r\nX-Injected: evil" },
				})
			).failed,
		).toMatch(/line breaks/);

		// send_email CRLF in subject & headers, and private attachment path
		expect(
			(
				await call("send_email", {
					from: `hello@${org.domain}`,
					to: ["user@example.test"],
					subject: "Hello\r\nBcc: attacker@evil.test",
					text: "Body",
				})
			).failed,
		).toMatch(/line breaks/);
		expect(
			(
				await call("send_email", {
					from: `hello@${org.domain}`,
					to: ["user@example.test"],
					subject: "Valid",
					text: "Body",
					attachments: [{ filename: "x.txt", path: "http://169.254.169.254/latest" }],
				})
			).failed,
		).toMatch(/private|loopback/i);

		// Issue link javascript: scheme
		expect(
			(
				await call("link_conversation_issue", {
					conversation_id: "conv_1",
					url: "javascript:alert(1)",
				})
			).failed,
		).toMatch(/http/);
	});

	it("enforces emails:unmasked digit masking across get_email, contact_timeline, preview_segment, leads, company, notes, surveys, suppressions, and access log", async () => {
		const org = await seedOrg();
		const owner = await seedUser(org.id, "owner");
		const viewer = await seedUser(org.id, "member"); // lacks emails:unmasked
		const asOwner = await connect(owner.userId, owner.email);
		const asViewer = await connect(viewer.userId, viewer.email);

		// Unit check maskHtml handles leading and trailing text outside HTML tags
		expect(maskHtml("Code 123456 <p>OTP 654321</p> tail 998877")).toBe(
			"Code •••••• <p>OTP ••••••</p> tail ••••••",
		);

		// Seed email with digits in subject, leading/trailing HTML, text, headers, and error
		const emailId = `em_${uid()}`;
		await db.insert(schema.emails).values({
			id: emailId,
			organization_id: org.id,
			from: `auth@${org.domain}`,
			to: ["user445566@acme.test"],
			recipient: "user445566@acme.test",
			subject: "Login code 998877",
			status: "bounced",
			error: "550 rejected code 112233",
			source: "api",
			created_at: iso(PINNED_NOW),
		});
		await db.insert(schema.emailBodies).values({
			email_id: emailId,
			content: Buffer.from(
				await gzipJson({
					html: "Pin 776655 <b>OTP 887766</b> end 334455",
					text: "Your OTP is 887766",
					headers: { "X-Verify-Code": "554433" },
				}),
			),
			attachments: null,
			created_at: iso(PINNED_NOW),
		});

		const maskedEmail = await asViewer.call("get_email", { id: emailId, content: true });
		expect(maskedEmail.subject).toBe("Login code ••••••");
		expect(maskedEmail.error).toBe("550 rejected code ••••••");
		expect(maskedEmail.content.html).toBe("Pin •••••• <b>OTP ••••••</b> end ••••••");
		expect(maskedEmail.content.headers["X-Verify-Code"]).toBe("••••••");

		const unmaskedEmail = await asOwner.call("get_email", { id: emailId, content: true });
		expect(unmaskedEmail.subject).toBe("Login code 998877");
		expect(unmaskedEmail.content.headers["X-Verify-Code"]).toBe("554433");

		// Seed contact + company + note + suppression + survey response + access log
		const contact = await asOwner.call("save_contact", {
			email: "user445566@acme.test",
			first_name: "Ana",
		});
		const company = await asOwner.call("save_company", {
			name: "Acme",
			domain: "acme.test",
		});
		await asOwner.call("save_contact_note", {
			contact: contact.id,
			text: "Call back at 5551234567",
		});
		await db.insert(schema.suppressions).values({
			organization_id: org.id,
			address: "user445566@acme.test",
			reason: "bounce",
			detail: "Mailbox 445566 rejected",
			email_id: emailId,
			created_at: iso(PINNED_NOW),
		});
		const survey = await asOwner.call("save_survey", {
			name: "CSAT",
			kind: "csat",
			question: "How was it?",
		});
		await db.insert(schema.surveyResponses).values({
			id: `sr_${uid()}`,
			organization_id: org.id,
			survey_id: survey.id,
			contact_id: contact.id,
			email: "user445566@acme.test",
			score: 2,
			comment: "Order 909090 failed",
			source: "web",
			created_at: iso(PINNED_NOW),
			updated_at: iso(PINNED_NOW),
		});
		await db.insert(schema.accessLog).values({
			id: `al_${uid()}`,
			organization_id: org.id,
			action: "recipient_lookup",
			subject: "user445566@acme.test",
			channel: "assistant",
			user_id: owner.userId,
			actor: owner.email,
			created_at: iso(PINNED_NOW),
		});

		// Verify masking across every fixed MCP tool for Viewer
		const timeline = await asViewer.call("contact_timeline", { contact: contact.id });
		const emailItem = timeline.data.find((x: { kind: string }) => x.kind === "email");
		expect(emailItem.subject).toBe("Login code ••••••");

		const segPreview = await asViewer.call("preview_segment", {
			rules: {
				match: "all",
				conditions: [{ type: "email", op: "ends_with", value: "acme.test" }],
			},
		});
		expect(segPreview.sample[0].email).toBe("user••••••@acme.test");

		const leadScore = await asViewer.call("get_lead_score", { contact: contact.id });
		expect(leadScore.email).toBe("user••••••@acme.test");

		const gotCompany = await asViewer.call("get_company", { id: company.id });
		expect(gotCompany.contacts[0].email).toBe("user••••••@acme.test");

		const notes = await asViewer.call("list_contact_notes", { contact: contact.id });
		expect(notes.email).toBe("user••••••@acme.test");
		expect(notes.notes[0].text).toBe("Call back at ••••••••••");

		const supp = await asViewer.call("get_suppression", { address: "user445566@acme.test" });
		expect(supp.suppression.address).toBe("user••••••@acme.test");
		expect(supp.suppression.detail).toBe("Mailbox •••••• rejected");
		expect(supp.email.subject).toBe("Login code ••••••");

		const gotSurvey = await asViewer.call("get_survey", { survey: survey.id });
		expect(gotSurvey.answers[0].email).toBe("user••••••@acme.test");
		expect(gotSurvey.answers[0].comment).toBe("Order •••••• failed");

		const accessLog = await asViewer.call("list_access_log");
		expect(accessLog[0].subject).toBe("user••••••@acme.test");
	});

	it("enforces OAuth scope checks, advertises scopes_supported, and handles case-insensitive Bearer mri_ credentials", async () => {
		expect(hasRequiredMcpScope(undefined)).toBe(false);
		expect(hasRequiredMcpScope([])).toBe(false);
		expect(hasRequiredMcpScope(["other"])).toBe(false);
		expect(hasRequiredMcpScope(["mailroom"])).toBe(true);
		expect(hasRequiredMcpScope(["openid", "mailroom"])).toBe(true);

		const ctx = {
			waitUntil: () => {},
			passThroughOnException: () => {},
		} as unknown as ExecutionContext;

		// Lowercase "bearer mri_..." routes to agentMcpFetch (401 invalid inbox credential)
		const agentRes = await handleOAuth(
			new Request("https://mailroom.test/mcp", {
				method: "POST",
				headers: {
					authorization: "bearer mri_invalidtoken00000000000000000000000000",
					"content-type": "application/json",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			}),
			env as unknown as Env,
			ctx,
		);
		expect(agentRes.status).toBe(401);
		const body = (await agentRes.json()) as { error_description?: string };
		expect(body.error_description).toMatch(/inbox credential/i);

		// Protected resource metadata advertises scopes_supported: ["mailroom"]
		const metaRes = await handleOAuth(
			new Request("https://mailroom.test/.well-known/oauth-protected-resource"),
			env as unknown as Env,
			ctx,
		);
		expect(metaRes.status).toBe(200);
		const meta = (await metaRes.json()) as { scopes_supported?: string[] };
		expect(meta.scopes_supported).toContain("mailroom");
	});
});

describe("R3 Domain & Sending Reputation Health Diagnostics", () => {
	it("scores a clean, fully authenticated brand as Grade A healthy with ok remediation", () => {
		const input: BrandReputationInput = {
			brand: { id: "b1", name: "Clean Brand", slug: "clean" },
			sending: {
				status: "ready",
				tenant_status: "ENABLED",
				marketing_tenant_status: "ENABLED",
				alert_level: "ok",
				marketing_alert_level: "ok",
				alerted_at: null,
				slow_alerted_at: null,
				paused_at: null,
				paused_by: null,
				paused_reason: null,
				last_error: null,
			},
			domains: [
				{
					id: "d1",
					name: "mail.clean.test",
					purpose: "transactional",
					status: "verified",
					sending: true,
					dkim_status: "SUCCESS",
					mail_from: "bounce.mail.clean.test",
					mail_from_status: "SUCCESS",
					open_tracking: true,
					click_tracking: true,
					tracking_host: "links.mail.clean.test",
					tracking_status: "active",
					bimi_logo: true,
					paused_at: null,
					paused_reason: null,
					warmup: null,
					dns_health: {
						checked_at: iso(PINNED_NOW - 3_600_000),
						problems: [],
						listings: [{ list: "Spamhaus DBL", status: "clean" }],
					},
					dmarc: {
						reports_30d: 14,
						policy: "reject",
						messages_30d: 5000,
						passed_30d: 4990,
						pass_rate: 0.998,
					},
					postmaster: {
						verified: true,
						spam_rate_7d: 0.0002,
						dkim_rate_7d: 1,
						spf_rate_7d: 1,
						dmarc_rate_7d: 1,
						delivery_error_rate_7d: 0,
						deliverability_state: "COMPLIANT",
					},
					volume_7d: {
						...emptyVolume(),
						sent: 2000,
						delivered: 1990,
						bounced: 8,
						soft_bounced: 2,
						complained: 0,
					},
					volume_30d: {
						...emptyVolume(),
						sent: 8000,
						delivered: 7960,
						bounced: 32,
						soft_bounced: 10,
						complained: 1,
					},
				},
			],
			volume_7d: {
				...emptyVolume(),
				sent: 2000,
				delivered: 1990,
				bounced: 8,
				soft_bounced: 2,
				complained: 0,
			},
			volume_30d: {
				...emptyVolume(),
				sent: 8000,
				delivered: 7960,
				bounced: 32,
				soft_bounced: 10,
				complained: 1,
			},
			suppressions: {
				total: 10,
				bounce: 9,
				complaint: 1,
				manual: 0,
				contacts_total: 1000,
				contacts_suppressed: 10,
			},
			now: PINNED_NOW,
		};

		const report = evaluateBrandReputation(input);
		expect(report.score).toBe(100);
		expect(report.grade).toBe("A");
		expect(report.status).toBe("healthy");
		expect(report.remediations[0]?.severity).toBe("ok");
		expect(report.domains[0]?.score).toBe(100);
	});

	it("penalizes critical bounce/complaint/blocklist/pause issues and prioritizes criticals above warnings", () => {
		const input: BrandReputationInput = {
			brand: { id: "b2", name: "Troubled Brand", slug: "troubled" },
			sending: {
				status: "ready",
				tenant_status: "REPUTATION_PAUSED",
				marketing_tenant_status: "ENABLED",
				alert_level: "danger",
				marketing_alert_level: "warning",
				alerted_at: iso(PINNED_NOW - 3_600_000),
				slow_alerted_at: iso(PINNED_NOW - 2 * 3_600_000),
				paused_at: null,
				paused_by: null,
				paused_reason: null,
				last_error: null,
			},
			domains: [
				{
					id: "d2",
					name: "mail.troubled.test",
					purpose: "marketing",
					status: "verified",
					sending: true,
					dkim_status: "FAILED",
					mail_from: "bounce.mail.troubled.test",
					mail_from_status: "FAILED",
					open_tracking: true,
					click_tracking: true,
					tracking_host: null,
					tracking_status: null,
					bimi_logo: false,
					paused_at: iso(PINNED_NOW - 1_800_000),
					paused_reason: "unknown_recipients",
					warmup: {
						enabled: true,
						start_date: "2026-06-10",
						day: 6,
						ramp_days: 14,
						daily_start: 100,
						daily_max: 10_000,
						today_limit: 590,
						sent_today: 50,
						bounced_today: 10,
						completed: false,
						pause_bounce_rate: 0.03,
						bounce_paused: true,
					},
					dns_health: {
						checked_at: iso(PINNED_NOW - 3_600_000),
						problems: [
							{
								record: "DKIM",
								name: "a._domainkey.mail.troubled.test",
								level: "error",
							},
							{
								record: "DMARC",
								name: "_dmarc.mail.troubled.test",
								level: "warning",
							},
						],
						listings: [{ list: "Spamhaus DBL", status: "listed", detail: "127.0.1.2" }],
					},
					dmarc: null,
					postmaster: {
						verified: true,
						spam_rate_7d: 0.0045,
						dkim_rate_7d: 0.5,
						spf_rate_7d: 0.4,
						dmarc_rate_7d: 0.3,
						delivery_error_rate_7d: 0.05,
						deliverability_state: "NON_COMPLIANT",
					},
					volume_7d: {
						...emptyVolume(),
						sent: 1000,
						delivered: 900,
						bounced: 70, // 7% hard bounce (>5% critical)
						soft_bounced: 60, // 6% soft bounce (>5% warning)
						complained: 5, // 0.5% complaint (>0.3% critical)
					},
					volume_30d: {
						...emptyVolume(),
						sent: 1000,
						delivered: 900,
						bounced: 70,
						soft_bounced: 60,
						complained: 5,
					},
				},
			],
			volume_7d: {
				...emptyVolume(),
				sent: 1000,
				delivered: 900,
				bounced: 70,
				soft_bounced: 60,
				complained: 5,
			},
			volume_30d: {
				...emptyVolume(),
				sent: 1000,
				delivered: 900,
				bounced: 70,
				soft_bounced: 60,
				complained: 5,
			},
			suppressions: {
				total: 200,
				bounce: 150,
				complaint: 50,
				manual: 0,
				contacts_total: 1000,
				contacts_suppressed: 200,
			},
			now: PINNED_NOW,
		};

		const report = evaluateBrandReputation(input);
		expect(report.score).toBeLessThanOrEqual(40);
		expect(report.grade).toBe("F");
		expect(report.status).toBe("critical");
		expect(report.alerts.ses_tenant_paused).toBe(true);
		expect(report.alerts.slow_delivery_recent).toBe(true);
		expect(report.alerts.paused_domains).toEqual(["mail.troubled.test"]);
		expect(report.suppressions.active_ratio).toBe(0.2);

		// Remediations strictly ordered: all criticals before any warnings
		const firstWarningIdx = report.remediations.findIndex((r) => r.severity === "warning");
		const lastCriticalIdx = report.remediations.findLastIndex((r) => r.severity === "critical");
		expect(lastCriticalIdx).toBeGreaterThanOrEqual(0);
		expect(firstWarningIdx).toBeGreaterThan(lastCriticalIdx);

		const ids = report.remediations.map((r) => r.id);
		expect(ids).toContain("ses_tenant_paused");
		expect(ids).toContain("brand_hard_bounce_critical");
		expect(ids).toContain("brand_complaint_critical");
		expect(ids).toContain("suppression_ratio_critical");
		expect(ids).toContain("slow_delivery_alert");
		expect(ids).toContain("domain_blocklisted:d2");
		expect(ids).toContain("warmup_bounce_paused:d2");
	});

	it("does not trigger false critical bounce alerts on tiny send volumes (< 20 emails)", () => {
		const input: BrandReputationInput = {
			brand: { id: "b3", name: "New Brand", slug: "new" },
			sending: {
				status: "ready",
				tenant_status: "ENABLED",
				marketing_tenant_status: null,
				alert_level: null,
				marketing_alert_level: null,
				alerted_at: null,
				slow_alerted_at: null,
				paused_at: null,
				paused_by: null,
				paused_reason: null,
				last_error: null,
			},
			domains: [
				{
					id: "d3",
					name: "new.test",
					purpose: "transactional",
					status: "verified",
					sending: true,
					dkim_status: "SUCCESS",
					mail_from: "bounce.new.test",
					mail_from_status: "SUCCESS",
					open_tracking: false,
					click_tracking: false,
					tracking_host: null,
					tracking_status: null,
					bimi_logo: false,
					paused_at: null,
					paused_reason: null,
					warmup: null,
					dns_health: { checked_at: iso(PINNED_NOW), problems: [], listings: [] },
					dmarc: null,
					postmaster: null,
					volume_7d: { ...emptyVolume(), sent: 5, delivered: 4, bounced: 1 },
					volume_30d: { ...emptyVolume(), sent: 5, delivered: 4, bounced: 1 },
				},
			],
			volume_7d: { ...emptyVolume(), sent: 5, delivered: 4, bounced: 1 },
			volume_30d: { ...emptyVolume(), sent: 5, delivered: 4, bounced: 1 },
			suppressions: {
				total: 1,
				bounce: 1,
				complaint: 0,
				manual: 0,
				contacts_total: 5,
				contacts_suppressed: 1,
			},
			now: PINNED_NOW,
		};

		const report = evaluateBrandReputation(input);
		expect(report.status).toBe("healthy");
		expect(report.remediations.some((r) => r.id.includes("hard_bounce"))).toBe(false);
	});

	it("computes real D1-grounded reputation health via getReputationHealth and MCP get_reputation_health with strict org/brand/domain scoping", async () => {
		const org = await seedOrg();
		const otherOrg = await seedOrg();
		const owner = await seedUser(org.id, "owner");

		// Configure verified domain with DKIM/MAIL FROM/custom tracking/warmup + stored D1 telemetry
		const todayDay = dayOf(PINNED_NOW);
		await db
			.update(schema.domains)
			.set({
				dkim_status: "SUCCESS",
				mail_from: `bounce.${org.domain}`,
				mail_from_status: "SUCCESS",
				tracking_host: `links.${org.domain}`,
				tracking_status: "active",
				warmup: {
					enabled: true,
					start_date: todayDay,
					daily_start: 100,
					daily_max: 10_000,
					ramp_days: 14,
					pause_bounce_rate: 0.03,
				},
			})
			.where(eq(schema.domains.id, org.domainId));

		await db.insert(schema.domainHealth).values({
			domain_id: org.domainId,
			organization_id: org.id,
			problems: [],
			listings: [{ list: "Spamhaus DBL", status: "clean" }],
			checked_at: iso(PINNED_NOW - 1800_000),
		});

		// Insert 7d daily_stats and domain_stats showing warning-level hard bounce (3%)
		await db.insert(schema.dailyStats).values({
			organization_id: org.id,
			day: todayDay,
			sent: 200,
			delivered: 194,
			bounced: 6, // 3.0% warning
			soft_bounced: 2,
			complained: 0,
			opened: 80,
			clicked: 20,
			auto_opened: 10,
			auto_clicked: 0,
			failed: 0,
			delayed: 0,
			suppressed: 2,
		});
		await db.insert(schema.domainStats).values({
			organization_id: org.id,
			day: todayDay,
			domain: org.domain,
			sent: 200,
			delivered: 194,
			bounced: 6,
			soft_bounced: 2,
			complained: 0,
			opened: 80,
			clicked: 20,
			auto_opened: 10,
			auto_clicked: 0,
			failed: 0,
			delayed: 0,
			suppressed: 2,
		});

		// Insert DMARC aggregate report (p=quarantine, 98% pass rate)
		const repId = `dmarc_${uid()}`;
		await db.insert(schema.dmarcReports).values({
			id: repId,
			reporter: "google.com",
			report_id: `r_${uid()}`,
			domain: org.domain,
			policy: "quarantine",
			begin_at: iso(PINNED_NOW - 86_400_000),
			end_at: iso(PINNED_NOW),
			received_at: iso(PINNED_NOW),
		});
		await db.insert(schema.dmarcRows).values({
			report_id: repId,
			header_from: org.domain,
			begin_at: iso(PINNED_NOW - 86_400_000),
			source_ip: "54.240.8.1",
			count: 100,
			disposition: "none",
			dkim: "pass",
			spf: "pass",
			dkim_domain: org.domain,
			spf_domain: `bounce.${org.domain}`,
		});

		// Direct server call with pinned now
		const direct = await getReputationHealth(org.id, { now: PINNED_NOW });
		expect(direct.organization.id).toBe(org.id);
		expect(direct.status).toBe("warning");
		expect(direct.brands).toHaveLength(1);
		const bReport = direct.brands[0];
		if (!bReport) throw new Error("Expected brand report");
		expect(bReport.volume_7d.sent).toBe(200);
		expect(bReport.rates_7d.hard_bounce_rate).toBe(0.03);
		expect(bReport.domains[0]?.authentication.dmarc).toBe("enforced");
		expect(bReport.domains[0]?.authentication.dmarc_pass_rate_30d).toBe(1);
		expect(bReport.domains[0]?.warmup).toMatchObject({
			enabled: true,
			day: 1,
			today_limit: 100,
			completed: false,
		});
		expect(bReport.remediations.some((r) => r.id === "brand_hard_bounce_warning")).toBe(true);

		// Add a second brand and verify brand/domain scoping via MCP tool
		fakeOutside();
		const sub = await createBrand(org.id, { name: "Sub Brand" });
		const { call } = await connect(owner.userId, owner.email);

		const mcpAll = await call("get_reputation_health", {});
		expect(mcpAll.failed).toBeUndefined();
		expect(mcpAll.brands).toHaveLength(2);

		const mcpOneBrand = await call("get_reputation_health", {
			brand: sub.brand.id,
			include_ok: false,
		});
		expect(mcpOneBrand.failed).toBeUndefined();
		expect(mcpOneBrand.brands).toHaveLength(1);
		expect(mcpOneBrand.brands[0].brand.id).toBe(sub.brand.id);
		// Sub brand has no sending domains -> critical remediation
		expect(mcpOneBrand.brands[0].remediations[0].id).toBe("no_sending_domains");

		const mcpOneDomain = await call("get_reputation_health", {
			domain: org.domain,
		});
		expect(mcpOneDomain.failed).toBeUndefined();
		expect(mcpOneDomain.brands).toHaveLength(1);
		expect(mcpOneDomain.brands[0].domains).toHaveLength(1);
		expect(mcpOneDomain.brands[0].domains[0].name).toBe(org.domain);

		// Strict cross-org isolation: cannot query another org's domain or brand
		expect((await call("get_reputation_health", { domain: otherOrg.domain })).failed).toMatch(
			/not found/i,
		);
		expect((await call("get_reputation_health", { brand: otherOrg.id })).failed).toMatch(
			/not found/i,
		);
	});
});
