import { and, eq } from "drizzle-orm";
import { type EmailDoc, hasBlockConditions, renderEmail } from "../lib/email-doc";
import { bareAddress } from "./aws/mime";
import { type Contact, contactValues } from "./contacts";
import { db, schema } from "./db";

/**
 * Conditional blocks (`show_if`, src/lib/email-doc.ts) for one person, the same on every path that
 * sends a design: broadcasts, automations, API and MCP template sends, and tests of either.
 *
 * Without a contact (an address that isn't one in the brand, or several recipients sharing one
 * message) every contact property and segment counts as empty, so "is empty" and "does not equal"
 * blocks show and "is set", "equals" and "contains" blocks don't, unless a value given with the
 * send says otherwise. That's what a broadcast shows a contact deleted before it went.
 */

type Values = Record<string, string | number | null | undefined>;

/** The brand's contact with that address and the values its emails are filled in with. */
export async function personAt(brand: string, address: string) {
	const email = bareAddress(address).trim().toLowerCase();
	if (!email) return null;
	const contact: Contact | undefined = await db
		.select()
		.from(schema.contacts)
		.where(and(eq(schema.contacts.organization_id, brand), eq(schema.contacts.email, email)))
		.get();
	return contact ? { contact, values: await contactValues(brand, contact) } : null;
}

/** The ids and names of a contact's segments (a condition may name either). */
async function segmentsOf(contactId: string) {
	const rows = await db
		.select({ id: schema.contactSegments.segment_id, name: schema.segments.name })
		.from(schema.contactSegments)
		.innerJoin(schema.segments, eq(schema.segments.id, schema.contactSegments.segment_id))
		.where(eq(schema.contactSegments.contact_id, contactId));
	return rows.flatMap((r) => [r.id, r.name]);
}

/**
 * An email's HTML with only the blocks this person sees, its {{{placeholders}}} still to fill.
 * The stored HTML (which has every block) when no block has a condition.
 */
export async function htmlFor(
	content: { html: string; design?: EmailDoc | null },
	o: { values: Values; contact?: { id: string } | null; title?: string | null },
) {
	if (!content.design || !hasBlockConditions(content.design)) return content.html;
	return renderEmail(content.design, {
		title: o.title ?? "",
		context: {
			values: o.values,
			segments: o.contact ? await segmentsOf(o.contact.id) : [],
		},
	});
}
