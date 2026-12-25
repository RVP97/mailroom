import { z } from "zod";
import { bareAddress } from "./aws/mime";
import { domainFromEmail, upsertCompany } from "./companies";
import { importContacts, listSegmentOf } from "./contacts";
import { batch, chunk, db, schema } from "./db";
import { retrying } from "./db/retry";
import { validation } from "./errors";
import { createArticle } from "./help-center";
import { iso } from "./time";

/**
 * One-click migration importers for teams switching from Mailchimp, Beehiiv, Loops, Resend,
 * Intercom, Zendesk, Substack, Kit (ConvertKit), SendGrid, or Postmark.
 * Accepts CSV (comma, semicolon, or tab delimited, with or without UTF-8 BOM) or JSON exports,
 * supports auto-detection, dry-run validation previews (zero DB writes), strictest-wins
 * unsubscribe/suppression preservation, and B2B company auto-sync.
 */

export const IMPORT_PROVIDERS = [
	"mailchimp",
	"beehiiv",
	"loops",
	"resend",
	"intercom",
	"zendesk",
	"substack",
	"kit",
	"sendgrid",
	"postmark",
	"generic",
] as const;

export type ImportProvider = (typeof IMPORT_PROVIDERS)[number];
export type ImportProviderOption = ImportProvider | "auto";
export type CsvDelimiter = "," | ";" | "\t";
export type SuppressionKind = "bounce" | "complaint" | "manual";

export type ImportRowError = {
	row: number;
	email?: string;
	reason: string;
};

export type ArticleRowError = {
	row: number;
	title?: string;
	reason: string;
};

export type ContactImportReport = {
	dry_run: boolean;
	detected_source: ImportProvider;
	format: "csv" | "json";
	delimiter?: CsvDelimiter;
	total_rows: number;
	valid: number;
	imported: number;
	added: number;
	updated: number;
	skipped: number;
	duplicates_collapsed: number;
	unsubscribed: number;
	suppressions_detected: number;
	suppressions_synced: number;
	companies_detected: number;
	companies_synced: number;
	custom_properties: string[];
	row_errors: ImportRowError[];
	errors: string[];
};

export type ArticleImportReport = {
	dry_run: boolean;
	detected_source: ImportProvider;
	total_rows: number;
	valid: number;
	imported: number;
	skipped: number;
	categories: string[];
	row_errors: ArticleRowError[];
	errors: string[];
};

const MAX_CONTACT_ROWS = 5000;
const MAX_ARTICLE_ROWS = 100;
const MAX_ROW_ERRORS = 25;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const PROPERTY_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

export function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Detect comma, semicolon (European Excel exports), or tab from the first CSV record outside quotes. */
export function detectCsvDelimiter(raw: string): CsvDelimiter {
	const text = stripBom(raw);
	let quoted = false;
	let commas = 0;
	let semicolons = 0;
	let tabs = 0;
	let atFieldStart = true;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i] as string;
		const next = text[i + 1];
		if (quoted) {
			if (ch === '"' && next === '"') {
				i++;
			} else if (ch === '"') {
				quoted = false;
			}
			continue;
		}
		if (ch === '"' && atFieldStart) {
			quoted = true;
			atFieldStart = false;
			continue;
		}
		if (ch === "\r" || ch === "\n") {
			if (commas > 0 || semicolons > 0 || tabs > 0) break;
			if (ch === "\r" && next === "\n") i++;
			atFieldStart = true;
			continue;
		}
		if (ch === ",") {
			commas++;
			atFieldStart = true;
		} else if (ch === ";") {
			semicolons++;
			atFieldStart = true;
		} else if (ch === "\t") {
			tabs++;
			atFieldStart = true;
		} else if (ch !== " ") {
			atFieldStart = false;
		}
	}

	if (semicolons > commas && semicolons >= tabs) return ";";
	if (tabs > commas && tabs > semicolons) return "\t";
	return ",";
}

export function parseCsvRows(
	raw: string,
	explicitDelimiter?: CsvDelimiter,
): { rows: { line: number; cells: string[] }[]; delimiter: CsvDelimiter } {
	const text = stripBom(raw);
	const delimiter = explicitDelimiter ?? detectCsvDelimiter(text);
	const rows: { line: number; cells: string[] }[] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	let line = 1;
	let rowStartLine = 1;

	const pushRow = () => {
		row.push(cell);
		if (row.some((c) => c.trim().length > 0)) {
			rows.push({ line: rowStartLine, cells: row });
		}
		row = [];
		cell = "";
	};

	for (let i = 0; i < text.length; i++) {
		const ch = text[i] as string;
		const next = text[i + 1];
		if (quoted) {
			if (ch === '"' && next === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') {
				quoted = false;
			} else {
				if (ch === "\r" && next === "\n") {
					cell += "\n";
					line++;
					i++;
				} else if (ch === "\n" || ch === "\r") {
					cell += "\n";
					line++;
				} else {
					cell += ch;
				}
			}
		} else if (ch === '"' && cell.trim().length === 0) {
			cell = "";
			quoted = true;
		} else if (ch === delimiter) {
			row.push(cell);
			cell = "";
		} else if (ch === "\r" || ch === "\n") {
			pushRow();
			if (ch === "\r" && next === "\n") i++;
			line++;
			rowStartLine = line;
		} else {
			if (row.length === 0 && cell.length === 0) rowStartLine = line;
			cell += ch;
		}
	}

	if (cell.length > 0 || row.length > 0) {
		pushRow();
	}

	return { rows, delimiter };
}

export const normKey = (k: string) =>
	stripBom(k)
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_|_$/g, "");

const EMAIL_KEYS = new Set([
	"email",
	"email_address",
	"emailaddress",
	"e_mail",
	"correo",
	"subscriber_email",
	"contact_email",
]);
const FIRST_KEYS = new Set(["first_name", "firstname", "fname", "first", "nombre", "given_name"]);
const LAST_KEYS = new Set([
	"last_name",
	"lastname",
	"lname",
	"last",
	"apellido",
	"family_name",
	"surname",
]);
const FULL_NAME_KEYS = new Set(["name", "full_name", "fullname", "nombre_completo"]);
const COMPANY_KEYS = new Set([
	"company",
	"company_name",
	"organization",
	"organization_name",
	"account",
	"account_name",
]);
const PLAN_KEYS = new Set(["plan", "tier", "subscription_plan", "subscription_tier"]);
const UNSUB_BOOL_KEYS = new Set(["unsubscribed", "unsubscribed_from_emails", "email_disabled"]);
const SUB_BOOL_KEYS = new Set(["subscribed"]);
const STATUS_KEYS = new Set(["status", "state", "subscription_status", "member_status"]);
const SUPPRESSION_REASON_KEYS = new Set(["suppression_reason", "bounce_reason"]);
const BOUNCE_FLAG_KEYS = new Set(["has_hard_bounced", "bounced"]);
const SPAM_FLAG_KEYS = new Set(["marked_email_as_spam", "complained", "spam_complaint"]);

const ADDRESS_CONTEXT_KEYS = new Set([
	"city",
	"postal_code",
	"zip",
	"zip_code",
	"address_line_1",
	"country",
	"street",
]);

const RESERVED_SKIP_PROPERTIES = new Set([
	...EMAIL_KEYS,
	...FIRST_KEYS,
	...LAST_KEYS,
	...FULL_NAME_KEYS,
	...UNSUB_BOOL_KEYS,
	...SUB_BOOL_KEYS,
	...STATUS_KEYS,
	...SUPPRESSION_REASON_KEYS,
	...BOUNCE_FLAG_KEYS,
	...SPAM_FLAG_KEYS,
	"id",
]);

const TRUTHY_VALUES = new Set(["true", "1", "yes", "y", "si", "sí"]);
const FALSY_VALUES = new Set(["false", "0", "no", "n"]);

const ACTIVE_STATUS_VALUES = new Set(["subscribed", "active", "confirmed", "opt_in", "opted_in"]);
const UNSUB_STATUS_VALUES = new Set([
	"unsubscribed",
	"cancelled",
	"canceled",
	"opt_out",
	"opted_out",
	"inactive",
	"non_subscribed",
	"non-subscribed",
	"archived",
	"do_not_contact",
	"cold",
]);
const BOUNCE_STATUS_VALUES = new Set([
	"cleaned",
	"bounced",
	"hard_bounced",
	"hard_bounce",
	"soft_bounce",
	"invalid",
	"dropped",
	"blocked",
]);
const COMPLAINT_STATUS_VALUES = new Set([
	"complained",
	"spam",
	"spam_complaint",
	"abuse",
	"marked_as_spam",
]);
const MANUAL_SUPPRESSION_STATUS_VALUES = new Set(["suppressed", "manual_suppression"]);

const KIT_STATES = new Set([
	"active",
	"cancelled",
	"canceled",
	"unsubscribed",
	"bounced",
	"complained",
	"inactive",
	"cold",
]);

const SUPPRESSION_PRIORITY: Record<SuppressionKind, number> = {
	manual: 1,
	bounce: 2,
	complaint: 3,
};

function pickSuppression(
	a: { reason: SuppressionKind; detail: string } | undefined,
	b: { reason: SuppressionKind; detail: string } | undefined,
): { reason: SuppressionKind; detail: string } | undefined {
	if (!a) return b;
	if (!b) return a;
	return SUPPRESSION_PRIORITY[b.reason] > SUPPRESSION_PRIORITY[a.reason] ? b : a;
}

function classifySuppressionReason(raw: string): SuppressionKind {
	const v = raw.trim().toLowerCase();
	if (/spam|complaint|abuse/.test(v)) return "complaint";
	if (/bounce|cleaned|invalid|550|5\.1\.|unknown user|mailbox|undeliverable/.test(v))
		return "bounce";
	return "manual";
}

function splitFullName(fullName: string): { first_name?: string; last_name?: string } {
	const cleaned = fullName.trim().replace(/\s+/g, " ");
	if (!cleaned) return {};
	const idx = cleaned.indexOf(" ");
	if (idx < 0) return { first_name: cleaned };
	return {
		first_name: cleaned.slice(0, idx),
		last_name: cleaned.slice(idx + 1).trim() || undefined,
	};
}

/** Auto-detect the ESP / help-desk export provider from column headers / JSON keys and sample rows. */
export function detectImportSource(
	rawKeys: string[],
	sampleRows: Record<string, string>[] = [],
	kind: "contacts" | "articles" = "contacts",
): ImportProvider {
	const keys = new Set(rawKeys.map(normKey).filter(Boolean));

	if (kind === "articles") {
		if (
			keys.has("section_id") ||
			keys.has("permission_group_id") ||
			keys.has("html_url") ||
			keys.has("label_names") ||
			keys.has("draft")
		) {
			return "zendesk";
		}
		if (
			keys.has("workspace_id") ||
			keys.has("parent_id") ||
			keys.has("author_id") ||
			(keys.has("state") && (keys.has("body") || keys.has("title")))
		) {
			return "intercom";
		}
		return "generic";
	}

	// Mailchimp exports
	if (
		keys.has("member_rating") ||
		keys.has("leid") ||
		keys.has("euid") ||
		keys.has("optin_time") ||
		keys.has("optin_ip") ||
		keys.has("confirm_time") ||
		keys.has("confirm_ip") ||
		(keys.has("gmtoff") && keys.has("dstoff"))
	) {
		return "mailchimp";
	}

	// Postmark suppression exports
	if (
		keys.has("suppression_reason") ||
		(keys.has("origin") &&
			(keys.has("email_address") || keys.has("email")) &&
			(keys.has("message_stream") || keys.has("created_at")))
	) {
		return "postmark";
	}

	// Substack exports
	if (
		keys.has("active_subscription") ||
		keys.has("email_disabled") ||
		keys.has("substack_id") ||
		keys.has("publication_id")
	) {
		return "substack";
	}

	// Beehiiv exports
	if (
		keys.has("beehiiv_id") ||
		keys.has("subscription_tier") ||
		keys.has("referral_code") ||
		(keys.has("utm_source") &&
			(keys.has("utm_medium") || keys.has("utm_campaign") || keys.has("subscriber_id")))
	) {
		return "beehiiv";
	}

	// Intercom exports
	if (
		keys.has("unsubscribed_from_emails") ||
		keys.has("marked_email_as_spam") ||
		keys.has("has_hard_bounced") ||
		keys.has("intercom_id") ||
		(keys.has("external_id") && keys.has("signed_up_at"))
	) {
		return "intercom";
	}

	// SendGrid contacts & suppression exports
	if (
		keys.has("alternate_emails") ||
		keys.has("address_line_1") ||
		keys.has("state_province_region") ||
		keys.has("list_ids") ||
		(keys.has("postal_code") && keys.has("phone_number")) ||
		(keys.has("reason") &&
			keys.has("email") &&
			(keys.has("created") || keys.has("status")) &&
			!keys.has("first_name"))
	) {
		return "sendgrid";
	}

	// Kit / ConvertKit exports
	const hasAddressContext = [...ADDRESS_CONTEXT_KEYS].some((k) => keys.has(k));
	const sampleHasKitState = sampleRows.some((r) =>
		KIT_STATES.has((r.state ?? "").trim().toLowerCase()),
	);
	if (
		keys.has("convertkit_id") ||
		keys.has("ck_id") ||
		keys.has("kit_id") ||
		(keys.has("state") &&
			(sampleHasKitState ||
				(!hasAddressContext &&
					(keys.has("tags") ||
						keys.has("subscriber_id") ||
						keys.has("form_id") ||
						keys.has("email_address") ||
						keys.has("first_name")))))
	) {
		return "kit";
	}

	// Loops exports
	if (
		keys.has("user_group") ||
		keys.has("mailing_lists") ||
		(keys.has("subscribed") && (keys.has("user_id") || keys.has("source")))
	) {
		return "loops";
	}

	// Zendesk user exports
	if (
		keys.has("zendesk_id") ||
		(keys.has("organization_name") &&
			(keys.has("suspended") ||
				keys.has("verified") ||
				keys.has("ticket_restriction") ||
				keys.has("role")))
	) {
		return "zendesk";
	}

	// Resend audience exports
	if (
		keys.has("audience_id") ||
		(keys.has("unsubscribed") && (keys.has("first_name") || keys.has("last_name")))
	) {
		return "resend";
	}

	return "generic";
}

function flattenJsonRecord(item: unknown): Record<string, string> | null {
	if (!item || typeof item !== "object" || Array.isArray(item)) return null;
	const out: Record<string, string> = {};
	const nestedContainers: Record<string, unknown>[] = [];

	for (const [rawKey, v] of Object.entries(item as Record<string, unknown>)) {
		const k = normKey(rawKey);
		if (!k || v === null || v === undefined) continue;
		if (Array.isArray(v)) {
			const scalars = v
				.filter((x) => typeof x === "string" || typeof x === "number")
				.map((x) => String(x).trim())
				.filter(Boolean);
			if (scalars.length) out[k] = scalars.join(", ");
		} else if (typeof v === "object") {
			if (
				k === "fields" ||
				k === "custom_fields" ||
				k === "properties" ||
				k === "attributes"
			) {
				nestedContainers.push(v as Record<string, unknown>);
			} else if (k === "company" && "name" in (v as Record<string, unknown>)) {
				const compName = (v as { name?: unknown }).name;
				if (typeof compName === "string" && compName.trim()) {
					out.company = compName.trim();
				}
			}
		} else {
			out[k] = String(v).trim();
		}
	}

	for (const nested of nestedContainers) {
		for (const [rawKey, v] of Object.entries(nested)) {
			const k = normKey(rawKey);
			if (!k || k in out || v === null || v === undefined || typeof v === "object") continue;
			const s = String(v).trim();
			if (s) out[k] = s;
		}
	}

	return out;
}

function extractJsonList(parsed: unknown): unknown[] {
	if (Array.isArray(parsed)) return parsed;
	if (!parsed || typeof parsed !== "object") return [];
	const obj = parsed as Record<string, unknown>;
	for (const key of ["data", "contacts", "subscribers", "suppressions", "users", "items"]) {
		if (Array.isArray(obj[key])) return obj[key] as unknown[];
	}
	return [];
}

function evaluateSubscriptionState(
	rec: Record<string, string>,
	provider: ImportProvider,
	hasAddressContext: boolean,
): { unsubscribed?: boolean; suppression?: { reason: SuppressionKind; detail: string } } {
	let sawUnsub = false;
	let sawSub = false;
	let suppression: { reason: SuppressionKind; detail: string } | undefined;

	for (const key of UNSUB_BOOL_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (!raw) continue;
		if (TRUTHY_VALUES.has(raw)) sawUnsub = true;
		else if (FALSY_VALUES.has(raw)) sawSub = true;
	}

	for (const key of SUB_BOOL_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (!raw) continue;
		if (FALSY_VALUES.has(raw)) sawUnsub = true;
		else if (TRUTHY_VALUES.has(raw)) sawSub = true;
	}

	for (const key of BOUNCE_FLAG_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (raw && TRUTHY_VALUES.has(raw)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "bounce",
				detail: `Imported from ${provider}: ${key}`,
			});
		}
	}

	for (const key of SPAM_FLAG_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (raw && TRUTHY_VALUES.has(raw)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "complaint",
				detail: `Imported from ${provider}: ${key}`,
			});
		}
	}

	for (const key of SUPPRESSION_REASON_KEYS) {
		const raw = rec[key]?.trim();
		if (!raw) continue;
		sawUnsub = true;
		suppression = pickSuppression(suppression, {
			reason: classifySuppressionReason(raw),
			detail: `Imported from ${provider}: ${raw}`,
		});
	}

	for (const key of STATUS_KEYS) {
		const raw = rec[key]?.trim();
		if (!raw) continue;
		const v = raw.toLowerCase();
		// Don't confuse a US/region mailing address `state` (e.g. "CA", "NY") with Kit subscriber state.
		if (key === "state" && hasAddressContext && !KIT_STATES.has(v)) continue;

		if (COMPLAINT_STATUS_VALUES.has(v)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "complaint",
				detail: `Imported from ${provider}: ${raw}`,
			});
		} else if (BOUNCE_STATUS_VALUES.has(v) || /^5(\.\d+\.\d+|\d\d)\b/.test(v)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "bounce",
				detail: `Imported from ${provider}: ${raw}`,
			});
		} else if (MANUAL_SUPPRESSION_STATUS_VALUES.has(v)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "manual",
				detail: `Imported from ${provider}: ${raw}`,
			});
		} else if (UNSUB_STATUS_VALUES.has(v)) {
			sawUnsub = true;
		} else if (ACTIVE_STATUS_VALUES.has(v)) {
			sawSub = true;
		}
	}

	// SendGrid bounce/block/spam suppression export (`email,created,reason[,status]`)
	if (provider === "sendgrid" && rec.reason && !rec.first_name && !rec.last_name) {
		sawUnsub = true;
		suppression = pickSuppression(suppression, {
			reason: classifySuppressionReason(rec.reason),
			detail: `Imported from sendgrid: ${rec.reason}`,
		});
	}

	// Strictest wins within a row: any unsubscribe/suppression signal overrides subscribed=true.
	const unsubscribed = sawUnsub ? true : sawSub ? false : undefined;
	return { unsubscribed, suppression };
}

export async function importContactsBundle(
	brandId: string,
	raw: {
		source?: "auto" | "csv" | "json";
		provider?: ImportProviderOption;
		content: string;
		segment_id?: string | null;
		dryRun?: boolean;
		now?: number;
	},
): Promise<ContactImportReport> {
	const cleaned = stripBom(raw.content).trim();
	if (!cleaned) throw validation("content: paste CSV or JSON rows to import");

	if (raw.provider && raw.provider !== "auto" && !IMPORT_PROVIDERS.includes(raw.provider)) {
		throw validation(`provider: unsupported provider "${raw.provider}"`);
	}

	// Validate segment ownership & non-live status up front (including in dryRun!) for tenant isolation.
	if (raw.segment_id) {
		await listSegmentOf(brandId, raw.segment_id);
	}

	const isJson =
		raw.source === "json" ||
		(raw.source !== "csv" && (cleaned.startsWith("[") || cleaned.startsWith("{"))) ||
		cleaned.startsWith("[") ||
		cleaned.startsWith("{");

	const format: "csv" | "json" = isJson ? "json" : "csv";
	let delimiter: CsvDelimiter | undefined;
	let headerKeys: string[] = [];
	const parsedRows: { row: number; record: Record<string, string> | null }[] = [];
	const errors: string[] = [];

	if (isJson) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(cleaned);
		} catch {
			throw validation("content: invalid JSON");
		}
		const arr = extractJsonList(parsed);
		if (arr.length > MAX_CONTACT_ROWS) {
			errors.push(
				`Input has ${arr.length} rows; truncated to the maximum of ${MAX_CONTACT_ROWS} per import`,
			);
		}
		const keySet = new Set<string>();
		for (let i = 0; i < Math.min(arr.length, MAX_CONTACT_ROWS); i++) {
			const rec = flattenJsonRecord(arr[i]);
			if (rec) {
				for (const k of Object.keys(rec)) keySet.add(k);
			}
			parsedRows.push({ row: i + 1, record: rec });
		}
		headerKeys = [...keySet];
	} else {
		const csv = parseCsvRows(cleaned);
		delimiter = csv.delimiter;
		const [header, ...body] = csv.rows;
		if (!header?.cells.length) throw validation("content: CSV needs a header row");
		headerKeys = header.cells.map(normKey);
		if (body.length > MAX_CONTACT_ROWS) {
			errors.push(
				`Input has ${body.length} rows; truncated to the maximum of ${MAX_CONTACT_ROWS} per import`,
			);
		}
		for (const r of body.slice(0, MAX_CONTACT_ROWS)) {
			const out: Record<string, string> = {};
			headerKeys.forEach((k, idx) => {
				const cellVal = r.cells[idx]?.trim();
				if (k && cellVal) out[k] = cellVal;
			});
			parsedRows.push({ row: r.line, record: out });
		}
	}

	const sampleRecs = parsedRows
		.slice(0, 25)
		.map((r) => r.record)
		.filter((r): r is Record<string, string> => r !== null);
	const detectedSource: ImportProvider =
		raw.provider && raw.provider !== "auto"
			? raw.provider
			: detectImportSource(headerKeys, sampleRecs, "contacts");

	const hasAddressContext = headerKeys.some((k) => ADDRESS_CONTEXT_KEYS.has(k));

	type MergedContact = {
		email: string;
		first_name?: string;
		last_name?: string;
		unsubscribed?: boolean;
		suppression?: { reason: SuppressionKind; detail: string };
		properties: Record<string, string>;
		company?: string;
		plan?: string;
	};

	const byEmail = new Map<string, MergedContact>();
	const customPropertySet = new Set<string>();
	const rowErrors: ImportRowError[] = [];
	let skipped = 0;
	let duplicatesCollapsed = 0;

	const recordRowError = (row: number, reason: string, email?: string) => {
		skipped++;
		if (rowErrors.length < MAX_ROW_ERRORS) {
			rowErrors.push({ row, ...(email ? { email } : {}), reason });
		}
	};

	for (const entry of parsedRows) {
		const rec = entry.record;
		if (!rec) {
			recordRowError(entry.row, "expected an object row");
			continue;
		}
		const emailKey = Object.keys(rec).find((k) => EMAIL_KEYS.has(k));
		const rawEmail = emailKey ? (rec[emailKey] ?? "").trim() : "";
		if (!rawEmail) {
			recordRowError(entry.row, "missing email address");
			continue;
		}
		if (/[\r\n]/.test(rawEmail)) {
			recordRowError(entry.row, "email contains line break", rawEmail.slice(0, 80));
			continue;
		}
		const email = bareAddress(rawEmail).toLowerCase();
		if (!EMAIL_RE.test(email)) {
			recordRowError(entry.row, "invalid email address", rawEmail.slice(0, 120));
			continue;
		}

		const firstKey = Object.keys(rec).find((k) => FIRST_KEYS.has(k));
		const lastKey = Object.keys(rec).find((k) => LAST_KEYS.has(k));
		const fullNameKey = Object.keys(rec).find((k) => FULL_NAME_KEYS.has(k));
		const compKey = Object.keys(rec).find((k) => COMPANY_KEYS.has(k));
		const planKey = Object.keys(rec).find((k) => PLAN_KEYS.has(k));

		let firstName = firstKey ? rec[firstKey] : undefined;
		let lastName = lastKey ? rec[lastKey] : undefined;
		if (!firstName && !lastName && fullNameKey && rec[fullNameKey]) {
			const split = splitFullName(rec[fullNameKey] as string);
			firstName = split.first_name;
			lastName = split.last_name;
		}

		const { unsubscribed, suppression } = evaluateSubscriptionState(
			rec,
			detectedSource,
			hasAddressContext,
		);

		const properties: Record<string, string> = {};
		for (const [k, v] of Object.entries(rec)) {
			if (!v || RESERVED_SKIP_PROPERTIES.has(k) || !PROPERTY_KEY_RE.test(k)) {
				// Keep address `state` as a property when it's an address field, not subscription state
				if (
					k === "state" &&
					hasAddressContext &&
					v &&
					!KIT_STATES.has(v.toLowerCase()) &&
					PROPERTY_KEY_RE.test(k)
				) {
					properties[k] = v;
					customPropertySet.add(k);
				}
				continue;
			}
			properties[k] = v;
			customPropertySet.add(k);
		}

		const prev = byEmail.get(email);
		if (prev) {
			duplicatesCollapsed++;
			byEmail.set(email, {
				email,
				first_name: prev.first_name || firstName,
				last_name: prev.last_name || lastName,
				// Strictest wins: once unsubscribed=true appears for an email, NEVER revert to false!
				unsubscribed:
					prev.unsubscribed === true || unsubscribed === true
						? true
						: (unsubscribed ?? prev.unsubscribed),
				suppression: pickSuppression(prev.suppression, suppression),
				properties: { ...prev.properties, ...properties },
				company: (compKey && rec[compKey]) || prev.company,
				plan: (planKey && rec[planKey]) || prev.plan,
			});
		} else {
			byEmail.set(email, {
				email,
				...(firstName ? { first_name: firstName } : {}),
				...(lastName ? { last_name: lastName } : {}),
				...(unsubscribed !== undefined ? { unsubscribed } : {}),
				...(suppression ? { suppression } : {}),
				properties,
				...(compKey && rec[compKey] ? { company: rec[compKey] } : {}),
				...(planKey && rec[planKey] ? { plan: rec[planKey] } : {}),
			});
		}
	}

	const merged = [...byEmail.values()];
	const companiesByDomain = new Map<string, { name: string; plan?: string; count: number }>();
	const suppressionsToWrite: { address: string; reason: SuppressionKind; detail: string }[] = [];
	let unsubscribedCount = 0;

	for (const c of merged) {
		if (c.unsubscribed) unsubscribedCount++;
		if (c.suppression) {
			suppressionsToWrite.push({
				address: c.email,
				reason: c.suppression.reason,
				detail: c.suppression.detail,
			});
		}
		const dom = domainFromEmail(c.email);
		if (dom && (c.company || c.plan)) {
			const prev = companiesByDomain.get(dom);
			companiesByDomain.set(dom, {
				name: c.company || prev?.name || dom.split(".")[0] || dom,
				...(c.plan || prev?.plan ? { plan: (c.plan || prev?.plan) as string } : {}),
				count: (prev?.count ?? 0) + 1,
			});
		}
	}

	const customProperties = [...customPropertySet].sort();

	if (raw.dryRun) {
		return {
			dry_run: true,
			detected_source: detectedSource,
			format,
			...(delimiter ? { delimiter } : {}),
			total_rows: parsedRows.length,
			valid: merged.length,
			imported: 0,
			added: 0,
			updated: 0,
			skipped,
			duplicates_collapsed: duplicatesCollapsed,
			unsubscribed: unsubscribedCount,
			suppressions_detected: suppressionsToWrite.length,
			suppressions_synced: 0,
			companies_detected: companiesByDomain.size,
			companies_synced: 0,
			custom_properties: customProperties,
			row_errors: rowErrors,
			errors: errors.slice(0, 20),
		};
	}

	const batchRows = merged.map((c) => ({
		email: c.email,
		...(c.first_name ? { first_name: c.first_name } : {}),
		...(c.last_name ? { last_name: c.last_name } : {}),
		...(c.unsubscribed !== undefined ? { unsubscribed: c.unsubscribed } : {}),
		...(Object.keys(c.properties).length ? { properties: c.properties } : {}),
	}));

	let imported = 0;
	let added = 0;
	let updated = 0;
	if (batchRows.length) {
		try {
			const res = await importContacts(brandId, batchRows, {
				segment: raw.segment_id ?? null,
				now: raw.now,
			});
			added = res.added;
			updated = res.updated;
			imported = res.added + res.updated;
		} catch (err) {
			errors.push(err instanceof Error ? err.message : "import failed");
		}
	}

	// Sync bounce/complaint/manual suppressions in D1-safe batches (each statement binds 5 params < 100).
	let suppressionsSynced = 0;
	if (suppressionsToWrite.length) {
		const nowIso = iso(raw.now);
		for (const slice of chunk(suppressionsToWrite, 50)) {
			try {
				await retrying(() =>
					batch(
						slice.map((s) =>
							db
								.insert(schema.suppressions)
								.values({
									organization_id: brandId,
									address: s.address,
									reason: s.reason,
									detail: s.detail,
									created_at: nowIso,
								})
								.onConflictDoNothing(),
						),
					),
				);
				suppressionsSynced += slice.length;
			} catch (err) {
				errors.push(`suppressions: ${err instanceof Error ? err.message : "sync failed"}`);
			}
		}
	}

	let companiesSynced = 0;
	for (const [domain, info] of companiesByDomain) {
		await upsertCompany(
			brandId,
			{
				name: info.name,
				domain,
				...(info.plan ? { plan: info.plan } : {}),
			},
			{ now: raw.now },
		)
			.then(() => {
				companiesSynced += info.count;
			})
			.catch((err) => {
				errors.push(
					`company ${domain}: ${err instanceof Error ? err.message : "sync failed"}`,
				);
			});
	}

	return {
		dry_run: false,
		detected_source: detectedSource,
		format,
		...(delimiter ? { delimiter } : {}),
		total_rows: parsedRows.length,
		valid: merged.length,
		imported,
		added,
		updated,
		skipped,
		duplicates_collapsed: duplicatesCollapsed,
		unsubscribed: unsubscribedCount,
		suppressions_detected: suppressionsToWrite.length,
		suppressions_synced: suppressionsSynced,
		companies_detected: companiesByDomain.size,
		companies_synced: companiesSynced,
		custom_properties: customProperties,
		row_errors: rowErrors,
		errors: errors.slice(0, 20),
	};
}

const articleBundleItem = z.object({
	title: z.string().trim().min(1).max(160),
	description: z.string().trim().max(300).nullish(),
	category: z.string().trim().max(60).nullish(),
	html: z.string().max(500_000).optional(),
	body: z.string().max(500_000).optional(),
	status: z.enum(["draft", "published"]).optional(),
	locale: z.string().max(16).optional(),
});

function normalizeArticleItem(raw: unknown): Record<string, unknown> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const o = raw as Record<string, unknown>;
	const title =
		typeof o.title === "string" ? o.title : typeof o.name === "string" ? o.name : undefined;
	const html =
		typeof o.html === "string"
			? o.html
			: typeof o.body === "string"
				? o.body
				: typeof o.content === "string"
					? o.content
					: undefined;
	let status: "draft" | "published" | undefined;
	if (o.status === "draft" || o.status === "published") status = o.status;
	else if (o.state === "draft" || o.state === "published") status = o.state;
	else if (typeof o.draft === "boolean") status = o.draft ? "draft" : "published";

	let category: string | null | undefined =
		typeof o.category === "string" || o.category === null ? o.category : undefined;
	if (!category && Array.isArray(o.label_names) && typeof o.label_names[0] === "string") {
		category = o.label_names[0].slice(0, 60);
	}

	return {
		title,
		description:
			typeof o.description === "string" || o.description === null ? o.description : undefined,
		category,
		html,
		body: typeof o.body === "string" ? o.body : undefined,
		status,
		locale: typeof o.locale === "string" ? o.locale : undefined,
	};
}

/** Import Intercom / Zendesk / Crisp Help Center JSON export directly into Mailroom Help Center. */
export async function importHelpArticlesBundle(
	brandId: string,
	raw: {
		content: string;
		publish?: boolean;
		provider?: ImportProviderOption;
		dryRun?: boolean;
	},
	userId: string | null = null,
): Promise<ArticleImportReport> {
	const cleaned = stripBom(raw.content).trim();
	let parsed: unknown;
	try {
		parsed = JSON.parse(cleaned);
	} catch {
		throw validation(
			'content: paste a JSON array of articles, e.g. [{"title":"...","body":"<p>...</p>"}]',
		);
	}
	const list = Array.isArray(parsed)
		? parsed
		: Array.isArray((parsed as { data?: unknown }).data)
			? (parsed as { data: unknown[] }).data
			: Array.isArray((parsed as { articles?: unknown }).articles)
				? (parsed as { articles: unknown[] }).articles
				: [];
	if (!list.length) throw validation("No articles found in the JSON payload");

	const keySet = new Set<string>();
	for (const item of list.slice(0, 25)) {
		if (item && typeof item === "object" && !Array.isArray(item)) {
			for (const k of Object.keys(item as Record<string, unknown>)) keySet.add(k);
		}
	}
	const detectedSource: ImportProvider =
		raw.provider && raw.provider !== "auto"
			? raw.provider
			: detectImportSource([...keySet], [], "articles");

	const slice = list.slice(0, MAX_ARTICLE_ROWS);
	const errors: string[] = [];
	const rowErrors: ArticleRowError[] = [];
	const categories = new Set<string>();
	const validItems: { row: number; article: z.output<typeof articleBundleItem> }[] = [];
	let skipped = 0;

	if (list.length > MAX_ARTICLE_ROWS) {
		errors.push(
			`Input has ${list.length} articles; truncated to the maximum of ${MAX_ARTICLE_ROWS} per import`,
		);
	}

	for (let i = 0; i < slice.length; i++) {
		const rowNum = i + 1;
		const normalized = normalizeArticleItem(slice[i]);
		const res = articleBundleItem.safeParse(normalized);
		if (!res.success) {
			skipped++;
			const reason = res.error.issues[0]?.message ?? "invalid article row";
			const title = typeof normalized.title === "string" ? normalized.title : undefined;
			if (rowErrors.length < MAX_ROW_ERRORS) {
				rowErrors.push({ row: rowNum, ...(title ? { title } : {}), reason });
			}
			errors.push(`Row ${rowNum}: ${reason}`);
			continue;
		}
		if (res.data.category) categories.add(res.data.category);
		validItems.push({ row: rowNum, article: res.data });
	}

	if (raw.dryRun) {
		return {
			dry_run: true,
			detected_source: detectedSource,
			total_rows: slice.length,
			valid: validItems.length,
			imported: 0,
			skipped,
			categories: [...categories].sort(),
			row_errors: rowErrors,
			errors: errors.slice(0, 20),
		};
	}

	let imported = 0;
	for (const { row, article: a } of validItems) {
		try {
			await createArticle(
				brandId,
				{
					title: a.title,
					description: a.description ?? null,
					category: a.category ?? null,
					html: a.html ?? a.body ?? `<p>${a.title}</p>`,
					status: raw.publish ? "published" : (a.status ?? "draft"),
					...(a.locale ? { locale: a.locale } : {}),
				},
				userId,
			);
			imported++;
		} catch (err) {
			const msg = err instanceof Error ? err.message : "failed";
			if (rowErrors.length < MAX_ROW_ERRORS) {
				rowErrors.push({ row, title: a.title, reason: msg });
			}
			errors.push(`${a.title}: ${msg}`);
		}
	}

	return {
		dry_run: false,
		detected_source: detectedSource,
		total_rows: slice.length,
		valid: validItems.length,
		imported,
		skipped,
		categories: [...categories].sort(),
		row_errors: rowErrors,
		errors: errors.slice(0, 20),
	};
}
