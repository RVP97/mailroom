import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { checkContent } from "@/lib/content-check";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { createBroadcast } from "@/server/broadcasts";
import { db, schema } from "@/server/db";
import { buildServer } from "@/server/mcp/server";
import { type McpContext, memberships } from "@/server/mcp/tools";
import { seedOrg, uid } from "./helpers";

const codes = (c: Parameters<typeof checkContent>[0]) => checkContent(c).map((f) => f.code);

async function mcpClient(organizationId: string, role = "owner") {
	const userId = `user_${uid()}`;
	const email = `${userId}@cliente.test`;
	await db.insert(schema.user).values({ id: userId, name: "Tester", email });
	await db.insert(schema.member).values({
		id: `mem_${uid()}`,
		organizationId,
		userId,
		role,
		createdAt: new Date("2026-06-01T12:00:00.000Z"),
	});
	const ctx: McpContext = {
		userId,
		email,
		isAdmin: false,
		organizations: await memberships(userId),
	};
	const server = buildServer(ctx);
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "test", version: "1.0.0" });
	await Promise.all([server.connect(a), client.connect(b)]);
	return async (name: string, args: Record<string, unknown>) => {
		const r = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
			content: { text: string }[];
		};
		const text = r.content[0]?.text ?? "";
		if (r.isError) return { failed: text } as Record<string, unknown>;
		return JSON.parse(text) as Record<string, unknown>;
	};
}

describe("pre-send content & client compatibility checks", () => {
	it("passes a clean, accessible, dark-mode-ready marketing email with zero findings", () => {
		const html = `<!doctype html>
<html lang="en">
<head>
<meta name="color-scheme" content="light dark">
<style>@media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } }</style>
</head>
<body>
<table role="presentation" width="100%">
<tr><td>
<p>Hi {{{FIRST_NAME|there}}}, your quarterly summary for {{{EMAIL}}} is ready with all recent updates.</p>
<img src="https://cdn.example.com/banner.png" alt="Quarterly summary header">
<p><a href="https://example.com/report">Read the full report</a></p>
<p><a href="{{{UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>
</td></tr>
</table>
</body>
</html>`;
		expect(
			checkContent({
				subject: "Your Q2 summary is ready",
				preview_text: "Highlights from this quarter plus your updated metrics and links.",
				html,
				text: "Hi {{{FIRST_NAME|there}}}, your quarterly summary is ready. Unsubscribe: {{{UNSUBSCRIBE_URL}}}",
				marketing: true,
			}),
		).toEqual([]);
	});

	it("catches double-brace, unclosed, malformed, and fallback-less merge tags", () => {
		expect(
			codes({
				subject: "Hi {{FIRST_NAME}}",
				html: "<p>Welcome {{{contact.plan}}} and {{{bad name}}} and {{{unclosed</p>",
				marketing: true,
			}),
		).toEqual(
			expect.arrayContaining([
				"double_brace_tag",
				"malformed_merge_tag",
				"unclosed_merge_tag",
				"merge_tag_no_fallback",
			]),
		);

		// Built-in always-filled tags do not trigger merge_tag_no_fallback; CSS braces don't trigger tag warnings.
		const clean = codes({
			subject: "Hi {{{FIRST_NAME|friend}}}",
			html: `<style>body { color: #111; }</style><p>Sent to {{{EMAIL}}}.</p><a href="{{{UNSUBSCRIBE_URL}}}">Unsubscribe</a>`,
			marketing: true,
		});
		expect(clean).not.toContain("double_brace_tag");
		expect(clean).not.toContain("unclosed_merge_tag");
		expect(clean).not.toContain("malformed_merge_tag");
		expect(clean).not.toContain("merge_tag_no_fallback");
	});

	it("catches Outlook & Gmail HTML/CSS hazards (SVG, data:image/, flexbox/grid, embeds, unsafe URIs, http images)", () => {
		const html = `
<div style="display: flex; gap: 12px;">
	<p>Here is enough visible copy so this email is not flagged as image-only while testing client hazards.</p>
	<svg width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>
	<img src="data:image/png;base64,iVBORw0KGgo=" alt="Embedded">
	<img src="http://cdn.example.com/photo.jpg" alt="Insecure">
	<iframe src="https://example.com/embed"></iframe>
	<a href="javascript:alert(1)">Run</a>
</div>`;
		const found = checkContent({ subject: "Product update", html });
		const byCode = Object.fromEntries(found.map((f) => [f.code, f.level]));
		expect(byCode).toMatchObject({
			inline_svg: "warning",
			data_uri_image: "warning",
			http_images: "note",
			unsupported_media: "warning",
			unsafe_uri: "warning",
			outlook_layout_css: "note",
		});

		// SVG referenced via <img src="...svg"> is also caught as inline_svg (not double-flagged as data_uri_image).
		const svgImg = codes({
			subject: "Logo check",
			html: '<p>Enough readable text so this is clearly not an image-only email body for the check.</p><img src="data:image/svg+xml;base64,PHN2Zz4=" alt="Logo">',
		});
		expect(svgImg).toContain("inline_svg");
		expect(svgImg).not.toContain("data_uri_image");
	});

	it("catches accessibility & dark-mode hazards without false positives on data tables", () => {
		const bad = codes({
			subject: "Invoice",
			html: "<html><head><style>@media (prefers-color-scheme: dark) { body { background: #000; } }</style></head><body><table><tr><td>Hello world</td></tr></table></body></html>",
		});
		expect(bad).toEqual(
			expect.arrayContaining(["missing_lang", "layout_table_role", "dark_mode_meta"]),
		);

		// A semantic data table with <th> should NOT trigger layout_table_role.
		const dataTable = codes({
			subject: "Invoice",
			html: '<html lang="en"><body><table><thead><tr><th>Item</th></tr></thead><tbody><tr><td>Plan</td></tr></tbody></table></body></html>',
		});
		expect(dataTable).not.toContain("missing_lang");
		expect(dataTable).not.toContain("layout_table_role");
	});

	it("flags explicit empty plain-text part and missing/short/long preview text", () => {
		expect(
			codes({
				subject: "Update",
				html: "<p>Hello world</p>",
				text: "",
				preview_text: "",
				marketing: true,
			}),
		).toEqual(expect.arrayContaining(["no_plain_text", "no_preview_text"]));

		expect(
			codes({
				subject: "Update",
				html: "<p>Hello world</p>",
				preview_text: "Too short",
			}),
		).toContain("short_preview_text");

		expect(
			codes({
				subject: "Update",
				html: "<p>Hello world</p>",
				preview_text: "a".repeat(150),
			}),
		).toContain("long_preview_text");
	});

	it("exposes preview_text in POST /emails/check and full parity in MCP check_deliverability", async () => {
		const org = await seedOrg();
		const other = await seedOrg();

		// REST API POST /emails/check
		const { token } = await createKey({
			organizationId: org.id,
			name: "check",
			permission: "full",
		});
		const res = await handleApi(
			new Request("https://mailroom.test/api/emails/check", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					subject: "Hi {{FIRST_NAME}}",
					preview_text: "Short",
					html: '<p>Hello world</p><img src="data:image/png;base64,AAAA" alt="x">',
					text: "",
				}),
			}),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { ok: boolean; findings: { code: string }[] };
		expect(body.ok).toBe(false);
		expect(body.findings.map((f) => f.code)).toEqual(
			expect.arrayContaining([
				"double_brace_tag",
				"short_preview_text",
				"data_uri_image",
				"no_plain_text",
			]),
		);

		// MCP parity: direct content check + saved broadcast audit + tenant isolation
		const broadcast = await createBroadcast(
			org.id,
			org.id,
			{
				from: `News <news@${org.domain}>`,
				subject: "Hello {{FIRST_NAME}}",
				preview_text: "Too short",
				html: "<p>Welcome to our newsletter with enough text to pass the text ratio check cleanly.</p><svg><rect/></svg>",
			},
			Date.parse("2026-06-01T12:00:00.000Z"),
		);
		const call = await mcpClient(org.id);
		const direct = await call("check_deliverability", {
			subject: "Hello",
			preview_text: "Short",
			html: '<p>Hi</p><video src="https://x.test/v.mp4"></video>',
		});
		expect(direct.content_ok).toBe(false);
		expect((direct.content as { code: string }[]).map((f) => f.code)).toEqual(
			expect.arrayContaining(["short_preview_text", "unsupported_media"]),
		);

		const saved = await call("check_deliverability", { broadcast: broadcast.id });
		expect(saved.broadcast).toBe(broadcast.id);
		expect(saved.content_ok).toBe(false);
		expect((saved.content as { code: string }[]).map((f) => f.code)).toEqual(
			expect.arrayContaining(["double_brace_tag", "short_preview_text", "inline_svg"]),
		);

		// Tenant isolation: another org cannot inspect this broadcast.
		const otherCall = await mcpClient(other.id);
		const refused = await otherCall("check_deliverability", { broadcast: broadcast.id });
		expect(refused.failed).toMatch(/not found/i);
	});
});
