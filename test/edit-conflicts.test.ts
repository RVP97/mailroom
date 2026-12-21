import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { logActivity } from "@/server/activity";
import { handleApi } from "@/server/api";
import { createKey } from "@/server/api-keys";
import { createBroadcast, getBroadcast, updateBroadcast } from "@/server/broadcasts";
import { db, schema } from "@/server/db";
import { EditConflict } from "@/server/edit-conflicts";
import { createTemplate, getTemplate, publishTemplate, updateTemplate } from "@/server/templates";
import { fakeOutside, seedOrg, uid } from "./helpers";

vi.mock("cloudflare:workers", async (original) => ({
	...(await original<typeof import("cloudflare:workers")>()),
	waitUntil: () => {},
}));

const T0 = Date.parse("2026-11-02T10:00:00Z");
const at = (s: number) => T0 + s * 1000;

async function person(name: string) {
	const id = `u_${uid()}`;
	await db.insert(schema.user).values({
		id,
		name,
		email: `${id}@team.test`,
		emailVerified: true,
		createdAt: new Date(T0),
		updatedAt: new Date(T0),
	});
	return id;
}

const conflict = (save: Promise<unknown>) =>
	save.then(
		() => null,
		(e) => {
			if (!(e instanceof EditConflict)) throw e;
			return { who: e.who, userId: e.userId, updatedAt: e.updatedAt, status: e.status };
		},
	);

describe("two people on one draft", () => {
	it("refuses a broadcast save made on an older version, and says who changed it", async () => {
		fakeOutside();
		const org = await seedOrg();
		const [ana, luis] = [await person("Ana"), await person("Luis")];
		const b = await createBroadcast(org.id, org.id, { name: "Nov", html: "<p>1</p>" }, at(0));
		const save = async (by: string, subject: string, seen: string, when: number) => {
			const row = await updateBroadcast(
				org.id,
				org.id,
				b.id,
				{ subject, if_updated_at: seen },
				when,
				by,
			);
			await logActivity({
				organizationId: org.id,
				userId: by,
				action: "broadcast.edited",
				subject: { type: "broadcast", id: b.id },
				now: when + 40,
			});
			return row;
		};
		const mine = await save(ana, "Ana's", b.updated_at, at(10));
		// A comment after it isn't an edit.
		await logActivity({
			organizationId: org.id,
			userId: luis,
			action: "broadcast.commented",
			subject: { type: "broadcast", id: b.id },
			now: at(10) + 10,
		});
		expect(await conflict(save(luis, "Luis's", b.updated_at, at(20)))).toEqual({
			who: "Ana",
			userId: ana,
			updatedAt: mine.updated_at,
			status: 409,
		});
		expect((await getBroadcast(org.id, b.id)).subject).toBe("Ana's");
		// "Keep mine" saves over the version the question named.
		const kept = await save(luis, "Luis's", mine.updated_at, at(30));
		expect(kept).toMatchObject({ subject: "Luis's", updated_by: luis });
		// Without if_updated_at the last save wins, as before.
		await updateBroadcast(org.id, org.id, b.id, { subject: "API" }, at(40));
		// The API's changes aren't in the log: nobody is named for them.
		expect(await conflict(save(ana, "Ana's", kept.updated_at, at(50)))).toMatchObject({
			who: null,
			userId: null,
		});
	});

	it("takes the same save twice (its first answer was lost)", async () => {
		fakeOutside();
		const org = await seedOrg();
		const b = await createBroadcast(org.id, org.id, { name: "Nov", html: "" }, at(0));
		const design = { blocks: [{ id: "a", type: "text", html: "<p>Hi</p>", align: "left" }] };
		const change = { subject: "Hi", design, if_updated_at: b.updated_at };
		const first = await updateBroadcast(org.id, org.id, b.id, change, at(1));
		const again = await updateBroadcast(org.id, org.id, b.id, change, at(2));
		expect(again.updated_at).toBe(first.updated_at);
		const t = await createTemplate(org.id, { name: "T", html: "" }, { now: at(0) });
		const edit = { subject: "Hi", design, if_updated_at: t.updated_at };
		const one = await updateTemplate(org.id, t.id, edit, { now: at(1) });
		const two = await updateTemplate(org.id, t.id, edit, { now: at(2) });
		expect(two.updated_at).toBe(one.updated_at);
	});

	it("never changes a scheduled or sent broadcast, whatever version the save names", async () => {
		fakeOutside();
		const org = await seedOrg();
		const b = await createBroadcast(org.id, org.id, { name: "N", subject: "Was", html: "x" });
		for (const status of ["scheduled", "sending", "sent"] as const) {
			await db
				.update(schema.broadcasts)
				.set({ status })
				.where(eq(schema.broadcasts.id, b.id));
			await expect(
				updateBroadcast(org.id, org.id, b.id, {
					subject: "Now",
					if_updated_at: b.updated_at,
				}),
			).rejects.toThrow("Only a draft broadcast can be changed");
		}
		expect((await getBroadcast(org.id, b.id)).subject).toBe("Was");
	});

	it("saves a template's draft without publishing it, and publishes only the draft seen", async () => {
		fakeOutside();
		const org = await seedOrg();
		const t = await createTemplate(
			org.id,
			{ name: "T", html: "<p>live</p>" },
			{ publish: true, now: at(0) },
		);
		const saved = await updateTemplate(
			org.id,
			t.id,
			{ html: "<p>next</p>", if_updated_at: t.updated_at },
			{ now: at(1) },
		);
		expect(saved.published?.html).toBe("<p>live</p>");
		const theirs = await updateTemplate(
			org.id,
			t.id,
			{ html: "<p>theirs</p>" },
			{ now: at(2) },
		);
		expect(
			await conflict(publishTemplate(org.id, t.id, at(3), saved.updated_at)),
		).toMatchObject({ updatedAt: theirs.updated_at });
		expect((await getTemplate(org.id, t.id)).published?.html).toBe("<p>live</p>");
		expect(
			(await publishTemplate(org.id, t.id, at(4), theirs.updated_at)).published?.html,
		).toBe("<p>theirs</p>");
	});

	it("answers 409 edit_conflict in the API", async () => {
		fakeOutside();
		const org = await seedOrg();
		const { token } = await createKey({
			organizationId: org.id,
			name: "test",
			permission: "full",
		});
		const t = await createTemplate(org.id, { name: "T", html: "" }, { now: at(0) });
		const patch = (if_updated_at: string) =>
			handleApi(
				new Request(`https://mailroom.test/api/templates/${t.id}`, {
					method: "PATCH",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({ subject: `At ${if_updated_at}`, if_updated_at }),
				}),
			);
		expect((await patch(t.updated_at)).status).toBe(200);
		const res = await patch("2026-01-01T00:00:00.000Z");
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ name: "edit_conflict" });
	});
});
