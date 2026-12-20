import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no types.
import { decide, INBOUND, r2State } from "../scripts/r2-binding.mjs";

// What `wrangler r2 bucket info` prints, in the shape of Wrangler's API errors.
const apiError = (message: string, code: number) =>
	`✘ [ERROR] A request to the Cloudflare API (/accounts/abc/r2/buckets/mailroom-inbound) failed.\n\n  ${message} [code: ${code}]\n`;

describe("r2-binding", () => {
	it("reads R2 as on when the bucket exists or is only missing", () => {
		expect(r2State({ status: 0, output: "name: mailroom-inbound" })).toBe("on");
		expect(
			r2State({ status: 1, output: apiError("The specified bucket does not exist.", 10006) }),
		).toBe("on");
	});

	it("reads R2 as off when the account hasn't enabled it", () => {
		expect(
			r2State({
				status: 1,
				output: apiError("Please enable R2 through the Cloudflare Dashboard.", 10042),
			}),
		).toBe("off");
	});

	it("doesn't guess on any other failure", () => {
		expect(r2State({ status: 1, output: apiError("Authentication error", 10000) })).toBe(
			"unknown",
		);
		expect(r2State({ status: null, output: "spawnSync wrangler ENOENT" })).toBe("unknown");
	});

	it("binds INBOUND where R2 is on, nothing where it's off, and stops when unsure", () => {
		expect(decide(undefined, "on").buckets).toEqual([INBOUND]);
		expect(decide(undefined, "off").buckets).toEqual([]);
		expect(decide(undefined, "unknown").error).toMatch(/r2_buckets/);
	});

	it("uses r2_buckets from the config as is, without asking", () => {
		const own = [{ binding: "INBOUND", bucket_name: "my-bucket" }];
		expect(decide(own, "skipped").buckets).toBe(own);
		expect(decide([], "skipped").buckets).toEqual([]);
	});
});
