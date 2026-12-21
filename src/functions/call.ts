import { z } from "zod";
import { AccessError } from "@/server/access";
import { EditConflict } from "@/server/edit-conflicts";
import { ApiError } from "@/server/errors";

/** Runs a server call, turning API and validation errors into the Response the dashboard shows. */
export async function call<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		if (error instanceof ApiError) throw new Response(error.message, { status: error.status });
		if (error instanceof AccessError) throw new Response(error.message, { status: 403 });
		if (error instanceof z.ZodError) {
			const issue = error.issues[0];
			throw new Response(
				`${issue?.path.join(".") ? `${issue.path.join(".")}: ` : ""}${issue?.message ?? "Invalid"}`,
				{ status: 422 },
			);
		}
		throw error;
	}
}

/** Who changed a draft since the version being saved, for the dashboard to ask what to keep. */
export type Conflict = {
	/** Their name; null when it isn't known (changed through the API). */
	who: string | null;
	/** The same person, in another tab or window. */
	mine: boolean;
	updated_at: string;
};

/** A draft's save: what's saved now, or who got there first (theirs stays). */
export function saving<T extends object>(userId: string, save: () => Promise<T>) {
	return call(async (): Promise<{ saved: T } | { conflict: Conflict }> => {
		try {
			return { saved: await save() };
		} catch (error) {
			if (!(error instanceof EditConflict)) throw error;
			const { who, userId: by, updatedAt } = error;
			return { conflict: { who, mine: by === userId, updated_at: updatedAt } };
		}
	});
}
