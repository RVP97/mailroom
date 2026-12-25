import { z } from "zod";
import { getReputationHealth } from "../reputation-health";
import { brand, orgAt, organization, type Tool } from "./kit";

/** Domain & Sending Reputation Health diagnostics (100% D1-grounded). */
export const REPUTATION_TOOLS: Tool[] = [
	{
		name: "get_reputation_health",
		title: "Domain & sending reputation health score",
		description:
			"Computes a 0-100 sending and domain reputation health score per brand and domain strictly from stored Mailroom data: verified domains, DKIM/SPF/DMARC/custom tracking posture, blocklist listings, warmup stage, 7d and 30d delivery volume, hard/soft bounce rates (vs 2%/5% thresholds), spam complaint rates (vs Google/Yahoo 0.1%/0.3% limits), Gmail Postmaster data, auto-pause and slow-delivery alerts, and active suppression ratio, plus prioritized actionable remediations (critical, warning, ok).",
		input: {
			organization,
			brand,
			domain: z
				.string()
				.trim()
				.min(1)
				.max(255)
				.optional()
				.describe("Optional domain id or name within the organization/brand."),
			include_ok: z
				.boolean()
				.optional()
				.describe(
					"Include 'ok' diagnostic items alongside warnings/criticals (default true).",
				),
		},
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgAt(ctx, a.organization);
			return getReputationHealth(org.id, {
				brand: typeof a.brand === "string" ? a.brand : undefined,
				domain: typeof a.domain === "string" ? a.domain : undefined,
				includeOk: a.include_ok === undefined ? true : Boolean(a.include_ok),
			});
		},
	},
];
