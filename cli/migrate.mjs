/**
 * Zero-dependency migration engine for `mailroom migrate` (Node 18+).
 *
 * Parses CSV (comma, semicolon, or tab delimited, with or without UTF-8 BOM) and JSON exports
 * from Mailchimp, Beehiiv, Loops, Resend, Intercom, Zendesk, Substack, Kit (ConvertKit),
 * SendGrid, and Postmark. Supports auto-detection, offline `--dry-run` validation previews,
 * strictest-wins duplicate & unsubscribe/suppression handling, B2B company sync, and batched
 * live imports over the Mailroom REST API.
 */
import { parseCsvWithLines, stripBom } from "./csv.mjs";

export const MIGRATE_SOURCES = [
	"auto",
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
];

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const PROPERTY_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_ROW_ERRORS = 25;

const SHARED_MAIL_DOMAINS = new Set([
	"gmail.com",
	"googlemail.com",
	"yahoo.com",
	"yahoo.co.uk",
	"yahoo.es",
	"yahoo.com.mx",
	"hotmail.com",
	"hotmail.es",
	"outlook.com",
	"outlook.es",
	"live.com",
	"msn.com",
	"icloud.com",
	"me.com",
	"mac.com",
	"aol.com",
	"protonmail.com",
	"proton.me",
	"pm.me",
	"fastmail.com",
	"hey.com",
	"gmx.com",
	"gmx.de",
	"mail.com",
	"yandex.com",
	"zoho.com",
]);

export function normKey(k) {
	return stripBom(String(k ?? ""))
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_|_$/g, "");
}

function bareAddress(raw) {
	const s = String(raw ?? "").trim();
	const m = /<([^<>]+)>/.exec(s);
	return (m ? m[1] : s).trim();
}

function domainFromEmail(email) {
	const at = email.lastIndexOf("@");
	if (at < 0) return null;
	const dom = email
		.slice(at + 1)
		.trim()
		.toLowerCase();
	if (!dom?.includes(".") || SHARED_MAIL_DOMAINS.has(dom)) return null;
	return dom;
}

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

const TRUTHY = new Set(["true", "1", "yes", "y", "si", "sí"]);
const FALSY = new Set(["false", "0", "no", "n"]);

const ACTIVE_STATUSES = new Set(["subscribed", "active", "confirmed", "opt_in", "opted_in"]);
const UNSUB_STATUSES = new Set([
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
const BOUNCE_STATUSES = new Set([
	"cleaned",
	"bounced",
	"hard_bounced",
	"hard_bounce",
	"soft_bounce",
	"invalid",
	"dropped",
	"blocked",
]);
const COMPLAINT_STATUSES = new Set([
	"complained",
	"spam",
	"spam_complaint",
	"abuse",
	"marked_as_spam",
]);
const MANUAL_SUPPRESSION_STATUSES = new Set(["suppressed", "manual_suppression"]);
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

const SUPPRESSION_PRIORITY = { manual: 1, bounce: 2, complaint: 3 };

function pickSuppression(a, b) {
	if (!a) return b;
	if (!b) return a;
	return SUPPRESSION_PRIORITY[b.reason] > SUPPRESSION_PRIORITY[a.reason] ? b : a;
}

function classifySuppressionReason(raw) {
	const v = String(raw ?? "")
		.trim()
		.toLowerCase();
	if (/spam|complaint|abuse/.test(v)) return "complaint";
	if (/bounce|cleaned|invalid|550|5\.1\.|unknown user|mailbox|undeliverable/.test(v))
		return "bounce";
	return "manual";
}

function splitFullName(fullName) {
	const cleaned = String(fullName ?? "")
		.trim()
		.replace(/\s+/g, " ");
	if (!cleaned) return {};
	const idx = cleaned.indexOf(" ");
	if (idx < 0) return { first_name: cleaned };
	return {
		first_name: cleaned.slice(0, idx),
		last_name: cleaned.slice(idx + 1).trim() || undefined,
	};
}

export function detectMigrationSource(rawKeys, sampleRows = []) {
	const keys = new Set(rawKeys.map(normKey).filter(Boolean));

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
	if (
		keys.has("suppression_reason") ||
		(keys.has("origin") &&
			(keys.has("email_address") || keys.has("email")) &&
			(keys.has("message_stream") || keys.has("created_at")))
	) {
		return "postmark";
	}
	if (
		keys.has("active_subscription") ||
		keys.has("email_disabled") ||
		keys.has("substack_id") ||
		keys.has("publication_id")
	) {
		return "substack";
	}
	if (
		keys.has("beehiiv_id") ||
		keys.has("subscription_tier") ||
		keys.has("referral_code") ||
		(keys.has("utm_source") &&
			(keys.has("utm_medium") || keys.has("utm_campaign") || keys.has("subscriber_id")))
	) {
		return "beehiiv";
	}
	if (
		keys.has("unsubscribed_from_emails") ||
		keys.has("marked_email_as_spam") ||
		keys.has("has_hard_bounced") ||
		keys.has("intercom_id") ||
		(keys.has("external_id") && keys.has("signed_up_at"))
	) {
		return "intercom";
	}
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
	const hasAddressContext = [...ADDRESS_CONTEXT_KEYS].some((k) => keys.has(k));
	const sampleHasKitState = sampleRows.some((r) =>
		KIT_STATES.has(
			String(r?.state ?? "")
				.trim()
				.toLowerCase(),
		),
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
	if (
		keys.has("user_group") ||
		keys.has("mailing_lists") ||
		(keys.has("subscribed") && (keys.has("user_id") || keys.has("source")))
	) {
		return "loops";
	}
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
	if (
		keys.has("audience_id") ||
		(keys.has("unsubscribed") && (keys.has("first_name") || keys.has("last_name")))
	) {
		return "resend";
	}
	return "generic";
}

function flattenJsonRecord(item) {
	if (!item || typeof item !== "object" || Array.isArray(item)) return null;
	const out = {};
	const nestedContainers = [];
	for (const [rawKey, v] of Object.entries(item)) {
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
				nestedContainers.push(v);
			} else if (k === "company" && typeof v.name === "string" && v.name.trim()) {
				out.company = v.name.trim();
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

function extractJsonList(parsed) {
	if (Array.isArray(parsed)) return parsed;
	if (!parsed || typeof parsed !== "object") return [];
	for (const key of ["data", "contacts", "subscribers", "suppressions", "users", "items"]) {
		if (Array.isArray(parsed[key])) return parsed[key];
	}
	return [];
}

function evaluateSubscriptionState(rec, provider, hasAddressContext) {
	let sawUnsub = false;
	let sawSub = false;
	let suppression;

	for (const key of UNSUB_BOOL_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (!raw) continue;
		if (TRUTHY.has(raw)) sawUnsub = true;
		else if (FALSY.has(raw)) sawSub = true;
	}
	for (const key of SUB_BOOL_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (!raw) continue;
		if (FALSY.has(raw)) sawUnsub = true;
		else if (TRUTHY.has(raw)) sawSub = true;
	}
	for (const key of BOUNCE_FLAG_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (raw && TRUTHY.has(raw)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "bounce",
				detail: `Imported from ${provider}: ${key}`,
			});
		}
	}
	for (const key of SPAM_FLAG_KEYS) {
		const raw = rec[key]?.trim().toLowerCase();
		if (raw && TRUTHY.has(raw)) {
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
		if (key === "state" && hasAddressContext && !KIT_STATES.has(v)) continue;
		if (COMPLAINT_STATUSES.has(v)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "complaint",
				detail: `Imported from ${provider}: ${raw}`,
			});
		} else if (BOUNCE_STATUSES.has(v) || /^5(\.\d+\.\d+|\d\d)\b/.test(v)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "bounce",
				detail: `Imported from ${provider}: ${raw}`,
			});
		} else if (MANUAL_SUPPRESSION_STATUSES.has(v)) {
			sawUnsub = true;
			suppression = pickSuppression(suppression, {
				reason: "manual",
				detail: `Imported from ${provider}: ${raw}`,
			});
		} else if (UNSUB_STATUSES.has(v)) {
			sawUnsub = true;
		} else if (ACTIVE_STATUSES.has(v)) {
			sawSub = true;
		}
	}
	if (provider === "sendgrid" && rec.reason && !rec.first_name && !rec.last_name) {
		sawUnsub = true;
		suppression = pickSuppression(suppression, {
			reason: classifySuppressionReason(rec.reason),
			detail: `Imported from sendgrid: ${rec.reason}`,
		});
	}

	const unsubscribed = sawUnsub ? true : sawSub ? false : undefined;
	return { unsubscribed, suppression };
}

export function parseMigrationFile(rawContent, { source = "auto" } = {}) {
	const src = String(source || "auto").toLowerCase();
	if (!MIGRATE_SOURCES.includes(src)) {
		throw new Error(
			`unknown --source "${source}" (expected one of: ${MIGRATE_SOURCES.join(", ")})`,
		);
	}
	const cleaned = stripBom(rawContent).trim();
	if (!cleaned) throw new Error("migration file is empty");

	const isJson = cleaned.startsWith("[") || cleaned.startsWith("{");
	const format = isJson ? "json" : "csv";
	let delimiter;
	let headerKeys = [];
	const parsedRows = [];

	if (isJson) {
		let parsed;
		try {
			parsed = JSON.parse(cleaned);
		} catch (e) {
			throw new Error(`invalid JSON: ${e.message}`);
		}
		const arr = extractJsonList(parsed);
		if (!arr.length) throw new Error("no contacts found in JSON payload");
		const keySet = new Set();
		for (let i = 0; i < arr.length; i++) {
			const rec = flattenJsonRecord(arr[i]);
			if (rec) for (const k of Object.keys(rec)) keySet.add(k);
			parsedRows.push({ row: i + 1, record: rec });
		}
		headerKeys = [...keySet];
	} else {
		const csv = parseCsvWithLines(cleaned);
		delimiter = csv.delimiter;
		const [header, ...body] = csv.rows;
		if (!header?.cells.length) throw new Error("CSV needs a header row");
		headerKeys = header.cells.map(normKey);
		if (!headerKeys.some((k) => EMAIL_KEYS.has(k))) {
			throw new Error("CSV needs an email column (e.g. email or Email Address)");
		}
		for (const r of body) {
			const out = {};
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
		.filter(Boolean);
	const detectedSource = src === "auto" ? detectMigrationSource(headerKeys, sampleRecs) : src;
	const hasAddressContext = headerKeys.some((k) => ADDRESS_CONTEXT_KEYS.has(k));

	const byEmail = new Map();
	const customPropertySet = new Set();
	const rowErrors = [];
	let skipped = 0;
	let duplicatesCollapsed = 0;

	const recordError = (row, reason, email) => {
		skipped++;
		if (rowErrors.length < MAX_ROW_ERRORS) {
			rowErrors.push({ row, ...(email ? { email } : {}), reason });
		}
	};

	for (const entry of parsedRows) {
		const rec = entry.record;
		if (!rec) {
			recordError(entry.row, "expected an object row");
			continue;
		}
		const emailKey = Object.keys(rec).find((k) => EMAIL_KEYS.has(k));
		const rawEmail = emailKey ? (rec[emailKey] ?? "").trim() : "";
		if (!rawEmail) {
			recordError(entry.row, "missing email address");
			continue;
		}
		if (/[\r\n]/.test(rawEmail)) {
			recordError(entry.row, "email contains line break", rawEmail.slice(0, 80));
			continue;
		}
		const email = bareAddress(rawEmail).toLowerCase();
		if (!EMAIL_RE.test(email)) {
			recordError(entry.row, "invalid email address", rawEmail.slice(0, 120));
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
			const split = splitFullName(rec[fullNameKey]);
			firstName = split.first_name;
			lastName = split.last_name;
		}

		const { unsubscribed, suppression } = evaluateSubscriptionState(
			rec,
			detectedSource,
			hasAddressContext,
		);

		const properties = {};
		for (const [k, v] of Object.entries(rec)) {
			if (!v || RESERVED_SKIP_PROPERTIES.has(k) || !PROPERTY_KEY_RE.test(k)) {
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
	const companiesByDomain = new Map();
	const suppressions = [];
	let unsubscribedCount = 0;

	const contacts = merged.map((c) => {
		if (c.unsubscribed) unsubscribedCount++;
		if (c.suppression) {
			suppressions.push({
				email: c.email,
				reason: c.suppression.detail,
				kind: c.suppression.reason,
			});
		}
		const dom = domainFromEmail(c.email);
		if (dom && (c.company || c.plan)) {
			const prev = companiesByDomain.get(dom);
			companiesByDomain.set(dom, {
				domain: dom,
				name: c.company || prev?.name || dom.split(".")[0] || dom,
				...(c.plan || prev?.plan ? { plan: c.plan || prev?.plan } : {}),
				count: (prev?.count ?? 0) + 1,
			});
		}
		const out = { email: c.email };
		if (c.first_name) out.first_name = c.first_name;
		if (c.last_name) out.last_name = c.last_name;
		if (c.unsubscribed !== undefined) out.unsubscribed = c.unsubscribed;
		if (Object.keys(c.properties).length) out.properties = c.properties;
		return out;
	});

	return {
		detected_source: detectedSource,
		format,
		...(delimiter ? { delimiter } : {}),
		total_rows: parsedRows.length,
		valid: contacts.length,
		skipped,
		duplicates_collapsed: duplicatesCollapsed,
		unsubscribed: unsubscribedCount,
		suppressions_detected: suppressions.length,
		companies_detected: companiesByDomain.size,
		custom_properties: [...customPropertySet].sort(),
		row_errors: rowErrors,
		contacts,
		suppressions,
		companies: [...companiesByDomain.values()],
	};
}

async function runPool(items, concurrency, fn) {
	const queue = [...items];
	const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
		for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
			await fn(item);
		}
	});
	await Promise.all(workers);
}

export async function runMigration(
	api,
	plan,
	{ dryRun = false, segment, topic, brand, onProgress } = {},
) {
	const baseSummary = {
		dry_run: Boolean(dryRun),
		detected_source: plan.detected_source,
		format: plan.format,
		...(plan.delimiter ? { delimiter: plan.delimiter } : {}),
		total_rows: plan.total_rows,
		valid: plan.valid,
		imported: 0,
		added: 0,
		updated: 0,
		skipped: plan.skipped,
		duplicates_collapsed: plan.duplicates_collapsed,
		unsubscribed: plan.unsubscribed,
		suppressions_detected: plan.suppressions_detected,
		suppressions_synced: 0,
		companies_detected: plan.companies_detected,
		companies_synced: 0,
		custom_properties: plan.custom_properties,
		row_errors: plan.row_errors,
		errors: [],
	};

	if (dryRun) return baseSummary;

	let added = 0;
	let updated = 0;
	let extraSkipped = 0;
	const errors = [];

	let useBatch = !topic;
	if (useBatch && plan.contacts.length) {
		for (let i = 0; i < plan.contacts.length; i += 500) {
			const slice = plan.contacts.slice(i, i + 500);
			try {
				const res = await api("POST", "/contacts/import", {
					rows: slice,
					...(segment ? { segment_id: segment } : {}),
				});
				added += res.added ?? 0;
				updated += res.updated ?? 0;
				extraSkipped += res.skipped ?? 0;
				if (plan.contacts.length > 500 && onProgress) {
					onProgress(
						`Imported ${Math.min(i + slice.length, plan.contacts.length)} / ${plan.contacts.length} contacts…`,
					);
				}
			} catch (e) {
				if (i === 0 && /^404\b/.test(e.message)) {
					useBatch = false;
					break;
				}
				errors.push(`contacts ${i + 1}-${i + slice.length}: ${e.message}`);
			}
		}
	}

	if (!useBatch && plan.contacts.length) {
		if (plan.custom_properties.length) {
			try {
				const existingProps = new Set(
					((await api("GET", "/contact-properties"))?.data ?? []).map((p) => p.key),
				);
				for (const key of plan.custom_properties) {
					if (!existingProps.has(key)) {
						await api("POST", "/contact-properties", { key, type: "string" }).catch(
							() => {},
						);
					}
				}
			} catch (e) {
				errors.push(`contact-properties: ${e.message}`);
			}
		}
		await runPool(plan.contacts, 5, async (contact) => {
			const payload = { ...contact };
			if (segment) payload.segments = [segment];
			// Never opt an unsubscribed contact into a topic.
			if (topic && !contact.unsubscribed) {
				payload.topics = [{ id: topic, subscription: "opt_in" }];
			}
			try {
				const x = await api("POST", "/contacts", payload);
				if (x?.created) added++;
				else updated++;
			} catch (e) {
				errors.push(`${contact.email}: ${e.message}`);
			}
		});
	}

	let suppressionsSynced = 0;
	if (plan.suppressions.length) {
		await runPool(plan.suppressions, 5, async (s) => {
			try {
				await api("POST", "/suppressions", {
					email: s.email,
					reason: s.reason,
					...(brand ? { brand } : {}),
				});
				suppressionsSynced++;
			} catch (e) {
				errors.push(`suppression ${s.email}: ${e.message}`);
			}
		});
	}

	let companiesSynced = 0;
	if (plan.companies.length) {
		await runPool(plan.companies, 5, async (comp) => {
			try {
				await api("POST", "/companies", {
					name: comp.name,
					domain: comp.domain,
					...(comp.plan ? { plan: comp.plan } : {}),
				});
				companiesSynced += comp.count;
			} catch (e) {
				errors.push(`company ${comp.domain}: ${e.message}`);
			}
		});
	}

	return {
		...baseSummary,
		imported: added + updated,
		added,
		updated,
		skipped: plan.skipped + extraSkipped,
		suppressions_synced: suppressionsSynced,
		companies_synced: companiesSynced,
		errors: errors.slice(0, 50),
	};
}

export function formatMigrationSummary(report, filename) {
	const delimLabel =
		report.delimiter === ";"
			? "semicolon"
			: report.delimiter === "\t"
				? "tab"
				: report.delimiter === ","
					? "comma"
					: "";
	const fmt = delimLabel ? `${report.format} (${delimLabel})` : report.format;
	const lines = [
		`${filename} — ${report.dry_run ? "DRY RUN (no changes written)" : "MIGRATION COMPLETE"}`,
		`  Source:        ${report.detected_source} [${fmt}]`,
		`  Total rows:    ${report.total_rows}`,
		`  Valid:         ${report.valid}${report.duplicates_collapsed ? ` (${report.duplicates_collapsed} duplicate${report.duplicates_collapsed === 1 ? "" : "s"} collapsed)` : ""}`,
	];
	if (!report.dry_run) {
		lines.push(
			`  Imported:      ${report.imported} (${report.added} added, ${report.updated} updated)`,
		);
	}
	lines.push(`  Unsubscribed:  ${report.unsubscribed}`);
	if (report.suppressions_detected) {
		lines.push(
			report.dry_run
				? `  Suppressions:  ${report.suppressions_detected} detected`
				: `  Suppressions:  ${report.suppressions_synced} / ${report.suppressions_detected} synced`,
		);
	}
	if (report.companies_detected) {
		lines.push(
			report.dry_run
				? `  Companies:     ${report.companies_detected} detected`
				: `  Companies:     ${report.companies_detected} (${report.companies_synced} contact${report.companies_synced === 1 ? "" : "s"} linked)`,
		);
	}
	if (report.skipped) {
		lines.push(`  Skipped:       ${report.skipped}`);
	}
	if (report.custom_properties.length) {
		lines.push(`  Properties:    ${report.custom_properties.join(", ")}`);
	}
	if (report.row_errors.length) {
		lines.push("  Row errors:");
		for (const err of report.row_errors.slice(0, 10)) {
			lines.push(`    row ${err.row}${err.email ? ` (${err.email})` : ""}: ${err.reason}`);
		}
		if (report.row_errors.length > 10) {
			lines.push(`    … and ${report.row_errors.length - 10} more`);
		}
	}
	if (report.errors.length) {
		lines.push("  Errors:");
		for (const err of report.errors.slice(0, 10)) {
			lines.push(`    ${err}`);
		}
		if (report.errors.length > 10) {
			lines.push(`    … and ${report.errors.length - 10} more`);
		}
	}
	return lines.join("\n");
}
