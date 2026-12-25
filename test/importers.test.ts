import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { companyForEmail } from "@/server/companies";
import { createSegment, getContact, listContacts, listProperties } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { listArticles } from "@/server/help-center";
import {
	detectCsvDelimiter,
	detectImportSource,
	importContactsBundle,
	importHelpArticlesBundle,
	parseCsvRows,
} from "@/server/importers";
import { buildServer } from "@/server/mcp/server";
import { type McpContext, memberships } from "@/server/mcp/tools";
import { isUnsubscribed } from "@/server/unsubscribes";
import { seedOrg, uid } from "./helpers";

const FIXED_NOW = Date.parse("2026-06-15T12:00:00.000Z");

async function seedUser(organizationId: string, role: string) {
	const userId = `user_${uid()}`;
	const email = `${userId}@cliente.test`;
	await db.insert(schema.user).values({ id: userId, name: "Person", email });
	await db.insert(schema.member).values({
		id: `mem_${uid()}`,
		organizationId,
		userId,
		role,
		createdAt: new Date(FIXED_NOW),
	});
	return { userId, email };
}

async function connectMcp(userId: string, email: string) {
	const ctx: McpContext = {
		userId,
		email,
		isAdmin: false,
		organizations: await memberships(userId),
	};
	const server = buildServer(ctx);
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "importers-test", version: "1.0.0" });
	await Promise.all([server.connect(a), client.connect(b)]);
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const r = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
			content: { text: string }[];
		};
		const text = r.content[0]?.text ?? "";
		if (r.isError) return { failed: text };
		return JSON.parse(text) as Record<string, unknown>;
	};
	return { call };
}

describe("migration importers", () => {
	describe("CSV & provider detection", () => {
		it("strips UTF-8 BOM, auto-detects semicolon/tab delimiters, and tracks line numbers across quoted newlines", () => {
			const semiCsv =
				'\uFEFF"Email Address";First Name;Notes\r\n' +
				'ana@acme.test;Ana;"Line 1\r\nLine 2; still note"\r\n' +
				"bad-email;Broken;oops\r\n" +
				'bob@acme.test;Bob;"Likes ""coffee"""';

			expect(detectCsvDelimiter(semiCsv)).toBe(";");
			const parsed = parseCsvRows(semiCsv);
			expect(parsed.delimiter).toBe(";");
			expect(parsed.rows).toEqual([
				{ line: 1, cells: ["Email Address", "First Name", "Notes"] },
				{ line: 2, cells: ["ana@acme.test", "Ana", "Line 1\nLine 2; still note"] },
				{ line: 4, cells: ["bad-email", "Broken", "oops"] },
				{ line: 5, cells: ["bob@acme.test", "Bob", 'Likes "coffee"'] },
			]);

			const tsv = "email\tfirst_name\tplan\nana@acme.test\tAna\tPro";
			expect(detectCsvDelimiter(tsv)).toBe("\t");
		});

		it("auto-detects every supported ESP & help-desk format", () => {
			expect(
				detectImportSource(["Email Address", "First Name", "MEMBER_RATING", "LEID"]),
			).toBe("mailchimp");
			expect(detectImportSource(["email", "status", "utm_source", "subscription_tier"])).toBe(
				"beehiiv",
			);
			expect(detectImportSource(["email", "firstName", "subscribed", "userGroup"])).toBe(
				"loops",
			);
			expect(
				detectImportSource([
					"email",
					"first_name",
					"last_name",
					"unsubscribed",
					"audience_id",
				]),
			).toBe("resend");
			expect(
				detectImportSource([
					"email",
					"name",
					"unsubscribed_from_emails",
					"has_hard_bounced",
				]),
			).toBe("intercom");
			expect(
				detectImportSource(["email", "name", "organization_name", "suspended", "verified"]),
			).toBe("zendesk");
			expect(
				detectImportSource(["email", "active_subscription", "email_disabled", "plan"]),
			).toBe("substack");
			expect(
				detectImportSource(
					["email_address", "first_name", "state", "tags"],
					[{ state: "cancelled" }],
				),
			).toBe("kit");
			expect(
				detectImportSource([
					"email",
					"first_name",
					"address_line_1",
					"city",
					"state",
					"postal_code",
				]),
			).toBe("sendgrid");
			expect(
				detectImportSource(["EmailAddress", "SuppressionReason", "Origin", "CreatedAt"]),
			).toBe("postmark");
			expect(
				detectImportSource(
					["title", "body", "section_id", "draft", "label_names"],
					[],
					"articles",
				),
			).toBe("zendesk");
			expect(
				detectImportSource(["title", "body", "workspace_id", "state"], [], "articles"),
			).toBe("intercom");
		});
	});

	describe("provider-specific imports (Mailchimp, Beehiiv, Loops, Resend, Intercom, Zendesk, Substack, Kit, SendGrid, Postmark)", () => {
		it("imports Mailchimp CSV (BOM + cleaned -> suppression + unsubscribed)", async () => {
			const org = await seedOrg();
			const csv = [
				"\uFEFFEmail Address,First Name,Last Name,MEMBER_RATING,Status,Company,TAGS",
				"active@mc.co,Ana,Lopez,4,subscribed,MC Corp,vip",
				"out@mc.co,Luis,Perez,2,unsubscribed,MC Corp,newsletter",
				"hard@mc.co,Bounced,User,1,cleaned,MC Corp,old",
			].join("\n");

			const res = await importContactsBundle(org.id, {
				source: "auto",
				content: csv,
				now: FIXED_NOW,
			});

			expect(res).toMatchObject({
				dry_run: false,
				detected_source: "mailchimp",
				format: "csv",
				total_rows: 3,
				valid: 3,
				imported: 3,
				unsubscribed: 2,
				suppressions_detected: 1,
				suppressions_synced: 1,
				companies_detected: 1,
				companies_synced: 3,
			});

			expect((await getContact(org.id, "active@mc.co")).unsubscribed).toBe(false);
			expect((await getContact(org.id, "out@mc.co")).unsubscribed).toBe(true);
			expect((await getContact(org.id, "hard@mc.co")).unsubscribed).toBe(true);
			expect(await isUnsubscribed(org.id, "broadcasts", "out@mc.co")).toBe(true);

			const sup = await db
				.select()
				.from(schema.suppressions)
				.where(eq(schema.suppressions.organization_id, org.id));
			expect(sup.map((s) => ({ address: s.address, reason: s.reason }))).toEqual([
				{ address: "hard@mc.co", reason: "bounce" },
			]);
		});

		it("doesn't suppress an address for a temporary bounce or block", async () => {
			const org = await seedOrg();
			const res = await importContactsBundle(org.id, {
				content: [
					"email,first_name,status",
					"soft@tmp.co,Ana,soft_bounce",
					"block@tmp.co,Luis,blocked",
					"hard@tmp.co,Eva,hard_bounce",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(res).toMatchObject({ imported: 3, unsubscribed: 1, suppressions_synced: 1 });
			expect((await getContact(org.id, "soft@tmp.co")).unsubscribed).toBe(false);
			expect((await getContact(org.id, "block@tmp.co")).unsubscribed).toBe(false);
		});

		it("imports Beehiiv, Loops JSON, Resend, and Intercom exports accurately", async () => {
			const org = await seedOrg();

			// Beehiiv
			const beehiiv = await importContactsBundle(org.id, {
				content: [
					"email,status,utm_source,subscription_tier,referral_code",
					"reader@bee.test,active,twitter,premium,ref123",
					"dead@bee.test,bounced,google,free,ref456",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(beehiiv.detected_source).toBe("beehiiv");
			expect(beehiiv.imported).toBe(2);
			expect(beehiiv.suppressions_synced).toBe(1);

			// Loops JSON with BOM + camelCase fields
			const loops = await importContactsBundle(org.id, {
				content:
					"\uFEFF" +
					JSON.stringify([
						{
							email: "dev@loops.test",
							firstName: "Dev",
							lastName: "One",
							subscribed: true,
							userGroup: "founders",
						},
						{
							email: "optedout@loops.test",
							firstName: "No",
							subscribed: false,
							userGroup: "founders",
						},
					]),
				now: FIXED_NOW,
			});
			expect(loops.detected_source).toBe("loops");
			expect(loops.format).toBe("json");
			expect((await getContact(org.id, "dev@loops.test")).first_name).toBe("Dev");
			expect((await getContact(org.id, "optedout@loops.test")).unsubscribed).toBe(true);

			// Resend
			const resend = await importContactsBundle(org.id, {
				content: [
					"email,first_name,last_name,unsubscribed,audience_id",
					"hi@resend.test,Ada,Lovelace,false,aud_1",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(resend.detected_source).toBe("resend");
			expect(resend.imported).toBe(1);

			// Intercom (full name splitting + spam & bounce flags + nested company)
			const intercom = await importContactsBundle(org.id, {
				content: JSON.stringify({
					users: [
						{
							email: "ceo@acme.io",
							name: "Maria Clara Silva",
							unsubscribed_from_emails: false,
							has_hard_bounced: false,
							marked_email_as_spam: false,
							company: { name: "Acme IO" },
						},
						{
							email: "spam@acme.io",
							name: "Spam Reporter",
							unsubscribed_from_emails: false,
							marked_email_as_spam: true,
						},
					],
				}),
				now: FIXED_NOW,
			});
			expect(intercom.detected_source).toBe("intercom");
			const ceo = await getContact(org.id, "ceo@acme.io");
			expect(ceo.first_name).toBe("Maria");
			expect(ceo.last_name).toBe("Clara Silva");
			expect((await companyForEmail(org.id, "ceo@acme.io"))?.name).toBe("Acme IO");
			const spammer = await getContact(org.id, "spam@acme.io");
			expect(spammer.unsubscribed).toBe(true);
			const sups = await db
				.select()
				.from(schema.suppressions)
				.where(eq(schema.suppressions.organization_id, org.id));
			expect(sups.find((s) => s.address === "spam@acme.io")?.reason).toBe("complaint");
		});

		it("imports Substack, Kit (ConvertKit), SendGrid, and Postmark exports accurately", async () => {
			const org = await seedOrg();

			// Substack: active_subscription is paid status, email_disabled is unsubscribe!
			const substack = await importContactsBundle(org.id, {
				content: [
					"email,name,active_subscription,email_disabled,plan",
					"free-ok@sub.test,Free Reader,false,false,free",
					"paid-off@sub.test,Quiet Patron,true,true,yearly",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(substack.detected_source).toBe("substack");
			expect((await getContact(org.id, "free-ok@sub.test")).unsubscribed).toBe(false);
			expect((await getContact(org.id, "paid-off@sub.test")).unsubscribed).toBe(true);

			// Kit (ConvertKit) JSON with nested custom `fields` and `state`
			const kit = await importContactsBundle(org.id, {
				content: JSON.stringify({
					subscribers: [
						{
							email_address: "creator@kit.test",
							first_name: "Sam",
							state: "active",
							tags: ["launch", "vip"],
							fields: { role: "founder" },
						},
						{
							email_address: "gone@kit.test",
							first_name: "Ex",
							state: "cancelled",
						},
						{
							email_address: "bounce@kit.test",
							first_name: "Bad",
							state: "bounced",
						},
					],
				}),
				now: FIXED_NOW,
			});
			expect(kit.detected_source).toBe("kit");
			const sam = await getContact(org.id, "creator@kit.test");
			expect(sam.properties).toMatchObject({ tags: "launch, vip", role: "founder" });
			expect(sam.unsubscribed).toBe(false);
			expect((await getContact(org.id, "gone@kit.test")).unsubscribed).toBe(true);
			expect((await getContact(org.id, "bounce@kit.test")).unsubscribed).toBe(true);

			// SendGrid contacts CSV (address `state: CA` must stay a property, NOT be misread as Kit!)
			const sgContacts = await importContactsBundle(org.id, {
				content: [
					"email,first_name,last_name,address_line_1,city,state,postal_code",
					"pat@sg.test,Pat,Lee,123 Main,SF,CA,94105",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(sgContacts.detected_source).toBe("sendgrid");
			const pat = await getContact(org.id, "pat@sg.test");
			expect(pat.unsubscribed).toBe(false);
			expect(pat.properties).toMatchObject({ city: "SF", state: "CA" });

			// SendGrid bounce suppression export
			const sgBounces = await importContactsBundle(org.id, {
				content: [
					"email,created,reason,status",
					'nope@sg.test,1700000000,"550 5.1.1 User unknown",5.1.1',
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(sgBounces.detected_source).toBe("sendgrid");
			expect(sgBounces.suppressions_synced).toBe(1);

			// Postmark suppression CSV
			const postmark = await importContactsBundle(org.id, {
				content: [
					"EmailAddress,SuppressionReason,Origin,CreatedAt",
					"hb@pm.test,HardBounce,Recipient,2026-01-01T00:00:00Z",
					"sc@pm.test,SpamComplaint,Recipient,2026-01-02T00:00:00Z",
					"ms@pm.test,ManualSuppression,Admin,2026-01-03T00:00:00Z",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect(postmark.detected_source).toBe("postmark");
			expect(postmark.unsubscribed).toBe(3);
			expect(postmark.suppressions_synced).toBe(3);

			const sups = await db
				.select()
				.from(schema.suppressions)
				.where(eq(schema.suppressions.organization_id, org.id));
			const byAddr = new Map(sups.map((s) => [s.address, s.reason]));
			expect(byAddr.get("hb@pm.test")).toBe("bounce");
			expect(byAddr.get("sc@pm.test")).toBe("complaint");
			expect(byAddr.get("ms@pm.test")).toBe("manual");
			expect(byAddr.get("nope@sg.test")).toBe("bounce");
			expect(byAddr.get("bounce@kit.test")).toBe("bounce");
		});
	});

	describe("strictest unsubscribe preservation, duplicates, semicolon CSV & dry-run", () => {
		it("collapses duplicate emails preserving strictest unsubscribed=true and never re-subscribes existing opted-out contacts", async () => {
			const org = await seedOrg();
			// Semicolon CSV with duplicates in both orders: unsubscribed=true BEFORE false, and false BEFORE true
			const csv = [
				"email;first_name;last_name;unsubscribed;plan",
				"dup1@acme.co;Ana;;true;pro",
				"DUP1@acme.co;;Lopez;false;enterprise",
				"dup2@acme.co;Bo;;false;starter",
				"dup2@acme.co;;Chen;true;",
				"invalid-row;Bad;;false;",
			].join("\n");

			const res = await importContactsBundle(org.id, { content: csv, now: FIXED_NOW });
			expect(res).toMatchObject({
				delimiter: ";",
				total_rows: 5,
				valid: 2,
				duplicates_collapsed: 2,
				skipped: 1,
				unsubscribed: 2,
			});
			expect(res.row_errors).toEqual([
				{ row: 6, email: "invalid-row", reason: "invalid email address" },
			]);

			const d1 = await getContact(org.id, "dup1@acme.co");
			expect(d1.unsubscribed).toBe(true);
			expect(d1.first_name).toBe("Ana");
			expect(d1.last_name).toBe("Lopez");
			expect(d1.properties).toMatchObject({ plan: "enterprise" });

			const d2 = await getContact(org.id, "dup2@acme.co");
			expect(d2.unsubscribed).toBe(true);
			expect(d2.first_name).toBe("Bo");
			expect(d2.last_name).toBe("Chen");

			// Re-importing dup1 with unsubscribed=false MUST NOT re-subscribe them!
			await importContactsBundle(org.id, {
				content: "email,unsubscribed,first_name\ndup1@acme.co,false,Ana Updated",
				now: FIXED_NOW + 1000,
			});
			const d1After = await getContact(org.id, "dup1@acme.co");
			expect(d1After.unsubscribed).toBe(true);
			expect(d1After.first_name).toBe("Ana Updated");

			// Conversely, importing an existing subscribed contact as unsubscribed=true MUST opt them out!
			await importContactsBundle(org.id, {
				content: "email,unsubscribed\nsub@acme.co,false",
				now: FIXED_NOW,
			});
			expect((await getContact(org.id, "sub@acme.co")).unsubscribed).toBe(false);
			await importContactsBundle(org.id, {
				content: "email,unsubscribed\nsub@acme.co,true",
				now: FIXED_NOW + 2000,
			});
			expect((await getContact(org.id, "sub@acme.co")).unsubscribed).toBe(true);
			expect(await isUnsubscribed(org.id, "broadcasts", "sub@acme.co")).toBe(true);
		});

		it("performs zero DB writes in dryRun mode for both contacts and help articles", async () => {
			const org = await seedOrg();
			const csv = [
				"\uFEFFEmail Address;First Name;MEMBER_RATING;Status;Company;Plan",
				"alice@zero.co;Alice;5;subscribed;Zero Inc;Pro",
				"alice@zero.co;Alice;5;unsubscribed;Zero Inc;Pro",
				"bounced@zero.co;Bob;1;cleaned;Zero Inc;Pro",
				"not-an-email;Oops;1;subscribed;Zero Inc;Pro",
			].join("\n");

			const preview = await importContactsBundle(org.id, {
				content: csv,
				dryRun: true,
				now: FIXED_NOW,
			});
			expect(preview).toMatchObject({
				dry_run: true,
				detected_source: "mailchimp",
				format: "csv",
				delimiter: ";",
				total_rows: 4,
				valid: 2,
				imported: 0,
				added: 0,
				updated: 0,
				skipped: 1,
				duplicates_collapsed: 1,
				unsubscribed: 2,
				suppressions_detected: 1,
				suppressions_synced: 0,
				companies_detected: 1,
				companies_synced: 0,
			});
			expect(preview.custom_properties).toContain("member_rating");
			expect(preview.row_errors).toEqual([
				{ row: 5, email: "not-an-email", reason: "invalid email address" },
			]);

			// Verify ZERO writes to contacts, properties, companies, suppressions
			expect((await listContacts(org.id)).data).toHaveLength(0);
			expect(await listProperties(org.id)).toHaveLength(0);
			expect(await companyForEmail(org.id, "alice@zero.co")).toBeNull();
			expect(
				await db
					.select()
					.from(schema.suppressions)
					.where(eq(schema.suppressions.organization_id, org.id)),
			).toHaveLength(0);

			// Help articles dry-run (Zendesk export with BOM + draft boolean + label_names)
			const articlePreview = await importHelpArticlesBundle(org.id, {
				dryRun: true,
				content:
					"\uFEFF" +
					JSON.stringify({
						articles: [
							{
								title: "Getting Started",
								body: "<p>Welcome</p>",
								section_id: 123,
								draft: false,
								label_names: ["Onboarding"],
							},
							{
								title: "",
								body: "<p>Missing title</p>",
							},
						],
					}),
			});
			expect(articlePreview).toMatchObject({
				dry_run: true,
				detected_source: "zendesk",
				total_rows: 2,
				valid: 1,
				imported: 0,
				skipped: 1,
				categories: ["Onboarding"],
			});
			expect(articlePreview.row_errors).toHaveLength(1);
			expect(articlePreview.row_errors[0]?.row).toBe(2);
			expect(await listArticles([org.id])).toHaveLength(0);
		});

		it("handles >100 suppressions safely under D1's 100-parameter limit", async () => {
			const org = await seedOrg();
			const rows = ["EmailAddress,SuppressionReason,Origin"];
			for (let i = 0; i < 120; i++) {
				rows.push(`bounced-${i}@bulk.test,HardBounce,Recipient`);
			}
			const res = await importContactsBundle(org.id, {
				content: rows.join("\n"),
				now: FIXED_NOW,
			});
			expect(res.detected_source).toBe("postmark");
			expect(res.imported).toBe(120);
			expect(res.suppressions_synced).toBe(120);
			const sups = await db
				.select()
				.from(schema.suppressions)
				.where(eq(schema.suppressions.organization_id, org.id));
			expect(sups).toHaveLength(120);
		});

		it("enforces strict multi-org isolation and MCP permission checks", async () => {
			const orgA = await seedOrg();
			const orgB = await seedOrg();
			const segB = await createSegment(orgB.id, { name: "Org B Only" });

			// Org A cannot target Org B's segment — even in dryRun!
			await expect(
				importContactsBundle(orgA.id, {
					content: "email\nalice@isolated.co",
					segment_id: segB.id,
					dryRun: true,
				}),
			).rejects.toThrow(/Segment/);

			// Import into Org A must not leak into Org B
			await importContactsBundle(orgA.id, {
				content: [
					"EmailAddress,SuppressionReason,Company",
					"only-a@isolated.co,HardBounce,Isolated Corp",
				].join("\n"),
				now: FIXED_NOW,
			});
			expect((await listContacts(orgA.id)).data).toHaveLength(1);
			expect((await listContacts(orgB.id)).data).toHaveLength(0);
			expect(await companyForEmail(orgB.id, "only-a@isolated.co")).toBeNull();
			expect(
				await db
					.select()
					.from(schema.suppressions)
					.where(eq(schema.suppressions.organization_id, orgB.id)),
			).toHaveLength(0);

			// MCP permission check: viewer ("member") is refused; owner can dry_run
			const viewer = await seedUser(orgA.id, "member");
			const viewerMcp = await connectMcp(viewer.userId, viewer.email);
			const denied = await viewerMcp.call("import_contacts_bundle", {
				content: "email\nx@y.test",
				dry_run: true,
			});
			expect(denied.failed).toMatch(/don't have permission/);

			const owner = await seedUser(orgA.id, "owner");
			const ownerMcp = await connectMcp(owner.userId, owner.email);
			const dry = await ownerMcp.call("import_contacts_bundle", {
				content: "email,active_subscription,email_disabled\nreader@sub.test,true,false",
				dry_run: true,
			});
			expect(dry).toMatchObject({
				dry_run: true,
				detected_source: "substack",
				valid: 1,
				imported: 0,
			});
		});
	});
});
