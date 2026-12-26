import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepareBimiSvg } from "@/lib/bimi";
import { kitOf } from "@/lib/brand-kit";
import { daysThrough, niceTop } from "@/lib/chart-scale";
import { formatCsvCell, parseCsv } from "@/lib/csv";
import { cleanRich, evaluateBlockCondition, parseDoc } from "@/lib/email-doc";
import { importMarkupToEmailDoc } from "@/lib/email-import";
import { leftOutLabel, statusInfo } from "@/lib/email-status";
import { checkedType, hasDoctype } from "@/lib/file-safety";
import {
	formatAgo,
	formatDateTime,
	formatDay,
	formatMoney,
	formatPercent,
	formatRelative,
	formatSeconds,
	formatStamp,
} from "@/lib/format";
import { highlight } from "@/lib/highlight";
import { labelOf, sampleFill } from "@/lib/merge-tags";
import { parseMenus } from "@/lib/nav";
import { lookOf } from "@/lib/newsletter-look";
import { maskHeaders } from "@/lib/permissions";
import { providerOf } from "@/lib/providers";
import { fillVariables } from "@/lib/reply-variables";
import { parseFeed } from "@/lib/rss";
import { isPrivateWebhookHost, safeHref, safeNextPath } from "@/lib/safe-url";
import { parseWhen } from "@/lib/schedule-time";
import { behaviorScript, DEFAULT_DESIGN, hostedPage } from "@/lib/signup-form-render";
import { pageOf } from "@/lib/subscriber-page";
import { scaleLinks } from "@/lib/survey-scale";
import { unsafeSvg } from "@/lib/svg-safety";
import { fill, fillOnly, htmlToText } from "@/lib/template-fill";
import { db, schema } from "@/server/db";
import { saveInboxView } from "@/server/inbox-power";
import { iso } from "@/server/time";
import { today } from "@/server/today";
import { signedHeaders } from "@/server/webhooks";
// @ts-expect-error: CLI helper module is plain JS.
import { pullTemplates, pushTemplates } from "../cli/dev-and-sync.mjs";
import { Mailroom, MailroomError, verifyWebhook, WebhookVerificationError } from "../sdk/index";
import { seedOrg, uid } from "./helpers";

describe("r4 audit — safe-url, redirects & href guards", () => {
	it("blocks IPv6 SSRF encodings and multi-dot hostnames while keeping public hosts", () => {
		for (const blocked of [
			"http://localhost../hook",
			"http://127.0.0.1../hook",
			"http://metadata.goog/computeMetadata/v1/",
			"http://[::127.0.0.1]/hook",
			"http://[::7f00:1]/hook",
			"http://[::ffff:0:a9fe:a9fe]/latest",
			"http://[64:ff9b::169.254.169.254]/latest",
			"http://[64:ff9b::10.0.0.1]/internal",
			"http://[2002:7f00:1::1]/loopback",
			"http://[2002:c0a8:101::]/lan",
			"http://[100::1]/discard",
		]) {
			expect(isPrivateWebhookHost(blocked), blocked).toBe(true);
		}
		expect(isPrivateWebhookHost("https://hooks.example.com/events")).toBe(false);
		expect(isPrivateWebhookHost("https://[2606:4700:4700::1111]/ok")).toBe(false);
	});

	it("blocks open-redirect payloads in safeNextPath and executable schemes in safeHref", () => {
		for (const bad of [
			"//evil.com",
			"/\\evil.com",
			"/\\/evil.com",
			"/ok\nLocation: https://evil.com",
			"https://evil.com/phish",
			"javascript:alert(1)",
		]) {
			expect(safeNextPath(bad), bad).toBe("/");
		}
		expect(safeNextPath("/k7x2m9/emails?page=2#top")).toBe("/k7x2m9/emails?page=2#top");
		expect(safeNextPath("/account")).toBe("/account");

		expect(safeHref("javascript:alert(1)")).toBeUndefined();
		expect(safeHref("vbscript:msgbox(1)")).toBeUndefined();
		expect(safeHref("data:text/html,<script>alert(1)</script>")).toBeUndefined();
		expect(safeHref("//evil.com/x")).toBeUndefined();
		expect(safeHref("/\\evil.com/x")).toBeUndefined();
		expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
		expect(safeHref("/articles/1")).toBe("/articles/1");
	});
});

describe("r4 audit — CSV, SVG, BIMI, RSS & HTML safety", () => {
	it("neutralizes BOM/control-prefixed CSV formulas and parses quoted semicolons & mid-field quotes", () => {
		expect(formatCsvCell("\ufeff=CMD()")).toBe("'\ufeff=CMD()");
		expect(formatCsvCell("\x00=1+1")).toBe("'\x00=1+1");
		expect(parseCsv('"a;b;c",email\n1,ana@x.test')).toEqual([
			["a;b;c", "email"],
			["1", "ana@x.test"],
		]);
		expect(parseCsv('email,note,ok\nana@x.test,foo"bar,yes')).toEqual([
			["email", "note", "ok"],
			["ana@x.test", 'foo"bar', "yes"],
		]);
	});

	it("rejects non-whitespace event handlers, namespaced scripts, SMIL href sets, and unquoted hrefs in SVG & BIMI", () => {
		for (const evil of [
			"<svg/onload=alert(1)><rect width='10' height='10'/></svg>",
			'<svg viewBox="0 0 10 10"><rect width="10"onload="alert(1)"/></svg>',
			'<svg viewBox="0 0 10 10"><svg:script>alert(1)</svg:script></svg>',
			'<svg viewBox="0 0 10 10"><set attributeName="href" to="javascript:alert(1)"/></svg>',
			'<svg viewBox="0 0 10 10"><use href=https://evil.test/x.svg#a /></svg>',
			'<svg viewBox="0 0 10 10"><style>rect{fill:url (https://evil.test/a.png)}</style></svg>',
		]) {
			expect(unsafeSvg(evil), evil).not.toBeNull();
		}

		expect(
			prepareBimiSvg(
				'<svg viewBox="0 0 100 100" onload="alert(1)"><rect width="100" height="100"/></svg>',
				"Acme",
			),
		).toHaveProperty("error");
		expect(
			prepareBimiSvg(
				'<svg viewBox="0 0 100 100"><svg:script>alert(1)</svg:script></svg>',
				"Acme",
			),
		).toHaveProperty("error");
		expect(
			prepareBimiSvg(
				'<svg viewBox="0 0 100 100"><use href=https://evil.test/a.svg#x /></svg>',
				"Acme",
			),
		).toHaveProperty("error");

		const ok = prepareBimiSvg(
			'<svg viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
			"A$&B",
		);
		expect("svg" in ok && ok.svg).toContain("<title>A$B</title>");
		expect("svg" in ok && ok.svg).not.toContain("<title>A<svg");
	});

	it("handles out-of-range RSS entities, case-insensitive XML DOCTYPE, and htmlToText single-pass decoding", () => {
		const feed = parseFeed(
			'<feed><title>Blog &#99999999; &#x110000;</title><entry><title>Hi &#65;</title><link href=" https://blog.test/1 " /><summary>Ok</summary></entry></feed>',
		);
		expect(feed.title).toBe("Blog");
		expect(feed.items).toHaveLength(1);
		expect(feed.items[0]?.link).toBe("https://blog.test/1");
		expect(feed.items[0]?.title).toBe("Hi A");

		expect(hasDoctype("<!doctype xml><root/>")).toBe(true);
		expect(htmlToText("<p>&amp;lt;script&amp;gt;</p><script>x()</script >")).toBe(
			"&lt;script&gt;",
		);
	});

	it("escapes survey scale href/labels, sign-up form script tags/ids, and data-href in cleanRich", () => {
		const html = scaleLinks(
			{ kind: "custom", options: ['<img src=x onerror="alert(1)">'] },
			() => 'https://x.test/" onclick="alert(1)',
			{
				font: "sans-serif",
				size: 14,
				color: "#000",
				border: "#ccc",
				radius: 6,
				align: "left",
			},
		);
		expect(html).not.toContain("<img");
		expect(html).not.toContain('" onclick="');
		expect(
			scaleLinks({ kind: "choice", options: [] }, () => "#", {
				font: "sans-serif",
				size: 14,
				color: "#000",
				border: "#ccc",
				radius: 6,
				align: "left",
			}),
		).toBe("");

		const js = behaviorScript("mr-1</script><script>alert(1)</script>", "inline", {
			trigger: "delay",
			value: 5,
			days: 7,
		});
		expect(js).not.toContain("</script>");
		const page = hostedPage(
			{
				id: 'frm_1"><script>alert(1)</script>',
				action: "https://mailroom.test/subscribe/frm_1",
				title: "News",
				ask_name: false,
			},
			DEFAULT_DESIGN,
			{ nonce: 'abc" onload="alert(1)' },
		);
		expect(page).not.toContain('nonce="abc" onload="');
		expect(cleanRich('<a data-href="https://evil.test">hi</a>')).toBe("hi");
	});
});

describe("r4 audit — prototype-key safety, formatters, chart-scale & masking", () => {
	it("never resolves Object.prototype properties as template/variable/font/provider/status values", () => {
		expect(fill("{{{constructor}}} {{{toString}}}", {})).toBe(
			"{{{constructor}}} {{{toString}}}",
		);
		expect(fillOnly("{{{constructor}}}", {})).toBe("{{{constructor}}}");
		expect(sampleFill("{{{toString}}}", {})).toBe("Tostring");
		expect(labelOf("constructor")).toBe("Constructor");
		expect(fillVariables("Hi {{constructor}}", {})).toBe("Hi {{constructor}}");
		expect(checkedType("file.constructor")).toBeNull();
		expect(providerOf("x@constructor")).toBe("other");
		expect(providerOf("@team <ana@gmail.com>")).toBe("gmail");
		expect(statusInfo("constructor").label).toBe("Constructor");
		expect(leftOutLabel("suppressed (constructor)").label).toBe("Suppressed: on the list");
		expect(parseWhen("tomorrow at 9am constructor")).toBeNull();
		expect(parseWhen("in 99999999999999999999999999 days")).toBeNull();
		expect(kitOf({ font: "toString", heading_font: "constructor" }).font).toBe("modern");
		expect(pageOf({ font: "toString", logo: '/media/a"onerror="x' }).font).toBe("inter");
		expect(pageOf({ logo: '/media/a"onerror="x' }).logo).toBe("brand");
		expect(
			lookOf({ font: "constructor", logo: "//evil.test/x.png", cover: "//evil.test/c.png" }),
		).toMatchObject({
			font: "system",
			logo: "brand",
			cover: null,
		});
		expect(parseDoc({ theme: { font: "toString" }, blocks: [] })?.theme.font).toBe("modern");
		expect(evaluateBlockCondition({ field: "constructor", op: "exists" }, { values: {} })).toBe(
			false,
		);
		expect(importMarkupToEmailDoc("<p>Hello &constructor;</p>").doc.blocks[0]).toMatchObject({
			type: "text",
			html: "<p>Hello &constructor;</p>",
		});
		expect(highlight("const x = 1", "toString" as never)).toEqual(["const x = 1"]);
		expect(parseMenus('{"__proto__":{"rail":true},"u1":{"rail":true}}')).toEqual({
			u1: { rail: true },
		});
	});

	it("handles invalid dates and non-finite numbers cleanly in formatters and chart-scale", () => {
		expect(formatDateTime("not-a-date")).toBe("—");
		expect(formatDay("bad")).toBe("—");
		expect(formatRelative("not-a-date")).toBe("—");
		expect(formatAgo("not-a-date")).toBe("—");
		expect(formatStamp("not-a-date")).toBe("—");
		expect(formatSeconds(Number.NaN)).toBe("—");
		expect(formatSeconds(Number.POSITIVE_INFINITY)).toBe("—");
		expect(formatMoney(Number.NaN, "USD")).toBe("—");
		expect(formatPercent(Number.POSITIVE_INFINITY)).toBe("—");
		expect(niceTop(Number.POSITIVE_INFINITY)).toBe(1);
		expect(daysThrough(["", "bad", "2026-03-01"], "2026-03-03")).toEqual([
			"2026-03-01",
			"2026-03-02",
			"2026-03-03",
		]);
		expect(
			maskHeaders({
				subject: "Code 482913",
				"x-codes": ["OTP 992817", "ok 12"],
			}),
		).toEqual({
			subject: "Code ••••••",
			"x-codes": ["OTP ••••••", "ok 12"],
		});
	});
});

describe("r4 audit — server masking & inbox view permissions", () => {
	it("masks 4+ digit codes in today() when masked is true", async () => {
		const org = await seedOrg();
		const now = Date.now();
		const convId = `conv_${uid()}`;
		await db.insert(schema.conversations).values({
			id: convId,
			organization_id: org.id,
			subject: "Your login code is 849201",
			contact: "ana@example.com",
			status: "open",
			assignee: "user:u_mask",
			assignee_name: "Ana",
			sla_first_due_at: iso(now - 60_000),
			sla_breached: "first",
			last_message_at: iso(now),
			created_at: iso(now),
			updated_at: iso(now),
		});
		const masked = await today(
			{
				brands: [org.id],
				userId: "u_mask",
				canApprove: false,
				canReply: true,
				masked: true,
				names: new Map(),
			},
			now,
		);
		expect(masked.sla[0]?.subject).toBe("Your login code is ••••••");
		expect(masked.mine.conversations[0]?.subject).toBe("Your login code is ••••••");
	});

	it("blocks non-creators without manage permission from overwriting shared views and blocks viewers from sharing", async () => {
		const org = await seedOrg();
		const shared = await saveInboxView(
			org.id,
			{ name: "Team queue", filters: { priority: "high" }, shared: true },
			"creator_1",
			Date.now(),
			{ canManageAll: true, canShare: true },
		);
		// Another user without inbox:rules cannot overwrite someone else's shared view.
		await expect(
			saveInboxView(
				org.id,
				{ id: shared.id, name: "Hijacked", filters: {}, shared: true },
				"other_user",
				Date.now(),
				{ canManageAll: false, canShare: true },
			),
		).rejects.toThrow(/creator or an admin/i);
		// A viewer without canShare cannot create a shared view, but can save a personal view.
		await expect(
			saveInboxView(
				org.id,
				{ name: "Spam view", filters: {}, shared: true },
				"viewer_1",
				Date.now(),
				{ canManageAll: false, canShare: false },
			),
		).rejects.toThrow(/permission to share/i);
		const personal = await saveInboxView(
			org.id,
			{ name: "My view", filters: { q: "invoice" }, shared: false },
			"viewer_1",
			Date.now(),
			{ canManageAll: false, canShare: false },
		);
		expect(personal.shared).toBe(false);
	});
});

describe("r4 audit — SDK & CLI hardening", () => {
	it("rejects CRLF headers/apiKey, dot-segment path traversal, parses HTML 502s & HTTP-date Retry-After, and passes AbortSignal", async () => {
		expect(
			() => new Mailroom({ url: "https://mail.test", apiKey: "mr_abc\r\nX-Evil: 1" }),
		).toThrow(TypeError);

		let seenSignal: AbortSignal | undefined | null;
		const mr = new Mailroom({
			url: "https://mail.test///",
			apiKey: "mr_valid",
			timeoutMs: 5_000,
			fetch: async (_input, init) => {
				seenSignal = init?.signal;
				const future = new Date(Date.now() + 30_000).toUTCString();
				return new Response(
					"<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>502</h1></body></html>",
					{ status: 502, statusText: "Bad Gateway", headers: { "retry-after": future } },
				);
			},
		});

		await expect(
			mr.request("GET", "/status", { headers: { "X-Bad": "ok\r\nInjected: 1" } }),
		).rejects.toThrow(TypeError);
		expect(() => mr.contacts.delete("..")).toThrow(TypeError);
		expect(() => mr.contacts.get(".")).toThrow(TypeError);

		const err = await mr.status.get().catch((e: unknown) => e);
		expect(err).toBeInstanceOf(MailroomError);
		expect((err as MailroomError).message).toBe("Bad Gateway: 502 Bad Gateway");
		expect((err as MailroomError).message).not.toContain("<html>");
		expect((err as MailroomError).retryAfter).toBeGreaterThan(0);
		expect(seenSignal).toBeInstanceOf(AbortSignal);
	});

	it("wraps malformed webhook secrets and non-JSON signed payloads in WebhookVerificationError", async () => {
		const secret = `whsec_${btoa("0123456789abcdef0123456789")}`;
		const badPayload = "not-json-body";
		const headers = await signedHeaders(secret, "msg_1", badPayload, Date.now());
		await expect(
			verifyWebhook({ payload: badPayload, headers, secret }),
		).rejects.toBeInstanceOf(WebhookVerificationError);
		await expect(
			verifyWebhook({ payload: "{}", headers, secret: "whsec_***not-base64***" }),
		).rejects.toBeInstanceOf(WebhookVerificationError);
	});

	it("disambiguates duplicate slugs in pullTemplates and rejects non-object metadata in pushTemplates", async () => {
		const dir = await mkdtemp(join(tmpdir(), "mailroom-r4-tpl-"));
		try {
			const fakeApi = async (_method: string, path: string) => {
				if (path === "/templates")
					return { data: [{ id: "tpl_aaaa1111" }, { id: "tpl_bbbb2222" }] };
				if (path === "/templates/tpl_aaaa1111")
					return { id: "tpl_aaaa1111", name: "Welcome!", html: "<p>1</p>" };
				if (path === "/templates/tpl_bbbb2222")
					return { id: "tpl_bbbb2222", name: "Welcome?", html: "<p>2</p>" };
				throw new Error(`unexpected ${path}`);
			};
			const res = await pullTemplates(fakeApi, dir);
			expect(res.count).toBe(2);
			const files = (await readdir(dir)).sort();
			expect(files.filter((f) => f.endsWith(".html"))).toHaveLength(2);

			const badDir = await mkdtemp(join(tmpdir(), "mailroom-r4-bad-"));
			try {
				await writeFile(join(badDir, "broken.json"), "null", "utf8");
				await expect(pushTemplates(fakeApi, badDir)).rejects.toThrow(
					/expected a JSON object/i,
				);
			} finally {
				await rm(badDir, { recursive: true, force: true });
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
