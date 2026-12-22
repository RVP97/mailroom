import { describe, expect, it } from "vitest";
import { db, schema } from "@/server/db";
import { listReceived } from "@/server/inbound";
import { listEmails } from "@/server/queries";
import { seedOrg, uid } from "./helpers";

/** The search field of the Emails and Received lists: the start of a subject, or part of an address. */

const LONG = "Your booking at the hotel by the sea for the second week of August is confirmed";

async function setUp() {
	const org = await seedOrg();
	const at = "2026-11-10T10:00:00.000Z";
	for (const [to, subject] of [
		["ana@guest.test", "Your code 482913"],
		["bea@guest.test", LONG],
	] as const) {
		const id = `rcv-${uid()}`;
		await db.insert(schema.emails).values({
			id: crypto.randomUUID(),
			organization_id: org.id,
			from: "hola@hotel.test",
			to: [to],
			subject,
			status: "delivered",
			created_at: at,
		});
		await db.insert(schema.receivedEmails).values({
			id,
			organization_id: org.id,
			ses_message_id: `ses-${id}`,
			from: to,
			to: ["help@hotel.test"],
			subject,
			recipients: ["help@hotel.test"],
			object_key: `inbound/${id}`,
			created_at: at,
		} as never);
	}
	return (search: string, masked = false) =>
		Promise.all([
			listEmails({ org: org.id }, { search, masked }).then((p) => p.data.length),
			listReceived({ org: org.id }, { search, masked }).then((p) => p.data.length),
		]);
}

describe("searching the Emails and Received lists", () => {
	it("tells someone who sees digits as dots nothing about them", async () => {
		const found = await setUp();
		expect(await found("Your code 48")).toEqual([1, 1]);
		expect(await found("Your code 49")).toEqual([0, 0]);
		// Right or wrong, from one digit to all of them, the answer is the same.
		for (const guess of ["4", "9", "48", "49", "482913", "111111"])
			expect(await found(`Your code ${guess}`, true), guess).toEqual([1, 1]);
		// A number alone isn't looked for in subjects: it doesn't match them all either.
		expect(await found("482913", true)).toEqual([0, 0]);
		// Words and addresses still are.
		expect(await found("your booking", true)).toEqual([1, 1]);
		expect(await found("bea@guest", true)).toEqual([1, 1]);
	});

	it("takes a whole subject pasted in, and signs as they are", async () => {
		const found = await setUp();
		expect(await found(LONG)).toEqual([1, 1]);
		expect(await found("Your_code")).toEqual([0, 0]);
		expect(await found("%")).toEqual([0, 0]);
	});
});
