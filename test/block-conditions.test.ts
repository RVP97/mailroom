import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { type EmailDoc, parseDoc } from "@/lib/email-doc";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { runAutomations } from "@/server/automations";
import { broadcastContent, createBroadcast } from "@/server/broadcasts";
import { db, schema } from "@/server/db";
import { handleNewsletterPage } from "@/server/newsletters";
import { storedContent } from "@/server/send";
import { sendBroadcastTest, sendTemplateTest } from "@/server/test-sends";
import { fakeOutside, seedOrg } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

/** One block for everyone, one for plan=pro, one for everyone else, one per segment and name. */
const text = (id: string, html: string, show_if?: unknown) => ({ id, type: "text", html, show_if });
const DESIGN = parseDoc({
	blocks: [
		text("all", "<p>EVERYONE</p>"),
		text("pro", "<p>PRO PERK</p>", { field: "plan", op: "eq", value: "pro" }),
		text("free", "<p>UPGRADE NOW</p>", { field: "plan", op: "neq", value: "pro" }),
		text("vip", "<p>VIP LOUNGE</p>", { field: "segment", op: "eq", value: "VIPs" }),
		text("named", "<p>HELLO {{{FIRST_NAME}}}</p>", { field: "FIRST_NAME", op: "exists" }),
	],
}) as EmailDoc;

/** Which of the blocks an email's HTML has. */
const shown = (html: string | undefined | null) =>
	["EVERYONE", "PRO PERK", "UPGRADE NOW", "VIP LOUNGE", "HELLO"].filter((t) => html?.includes(t));
const PRO = ["EVERYONE", "PRO PERK", "VIP LOUNGE", "HELLO"];
const STRANGER = ["EVERYONE", "UPGRADE NOW"];

async function setUp() {
	fakeOutside();
	const org = await seedOrg();
	const { token } = await createKey({ organizationId: org.id, name: "test", permission: "full" });
	const call = async (method: string, path: string, body?: unknown) => {
		const res = await handleApi(
			new Request(`https://mailroom.test/api${path}`, {
				method,
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: body === undefined ? undefined : JSON.stringify(body),
			}),
		);
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};
	await call("POST", "/contact-properties", { key: "plan", type: "string" });
	const seg = (await call("POST", "/segments", { name: "VIPs" })).body.id as string;
	await call("POST", "/contacts", {
		email: "ana@guest.test",
		first_name: "Ana <b>",
		properties: { plan: "pro" },
		segments: [{ id: seg }],
	});
	const contact = await db
		.select()
		.from(schema.contacts)
		.where(eq(schema.contacts.organization_id, org.id))
		.get();
	await db
		.insert(schema.contactSegments)
		.values({
			contact_id: contact?.id as string,
			segment_id: seg,
			created_at: new Date(0).toISOString(),
		})
		.onConflictDoNothing();
	const tpl = await call("POST", "/templates", {
		name: "Plans",
		alias: "plans",
		from: `Hotel <hola@${org.domain}>`,
		subject: "Your plan",
		html: "",
		design: DESIGN,
		publish: true,
	});
	expect(tpl.status).toBe(201);
	const send = async (body: Record<string, unknown>) => {
		const r = await call("POST", "/emails", body);
		expect(r.status).toBe(200);
		return (await storedContent(r.body.id as string))?.content;
	};
	return { org, call, seg, send };
}

describe("conditional blocks", () => {
	it("an API template send shows its contact's blocks, with their values escaped", async () => {
		const { send } = await setUp();
		const ana = await send({ to: "Ana <ana@guest.test>", template: { id: "plans" } });
		expect(shown(ana?.html)).toEqual(PRO);
		expect(ana?.html).toContain("HELLO Ana &#60;b&#62;");
		// The text part is made from what's shown.
		expect(shown(ana?.text)).toEqual(PRO);
	});

	it("without a contact only the variables given count", async () => {
		const { send } = await setUp();
		const plain = await send({ to: "x@else.test", template: { id: "plans" } });
		expect(shown(plain?.html)).toEqual(STRANGER);
		const given = await send({
			to: "x@else.test",
			template: { id: "plans", variables: { plan: "pro" } },
		});
		expect(shown(given?.html)).toEqual(["EVERYONE", "PRO PERK"]);
		// A variable wins over the contact's own property.
		const over = await send({
			to: "ana@guest.test",
			template: { id: "plans", variables: { plan: "free" } },
		});
		expect(shown(over?.html)).toEqual(["EVERYONE", "UPGRADE NOW", "VIP LOUNGE", "HELLO"]);
	});

	it("several recipients share one message, so no contact decides for them", async () => {
		const { send } = await setUp();
		const both = await send({
			to: ["ana@guest.test", "x@else.test"],
			template: { id: "plans" },
		});
		expect(shown(both?.html)).toEqual(STRANGER);
	});

	it("doesn't look in another brand's contacts", async () => {
		await setUp();
		const other = await setUp();
		await db.delete(schema.contacts).where(eq(schema.contacts.organization_id, other.org.id));
		const sent = await other.send({ to: "ana@guest.test", template: { id: "plans" } });
		expect(shown(sent?.html)).toEqual(STRANGER);
	});

	it("each email of a batch gets its own blocks", async () => {
		const { call } = await setUp();
		const r = await call("POST", "/emails/batch", [
			{ to: "ana@guest.test", template: { id: "plans" } },
			{ to: "x@else.test", template: { id: "plans" } },
		]);
		const ids = (r.body.data as { id: string }[]).map((x) => x.id);
		const html = await Promise.all(ids.map(async (id) => (await storedContent(id))?.content));
		expect(html.map((c) => shown(c?.html))).toEqual([PRO, STRANGER]);
	});

	it("template and broadcast tests show what that person would get", async () => {
		const { org } = await setUp();
		const template = async (to: string) =>
			(
				await storedContent(
					(await sendTemplateTest(
						org.id,
						{ template: "plans", to: [to, "boss@else.test"] },
						"dashboard",
					)) as string,
				)
			)?.content.html;
		expect(shown(await template("ana@guest.test"))).toEqual(PRO);
		expect(shown(await template("x@else.test"))).toEqual(STRANGER);

		const b = await createBroadcast(org.id, org.id, {
			from: `Hotel <hola@${org.domain}>`,
			subject: "Plans",
			design: DESIGN,
		});
		const broadcast = async (to: string) =>
			(await storedContent((await sendBroadcastTest(org.id, b, [to], "dashboard")) as string))
				?.content.html;
		expect(shown(await broadcast("ana@guest.test"))).toEqual(PRO);
		expect(shown(await broadcast("x@else.test"))).toEqual(STRANGER);
	});

	it("a broadcast's emails, and its web version for a visitor", async () => {
		const { org } = await setUp();
		const b = await createBroadcast(org.id, org.id, {
			from: `Hotel <hola@${org.domain}>`,
			subject: "Plans",
			design: DESIGN,
		});
		const to = async (address: string) =>
			(
				await broadcastContent({
					broadcast_id: b.id,
					organization_id: org.id,
					to: [address],
				})
			)?.html;
		expect(shown(await to("ana@guest.test"))).toEqual(PRO);
		expect(shown(await to("gone@guest.test"))).toEqual(STRANGER);

		await db
			.update(schema.broadcasts)
			.set({ status: "sent", started_at: b.created_at })
			.where(eq(schema.broadcasts.id, b.id));
		const page = await handleNewsletterPage(new Request(`https://mailroom.test/view/${b.id}`));
		expect(shown(await page.text())).toEqual(STRANGER);
	});

	it("an automation's emails, by contact property, segment and the event's data", async () => {
		const { org, call } = await setUp();
		const design = parseDoc({
			blocks: [
				...DESIGN.blocks,
				text("event", "<p>SUITE</p>", { field: "event.room", op: "eq", value: "suite" }),
			],
		});
		await call("POST", "/templates", {
			name: "Booked",
			alias: "booked",
			from: `Hotel <hola@${org.domain}>`,
			subject: "Booked",
			html: "",
			design,
			publish: true,
		});
		const made = await call("POST", "/automations", {
			name: "Booked",
			trigger: { type: "event", event: "booked" },
			steps: [{ type: "send", template_id: "booked" }],
			status: "active",
		});
		expect(made.status).toBe(201);
		await call("POST", "/events", {
			event: "booked",
			email: "ana@guest.test",
			data: { room: "suite" },
		});
		await call("POST", "/events", {
			event: "booked",
			email: "new@guest.test",
			data: { room: "double" },
		});
		await runAutomations(Date.now() + 1000);
		const rows = await db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.organization_id, org.id));
		const htmlTo = async (address: string) =>
			(await storedContent(rows.find((e) => e.recipient === address)?.id as string))?.content
				.html;
		const ana = await htmlTo("ana@guest.test");
		expect(shown(ana)).toEqual(PRO);
		expect(ana).toContain("SUITE");
		const fresh = await htmlTo("new@guest.test");
		expect(shown(fresh)).toEqual(STRANGER);
		expect(fresh).not.toContain("SUITE");
	});
});
