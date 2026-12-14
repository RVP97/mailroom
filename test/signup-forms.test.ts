import { env } from "cloudflare:workers";
import { and, count, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { createSegment } from "@/server/contacts";
import { db, schema } from "@/server/db";
import {
	confirmToken,
	createForm,
	formEmbed,
	handleSubscribe,
	signUpWith,
	updateForm,
} from "@/server/signup-forms";
import { fakeOutside, seedOrg, uid } from "./helpers";

/** Confirming a sign-up: the link's page posts its token back. */
const confirmPost = (token: string) =>
	new Request("https://mailroom.test/subscribe/confirm", {
		method: "POST",
		body: new URLSearchParams({ t: token }),
	});

const vars = env as unknown as {
	CLOUDFLARE_ACCOUNT_ID?: string;
	CLOUDFLARE_API_TOKEN?: string;
	SIGNUP_API_PER_HOUR?: string;
	SIGNUP_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
};
afterEach(() => {
	vars.CLOUDFLARE_ACCOUNT_ID = undefined;
	vars.CLOUDFLARE_API_TOKEN = undefined;
	vars.SIGNUP_LIMIT = undefined;
	vars.SIGNUP_API_PER_HOUR = undefined;
});

const post = (id: string, fields: Record<string, string>, json = false) =>
	handleSubscribe(
		new Request(`https://mailroom.test/subscribe/${id}`, {
			method: "POST",
			headers: json
				? { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" }
				: { "content-type": "application/x-www-form-urlencoded" },
			body: json ? JSON.stringify(fields) : new URLSearchParams(fields),
		}),
	);

const confirmationsTo = (brand: string, to: string) =>
	db
		.select({ id: schema.emails.id, to: schema.emails.to, subject: schema.emails.subject })
		.from(schema.emails)
		.where(eq(schema.emails.organization_id, brand))
		.then((rows) => rows.filter((r) => r.to.includes(to)));

async function setUp() {
	fakeOutside();
	const org = await seedOrg();
	const segment = await createSegment(org.id, { name: "Newsletter" });
	const form = await createForm(org.id, {
		name: "Footer",
		title: "The Harbor newsletter",
		from: `hola@${org.domain}`,
		segment_id: segment.id,
	});
	return { org, segment, form };
}

describe("sign-up forms", () => {
	it("emails a confirmation, and only the click adds the contact to the segment", async () => {
		const { org, segment, form } = await setUp();
		const email = `ana-${uid()}@cliente.test`;

		const res = await post(form.id, { email, first_name: "Ana" });
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe(
			`https://mailroom.test/subscribe/${form.id}?sent=1`,
		);
		expect(await confirmationsTo(org.id, email)).toEqual([
			expect.objectContaining({
				subject: "Confirm your subscription to The Harbor newsletter",
			}),
		]);
		// Not a contact until they confirm.
		const before = await db
			.select()
			.from(schema.contacts)
			.where(
				and(eq(schema.contacts.organization_id, org.id), eq(schema.contacts.email, email)),
			)
			.get();
		expect(before).toBeUndefined();

		const token = await confirmToken({ f: form.id, e: email, n: "Ana" });
		// Opening the link (a mail scanner does) only shows the button: nobody is subscribed yet.
		const asked = await handleSubscribe(
			new Request(`https://mailroom.test/subscribe/confirm?t=${token}`),
		);
		expect(await asked.text()).toContain('method="post"');
		expect(
			await db
				.select()
				.from(schema.contacts)
				.where(
					and(
						eq(schema.contacts.organization_id, org.id),
						eq(schema.contacts.email, email),
					),
				)
				.get(),
		).toBeUndefined();
		const ok = await handleSubscribe(confirmPost(token));
		expect(ok.status).toBe(200);
		expect(await ok.text()).toContain("You're subscribed");
		const c = await db
			.select()
			.from(schema.contacts)
			.where(
				and(eq(schema.contacts.organization_id, org.id), eq(schema.contacts.email, email)),
			)
			.get();
		expect(c).toMatchObject({ first_name: "Ana", unsubscribed: false });
		const inSegment = await db
			.select()
			.from(schema.contactSegments)
			.where(eq(schema.contactSegments.contact_id, c?.id as string))
			.get();
		expect(inSegment?.segment_id).toBe(segment.id);
		const counts = await db
			.select({
				signups: schema.signupForms.signups,
				confirmed: schema.signupForms.confirmed,
			})
			.from(schema.signupForms)
			.where(eq(schema.signupForms.id, form.id))
			.get();
		expect(counts).toEqual({ signups: 1, confirmed: 1 });

		// Signing up again once subscribed sends nothing, and says the same.
		const again = await post(form.id, { email }, true);
		expect(await again.json()).toEqual({ ok: true, message: "Check your inbox to confirm." });
		expect(again.headers.get("access-control-allow-origin")).toBe("*");
		expect(await confirmationsTo(org.id, email)).toHaveLength(1);
	});

	it("ignores bots, bad addresses and forged links", async () => {
		const { org, form } = await setUp();
		const bot = `bot-${uid()}@cliente.test`;
		expect((await post(form.id, { email: bot, website: "http://spam.test" })).status).toBe(303);
		expect(await confirmationsTo(org.id, bot)).toEqual([]);
		expect((await post(form.id, { email: "not an email" }, true)).status).toBe(400);

		const token = await confirmToken({ f: form.id, e: "eve@cliente.test" });
		const forged = `${token.split(".")[0]}x.${token.split(".")[1]}`;
		const res = await handleSubscribe(confirmPost(forged));
		expect(res.status).toBe(400);
		const expired = await handleSubscribe(confirmPost(token), Date.now() + 8 * 86_400_000);
		expect(expired.status).toBe(400);
		expect(
			(await handleSubscribe(new Request("https://mailroom.test/subscribe/frm_nope"))).status,
		).toBe(404);
	});

	it("only sends from the brand's verified domains", async () => {
		const { org } = await setUp();
		await expect(
			createForm(org.id, { name: "x", from: "hola@someone-else.test" }),
		).rejects.toThrow(/verified domains/);
	});

	it("makes the brand's Turnstile widget for its forms' websites, and checks it", async () => {
		const calls: { method: string; url: string; body: unknown }[] = [];
		let verified = true;
		fakeOutside({
			extra: async (url, init) => {
				if (url.host === "api.cloudflare.com") {
					const body = init?.body ? JSON.parse(String(init.body)) : null;
					calls.push({ method: init?.method ?? "GET", url: url.pathname, body });
					return Response.json({
						success: true,
						result: { sitekey: "0x4AAA-site", secret: "0x4AAA-secret", ...body },
					});
				}
				if (url.host === "challenges.cloudflare.com")
					return Response.json({ success: verified, hostname: "hotel.test" });
				return undefined;
			},
		});
		vars.CLOUDFLARE_ACCOUNT_ID = "acct1";
		vars.CLOUDFLARE_API_TOKEN = "token";
		const org = await seedOrg();
		const form = await createForm(org.id, {
			name: "Footer",
			from: `hola@${org.domain}`,
			website: "https://hotel.test/blog",
		});
		expect(calls).toEqual([
			{
				method: "POST",
				url: "/client/v4/accounts/acct1/challenges/widgets",
				body: {
					name: `Mailroom · Org ${org.id}`,
					domains: ["mailroom.test", "hotel.test"],
					mode: "managed",
				},
			},
		]);
		// The snippet carries the widget; a sign-up without its token is refused.
		const { token } = await createKey({
			organizationId: org.id,
			name: "t",
			permission: "full",
		});
		const view = (await (
			await handleApi(
				new Request(`https://mailroom.test/api/signup-forms/${form.id}`, {
					headers: { authorization: `Bearer ${token}` },
				}),
			)
		).json()) as { html: string; turnstile: boolean };
		expect(view.turnstile).toBe(true);
		expect(view.html).toContain('data-sitekey="0x4AAA-site"');
		expect((await post(form.id, { email: `x-${uid()}@cliente.test` }, true)).status).toBe(403);
		expect(
			(
				await post(
					form.id,
					{ email: `y-${uid()}@cliente.test`, "cf-turnstile-response": "tok" },
					true,
				)
			).status,
		).toBe(200);
		verified = false;
		expect(
			(
				await post(
					form.id,
					{ email: `z-${uid()}@cliente.test`, "cf-turnstile-response": "tok" },
					true,
				)
			).status,
		).toBe(403);
	});
});

describe("sign-ups from a site's server", () => {
	it("sends the confirmation past Turnstile and the per-IP limit, only for its own brand's forms", async () => {
		fakeOutside({
			extra: async (url, init) => {
				if (url.host === "api.cloudflare.com") {
					const body = init?.body ? JSON.parse(String(init.body)) : null;
					return Response.json({
						success: true,
						result: { sitekey: "0x4AAA-site", secret: "0x4AAA-secret", ...body },
					});
				}
				if (url.host === "challenges.cloudflare.com")
					return Response.json({ success: false });
				return undefined;
			},
		});
		vars.CLOUDFLARE_ACCOUNT_ID = "acct1";
		vars.CLOUDFLARE_API_TOKEN = "token";
		const org = await seedOrg();
		const form = await createForm(org.id, {
			name: "Footer",
			from: `hola@${org.domain}`,
			website: "https://hotel.test",
		});
		const { token } = await createKey({
			organizationId: org.id,
			name: "site",
			permission: "sending",
		});
		const signup = (id: string, email: string, key = token) =>
			handleApi(
				new Request(`https://mailroom.test/api/signup-forms/${id}/signups`, {
					method: "POST",
					headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
					body: JSON.stringify({ email, utm_source: "hotel-footer" }),
				}),
			);
		// The public form wants Turnstile; the key's caller doesn't.
		expect((await post(form.id, { email: `x-${uid()}@cliente.test` }, true)).status).toBe(403);
		// The per-IP limit is spent: the public form refuses, the key's caller still goes through.
		vars.SIGNUP_LIMIT = { limit: async () => ({ success: false }) };
		expect((await post(form.id, { email: `y-${uid()}@cliente.test` }, true)).status).toBe(429);
		const emails = Array.from({ length: 6 }, () => `s-${uid()}@cliente.test`);
		for (const e of emails) expect((await signup(form.id, e)).status).toBe(202);
		for (const e of emails) expect(await confirmationsTo(org.id, e)).toHaveLength(1);
		expect((await signup(form.id, "nope")).status).toBe(400);
		// Another brand's key can't sign anyone up to this form.
		const other = await seedOrg();
		const { token: theirs } = await createKey({
			organizationId: other.id,
			name: "x",
			permission: "full",
		});
		expect((await signup(form.id, `t-${uid()}@cliente.test`, theirs)).status).toBe(404);
		// A key kept to another domain doesn't reach a form that sends from this one.
		const elsewhere = await db
			.insert(schema.domains)
			.values({
				id: `dom_${uid()}`,
				organization_id: org.id,
				name: `otro-${uid()}.test`,
				dkim_tokens: [],
				region: "us-east-1",
				created_at: new Date().toISOString(),
			})
			.returning()
			.get();
		const { token: narrow } = await createKey({
			organizationId: org.id,
			name: "narrow",
			permission: "sending",
			domainId: elsewhere.id,
		});
		expect((await signup(form.id, `v-${uid()}@cliente.test`, narrow)).status).toBe(404);
		// Without a key, nothing.
		expect((await signup(form.id, `u-${uid()}@cliente.test`, "mr_bad")).status).toBe(401);
	});

	it("checks the visitor's token and IP when the site passes them on", async () => {
		fakeOutside({
			extra: async (url, init) => {
				if (url.host === "api.cloudflare.com") {
					const body = init?.body ? JSON.parse(String(init.body)) : null;
					return Response.json({
						success: true,
						result: { sitekey: "0x4AAA-site", secret: "0x4AAA-secret", ...body },
					});
				}
				if (url.host === "challenges.cloudflare.com") {
					const sent = new URLSearchParams(String(init?.body ?? ""));
					const good = sent.get("response") === "good";
					return Response.json({ success: good, hostname: "hotel.test" });
				}
				return undefined;
			},
		});
		vars.CLOUDFLARE_ACCOUNT_ID = "acct1";
		vars.CLOUDFLARE_API_TOKEN = "token";
		const org = await seedOrg();
		const form = await createForm(org.id, {
			name: "Footer",
			from: `hola@${org.domain}`,
			website: "https://hotel.test",
		});
		const { token } = await createKey({
			organizationId: org.id,
			name: "site",
			permission: "sending",
		});
		const signup = (fields: Record<string, string>) =>
			handleApi(
				new Request(`https://mailroom.test/api/signup-forms/${form.id}/signups`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					body: JSON.stringify(fields),
				}),
			);
		expect((await signup({ email: "a@cliente.test", ip: "invalid" })).status).toBe(422);
		expect((await signup({ email: "a@cliente.test", turnstile: "" })).status).toBe(422);
		// A token passed on has to pass.
		const bad = `bad-${uid()}@cliente.test`;
		expect((await signup({ email: bad, turnstile: "forged" })).status).toBe(403);
		expect(await confirmationsTo(org.id, bad)).toHaveLength(0);
		expect(
			(await signup({ email: `ok-${uid()}@cliente.test`, turnstile: "good" })).status,
		).toBe(202);
		// Without a token the site's own check stands, as before.
		expect((await signup({ email: `plain-${uid()}@cliente.test` })).status).toBe(202);
		// The visitor's IP passed on meets the per-IP limit; the site's own calls don't.
		vars.SIGNUP_LIMIT = { limit: async () => ({ success: false }) };
		expect(
			(
				await signup({
					email: `ip-${uid()}@cliente.test`,
					turnstile: "good",
					ip: "198.51.100.9",
				})
			).status,
		).toBe(429);
		expect((await signup({ email: `noip-${uid()}@cliente.test` })).status).toBe(202);
	});

	it("shares the daily limit across routes but counts only API confirmations per form and hour", async () => {
		vars.SIGNUP_API_PER_HOUR = "1";
		fakeOutside();
		const org = await seedOrg();
		const form = await createForm(org.id, { name: "Waitlist", from: `hola@${org.domain}` });
		const { token } = await createKey({
			organizationId: org.id,
			name: "site",
			permission: "sending",
		});
		const signup = (email: string, turnstile?: string) =>
			handleApi(
				new Request(`https://mailroom.test/api/signup-forms/${form.id}/signups`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({ email, turnstile }),
				}),
			);
		// A forwarded token can't be verified on a brand with no widget.
		expect((await signup("visitor@cliente.test", "token")).status).toBe(403);
		const fromPublic = `public-${uid()}@cliente.test`;
		expect((await post(form.id, { email: fromPublic }, true)).status).toBe(200);
		expect((await signup(fromPublic.toUpperCase())).status).toBe(202);
		expect(await confirmationsTo(org.id, fromPublic)).toHaveLength(1);
		// The API quota is still available after the public confirmation.
		const first = `first-${uid()}@cliente.test`;
		expect((await signup(first)).status).toBe(202);
		expect((await signup(first)).status).toBe(202);
		expect((await post(form.id, { email: first }, true)).status).toBe(200);
		expect(await confirmationsTo(org.id, first)).toHaveLength(1);
		const late = `late-${uid()}@cliente.test`;
		expect((await signup(late)).status).toBe(429);
		expect(await confirmationsTo(org.id, late)).toHaveLength(0);
		// A terminal failure frees both the hourly slot and the address.
		await db
			.update(schema.emails)
			.set({ status: "failed" })
			.where(eq(schema.emails.recipient, first));
		expect((await signup(first)).status).toBe(202);
		expect(await confirmationsTo(org.id, first)).toHaveLength(2);
		const another = `public-${uid()}@cliente.test`;
		expect((await post(form.id, { email: another }, true)).status).toBe(200);
		expect(await confirmationsTo(org.id, another)).toHaveLength(1);
		// Once the hour expires the address is still covered by the daily limit.
		await db
			.update(schema.emails)
			.set({ created_at: new Date(Date.now() - 3_600_001).toISOString() })
			.where(eq(schema.emails.recipient, first));
		expect((await signup(first)).status).toBe(202);
		expect(await confirmationsTo(org.id, first)).toHaveLength(2);
		expect((await signup(`next-${uid()}@cliente.test`)).status).toBe(202);
		// Another form of the brand has its own hour.
		const other = await createForm(org.id, { name: "Footer", from: `hola@${org.domain}` });
		const res = await handleApi(
			new Request(`https://mailroom.test/api/signup-forms/${other.id}/signups`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify({ email: late }),
			}),
		);
		expect(res.status).toBe(202);
	});

	it("queues one confirmation when public and API requests arrive together", async () => {
		const { org, form } = await setUp();
		const bodyCount = async () =>
			(await db.select({ n: count() }).from(schema.emailBodies).get())?.n ?? 0;
		const before = await bodyCount();
		const email = `same-${uid()}@cliente.test`;
		const results = await Promise.all(
			[true, false, true, false].map((trusted) =>
				signUpWith(form.id, { email }, { ip: null, origin: null }, Date.now(), trusted),
			),
		);
		expect(results.every((r) => r.ok)).toBe(true);
		expect(await confirmationsTo(org.id, email)).toHaveLength(1);
		const saved = await db
			.select()
			.from(schema.signupForms)
			.where(eq(schema.signupForms.id, form.id))
			.get();
		expect(saved?.signups).toBe(1);
		expect(await bodyCount()).toBe(before + 1);
	});

	it("reserves the last hourly slot for only one simultaneous API request", async () => {
		vars.SIGNUP_API_PER_HOUR = "1";
		const { org, form } = await setUp();
		const emails = Array.from({ length: 4 }, () => `race-${uid()}@cliente.test`);
		const results = await Promise.all(
			emails.map((email) =>
				signUpWith(form.id, { email }, { ip: null, origin: null }, Date.now(), true),
			),
		);
		expect(results.map((r) => r.status).sort()).toEqual([200, 429, 429, 429]);
		const rows = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.organization_id, org.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.recipient).toBe(emails[results.findIndex((r) => r.ok)]);
	});

	it("allows another confirmation after a failed send or 24 hours", async () => {
		const { org, form } = await setUp();
		const email = `retry-${uid()}@cliente.test`;
		await post(form.id, { email });
		expect(await confirmationsTo(org.id, email)).toHaveLength(1);
		await db
			.update(schema.emails)
			.set({ status: "failed" })
			.where(eq(schema.emails.recipient, email));
		await post(form.id, { email });
		expect(await confirmationsTo(org.id, email)).toHaveLength(2);
		await db
			.update(schema.emails)
			.set({ created_at: new Date(Date.now() - 86_400_001).toISOString() })
			.where(eq(schema.emails.recipient, email));
		await post(form.id, { email });
		expect(await confirmationsTo(org.id, email)).toHaveLength(3);
	});
});

describe("sign-up form design", () => {
	it("keeps its look, merges changes, and the code and page carry it", async () => {
		fakeOutside();
		const org = await seedOrg();
		const form = await createForm(org.id, {
			name: "Footer",
			title: "Noticias",
			from: `hola@${org.domain}`,
			design: {
				button: "Suscríbete",
				accent: "#2563EB",
				template: "banner",
				display: "popup",
				radius: "bogus",
			},
		});
		expect(form.design).toMatchObject({
			button: "Suscríbete",
			accent: "#2563eb",
			template: "banner",
			display: "popup",
			radius: "medium",
		});
		const updated = await updateForm(org.id, form.id, { design: { success: "¡Gracias!" } });
		expect(updated.design).toMatchObject({ button: "Suscríbete", success: "¡Gracias!" });

		const { html, script } = await formEmbed(updated);
		expect(html).toContain("<span>Suscríbete</span></button>");
		expect(html).toContain(`id="mr-${form.id}"`);
		expect(html).toContain("background:#2563eb");
		expect(html).toContain("¡Gracias!");
		expect(html).toContain('class="mr-layer"');
		expect(script).toBe(
			`<script src="https://mailroom.test/subscribe/${form.id}.js" async></script>`,
		);
		// The hosted page shows it in the page, not as a popup.
		const page = await (
			await handleSubscribe(new Request(`https://mailroom.test/subscribe/${form.id}`))
		).text();
		expect(page).toContain("<span>Suscríbete</span></button>");
		expect(page).not.toContain('class="mr-layer"');
		// The script embed carries the current design.
		const js = await handleSubscribe(
			new Request(`https://mailroom.test/subscribe/${form.id}.js`),
		);
		expect(js.headers.get("content-type")).toContain("javascript");
		expect(await js.text()).toContain("¡Gracias!");
	});

	it("takes the finer options: logo, border, button, overlay and the bar's look", async () => {
		fakeOutside();
		const org = await seedOrg();
		const form = await createForm(org.id, {
			name: "Bar",
			from: `hola@${org.domain}`,
			design: {
				display: "bar",
				bar_position: "bottom",
				bar_tone: "accent",
				border: "none",
				logo_shape: "circle",
				button_style: "outline",
				overlay: "sideways",
			},
		});
		expect(form.design).toMatchObject({
			bar_position: "bottom",
			bar_style: "floating",
			bar_tone: "accent",
			border: "none",
			logo_shape: "circle",
			button_style: "outline",
			overlay: "dim",
			width: "regular",
		});
		const { html } = await formEmbed(form);
		expect(html).toContain("bottom:0");
		expect(html).toContain("@keyframes mr-rise");
		expect(html).toContain("border:0;");
	});
});
