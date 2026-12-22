import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { db, schema } from "./db";
import { ApiError } from "./errors";

/**
 * Two people (or two tabs) on one draft. A save says which version it was made on (its
 * updated_at, `if_updated_at` in the API and MCP); when someone saved since, it's refused with who
 * and when instead of writing over their work.
 */

export class EditConflict extends ApiError {
	constructor(
		/** Who changed it: their name, or null when it isn't known (an API key). */
		readonly who: string | null,
		readonly userId: string | null,
		/** The updated_at it has now: saving on top of this one keeps yours. */
		readonly updatedAt: string,
	) {
		super(
			409,
			"edit_conflict",
			`${who ?? "Someone else"} changed it at ${updatedAt}, after the version you edited. Get it again, or save with if_updated_at set to that time to replace their changes.`,
		);
	}
}

type Subject = { type: "broadcast" | "template" | "automation"; id: string };

/** What in the activity log changes a draft (comments and reviews don't). */
const EDITS = ["edited", "restored", "published", "planned", "canceled", "turned_on"];

/**
 * Whose save left it at `updatedAt`. Each save from the dashboard or the MCP is logged right after
 * it's made, so that's the first edit logged from then on; the API's aren't logged.
 */
export async function conflictOf(organizationId: string, subject: Subject, updatedAt: string) {
	const a = schema.activity;
	const by = await db
		.select({ actor: a.actor, user_id: a.user_id })
		.from(a)
		.where(
			and(
				eq(a.organization_id, organizationId),
				eq(a.subject_type, subject.type),
				eq(a.subject_id, subject.id),
				inArray(
					a.action,
					EDITS.map((e) => `${subject.type}.${e}`),
				),
				gte(a.created_at, updatedAt),
			),
		)
		.orderBy(asc(a.created_at))
		.limit(1)
		.get();
	return new EditConflict(by?.actor ?? null, by?.user_id ?? null, updatedAt);
}

/**
 * A save that found another version. When that version already says exactly this, it's the same
 * save again (its first answer was lost on the way): fine. Otherwise a conflict.
 */
export async function sameOr<T extends { updated_at: string }>(
	organizationId: string,
	subject: Subject,
	now: T,
	fields: Partial<T>,
): Promise<T> {
	const same = Object.entries(fields).every(
		([k, v]) => JSON.stringify(now[k as keyof T] ?? null) === JSON.stringify(v ?? null),
	);
	if (same) return now;
	throw await conflictOf(organizationId, subject, now.updated_at);
}
