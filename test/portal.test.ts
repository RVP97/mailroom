import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSharedMailDomain } from "@/lib/shared-mail-domains";
import {
	deleteCompany,
	domainFromEmail,
	getCompany,
	setCompanyPortal,
	upsertCompany,
} from "@/server/companies";
import { updateContact, upsertContact } from "@/server/contacts";
import { db, schema } from "@/server/db";
import { handlePortalPage, issuePortalLink, purgePortalTokens } from "@/server/portal";
import { savePublicPagesSettings } from "@/server/status-page";
import { iso } from "@/server/time";
import { seedOrg, uid } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
});

type Org = Awaited<ReturnType<typeof seedOrg>>;

async function portalOrg() {
	const org = await seedOrg();
	await savePublicPagesSettings(org.id, { portal_enabled: true });
	return org;
}

const open = (org: Org, path = "", init?: RequestInit) =>
	handlePortalPage(new Request(`https://mail.test/portal/${org.slug}${path}`, init));

const post = (org: Org, path: string, fields: Record<string, string>, cookie = "") => {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) body.set(k, v);
	return open(org, path, { method: "POST", headers: { cookie }, body });
};

async function signIn(org: Org, email: string) {
	const { token } = await issuePortalLink(org.id, org.slug, email, { sendEmail: false });
	const res = await post(org, "/confirm", { token });
	expect(res.status).toBe(302);
	return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function ticket(org: Org, email: string, subject: string, channel = "email") {
	const id = crypto.randomUUID();
	const at = iso();
	await db.insert(schema.conversations).values({
		id,
		organization_id: org.id,
		channel,
		subject,
		contact: email,
		contact_address: email,
		visitor_email: channel === "email" ? null : email,
		status: "open",
		snippet: subject,
		last_message_at: at,
		created_at: at,
		updated_at: at,
	});
	return id;
}

const listed = async (org: Org, cookie: string) =>
	(await open(org, "", { headers: { cookie } })).text();

describe("who sees whose tickets", () => {
	it("never shares by email domain, even for contacts a company had linked before", async () => {
		const org = await portalOrg();
		// As it was made: a company for an ISP's domain, its contacts filed under it by the domain.
		await upsertContact(org.id, { email: "ann@state-university.edu" });
		await upsertContact(org.id, { email: "ben@state-university.edu" });
		const co = await upsertCompany(org.id, {
			name: "State University",
			domain: "state-university.edu",
		});
		const { contacts } = await getCompany([org.id], co.id);
		expect(contacts).toHaveLength(2);
		const bens = await ticket(org, "ben@state-university.edu", "Bens private problem");
		await ticket(org, "ann@state-university.edu", "Anns own question");
		const cookie = await signIn(org, "ann@state-university.edu");

		const mine = async () => {
			const html = await listed(org, cookie);
			expect(html).toContain("Anns own question");
			return html;
		};
		expect(await mine()).not.toContain("Bens private problem");
		expect((await open(org, `/t/${bens}`, { headers: { cookie } })).status).toBe(404);
		expect((await post(org, `/t/${bens}/reply`, { message: "hi" }, cookie)).status).toBe(404);

		// Sharing turned on for the company: being linked to it by the domain still isn't enough.
		await setCompanyPortal([org.id], co.id, { sharing: true });
		expect(await mine()).not.toContain("Bens private problem");
		// One of them included: the other isn't, so nothing of Ben's shows.
		const id = (email: string) => contacts.find((c) => c.email === email)?.id as string;
		await setCompanyPortal([org.id], co.id, { include: [id("ann@state-university.edu")] });
		expect(await mine()).not.toContain("Bens private problem");
		await setCompanyPortal([org.id], co.id, { include: [id("ben@state-university.edu")] });
		expect(await mine()).toContain("Bens private problem");
		expect((await open(org, `/t/${bens}`, { headers: { cookie } })).status).toBe(200);

		// Turning it off, or leaving someone out, reaches people already signed in.
		await setCompanyPortal([org.id], co.id, { exclude: [id("ben@state-university.edu")] });
		expect(await mine()).not.toContain("Bens private problem");
		await setCompanyPortal([org.id], co.id, { include: [id("ben@state-university.edu")] });
		await setCompanyPortal([org.id], co.id, { sharing: false });
		expect(await mine()).not.toContain("Bens private problem");
	});

	it("ignores the company kept in a session from before sharing was explicit", async () => {
		const org = await portalOrg();
		await upsertContact(org.id, { email: "ann@old.test" });
		await upsertContact(org.id, { email: "ben@old.test" });
		const co = await upsertCompany(org.id, { name: "Old", domain: "old.test" });
		await ticket(org, "ben@old.test", "Bens private problem");
		const cookie = await signIn(org, "ann@old.test");
		await db
			.update(schema.portalTokens)
			.set({ company_id: co.id })
			.where(eq(schema.portalTokens.organization_id, org.id));
		expect(await listed(org, cookie)).not.toContain("Bens private problem");
	});

	it("saving a company's details never touches its sharing, and its people stay in their brand", async () => {
		const org = await portalOrg();
		const other = await portalOrg();
		const co = await upsertCompany(org.id, { name: "Acme", domain: "acme.test" });
		const stranger = await upsertContact(other.id, { email: "eve@acme.test" });
		await expect(
			setCompanyPortal([org.id], co.id, { include: [stranger.contact.id] }),
		).rejects.toThrow(/not found/i);
		await expect(setCompanyPortal([other.id], co.id, { sharing: true })).rejects.toThrow(
			/not found/i,
		);
		await setCompanyPortal([org.id], co.id, { sharing: true });
		const saved = await upsertCompany(
			org.id,
			{ name: "Acme Inc", domain: "acme.test", portal_sharing: false },
			{ id: co.id },
		);
		expect(saved.portal_sharing).toBe(true);
		const made = await upsertCompany(org.id, {
			name: "New",
			domain: "new.test",
			portal_sharing: true,
		});
		expect(made.portal_sharing).toBe(false);
		// Contacts of a deleted company are free for the next one.
		const ann = await upsertContact(org.id, { email: "ann@acme.test" });
		await setCompanyPortal([org.id], co.id, { include: [ann.contact.id] });
		await deleteCompany([org.id], co.id);
		const row = await db
			.select()
			.from(schema.contacts)
			.where(eq(schema.contacts.id, ann.contact.id))
			.get();
		expect(row).toMatchObject({ company_id: null, portal_company_id: null });
	});

	it("an included contact whose address changes is left out until included again", async () => {
		const org = await portalOrg();
		const ann = await upsertContact(org.id, { email: "ann@acme.test" });
		const co = await upsertCompany(org.id, { name: "Acme", domain: "acme.test" });
		await setCompanyPortal([org.id], co.id, { sharing: true, include: [ann.contact.id] });
		await updateContact(org.id, ann.contact.id, { first_name: "Ann", email: "ann@acme.test" });
		expect((await getCompany([org.id], co.id)).contacts[0]?.portal_access).toBe(true);
		await updateContact(org.id, ann.contact.id, { email: "eve@evil.test" });
		expect((await getCompany([org.id], co.id)).contacts[0]?.portal_access).toBe(false);
	});

	it("works out no company from a mail domain strangers share", async () => {
		for (const d of [
			"yahoo.co.uk",
			"yahoo.co.jp",
			"yahoo.com.br",
			"hotmail.fr",
			"hotmail.co.uk",
			"outlook.de",
			"outlook.com.br",
			"live.nl",
			"gmx.at",
			"web.de",
			"qq.com",
			"vip.qq.com",
			"163.com",
			"yandex.com.tr",
			"mail.ru",
			"btinternet.com",
			"comcast.net",
			"nc.rr.com",
			"wanadoo.fr",
			"bigpond.com",
		]) {
			expect(isSharedMailDomain(d), d).toBe(true);
			expect(domainFromEmail(`someone@${d}`), d).toBeNull();
		}
		for (const d of ["acme.com", "yahoo-parts.com", "mail.acme.com", "livenation.com"])
			expect(domainFromEmail(`someone@${d}`), d).toBe(d);
		// One a teammate typed in anyway doesn't sweep everyone there into it.
		const org = await seedOrg();
		const c = await upsertContact(org.id, { email: "ann@yahoo.co.uk" });
		const co = await upsertCompany(org.id, { name: "Ann's shop", domain: "yahoo.co.uk" });
		expect((await getCompany([org.id], co.id)).contacts).toEqual([]);
		const row = await db
			.select({ company_id: schema.contacts.company_id })
			.from(schema.contacts)
			.where(eq(schema.contacts.id, c.contact.id))
			.get();
		expect(row?.company_id).toBeNull();
	});
});

describe("signing in", () => {
	it("isn't used up by whatever opens the link first: the button signs in, once", async () => {
		const org = await portalOrg();
		const { link, token } = await issuePortalLink(org.id, org.slug, "ann@acme.test", {
			sendEmail: false,
		});
		for (let i = 0; i < 3; i++) {
			const scan = await handlePortalPage(new Request(link));
			expect(scan.status).toBe(200);
			expect(scan.headers.get("set-cookie")).toBeNull();
			const html = await scan.text();
			expect(html).toContain("ann@acme.test");
			expect(html).toContain(`action="/portal/${org.slug}/confirm"`);
		}
		const first = await post(org, "/confirm", { token });
		expect(first.headers.get("set-cookie")).toContain("HttpOnly");
		const again = await post(org, "/confirm", { token });
		expect(again.headers.get("set-cookie")).toBeNull();
		expect(await again.text()).toContain("already used");
		expect(await (await handlePortalPage(new Request(link))).text()).toContain("already used");
	});

	it("refuses an old link, and old tokens and sessions are deleted", async () => {
		const org = await portalOrg();
		const start = Date.parse("2026-12-01T10:00:00Z");
		const { token } = await issuePortalLink(org.id, org.slug, "ann@acme.test", {
			sendEmail: false,
			now: start,
		});
		const late = new FormData();
		late.set("token", token);
		const res = await handlePortalPage(
			new Request(`https://mail.test/portal/${org.slug}/confirm`, {
				method: "POST",
				body: late,
			}),
			start + 31 * 60_000,
		);
		expect(res.headers.get("set-cookie")).toBeNull();
		await issuePortalLink(org.id, org.slug, "ann@acme.test", { sendEmail: false, now: start });
		await issuePortalLink(org.id, org.slug, "ben@acme.test", {
			sendEmail: false,
			now: start + 5 * 3_600_000,
		});
		await purgePortalTokens(start + 5 * 3_600_000);
		const left = await db
			.select({ email: schema.portalTokens.email })
			.from(schema.portalTokens)
			.where(eq(schema.portalTokens.organization_id, org.id));
		expect(left).toEqual([{ email: "ben@acme.test" }]);
	});
});

describe("an email ticket", () => {
	const store = () => (env as unknown as { INBOUND: R2Bucket }).INBOUND;

	async function received(
		org: Org,
		conversation: string,
		m: { from: string; text: string; at: string; held?: boolean },
	) {
		const id = uid();
		const key = `test/${id}`;
		await store().put(
			key,
			[
				`From: ${m.from}`,
				"To: help@acme.test",
				"Subject: Invoice",
				"MIME-Version: 1.0",
				"Content-Type: text/plain; charset=utf-8",
				"",
				m.text,
			].join("\r\n"),
		);
		await db.insert(schema.receivedEmails).values({
			id,
			organization_id: org.id,
			ses_message_id: `ses-${id}`,
			from: m.from,
			to: ["help@acme.test"],
			subject: "Invoice",
			recipients: ["help@acme.test"],
			object_key: key,
			conversation_id: conversation,
			held: m.held ?? false,
			created_at: m.at,
		});
	}

	it("shows the customer's own emails among the team's answers, and nobody else's", async () => {
		const org = await portalOrg();
		const id = await ticket(org, "ann@client.test", "Invoice");
		await received(org, id, {
			from: "Ann <Ann@client.test>",
			text: "The invoice is <b>wrong</b>.",
			at: "2026-12-01T10:00:00.000Z",
		});
		await received(org, id, {
			from: "Supplier <s@supplier.test>",
			text: "Margin is 80 percent, keep quiet.",
			at: "2026-12-01T10:10:00.000Z",
		});
		await received(org, id, {
			from: "Ann <ann@client.test>",
			text: "Pretending to be Ann.",
			at: "2026-12-01T10:15:00.000Z",
			held: true,
		});
		const reply = (to: string, text: string, at: string) =>
			db.insert(schema.conversationReplies).values({
				id: uid(),
				organization_id: org.id,
				conversation_id: id,
				status: "sent",
				to: [to],
				subject: "Re: Invoice",
				text,
				author_type: "person",
				author_name: "Support",
				sent_at: at,
				created_at: at,
				updated_at: at,
			});
		await reply("ann@client.test", "Here is a new one.", "2026-12-01T10:20:00.000Z");
		await reply("s@supplier.test", "What do we pay you?", "2026-12-01T10:05:00.000Z");
		const cookie = await signIn(org, "ann@client.test");
		const html = await (await open(org, `/t/${id}`, { headers: { cookie } })).text();
		expect(html).toContain("The invoice is &lt;b&gt;wrong&lt;/b&gt;.");
		expect(html.indexOf("The invoice is")).toBeLessThan(html.indexOf("Here is a new one."));
		expect(html).not.toContain("Margin");
		expect(html).not.toContain("Pretending");
		expect(html).not.toContain("What do we pay you");
	});
});

describe("writing in the portal", () => {
	it("goes through the inbox's rules and SLA, like an email or a chat", async () => {
		const org = await portalOrg();
		const inboxId = `inb_${uid()}`;
		await db.insert(schema.inboxes).values({
			id: inboxId,
			organization_id: org.id,
			name: "Support",
			address: `support-${uid()}@acme.com`,
			settings: { sla: { enabled: true } },
			created_at: iso(),
			updated_at: iso(),
		} as typeof schema.inboxes.$inferInsert);
		await db.insert(schema.inboxRules).values({
			id: `rul_${uid()}`,
			organization_id: org.id,
			inbox_id: inboxId,
			name: "Refunds",
			position: 1,
			enabled: true,
			match: "all",
			conditions: [{ field: "from", op: "is", value: "eva@initech.dev" }],
			actions: [{ type: "add_tag", value: "initech" }],
			created_at: iso(),
			updated_at: iso(),
		} as unknown as typeof schema.inboxRules.$inferInsert);
		const cookie = await signIn(org, "eva@initech.dev");
		const live = await import("@/server/inbox-live");
		const told = vi.spyOn(live, "notifyInboxChange");
		const res = await post(org, "/new", { subject: "Refund", message: "Please" }, cookie);
		expect(res.status).toBe(302);
		const id = (res.headers.get("location") ?? "").split("/").at(-1) ?? "";
		const read = () =>
			db.select().from(schema.conversations).where(eq(schema.conversations.id, id)).get();
		const x = await read();
		expect(x).toMatchObject({
			channel: "chat",
			subject: "Refund",
			messages: 1,
			tags: ["initech"],
			// The address its notification emails are answered at.
			chat_key: expect.stringMatching(/^[a-z0-9]{12}$/),
		});
		expect(x?.sla_first_due_at).toBeTruthy();
		expect(told).toHaveBeenCalledWith(org.id, expect.objectContaining({ unread: true }));

		await db
			.update(schema.conversations)
			.set({ status: "resolved", resolved_at: iso() })
			.where(eq(schema.conversations.id, id));
		told.mockClear();
		await post(org, `/t/${id}/reply`, { message: "Any news?" }, cookie);
		expect(await read()).toMatchObject({ status: "open", resolved_at: null, messages: 2 });
		expect(told).toHaveBeenCalledWith(org.id, expect.objectContaining({ unread: true }));
	});
});
