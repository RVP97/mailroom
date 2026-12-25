import { inArray } from "drizzle-orm";
import { chunk, db, schema } from "./db";

/** People's names (or emails) by user id, for "Approved by…", "Last edited by…". */
export async function peopleNames(ids: (string | null | undefined)[]) {
	const list = [...new Set(ids.filter((x): x is string => !!x))];
	const out: Record<string, string> = {};
	if (!list.length) return out;
	for (const part of chunk(list)) {
		const rows = await db
			.select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
			.from(schema.user)
			.where(inArray(schema.user.id, part));
		for (const r of rows) out[r.id] = r.name || r.email;
	}
	return out;
}
