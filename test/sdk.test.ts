import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { db, schema } from "@/server/db";
import { forgetOrg } from "@/server/org";
import { iso } from "@/server/time";
import { signedHeaders } from "@/server/webhooks";
import { Mailroom, MailroomError, verifyWebhook, WebhookVerificationError } from "../sdk/index";
import pkg from "../sdk/package.json";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

/** The SDK against the API's own handler, with everything outside faked. */
let aws: ReturnType<typeof fakeOutside>;
beforeEach(() => {
	aws = fakeOutside();
});

async function setup(o: { brand?: string; permission?: "full" | "sending" } = {}) {
	const org = await seedOrg();
	const { token } = await createKey({
		organizationId: org.id,
		name: "sdk",
		permission: o.permission ?? "full",
	});
	const urls: string[] = [];
	const client = (brand?: string) =>
		new Mailroom({
			url: "https://mailroom.test/",
			apiKey: token,
			brand,
			fetch: async (input, init) => {
				const request = new Request(String(input), init);
				urls.push(`${request.method} ${request.url}`);
				return handleApi(request);
			},
		});
	return { ...org, mr: client(o.brand), client, urls };
}

/** Another brand of the organization, with a domain of its own. */
async function brandOf(parent: string) {
	const b = await seedOrg();
	await db.insert(schema.brands).values({
		id: b.id,
		parent_id: parent,
		external_id: `ext_${uid()}`,
		created_at: iso(),
	});
	forgetOrg(b.id);
	forgetOrg(parent);
	return b;
}

describe("the SDK", () => {
	it("sends with attachments and headers, reads back, reschedules and cancels", async () => {
		const { mr, domain } = await setup();
		const { id } = await mr.emails.send({
			from: `a@${domain}`,
			to: "ana@cliente.test",
			subject: "Files",
			html: "<p>x</p>",
			headers: { "X-Entity-Ref-ID": "B-31" },
			attachments: [
				{ filename: "bytes.txt", content: new TextEncoder().encode("héllo") },
				{ filename: "base64.txt", content: btoa("plain") },
			],
			idempotencyKey: "B-31",
		});
		const again = await mr.emails.send({
			from: `a@${domain}`,
			to: "ana@cliente.test",
			subject: "Files",
			html: "<p>x</p>",
			headers: { "X-Entity-Ref-ID": "B-31" },
			attachments: [
				{ filename: "bytes.txt", content: new TextEncoder().encode("héllo") },
				{ filename: "base64.txt", content: btoa("plain") },
			],
			idempotencyKey: "B-31",
		});
		expect(again.id).toBe(id);
		expect(aws.sends).toHaveLength(1);
		const content = aws.sends[0]?.body.Content as { Raw: { Data: string } };
		const raw = atob(content.Raw.Data);
		expect(raw).toContain("X-Entity-Ref-ID: B-31");
		// The bytes arrive as they were: "héllo" in UTF-8.
		expect(raw).toContain(btoa(String.fromCharCode(...new TextEncoder().encode("héllo"))));
		expect(raw).toContain(btoa("plain"));
		expect(await mr.emails.get(id)).toMatchObject({ id, subject: "Files", status: "sent" });

		const later = await mr.emails.send({
			from: `a@${domain}`,
			to: "ana@cliente.test",
			subject: "Later",
			text: "x",
			scheduled_at: "in 1 hour",
		});
		await mr.emails.reschedule(later.id, "in 2 hours");
		await mr.emails.cancel(later.id);
		expect((await mr.emails.get(later.id)).status).toBe("canceled");

		const would = await mr.emails.send({
			from: `a@${domain}`,
			to: "ana@cliente.test",
			subject: "s",
			text: "t",
			sandbox: true,
		});
		expect(would.recipients.to).toEqual(["ana@cliente.test"]);
	});

	it("sends for the client's brand, and for the one a call names", async () => {
		const { id, client } = await setup();
		const b = await brandOf(id);
		const other = await brandOf(id);
		const mr = client(b.id);
		const brandOfEmail = async (email: string) =>
			(await db.select().from(schema.emails).where(eq(schema.emails.id, email)).get())
				?.organization_id;
		const email = { to: "ana@cliente.test", subject: "s", text: "t" };
		const sent = await mr.emails.send({ ...email, from: `a@${b.domain}` });
		expect(await brandOfEmail(sent.id)).toBe(b.id);
		const batch = await mr.emails.batch([{ ...email, from: `a@${b.domain}` }]);
		expect(await brandOfEmail(batch.data[0]?.id as string)).toBe(b.id);
		const named = await mr.emails.send({
			...email,
			from: `a@${other.domain}`,
			brand: other.id,
		});
		expect(await brandOfEmail(named.id)).toBe(other.id);

		expect(await mr.companies.upsert({ name: "Acme" })).toMatchObject({ brand_id: b.id });
		expect((await mr.companies.list()).data).toHaveLength(1);
		expect((await client(other.id).companies.list()).data).toHaveLength(0);
		expect(await mr.companies.upsert({ name: "Zeta", brand: other.id })).toMatchObject({
			brand_id: other.id,
		});
		const contact = await mr.contacts.upsert({ email: "ana@cliente.test" });
		expect(await mr.contacts.get(contact.id)).toMatchObject({ brand_id: b.id });
		await mr.suppressions.add({ email: "no@cliente.test" });
		expect(await mr.suppressions.get("no@cliente.test")).toMatchObject({ brand_id: b.id });
	});

	it("reads conversations where the API has them", async () => {
		const { mr, urls } = await setup();
		expect((await mr.inbox.listConversations({ status: "all", limit: 5 })).data).toEqual([]);
		await expect(mr.inbox.getConversation("nope")).rejects.toMatchObject({
			status: 404,
			message: "Conversation not found",
		});
		expect(urls).toEqual([
			"GET https://mailroom.test/api/conversations?status=all&limit=5",
			"GET https://mailroom.test/api/conversations/nope",
		]);
	});

	it("manages domains and webhooks", async () => {
		const { mr, domainId, domain } = await setup();
		expect((await mr.domains.list()).data.map((d) => d.name)).toEqual([domain]);
		expect((await mr.domains.get(domainId)).records.length).toBeGreaterThan(0);
		const hook = await mr.webhooks.create({
			endpoint: "https://hooks.test/x",
			events: ["email.delivered"],
		});
		expect(hook.signing_secret).toMatch(/^whsec_/);
		await mr.webhooks.update(hook.id, { status: "disabled" });
		expect(await mr.webhooks.get(hook.id)).toMatchObject({ enabled: false });
		await mr.webhooks.delete(hook.id);
		expect((await mr.webhooks.list()).data).toEqual([]);
	});

	it("throws the API's error, and refuses an empty id before asking", async () => {
		const { mr, urls } = await setup({ permission: "sending" });
		const error = await mr.contacts.list().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(MailroomError);
		expect(error).toMatchObject({ status: 401, code: "restricted_api_key" });
		const asked = urls.length;
		// DELETE /contacts/ would be another path.
		expect(() => mr.contacts.delete("")).toThrow(TypeError);
		expect(urls).toHaveLength(asked);
	});

	it("is published as mailroom-email, with no dependencies", () => {
		// mailroom, mailroom-sdk and @mailroom/sdk on npm are other people's.
		expect(pkg.name).toBe("mailroom-email");
		expect(pkg).not.toHaveProperty("dependencies");
		// `import "./sdk"` in an app that copied the folder must find index.ts, not a build.
		expect(pkg).not.toHaveProperty("main");
	});
});

describe("verifyWebhook", () => {
	const secret = `whsec_${btoa("0123456789abcdef0123456789")}`;
	const payload = JSON.stringify({ type: "email.delivered", data: { email_id: "1" } });

	it("accepts what Mailroom signs, from a Headers or Node's object", async () => {
		const headers = await signedHeaders(secret, "msg_1", payload, Date.now());
		expect(await verifyWebhook({ payload, headers, secret })).toMatchObject({
			type: "email.delivered",
		});
		const web = new Headers(headers);
		expect(await verifyWebhook({ payload, headers: web, secret })).toMatchObject({
			data: { email_id: "1" },
		});
	});

	it("refuses another body, another secret, an old time and missing headers", async () => {
		const headers = await signedHeaders(secret, "msg_1", payload, Date.now());
		const refused = (input: Partial<Parameters<typeof verifyWebhook>[0]>) =>
			expect(verifyWebhook({ payload, headers, secret, ...input })).rejects.toBeInstanceOf(
				WebhookVerificationError,
			);
		await refused({ payload: `${payload} ` });
		await refused({ secret: `whsec_${btoa("another secret, as long")}` });
		await refused({ headers: {} });
		await refused({ headers: { ...headers, "webhook-signature": "v1,not base64!" } });
		await refused({
			headers: await signedHeaders(secret, "msg_1", payload, Date.now() - 600_000),
		});
		await refused({ headers: { ...headers, "webhook-timestamp": "soon" } });
	});
});
