import type { ApiMethod } from "./api-operations";

/** The public API reference's pages, as src/server/api-reference.ts makes them from the spec. */

export interface DocField {
	name: string;
	/** As TypeScript writes it: `string | null`. */
	type: string;
	required?: boolean;
	about?: string;
	fields?: DocField[];
}

export interface DocOperation {
	/** The spec's operationId, and its place on the page (#sendEmail). */
	id: string;
	method: ApiMethod;
	path: string;
	summary: string;
	about: string;
	/** It needs no key. */
	open: boolean;
	parameters: (DocField & { in: "query" | "path" | "header" })[];
	/** `example` is JSON. */
	body: { list: boolean; optional: boolean; fields: DocField[]; example: string } | null;
	/** The content type of a body that isn't JSON. */
	raw: string | null;
	answer: { status: number; type: string; fields: DocField[]; example: string | null };
}

export interface DocGroup {
	slug: string;
	name: string;
	about: string;
	operations: DocOperation[];
}
