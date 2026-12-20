#!/usr/bin/env node
/**
 * The INBOUND R2 bucket, bound only where the account has R2. `bun run deploy` runs this after
 * `vite build` and before `wrangler deploy`.
 *
 * wrangler.jsonc doesn't list the bucket, so the Deploy to Cloudflare button doesn't need R2
 * enabled: a sending-only deployment works without it (received emails, uploads and the archive
 * stay off). At deploy, this asks Cloudflare whether R2 is enabled, and when it is, adds
 * `INBOUND` → `mailroom-inbound` to the build's config (dist/server/wrangler.json), which
 * `wrangler deploy` reads; Wrangler creates the bucket if it isn't there yet. Deployments made
 * before the bucket left wrangler.jsonc keep it this way.
 *
 * `r2_buckets` in wrangler.jsonc or MAILROOM_WRANGLER_CONFIG is used as it is, without asking:
 * `[]` for no bucket, or your own list (it replaces this one, so include INBOUND).
 */

export const BUCKET = "mailroom-inbound";
export const INBOUND = { binding: "INBOUND", bucket_name: BUCKET };
const BUILT = "dist/server/wrangler.json";

/** What `wrangler r2 bucket info` said about R2 on this account: on, off, or unknown. */
export function r2State({ status, output }) {
	if (status === 0) return "on";
	// The bucket isn't there yet, so R2 itself is on: wrangler deploy creates it.
	if (/\[code: 10006\]|bucket does not exist/i.test(output)) return "on";
	if (/\[code: 10042\]|enable R2/i.test(output)) return "off";
	return "unknown";
}

/** The r2_buckets to deploy with, or an error. `explicit`: the config's own r2_buckets. */
export function decide(explicit, state) {
	if (explicit !== undefined) return { buckets: explicit, why: "r2_buckets as configured" };
	if (state === "on") return { buckets: [INBOUND], why: "R2 is enabled on the account" };
	if (state === "off")
		return {
			buckets: [],
			why: "R2 isn't enabled on the account: receiving, uploads and the archive stay off until it is (R2 › Overview), then deploy again",
		};
	return {
		error: 'couldn\'t tell whether R2 is enabled (the output is above). To deploy anyway, set r2_buckets in wrangler.jsonc or MAILROOM_WRANGLER_CONFIG: [] without R2, or [{"binding":"INBOUND","bucket_name":"mailroom-inbound"}].',
	};
}

async function main() {
	const { readFileSync, writeFileSync } = await import("node:fs");
	// Only here: tests import this file, and the compiler is too big for the Workers runtime.
	const { default: ts } = await import("typescript");
	const source = ts.parseConfigFileTextToJson(
		"wrangler.jsonc",
		readFileSync("wrangler.jsonc", "utf8"),
	).config;
	const explicit = source?.r2_buckets;
	let state = "skipped";
	if (explicit === undefined) {
		const { spawnSync } = await import("node:child_process");
		const run = spawnSync("wrangler", ["r2", "bucket", "info", BUCKET], {
			encoding: "utf8",
		});
		const output = `${run.stdout ?? ""}${run.stderr ?? ""}${run.error?.message ?? ""}`;
		state = r2State({ status: run.status, output });
		if (state === "unknown") console.error(output);
	}
	const result = decide(explicit, state);
	if (result.error) {
		console.error(`r2-binding: ${result.error}`);
		process.exit(1);
	}
	const built = JSON.parse(readFileSync(BUILT, "utf8"));
	built.r2_buckets = result.buckets;
	writeFileSync(BUILT, `${JSON.stringify(built, null, "\t")}\n`);
	const bound = result.buckets.map((b) => `${b.binding} → ${b.bucket_name}`).join(", ");
	console.log(`r2-binding: ${bound || "no R2 bucket"} (${result.why})`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
