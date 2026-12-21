import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { packSetup, type SetupItem, type SetupKey, unpackSetup } from "@/lib/setup";
import { db, schema } from "@/server/db";
import { buildServer } from "@/server/mcp/server";
import { type McpContext, memberships } from "@/server/mcp/tools";
import { forgetOrg } from "@/server/org";
import { addDomain, removeDomain, setUpOrganization, verifyDomain } from "@/server/provision";
import { createEmails, parseSend } from "@/server/send";
import { clearSettingsCache, setSetting } from "@/server/settings";
import { forgetSesAnswers, type SetupViewer, setupStatus } from "@/server/setup-status";
import { iso } from "@/server/time";
import { saveBrandTransport } from "@/server/transports";
import { fakeOutside, seedOrg, TOPIC, uid } from "./helpers";

/** The setup checklist: each step's real state, and the way around AWS with Resend or Postmark. */

const vars = env as unknown as Record<string, string | undefined>;
const kept = { ...vars };
const ADMIN: SetupViewer = { isAdmin: true, can: () => true };
const MEMBER: SetupViewer = { isAdmin: false, can: () => false };
const DAY = 86_400_000;

const PRODUCTION = {
	ProductionAccessEnabled: true,
	SendingEnabled: true,
	EnforcementStatus: "HEALTHY",
	SendQuota: { Max24HourSend: 50000, MaxSendRate: 14, SentLast24Hours: 0 },
};
type Reply = { status?: number; type?: string; body: unknown };

/** SES's account answers with this; Resend takes every email. */
function outside(account: Reply = { body: PRODUCTION }, txt: Record<string, string[]> = {}) {
	return fakeOutside({
		txt,
		extra: (url) => {
			if (url.pathname === "/v2/email/account")
				return Response.json(account.body, {
					status: account.status ?? 200,
					headers: account.type ? { "x-amzn-errortype": account.type } : {},
				});
			if (url.host === "api.resend.com") return Response.json({ id: `re_${uid()}` });
			return undefined;
		},
	});
}

async function newOrg() {
	const id = `org_${uid()}`;
	await db
		.insert(schema.organization)
		.values({ id, name: `Org ${id}`, slug: id.replace(/_/g, "-"), createdAt: new Date() });
	return id;
}

async function email(org: string, o: Partial<typeof schema.emails.$inferInsert> = {}) {
	await db.insert(schema.emails).values({
		id: `em_${uid()}`,
		organization_id: org,
		from: "test@acme.test",
		to: ["ana@cliente.test"],
		recipient: "ana@cliente.test",
		subject: "Hello",
		status: "sent",
		source: "dashboard",
		created_at: iso(),
		...o,
	});
}

async function events() {
	await setSetting("sns_topic_arn", TOPIC);
	await setSetting("sns_subscription_confirmed_at", iso());
}

const states = (items: SetupItem[]) =>
	Object.fromEntries(items.map((i) => [i.key, i.state])) as Record<SetupKey, string>;
const one = (items: SetupItem[], key: SetupKey) => items.find((i) => i.key === key) as SetupItem;

beforeEach(async () => {
	vi.restoreAllMocks();
	vi.spyOn(console, "error").mockImplementation(() => {});
	await db.delete(schema.appSettings);
	clearSettingsCache();
	forgetSesAnswers();
});
afterEach(() => {
	for (const k of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION", "BETTER_AUTH_URL"])
		vars[k] = kept[k];
});

describe("through Amazon SES", () => {
	it("starts at the keys, and asks AWS nothing without them", async () => {
		vars.AWS_ACCESS_KEY_ID = undefined;
		const aws = outside();
		const s = await setupStatus(await newOrg(), ADMIN);
		expect(states(s.items)).toEqual({
			keys: "todo",
			region: "blocked",
			access: "blocked",
			events: "blocked",
			sending: "blocked",
			domain: "blocked",
			first_email: "blocked",
		});
		expect(s).toMatchObject({ done: false, via: "ses", next: "keys", can_skip_aws: true });
		expect(one(s.items, "keys").action).toMatchObject({ to: "/admin", hash: "aws-user" });
		expect(aws.calls).toHaveLength(0);
	});

	it.each([
		[
			"UnrecognizedClientException",
			"The security token included in the request is invalid.",
			/doesn't know this access key/,
		],
		[
			"SignatureDoesNotMatch",
			"The request signature we calculated does not match",
			/secret doesn't belong/,
		],
		[
			"AccessDeniedException",
			"User: arn:aws:iam::1:user/mailroom is not authorized to perform: ses:GetAccount on resource: *",
			/isn't allowed to do ses:GetAccount/,
		],
	])("says what %s means, with AWS's own words", async (type, message, plain) => {
		outside({ status: 403, type, body: { message } });
		const id = await newOrg();
		const keys = one((await setupStatus(id, ADMIN)).items, "keys");
		expect(keys).toMatchObject({ state: "failed", error: message });
		expect(keys.detail).toMatch(plain);
		// AWS's words name the account: a member hears only who to ask.
		const theirs = one((await setupStatus(id, MEMBER)).items, "keys");
		expect(theirs).toMatchObject({ error: null, action: null });
		expect(theirs.ask).toMatch(/admins/);
	});

	it("refuses a region SES isn't in, without calling it", async () => {
		vars.AWS_REGION = "us-east";
		const aws = outside();
		const s = await setupStatus(await newOrg(), ADMIN);
		expect(one(s.items, "region")).toMatchObject({ state: "failed", note: "us-east" });
		expect(aws.calls).toHaveLength(0);
	});

	it("notices a domain left in another region", async () => {
		outside();
		const org = await seedOrg();
		await db
			.update(schema.domains)
			.set({ region: "eu-west-1" })
			.where(eq(schema.domains.id, org.domainId));
		const region = one((await setupStatus(org.id, ADMIN)).items, "region");
		expect(region.state).toBe("failed");
		expect(region.detail).toMatch(/eu-west-1 \(Ireland\), but AWS_REGION is us-east-1/);
	});

	it.each([
		[undefined, "todo"],
		["PENDING", "waiting"],
		["DENIED", "failed"],
	])("follows the request for production access (%s)", async (status, state) => {
		outside({
			body: {
				...PRODUCTION,
				ProductionAccessEnabled: false,
				Details: status ? { ReviewDetails: { Status: status } } : undefined,
			},
		});
		const s = await setupStatus(await newOrg(), ADMIN);
		expect(one(s.items, "access").state).toBe(state);
		// It takes a day, so the next step never waits for it.
		expect(one(s.items, "events").state).toBe("todo");
	});

	it("walks through events, sending, a domain and the first email", async () => {
		outside();
		const id = await newOrg();
		expect((await setupStatus(id, ADMIN)).next).toBe("events");
		await setSetting("sns_topic_arn", TOPIC);
		expect(one((await setupStatus(id, ADMIN)).items, "events").state).toBe("waiting");
		await events();
		expect((await setupStatus(id, ADMIN)).next).toBe("sending");
		await db.insert(schema.orgSending).values({
			organization_id: id,
			status: "error",
			last_error: "User is not authorized to perform: ses:CreateTenant",
			updated_at: iso(),
		});
		const failed = one((await setupStatus(id, ADMIN)).items, "sending");
		expect(failed.state).toBe("failed");
		expect(failed.detail).toMatch(/ses:CreateTenant/);
		await db
			.update(schema.orgSending)
			.set({ status: "ready", last_error: null })
			.where(eq(schema.orgSending.organization_id, id));
		expect((await setupStatus(id, ADMIN)).next).toBe("domain");
		const domain = {
			id: `dom_${uid()}`,
			organization_id: id,
			name: `${uid()}.test`,
			dkim_tokens: ["a"],
			region: "us-east-1",
			created_at: iso(),
		};
		await db.insert(schema.domains).values(domain);
		const waiting = await setupStatus(id, ADMIN);
		expect(waiting.next).toBe("domain");
		expect(one(waiting.items, "domain").action).toMatchObject({ to: `/domains/${domain.id}` });
		await db
			.update(schema.domains)
			.set({ status: "verified" })
			.where(eq(schema.domains.id, domain.id));
		const last = await setupStatus(id, ADMIN);
		expect(last.next).toBe("first_email");
		expect(one(last.items, "first_email").action).toMatchObject({
			kind: "test",
			from: `test@${domain.name}`,
		});
	});

	it("offers to set up sending only once SES answers", async () => {
		await events();
		outside({ status: 403, type: "SignatureDoesNotMatch", body: { message: "no match" } });
		const id = await newOrg();
		const s = await setupStatus(id, ADMIN);
		expect(s.next).toBe("keys");
		expect(states(s.items)).toMatchObject({ events: "done", sending: "blocked" });
	});

	it("shows the daily quota, unless SES has none (-1)", async () => {
		outside();
		const id = await newOrg();
		const note = async () => one((await setupStatus(id, ADMIN)).items, "access").note;
		expect(await note()).toBe("50,000 emails a day");
		forgetSesAnswers();
		vi.restoreAllMocks();
		outside({ body: { ...PRODUCTION, SendQuota: { Max24HourSend: -1 } } });
		expect(await note()).toBeNull();
	});

	it("says SNS can't reach an address that isn't public", async () => {
		vars.BETTER_AUTH_URL = "http://mailroom.test";
		outside();
		const item = one((await setupStatus(await newOrg(), ADMIN)).items, "events");
		expect(item.state).toBe("failed");
		expect(item.detail).toMatch(/BETTER_AUTH_URL is http:\/\/mailroom.test/);
	});
});

describe("the first email", () => {
	it("stays until a real one is delivered, then goes for good", async () => {
		outside();
		await events();
		const org = await seedOrg();
		const status = () => setupStatus(org.id, ADMIN);
		// Every other step done isn't enough, nor is Mailroom's own mail or SES's simulator.
		expect(await status()).toMatchObject({ done: false, next: "first_email" });
		await email(org.id, { source: "system", status: "delivered", delivered_at: iso() });
		await email(org.id, {
			recipient: "success@simulator.amazonses.com",
			status: "delivered",
			delivered_at: iso(),
		});
		expect(one((await status()).items, "first_email").state).toBe("todo");
		const id = `em_${uid()}`;
		await email(org.id, { id });
		expect(one((await status()).items, "first_email").state).toBe("waiting");
		await db
			.update(schema.emails)
			.set({ status: "delivered", delivered_at: iso() })
			.where(eq(schema.emails.id, id));
		expect(await status()).toMatchObject({ done: true, items: [], next: null });
		// Emails are deleted after a while; the checklist doesn't come back.
		await db.delete(schema.emails).where(eq(schema.emails.organization_id, org.id));
		expect((await status()).done).toBe(true);
	});

	it("counts deliveries whose emails were deleted long ago", async () => {
		outside();
		const org = await seedOrg();
		const now = Date.now();
		await db.insert(schema.dailyStats).values({
			organization_id: org.id,
			day: iso(now - 200 * DAY).slice(0, 10),
			sent: 3,
			delivered: 3,
		});
		expect((await setupStatus(org.id, ADMIN, now)).done).toBe(true);
	});

	it("explains a refusal in the sandbox and a bounce", async () => {
		outside();
		const org = await seedOrg();
		const said = "Email address is not verified. The following identities failed the check";
		await email(org.id, { status: "failed", error: said, created_at: iso(Date.now() - 5000) });
		const refused = one((await setupStatus(org.id, ADMIN)).items, "first_email");
		expect(refused).toMatchObject({ state: "failed", error: said });
		expect(refused.detail).toMatch(/sandbox and ana@cliente.test isn't verified/);
		await email(org.id, {
			status: "bounced",
			bounce_type: "Permanent",
			error: "550 5.1.1 user unknown",
		});
		const bounced = one((await setupStatus(org.id, ADMIN)).items, "first_email");
		expect(bounced.detail).toMatch(/no mailbox at this address/);
	});

	it("doesn't see another organization's", async () => {
		outside();
		const [org, other] = [await seedOrg(), await seedOrg()];
		await email(other.id, { status: "delivered", delivered_at: iso() });
		expect((await setupStatus(org.id, ADMIN)).done).toBe(false);
	});
});

describe("through Resend, with no AWS at all", () => {
	const connect = (org: string) =>
		saveBrandTransport(org, { provider: "resend", api_key: "re_test_123456789" });
	const domainOf = async (id: string) =>
		(await db
			.select()
			.from(schema.domains)
			.where(eq(schema.domains.id, id))
			.get()) as typeof schema.domains.$inferSelect;

	beforeEach(() => {
		vars.AWS_ACCESS_KEY_ID = undefined;
		vars.AWS_SECRET_ACCESS_KEY = undefined;
	});

	it("skips the AWS steps, proves the domain by its TXT record and sends", async () => {
		const txt: Record<string, string[]> = {};
		const calls = outside(undefined, txt);
		const id = await newOrg();
		await connect(id);
		const s = await setupStatus(id, ADMIN);
		expect(s).toMatchObject({ via: "resend", can_skip_aws: false, next: "webhook" });
		expect(states(s.items)).toEqual({
			provider: "done",
			webhook: "todo",
			sending: "done",
			domain: "todo",
			first_email: "blocked",
		});
		const name = `${uid()}.test`;
		const d = await addDomain(id, name);
		expect(d).toMatchObject({ in_ses: false, dkim_tokens: [], mail_from: null });
		expect((await verifyDomain(id, d.id)).status).toBe("pending");
		// Someone else's proof doesn't count.
		txt[`_mailroom.${name}`] = ["mailroom-verification=another-org"];
		expect((await verifyDomain(id, d.id)).status).toBe("pending");
		txt[`_mailroom.${name}`] = [`mailroom-verification=${id}`];
		expect((await verifyDomain(id, d.id)).status).toBe("verified");
		const [r] = await createEmails(
			id,
			[parseSend({ from: `hi@${name}`, to: "ana@cliente.test", subject: "Hi", text: "Hi" })],
			{ skipDns: true },
		);
		expect(r).toMatchObject({ status: "sent" });
		expect(calls.sends).toHaveLength(0);
		expect(calls.calls.some((u) => u.includes("amazonaws.com"))).toBe(false);
		await removeDomain(id, d.id);
		expect(await domainOf(d.id)).toBeUndefined();
	});

	it("won't receive at a domain that isn't in SES", async () => {
		outside();
		const id = await newOrg();
		await connect(id);
		await expect(
			addDomain(id, `${uid()}.test`, "transactional", { receiving: true }),
		).rejects.toThrow(/set up AWS first/);
	});

	it("asks for the SES setup again when it goes back, and never sends unverified", async () => {
		const txt: Record<string, string[]> = {};
		outside(undefined, txt);
		const id = await newOrg();
		await connect(id);
		const name = `${uid()}.test`;
		const d = await addDomain(id, name);
		txt[`_mailroom.${name}`] = [`mailroom-verification=${id}`];
		await verifyDomain(id, d.id);
		await saveBrandTransport(id, { provider: "ses" });
		expect((await domainOf(d.id)).status).toBe("pending");
		await expect(
			createEmails(id, [
				parseSend({ from: `hi@${name}`, to: "a@b.test", subject: "Hi", text: "Hi" }),
			]),
		).rejects.toThrow(/isn't set up for sending/);
		// With AWS there, setting sending up puts the domain in SES, to be verified by it.
		vars.AWS_ACCESS_KEY_ID = kept.AWS_ACCESS_KEY_ID;
		vars.AWS_SECRET_ACCESS_KEY = kept.AWS_SECRET_ACCESS_KEY;
		await events();
		await setSetting("aws_account_id", "123456789012");
		vi.restoreAllMocks();
		fakeOutside({
			extra: (url, init) => {
				if (url.pathname === "/v2/email/identities")
					return Response.json({ DkimAttributes: { Tokens: ["t1", "t2", "t3"] } });
				if (url.pathname === `/v2/email/identities/${name}`)
					return Response.json({ DkimAttributes: { Status: "PENDING", Tokens: ["t1"] } });
				if (url.host === "email.us-east-1.amazonaws.com") {
					const body = init?.body ? JSON.parse(String(init.body)) : {};
					return Response.json({ TenantArn: `arn:tenant/${body.TenantName}` });
				}
				return undefined;
			},
		});
		await setUpOrganization(id);
		forgetOrg(id);
		expect(await domainOf(d.id)).toMatchObject({
			in_ses: true,
			ses_owned: true,
			status: "pending",
			mail_from: `bounce.${name}`,
		});
	});

	it("shows why the provider refuses", async () => {
		outside();
		const id = await newOrg();
		await connect(id);
		await db
			.update(schema.brandTransports)
			.set({ error: "Resend HTTP 401: API key is invalid" })
			.where(eq(schema.brandTransports.organization_id, id));
		expect(one((await setupStatus(id, ADMIN)).items, "provider")).toMatchObject({
			state: "failed",
			error: "Resend HTTP 401: API key is invalid",
		});
	});
});

describe("setup_status over MCP", () => {
	async function call(isAdmin: boolean) {
		const org = await newOrg();
		const userId = `user_${uid()}`;
		const address = `${userId}@cliente.test`;
		await db.insert(schema.user).values({ id: userId, name: "Person", email: address });
		await db.insert(schema.member).values({
			id: `mem_${uid()}`,
			organizationId: org,
			userId,
			role: "owner",
			createdAt: new Date(),
		});
		const ctx: McpContext = {
			userId,
			email: address,
			isAdmin,
			organizations: await memberships(userId),
		};
		const [a, b] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "test", version: "1.0.0" });
		await Promise.all([buildServer(ctx).connect(a), client.connect(b)]);
		const r = (await client.callTool({ name: "setup_status", arguments: {} })) as {
			content: { text: string }[];
		};
		return JSON.parse(r.content[0]?.text ?? "");
	}

	it("gives the checklist, the next step and the tool that does it", async () => {
		outside();
		const s = await call(true);
		expect(s.next).toBe("events");
		const item = s.items.find((i: SetupItem) => i.key === "events");
		expect(item.action).toMatchObject({ tool: "aws_account", input: { action: "set_up" } });
		expect(s.aws_user).toBeUndefined();
	});

	it("tells admins how to make the IAM user, and the rest who to ask", async () => {
		vars.AWS_ACCESS_KEY_ID = undefined;
		outside();
		expect((await call(true)).aws_user.join(" ")).toMatch(/aws\/mailroom.json/);
		const theirs = await call(false);
		expect(theirs.aws_user).toBeUndefined();
		expect(theirs.items[0].ask).toMatch(/admins/);
	});
});

describe("the skeleton's memory", () => {
	it("keeps the checklist's shape in a number", async () => {
		outside();
		const s = await setupStatus(await newOrg(), ADMIN);
		expect(unpackSetup(packSetup(s))).toEqual({
			via: "ses",
			canSkip: true,
			states: s.items.map(({ key, state }) => ({ key, state })),
		});
		expect(packSetup({ ...s, done: true })).toBe(0);
		expect(unpackSetup(0)).toBeNull();
		expect(unpackSetup(7)).toBeNull();
	});
});
