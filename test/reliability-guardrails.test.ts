import { describe, expect, it } from "vitest";
import { formatCsvCell, toCsv } from "@/lib/csv";
import { buildMime } from "@/server/aws/mime";
import { addComment, openComments } from "@/server/comments";
import { db, schema } from "@/server/db";
import { storeReport } from "@/server/dmarc-reports";
import { checkLinks } from "@/server/link-check";
import { orgLogos } from "@/server/org-logos";
import { peopleNames } from "@/server/people";
import { createEmails, parseSend } from "@/server/send";
import { fakeOutside, seedOrg, uid } from "./helpers";

/**
 * Regression tests for docs/reliability-checklist.md invariants:
 * - #18: D1 100-parameter limit chunking across openComments, peopleNames, orgLogos, storeReport
 * - #13: MIME header CRLF/NUL injection & CSV formula injection neutralization
 * - SSRF guards on pre-send link checker and remote attachment fetcher (including redirects)
 * - #11: Multi-tenant scoping on comments
 */

describe("Checklist #18: D1 100-parameter limit chunking", () => {
	it("openComments handles >100 subject IDs without exceeding D1 param limit or dropping tail IDs", async () => {
		const org = await seedOrg();
		const other = await seedOrg();
		const userId = `u_${uid()}`;
		await db.insert(schema.user).values({ id: userId, name: "Ana", email: `${userId}@x.test` });

		const ids = Array.from({ length: 115 }, (_, i) => `brc_${uid()}_${i}`);
		const tailId = ids[110] as string;
		await addComment({
			organizationId: org.id,
			type: "broadcast",
			id: tailId,
			userId,
			body: "Check the footer link",
			now: Date.parse("2026-06-01T12:00:00.000Z"),
		});
		// Another org's comment on the same subject id must never leak (Checklist #11).
		await addComment({
			organizationId: other.id,
			type: "broadcast",
			id: tailId,
			userId,
			body: "Other tenant comment",
			now: Date.parse("2026-06-01T12:00:00.000Z"),
		});

		const counts = await openComments(org.id, "broadcast", ids);
		expect(counts.get(tailId)).toBe(1);
		expect(counts.size).toBe(1);
	});

	it("peopleNames resolves >100 distinct user IDs across chunks", async () => {
		const tailUser = `u_tail_${uid()}`;
		await db
			.insert(schema.user)
			.values({ id: tailUser, name: "Tail Person", email: `${tailUser}@x.test` });
		const ids = [...Array.from({ length: 105 }, (_, i) => `missing_${uid()}_${i}`), tailUser];
		const map = await peopleNames(ids);
		expect(map[tailUser]).toBe("Tail Person");
	});

	it("orgLogos queries >55 organization IDs without hitting D1 2*N param limit", async () => {
		const org = await seedOrg();
		const ids = [...Array.from({ length: 60 }, (_, i) => `org_missing_${uid()}_${i}`), org.id];
		const logos = await orgLogos(ids);
		expect(logos).toBeInstanceOf(Map);
	});

	it("storeReport finds our domain even when a DMARC report has >95 unique header_from domains", async () => {
		const org = await seedOrg();
		const fixedNow = Date.parse("2026-06-15T12:00:00.000Z");
		const decoys = Array.from({ length: 95 }, (_, i) => ({
			header_from: `decoy-${i}-${uid()}.invalid`,
			source_ip: "198.51.100.1",
			count: 1,
			disposition: "none",
			dkim: "fail",
			spf: "fail",
			dkim_domain: null,
			spf_domain: null,
		}));
		const kept = await storeReport(
			{
				reporter: "BigProvider",
				report_id: `rep_${uid()}`,
				domain: `parent-${uid()}.invalid`,
				policy: "none",
				begin_at: "2026-06-14T00:00:00.000Z",
				end_at: "2026-06-15T00:00:00.000Z",
				rows: [
					...decoys,
					{
						header_from: org.domain,
						source_ip: "203.0.113.10",
						count: 42,
						disposition: "none",
						dkim: "pass",
						spf: "pass",
						dkim_domain: org.domain,
						spf_domain: org.domain,
					},
				],
			},
			fixedNow,
		);
		expect(kept).toBe(true);
	});
});

describe("Checklist #13: MIME header CRLF injection & CSV formula neutralization", () => {
	it("buildMime strips CR/LF/NUL from attachment contentType, contentId, filename and messageId", () => {
		const mime = buildMime({
			from: "Sender <a@example.com>",
			to: ["b@example.com"],
			subject: "Report",
			html: '<p>See <img src="cid:img1"></p>',
			messageId: "id1@example.com>\r\nBcc: evil@attacker.test",
			date: new Date("2026-06-01T12:00:00.000Z"),
			attachments: [
				{
					filename: "logo.png\r\nX-Injected: yes",
					content: "AAAA",
					contentType: "image/png\r\nX-Evil-Inline: 1",
					contentId: "img1>\r\nX-Evil-Cid: 1",
				},
				{
					filename: "doc.pdf",
					content: "AAAA",
					contentType: "application/pdf\r\nX-Evil-File: 1",
				},
			],
		});
		const lines = mime.split("\r\n");
		expect(lines.some((l) => /^X-Evil-|^X-Injected:|^Bcc:/i.test(l))).toBe(false);
	});

	it("parseSend rejects attachment content_type, content_id, and filename with line breaks", () => {
		expect(() =>
			parseSend({
				from: "a@example.com",
				to: "b@example.com",
				subject: "Hi",
				text: "Body",
				attachments: [
					{
						filename: "a.txt",
						content: "YQ==",
						content_type: "text/plain\r\nBcc: evil@x.test",
					},
				],
			}),
		).toThrow();
		expect(() =>
			parseSend({
				from: "a@example.com",
				to: "b@example.com",
				subject: "Hi",
				text: "Body",
				attachments: [
					{
						filename: "a.txt",
						content: "YQ==",
						content_id: "cid1\nX-Inject: 1",
					},
				],
			}),
		).toThrow();
	});

	it("formatCsvCell & toCsv neutralize spreadsheet formulas including leading whitespace/newlines", () => {
		expect(formatCsvCell('=HYPERLINK("https://evil.test")')).toMatch(/^"'=HYPERLINK/);
		expect(formatCsvCell("  =SUM(A1:A2)")).toBe("'  =SUM(A1:A2)");
		expect(formatCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
		expect(formatCsvCell("-2+3")).toBe("'-2+3");
		expect(formatCsvCell("@SUM(1,2)")).toBe('"\'@SUM(1,2)"');
		expect(formatCsvCell("\n=1+1")).toBe('"\'\\n=1+1"'.replace("\\n", "\n"));
		expect(formatCsvCell(42)).toBe("42");
		expect(formatCsvCell("Normal text")).toBe("Normal text");
		expect(
			toCsv([
				["Name", "Count"],
				["=1+1", 3],
			]),
		).toBe("Name,Count\r\n'=1+1,3");
	});
});

describe("SSRF guardrails on link checker and attachment fetcher", () => {
	it("checkLinks refuses private, localhost, metadata URLs and redirects to private hosts", async () => {
		const fetched: string[] = [];
		fakeOutside({
			extra: (url) => {
				fetched.push(url.toString());
				if (url.host === "redirect.test") {
					return new Response(null, {
						status: 302,
						headers: { location: "http://169.254.169.254/latest/meta-data/" },
					});
				}
				if (url.host === "public.test") return new Response("", { status: 200 });
				return undefined;
			},
		});

		const res = await checkLinks(
			[
				'<a href="http://127.0.0.1:8080/admin">local</a>',
				'<a href="http://169.254.169.254/latest/meta-data/">meta</a>',
				'<a href="https://redirect.test/bounce">redir</a>',
				'<a href="https://public.test/ok">ok</a>',
			].join(""),
		);

		const byUrl = Object.fromEntries(res.checked.map((r) => [r.url, r]));
		expect(byUrl["http://127.0.0.1:8080/admin"]?.state).toBe("broken");
		expect(byUrl["http://169.254.169.254/latest/meta-data/"]?.state).toBe("broken");
		expect(byUrl["https://redirect.test/bounce"]?.state).toBe("broken");
		expect(byUrl["https://public.test/ok"]?.state).toBe("ok");
		expect(fetched.some((u) => u.includes("127.0.0.1") || u.includes("169.254.169.254"))).toBe(
			false,
		);
	});

	it("createEmails refuses remote attachment paths pointing to or redirecting to private hosts", async () => {
		const org = await seedOrg();
		const fetched: string[] = [];
		fakeOutside({
			extra: (url) => {
				fetched.push(url.toString());
				if (url.host === "redir-attach.test") {
					return new Response(null, {
						status: 302,
						headers: { location: "http://127.0.0.1:3000/secret" },
					});
				}
				return undefined;
			},
		});

		await expect(
			createEmails(org.id, [
				parseSend({
					from: `hi@${org.domain}`,
					to: "ana@cliente.test",
					subject: "File",
					text: "Attached",
					attachments: [
						{
							filename: "meta.txt",
							path: "http://169.254.169.254/latest/meta-data/",
						},
					],
				}),
			]),
		).rejects.toThrow(/private or local/i);

		await expect(
			createEmails(org.id, [
				parseSend({
					from: `hi@${org.domain}`,
					to: "ana@cliente.test",
					subject: "File",
					text: "Attached",
					attachments: [
						{
							filename: "secret.txt",
							path: "https://redir-attach.test/file.txt",
						},
					],
				}),
			]),
		).rejects.toThrow(/private or local/i);

		expect(fetched.some((u) => u.includes("127.0.0.1") || u.includes("169.254.169.254"))).toBe(
			false,
		);
	});
});
