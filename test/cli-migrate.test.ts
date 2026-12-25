import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { companyForEmail } from "@/server/companies";
import { createSegment, createTopic, getContact, listContacts } from "@/server/contacts";
import { db, schema } from "@/server/db";
// @ts-expect-error: the CLI is plain JavaScript with no types.
import { detectCsvDelimiter, parseCsv, parseCsvWithLines } from "../cli/csv.mjs";
import {
	formatMigrationSummary,
	parseMigrationFile,
	runMigration,
	// @ts-expect-error: the CLI is plain JavaScript with no types.
} from "../cli/migrate.mjs";
import { seedOrg } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

function makeApi(token: string) {
	return async (
		method: string,
		path: string,
		body?: unknown,
		query: Record<string, string> = {},
	) => {
		const url = new URL(`https://mailroom.test/api${path}`);
		for (const [k, v] of Object.entries(query)) {
			if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
		}
		const res = await handleApi(
			new Request(url, {
				method,
				headers: {
					authorization: `Bearer ${token}`,
					...(body ? { "content-type": "application/json" } : {}),
				},
				...(body ? { body: JSON.stringify(body) } : {}),
			}),
		);
		const text = await res.text();
		const data = text ? JSON.parse(text) : null;
		if (!res.ok) throw new Error(`${res.status} ${data?.message ?? res.statusText}`);
		return data;
	};
}

describe("CLI migrate & CSV reader", () => {
	it("strips UTF-8 BOM, auto-detects delimiters, and preserves quoted newlines & unquoted mid-field quotes", () => {
		const csv =
			'\uFEFF"email";first_name;notes\r\n' +
			'ana@acme.test;Ana;"Multi\r\nline;note"\r\n' +
			'bob@acme.test;Bob;O\'Brien "Bob" Jr\r\n';

		expect(detectCsvDelimiter(csv)).toBe(";");
		const withLines = parseCsvWithLines(csv);
		expect(withLines.delimiter).toBe(";");
		expect(withLines.rows).toEqual([
			{ line: 1, cells: ["email", "first_name", "notes"] },
			{ line: 2, cells: ["ana@acme.test", "Ana", "Multi\nline;note"] },
			{ line: 4, cells: ["bob@acme.test", "Bob", 'O\'Brien "Bob" Jr'] },
		]);

		// Comma CSV containing semicolons inside values stays intact when parsed with detected delimiter
		const commaWithSemi = "email,tags\nana@acme.test,vip;beta";
		expect(parseCsv(commaWithSemi, detectCsvDelimiter(commaWithSemi))).toEqual([
			["email", "tags"],
			["ana@acme.test", "vip;beta"],
		]);
	});

	it("runs offline dry-run preview with zero API calls, strictest duplicate handling, and clear summary formatting", async () => {
		const csv = [
			"\uFEFFEmail Address;First Name;MEMBER_RATING;Status;Company;Plan",
			"dup@acme.co;Ana;4;unsubscribed;Acme Corp;Pro",
			"DUP@acme.co;;4;subscribed;Acme Corp;Pro",
			"cleaned@acme.co;Bob;1;cleaned;Acme Corp;Pro",
			"not-valid;Oops;1;subscribed;Acme Corp;Pro",
		].join("\n");

		const plan = parseMigrationFile(csv, { source: "auto" });
		const apiSpy = vi.fn();
		const summary = await runMigration(apiSpy, plan, { dryRun: true });

		expect(apiSpy).not.toHaveBeenCalled();
		expect(summary).toMatchObject({
			dry_run: true,
			detected_source: "mailchimp",
			format: "csv",
			delimiter: ";",
			total_rows: 4,
			valid: 2,
			imported: 0,
			duplicates_collapsed: 1,
			unsubscribed: 2,
			suppressions_detected: 1,
			suppressions_synced: 0,
			companies_detected: 1,
			companies_synced: 0,
			skipped: 1,
			errors: [],
		});
		expect(summary.row_errors).toEqual([
			{ row: 5, email: "not-valid", reason: "invalid email address" },
		]);

		const formatted = formatMigrationSummary(summary, "mailchimp.csv");
		expect(formatted).toContain("mailchimp.csv — DRY RUN (no changes written)");
		expect(formatted).toContain("Source:        mailchimp [csv (semicolon)]");
		expect(formatted).toContain("1 duplicate collapsed");
		expect(formatted).toContain("row 5 (not-valid): invalid email address");
	});

	it("doesn't suppress an address for a temporary bounce or block", () => {
		const plan = parseMigrationFile(
			"email,status\nsoft@tmp.co,soft_bounce\nblock@tmp.co,blocked\nhard@tmp.co,hard_bounce",
		);
		expect(plan.suppressions.map((s: { email: string }) => s.email)).toEqual(["hard@tmp.co"]);
		expect(plan.unsubscribed).toBe(1);
	});

	it("rejects unknown --source, empty files, invalid JSON, and CSVs missing an email column", () => {
		expect(() => parseMigrationFile("email\na@b.co", { source: "unknown_esp" })).toThrow(
			/unknown --source/,
		);
		expect(() => parseMigrationFile("   ")).toThrow(/empty/);
		expect(() => parseMigrationFile("{bad json")).toThrow(/invalid JSON/);
		expect(() => parseMigrationFile("first_name,last_name\nAna,Lopez")).toThrow(/email column/);
	});

	it("executes a live CLI migration end-to-end against Mailroom API (contacts, segment, suppressions, companies)", async () => {
		const org = await seedOrg();
		const { token } = await createKey({
			organizationId: org.id,
			name: "cli-migrate",
			permission: "full",
		});
		const seg = await createSegment(org.id, { name: "Migrated" });
		const api = makeApi(token);

		const kitJson = JSON.stringify({
			subscribers: [
				{
					email_address: "alice@rocket.co",
					first_name: "Alice",
					state: "active",
					fields: { company: "Rocket Co", plan: "Scale" },
				},
				{
					email_address: "bounced@rocket.co",
					first_name: "Old",
					state: "bounced",
					fields: { company: "Rocket Co", plan: "Scale" },
				},
				{
					email_address: "alice@rocket.co",
					first_name: "Alice",
					state: "cancelled",
				},
			],
		});

		const plan = parseMigrationFile(kitJson, { source: "auto" });
		const res = await runMigration(api, plan, { dryRun: false, segment: seg.id });

		expect(res).toMatchObject({
			dry_run: false,
			detected_source: "kit",
			format: "json",
			total_rows: 3,
			valid: 2,
			imported: 2,
			added: 2,
			updated: 0,
			duplicates_collapsed: 1,
			unsubscribed: 2,
			suppressions_detected: 1,
			suppressions_synced: 1,
			companies_detected: 1,
			companies_synced: 2,
			errors: [],
		});

		// Alice had active + cancelled duplicate -> strictest unsubscribed=true won!
		expect((await getContact(org.id, "alice@rocket.co")).unsubscribed).toBe(true);
		expect((await listContacts(org.id, { segment: seg.id })).data).toHaveLength(2);
		expect((await companyForEmail(org.id, "alice@rocket.co"))?.name).toBe("Rocket Co");

		const sups = await db
			.select()
			.from(schema.suppressions)
			.where(eq(schema.suppressions.organization_id, org.id));
		expect(sups.map((s) => s.address)).toEqual(["bounced@rocket.co"]);
	});

	it("supports --topic live migration without opting unsubscribed contacts into the topic", async () => {
		const org = await seedOrg();
		const { token } = await createKey({
			organizationId: org.id,
			name: "cli-topic",
			permission: "full",
		});
		const topic = await createTopic(org.id, {
			name: "Weekly Digest",
			default_subscription: "opt_out",
		});
		const api = makeApi(token);

		const csv = [
			"email,name,active_subscription,email_disabled,tier",
			"in@news.test,In Reader,true,false,paid",
			"out@news.test,Out Reader,true,true,paid",
		].join("\n");

		const plan = parseMigrationFile(csv, { source: "substack" });
		const res = await runMigration(api, plan, { dryRun: false, topic: topic.id });
		expect(res.imported).toBe(2);
		expect(res.errors).toEqual([]);

		const optedIn = await getContact(org.id, "in@news.test");
		const optedOut = await getContact(org.id, "out@news.test");
		expect(optedIn.unsubscribed).toBe(false);
		expect(optedOut.unsubscribed).toBe(true);

		const topicRows = await db
			.select()
			.from(schema.contactTopics)
			.where(eq(schema.contactTopics.topic_id, topic.id));
		expect(topicRows.map((r) => ({ id: r.contact_id, sub: r.subscription }))).toEqual([
			{ id: optedIn.id, sub: "opt_in" },
		]);
	});
});
