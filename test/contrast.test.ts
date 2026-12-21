import { describe, expect, it } from "vitest";
import css from "@/styles.css?raw";

/**
 * The text colours against the surfaces they sit on, from the tokens in src/styles.css: WCAG AA
 * asks 4.5:1 for text this size.
 */

type Oklch = [l: number, c: number, h: number];

/** A theme's solid oklch() tokens, by name (the ones with an alpha aren't surfaces). */
function tokens(selector: string) {
	const start = css.indexOf(`\n${selector} {`);
	const block = css.slice(start, css.indexOf("\n}", start));
	const out: Record<string, Oklch> = {};
	for (const m of block.matchAll(/--([\w-]+):\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)\);/g))
		out[m[1] as string] = [Number(m[2]), Number(m[3]), Number(m[4])];
	return out;
}

/** WCAG's relative luminance: OKLCH to linear sRGB, rounded to 8 bits as a screen shows it. */
function luminance([l, c, h]: Oklch) {
	const a = c * Math.cos((h * Math.PI) / 180);
	const b = c * Math.sin((h * Math.PI) / 180);
	const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const [red, green, blue] = [
		4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
		-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
		-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
	].map((v) => {
		const x = Math.min(1, Math.max(0, v));
		const srgb = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
		const seen = Math.round(srgb * 255) / 255;
		return seen <= 0.04045 ? seen / 12.92 : ((seen + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(x: Oklch, y: Oklch) {
	const [dark, light] = [luminance(x), luminance(y)].sort((a, b) => a - b) as [number, number];
	return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["canvas", "background", "card", "popover", "muted", "secondary"];

describe.each([
	["light", ":root"],
	["dark", ".dark"],
])("text contrast, %s", (_theme, selector) => {
	const t = tokens(selector);
	const token = (name: string) => {
		const v = t[name];
		if (!v) throw new Error(`--${name} isn't a solid oklch() colour in ${selector}`);
		return v;
	};

	it.each([
		"foreground",
		"muted-foreground",
		"faint",
	])("--%s is readable on every surface", (text) => {
		for (const surface of SURFACES)
			expect(contrast(token(text), token(surface)), `on --${surface}`).toBeGreaterThanOrEqual(
				4.5,
			);
	});

	it("--faint stays a visible step below --muted-foreground", () => {
		const step =
			contrast(token("muted-foreground"), token("card")) /
			contrast(token("faint"), token("card"));
		expect(step).toBeGreaterThan(1.2);
	});
});

it("measures contrast as WCAG does", () => {
	expect(contrast([1, 0, 0], [0, 0, 0])).toBeCloseTo(21, 1);
	// #767676 on white, the usual example of just passing.
	expect(contrast([0.5659, 0, 0], [1, 0, 0])).toBeCloseTo(4.54, 1);
});
