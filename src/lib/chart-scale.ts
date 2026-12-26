/** Where a chart's axis ends, and which days it has (src/components/metric-charts.tsx). */

/** A round axis top (1, 2, 2.5, 4 or 5 times a power of ten), so its middle tick is round too. */
export function niceTop(v: number) {
	if (!Number.isFinite(v) || !(v > 0)) return 1;
	const mag = 10 ** Math.floor(Math.log10(v));
	for (const m of [1, 2, 2.5, 4, 5, 10]) if (m * mag >= v) return m * mag;
	return 10 * mag;
}

/**
 * The top of a rate's axis (0 to 1), never over 100%. With a limit to compare against (SES's review
 * line), the limit always sits between a fifth and two thirds of the way up: with no complaints at
 * all it's still in view above the bars, and one bad day (one complaint out of ten emails) doesn't
 * press it against zero. Days past the top are drawn cut (`capRow`).
 */
export function rateTop(max: number, limit?: number) {
	const safeMax = Number.isFinite(max) && max > 0 ? max : 0;
	if (!limit || !Number.isFinite(limit) || limit <= 0)
		return safeMax > 0 ? Math.min(1, niceTop(safeMax * 1.1)) : 0.1;
	return Math.min(1, limit * 5, niceTop(Math.max(safeMax * 1.1, limit * 1.5)));
}

/**
 * A day's stacked values cut so they end at `top`, and which of them carries the cut (null when
 * the day fits).
 */
export function capRow(values: { key: string; value: number }[], top: number) {
	let left = top;
	let cut: string | null = null;
	const out: Record<string, number> = {};
	for (const { key, value } of values) {
		const v = Math.min(value, Math.max(0, left));
		// A hair over the top is rounding, not a cut.
		if (cut === null && value - left > top * 1e-9) cut = key;
		out[key] = v;
		left -= v;
	}
	return { values: out, cut };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The days (YYYY-MM-DD) from the first one with something to `end`, none skipped, so the bars stand
 * as far apart as the days were.
 */
export function daysThrough(days: string[], end: string) {
	const endMs = ISO_DAY.test(end) ? Date.parse(`${end}T00:00:00Z`) : Number.NaN;
	if (!Number.isFinite(endMs)) return [];
	const valid = days.filter(
		(d) => ISO_DAY.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`)),
	);
	const first = valid.reduce((a, b) => (b < a ? b : a), end);
	const out: string[] = [];
	for (let t = Date.parse(`${first}T00:00:00Z`); t <= endMs; t += 86_400_000)
		out.push(new Date(t).toISOString().slice(0, 10));
	return out;
}
