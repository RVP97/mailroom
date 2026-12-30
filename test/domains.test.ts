import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "@/server/db";
import {
	addDomain,
	checkPendingDomains,
	dnsRecords,
	ownershipHost,
	ownershipValue,
	removeDomain,
	verifyDomain,
} from "@/server/provision";
import { clearSettingsCache, setSetting } from "@/server/settings";
import { fakeOutside, seedOrg, uid } from "./helpers";

/** SES's identity and tenant endpoints; `existing` identities answer AlreadyExists on create. */
function fakeSes(
	existing: Record<string, { MailFromDomain?: string }> = {},
	txt: Record<string, string[]> = {},
) {
	const ses: string[] = [];
	fakeOutside({
		txt,
		extra: async (url, init) => {
			if (url.host !== "email.us-east-1.amazonaws.com") return undefined;
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			ses.push(`${method} ${url.pathname}`);
			if (method === "POST" && url.pathname === "/v2/email/identities") {
				if (body.EmailIdentity in existing)
					return Response.json(
						{ message: "exists" },
						{ status: 400, headers: { "x-amzn-ErrorType": "AlreadyExistsException" } },
					);
				return Response.json({ DkimAttributes: { Tokens: ["n1", "n2", "n3"] } });
			}
			if (method === "GET" && url.pathname.startsWith("/v2/email/identities/")) {
				const name = decodeURIComponent(url.pathname.split("/").pop() ?? "");
				return Response.json({
					// An identity that was there before is verified in SES already.
					VerifiedForSendingStatus: name in existing,
					DkimAttributes: {
						Tokens: ["e1", "e2", "e3"],
						Status: name in existing ? "SUCCESS" : "PENDING",
					},
					MailFromAttributes: existing[name]?.MailFromDomain
						? { MailFromDomain: existing[name].MailFromDomain }
						: {},
				});
			}
			return Response.json({});
		},
	});
	return ses;
}

const domainRow = (id: string) =>
	db.select().from(schema.domains).where(eq(schema.domains.id, id)).get();

describe("domains", () => {
	beforeEach(async () => {
		clearSettingsCache();
		await setSetting("aws_account_id", "123456789012");
	});

	it("removing a domain Mailroom created unlinks it from the tenant, then deletes the identity", async () => {
		const org = await seedOrg();
		const name = `new-${uid()}.test`;
		const ses = fakeSes();
		const d = await addDomain(org.id, name);
		expect(d.ses_owned).toBe(true);
		expect(ses).toContain(`PUT /v2/email/identities/${name}/mail-from`);

		ses.length = 0;
		await removeDomain(org.id, d.id);
		expect(ses).toEqual([
			"POST /v2/email/tenants/resources/delete",
			`DELETE /v2/email/identities/${name}`,
		]);
		expect(await domainRow(d.id)).toBeUndefined();
	});

	it("an identity that was already in SES keeps its MAIL FROM, and removing it only unlinks it", async () => {
		const org = await seedOrg();
		const name = `old-${uid()}.test`;
		const ses = fakeSes({ [name]: { MailFromDomain: `send.${name}` } });
		const d = await addDomain(org.id, name);
		expect(d.ses_owned).toBe(false);
		expect(d.mail_from).toBe(`send.${name}`);
		expect(d.dkim_tokens).toEqual(["e1", "e2", "e3"]);
		expect(ses.some((c) => c.endsWith("/mail-from"))).toBe(false);

		ses.length = 0;
		await removeDomain(org.id, d.id);
		expect(ses).toEqual(["POST /v2/email/tenants/resources/delete"]);
		expect(await domainRow(d.id)).toBeUndefined();
	});

	it("an identity already in SES without a MAIL FROM gets bounce.<domain>", async () => {
		const org = await seedOrg();
		const name = `bare-${uid()}.test`;
		const ses = fakeSes({ [name]: {} });
		const d = await addDomain(org.id, name);
		expect(d.ses_owned).toBe(false);
		expect(d.mail_from).toBe(`bounce.${name}`);
		expect(ses).toContain(`PUT /v2/email/identities/${name}/mail-from`);
	});

	it("an identity SES already verified stays pending until the brand proves the domain with a TXT record", async () => {
		const org = await seedOrg();
		const name = `taken-${uid()}.test`;
		fakeSes({ [name]: {} });
		const d = await addDomain(org.id, name);
		const proof = dnsRecords(d).find((r) => r.record === "Ownership");
		expect(proof).toMatchObject({
			type: "TXT",
			name: ownershipHost(name),
			value: `"${ownershipValue(org.id)}"`,
		});
		// SES says verified (someone else's DKIM records): not enough.
		expect((await verifyDomain(org.id, d.id)).status).toBe("pending");
		// Another brand's proof isn't this one's.
		fakeSes({ [name]: {} }, { [ownershipHost(name)]: [ownershipValue("someone-else")] });
		expect((await verifyDomain(org.id, d.id)).status).toBe("pending");
		fakeSes({ [name]: {} }, { [ownershipHost(name)]: [ownershipValue(org.id)] });
		const verified = await verifyDomain(org.id, d.id);
		expect(verified.status).toBe("verified");
		expect(dnsRecords(verified).some((r) => r.record === "Ownership")).toBe(false);
	});

	it("a domain Mailroom created needs no TXT proof", async () => {
		const org = await seedOrg();
		fakeSes();
		const d = await addDomain(org.id, `fresh-${uid()}.test`);
		expect(dnsRecords(d).some((r) => r.record === "Ownership")).toBe(false);
	});
});

describe("a domain SES gave up on", () => {
	const TOKENS = ["t1", "t2", "t3"];
	const HOUR = 3_600_000;
	const NOW = Date.UTC(2026, 10, 20, 12);
	const at = (ms: number) => new Date(NOW + ms).toISOString();

	/** SES's side of one domain: what it says, and what it was asked to do. */
	function gaveUp(
		name: string,
		o: {
			dkim?: string;
			mailFrom?: string;
			dns?: "dkim" | "mx" | "both";
			denied?: boolean;
		} = {},
	) {
		const state = { dkim: o.dkim ?? "FAILED", mailFrom: o.mailFrom ?? "FAILED" };
		const asked: string[] = [];
		const has = (what: string) => o.dns === "both" || o.dns === what;
		fakeOutside({
			cname: has("dkim")
				? Object.fromEntries(
						TOKENS.map((t) => [`${t}._domainkey.${name}`, `${t}.dkim.amazonses.com`]),
					)
				: {},
			mx: {
				[`bounce.${name}`]: has("mx") ? ["feedback-smtp.us-east-1.amazonses.com"] : [],
			},
			extra: async (url, init) => {
				if (url.host !== "email.us-east-1.amazonaws.com") return undefined;
				if (init?.method === "PUT") {
					const what = url.pathname.split(`${name}/`)[1] ?? url.pathname;
					asked.push(what);
					// As SES does: this call changes the key's length, it doesn't look again.
					if (what !== "mail-from")
						return Response.json(
							{ message: "Signing key length parameter is null or empty" },
							{ status: 400, headers: { "x-amzn-ErrorType": "BadRequestException" } },
						);
					state.mailFrom = "PENDING";
					return Response.json({});
				}
				if (init?.method === "POST" && url.pathname === "/") {
					const params = Object.fromEntries(new URLSearchParams(String(init.body)));
					asked.push(params.Action ?? "");
					if (o.denied)
						return new Response(
							"<ErrorResponse><Error><Type>Sender</Type><Code>AccessDenied</Code><Message>not authorized</Message></Error></ErrorResponse>",
							{ status: 403 },
						);
					expect(params).toEqual({
						Action: "VerifyDomainDkim",
						Version: "2010-12-01",
						Domain: name,
					});
					state.dkim = "PENDING";
					return new Response(
						`<VerifyDomainDkimResponse><VerifyDomainDkimResult><DkimTokens>${TOKENS.map((t) => `<member>${t}</member>`).join("")}</DkimTokens></VerifyDomainDkimResult></VerifyDomainDkimResponse>`,
					);
				}
				return Response.json({
					VerifiedForSendingStatus: state.dkim === "SUCCESS",
					DkimAttributes: { Status: state.dkim, Tokens: TOKENS },
					MailFromAttributes: {
						MailFromDomain: `bounce.${name}`,
						MailFromDomainStatus: state.mailFrom,
					},
				});
			},
		});
		return { asked, state };
	}

	async function domain(over: Partial<typeof schema.domains.$inferInsert> = {}) {
		const org = await seedOrg();
		const name = `late-${uid()}.test`;
		const row = {
			id: uid(),
			organization_id: org.id,
			name,
			status: "failed",
			dkim_tokens: TOKENS,
			dkim_status: "FAILED",
			mail_from: `bounce.${name}`,
			mail_from_status: "FAILED",
			region: "us-east-1",
			ses_owned: true,
			created_at: at(-10 * 24 * HOUR),
			checked_at: at(-2 * HOUR),
			...over,
		};
		await db.insert(schema.domains).values(row);
		return { org, name, id: row.id };
	}

	beforeEach(async () => {
		await db.delete(schema.domains);
	});

	it("isn't asked about again while its records are missing", async () => {
		const { org, name, id } = await domain();
		const { asked } = gaveUp(name);
		expect((await verifyDomain(org.id, id)).status).toBe("failed");
		expect(asked).toEqual([]);
	});

	it("goes back to pending, with the same records, once they're in DNS", async () => {
		const { org, name, id } = await domain();
		const { asked } = gaveUp(name, { dns: "both" });
		expect(await verifyDomain(org.id, id)).toMatchObject({
			status: "pending",
			dkim_status: "PENDING",
			mail_from_status: "PENDING",
			dkim_tokens: TOKENS,
		});
		expect(asked).toEqual(["mail-from", "VerifyDomainDkim"]);
	});

	it("restarts only the part whose records are there", async () => {
		const { org, name, id } = await domain();
		const { asked } = gaveUp(name, { dns: "mx" });
		expect(await verifyDomain(org.id, id)).toMatchObject({
			status: "failed",
			mail_from_status: "PENDING",
		});
		expect(asked).toEqual(["mail-from"]);
	});

	it("a verified domain whose MAIL FROM failed gets it back and stays verified", async () => {
		const { org, name, id } = await domain({ status: "verified", dkim_status: "SUCCESS" });
		const { asked } = gaveUp(name, { dkim: "SUCCESS", dns: "both" });
		expect(await verifyDomain(org.id, id)).toMatchObject({
			status: "verified",
			mail_from_status: "PENDING",
		});
		expect(asked).toEqual(["mail-from"]);
	});

	it("leaves an identity Mailroom didn't make as it is", async () => {
		const { org, name, id } = await domain({ ses_owned: false, owner_proven: true });
		const { asked } = gaveUp(name, { dns: "both" });
		expect((await verifyDomain(org.id, id)).status).toBe("failed");
		expect(asked).toEqual([]);
	});

	it("says which permission the AWS key is missing, and keeps what it learned", async () => {
		const { org, name, id } = await domain();
		gaveUp(name, { dns: "both", denied: true });
		await expect(verifyDomain(org.id, id)).rejects.toThrow(/ses:VerifyDomainDkim/);
		expect(await domainRow(id)).toMatchObject({
			status: "failed",
			mail_from_status: "PENDING",
		});
	});

	it("is looked at every hour, then on each run until SES verifies it", async () => {
		const { name, id } = await domain({ checked_at: at(-0.5 * HOUR) });
		const { asked, state } = gaveUp(name, { dns: "both" });
		await checkPendingDomains(NOW);
		expect(asked).toEqual([]);
		await checkPendingDomains(NOW + HOUR);
		expect(asked).toEqual(["mail-from", "VerifyDomainDkim"]);
		expect(await domainRow(id)).toMatchObject({ status: "pending" });
		// Added ten days ago, but SES looks for its records again: no waiting for the daily check.
		state.dkim = "SUCCESS";
		await checkPendingDomains(NOW + HOUR);
		expect(await domainRow(id)).toMatchObject({ status: "verified" });
	});

	it("one that's settled still waits for its daily check", async () => {
		const { name, id } = await domain({
			status: "verified",
			dkim_status: "SUCCESS",
			mail_from_status: "SUCCESS",
		});
		gaveUp(name, { dkim: "FAILED", mailFrom: "SUCCESS" });
		await checkPendingDomains(NOW);
		expect((await domainRow(id))?.status).toBe("verified");
		await checkPendingDomains(NOW + 23 * HOUR);
		expect((await domainRow(id))?.status).toBe("failed");
	});
});
