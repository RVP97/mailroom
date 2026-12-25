/**
 * Each step of an automation has an id of its own, so its numbers and the people at it follow it
 * when steps are added or moved. One saved before steps had ids goes by where it was: "p" and its
 * index path ("p2-0" is the first "no" step of the third one), kept from its next save on.
 */

type Stepish = { id?: string; type: string; no?: Stepish[] | null };

/** What an id may be. An automation's own numbers go under "", which a step can't have. */
export const STEP_ID = /^[A-Za-z0-9_-]{1,40}$/;

export const newStepId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 10);

/** The days its page counts at first. */
export const STATS_DAYS = 30;

const placeId = (path: number[]) => `p${path.join("-")}`;

/** The steps with every id in place. */
export function withIds<T extends object>(steps: T[], at: number[] = []): (T & { id: string })[] {
	return steps.map((x, i) => {
		const s = x as T & Stepish;
		const path = [...at, i];
		return {
			...s,
			id: s.id || placeId(path),
			...(s.no?.length ? { no: withIds(s.no, path) } : {}),
		};
	}) as (T & { id: string })[];
}

/**
 * The ids of a new version's steps. One sent without its id (the API) keeps the id of the step of
 * its kind that was at its place; anything else is a new step.
 */
export function settleIds<T extends object>(after: T[], before: object[] = []): T[] {
	const given = new Set<string>();
	const look = (list: Stepish[]) => {
		for (const s of list) {
			if (s.id) given.add(s.id);
			if (s.no) look(s.no);
		}
	};
	look(after as Stepish[]);
	const used = new Set<string>();
	const settle = (list: Stepish[], was: Stepish[]): Stepish[] =>
		list.map((s, i) => {
			const old = was[i]?.type === s.type ? was[i] : undefined;
			let id = s.id;
			if (!id && old?.id && !given.has(old.id)) id = old.id;
			if (!id || used.has(id)) id = newStepId();
			used.add(id);
			return {
				...s,
				id,
				...(s.no?.length ? { no: settle(s.no, old?.no ?? []) } : {}),
			};
		});
	return settle(after as Stepish[], withIds(before) as Stepish[]) as T[];
}
