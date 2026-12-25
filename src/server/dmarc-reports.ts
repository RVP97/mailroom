import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { XMLParser } from "fast-xml-parser";
import { Gunzip, strFromU8, Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import PostalMime from "postal-mime";
import { chunk, db, schema } from "./db";
import { retrying } from "./db/retry";
import { dmarcReportsAddress } from "./dmarc-address";

/**
 * DMARC aggregate reports: Gmail, Yahoo, Outlook and others email one a day to the address in a
 * domain's rua=, saying which IPs sent mail as the domain and whether it passed. Mailroom receives
 * them (Cloudflare Email Routing → this Worker's email handler), keeps the rows for domains it
 * sends from, and the domain page shows who sends as the domain and what fails.
 *
 * Apple doesn't send them, so iCloud never shows up here.
 */

export { dmarcReportsAddress };

export interface AggregateRow {
	header_from: string;
	source_ip: string;
	count: number;
	disposition: string | null;
	dkim: string | null;
	spf: string | null;
	dkim_domain: string | null;
	spf_domain: string | null;
}

export interface AggregateReport {
	reporter: string;
	report_id: string;
	domain: string;
	policy: string | null;
	begin_at: string;
	end_at: string;
	rows: AggregateRow[];
}

const list = <T>(v: T | T[] | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown) => (v == null || v === "" ? null : String(v).trim().toLowerCase());
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
/** XML's own five entities (the parser leaves every entity as it is). */
const plain = (s: string) =>
	s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ENTITIES[e] ?? "");
const time = (v: unknown) => {
	const n = Number(v);
	return new Date(Number.isFinite(n) ? n * 1000 : 0).toISOString();
};

/** The domain whose result passed, else the first one listed. */
function authDomain(results: { domain?: unknown; result?: unknown }[]) {
	const pass = results.find((r) => str(r.result) === "pass");
	return str((pass ?? results[0])?.domain);
}

type XmlAuth = { domain?: unknown; result?: unknown };
/** One <record> as the XML parser gives it. */
type XmlRecord = {
	row?: {
		source_ip?: unknown;
		count?: unknown;
		policy_evaluated?: { disposition?: unknown; dkim?: unknown; spf?: unknown };
	};
	identifiers?: { header_from?: unknown };
	auth_results?: { dkim?: XmlAuth | XmlAuth[]; spf?: XmlAuth | XmlAuth[] };
};

/** A report's XML, read. Null when it isn't a DMARC aggregate report. */
export function parseAggregateReport(xml: string): AggregateReport | null {
	const doc = new XMLParser({
		ignoreAttributes: true,
		parseTagValue: false,
		// Disable DTD/entity expansion (Billion Laughs DoS) on untrusted email attachments.
		processEntities: false,
	}).parse(xml);
	const f = doc?.feedback;
	const meta = f?.report_metadata;
	const domain = str(f?.policy_published?.domain);
	if (!meta?.org_name || meta.report_id == null || !domain) return null;
	const rows: AggregateRow[] = list<XmlRecord>(f.record).flatMap((r) => {
		const ip = str(r?.row?.source_ip);
		if (!ip) return [];
		const evaluated = r.row?.policy_evaluated ?? {};
		return [
			{
				header_from: str(r.identifiers?.header_from) ?? domain,
				source_ip: ip,
				count: Math.max(0, Math.trunc(Number(r.row?.count) || 0)),
				disposition: str(evaluated.disposition),
				dkim: str(evaluated.dkim),
				spf: str(evaluated.spf),
				dkim_domain: authDomain(list(r.auth_results?.dkim)),
				spf_domain: authDomain(list(r.auth_results?.spf)),
			},
		];
	});
	return {
		reporter: plain(String(meta.org_name)).trim(),
		report_id: String(meta.report_id).trim(),
		domain,
		policy: str(f.policy_published.p),
		begin_at: time(meta.date_range?.begin),
		end_at: time(meta.date_range?.end),
		rows,
	};
}

/** A report unpacked is at most this big: a few KB compressed can't grow into gigabytes. */
const MAX_XML = 20 * 1024 * 1024;
/** Cap inbound DMARC email body reads to protect Worker memory. */
const MAX_DMARC_EMAIL = 25 * 1024 * 1024;

function gunzipCapped(bytes: Uint8Array): Uint8Array {
	const parts: Uint8Array[] = [];
	let total = 0;
	const g = new Gunzip((chunk) => {
		total += chunk.length;
		if (total > MAX_XML) throw new Error("DMARC report too big unpacked");
		parts.push(chunk);
	});
	g.push(bytes, true);
	const out = new Uint8Array(total);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** Streams only the first .xml entry out of a ZIP, capping real decompressed bytes (not spoofable headers). */
function unzipFirstXmlCapped(bytes: Uint8Array): Uint8Array | null {
	let matched = false;
	const parts: Uint8Array[] = [];
	let total = 0;
	let failure: unknown = null;
	const u = new Unzip((file) => {
		if (matched || !/\.xml$/i.test(file.name)) return;
		matched = true;
		file.ondata = (err, data) => {
			if (err) {
				failure = err;
				return;
			}
			total += data.byteLength;
			if (total > MAX_XML) {
				failure = new Error("DMARC report too big unpacked");
				throw failure;
			}
			parts.push(data);
		};
		file.start();
	});
	u.register(UnzipPassThrough);
	u.register(UnzipInflate);
	u.push(bytes, true);
	if (failure) throw failure;
	if (!matched) return null;
	const out = new Uint8Array(total);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.byteLength;
	}
	return out;
}

/** The XML in a report file: .xml, .xml.gz or .zip (what providers attach). */
export function reportXml(name: string, bytes: Uint8Array): string | null {
	if (bytes[0] === 0x1f && bytes[1] === 0x8b) return strFromU8(gunzipCapped(bytes));
	if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
		const first = unzipFirstXmlCapped(bytes);
		return first ? strFromU8(first) : null;
	}
	if (bytes.byteLength > MAX_XML) throw new Error("DMARC report too big");
	return /\.xml$/i.test(name) || strFromU8(bytes.slice(0, 200)).includes("<feedback")
		? strFromU8(bytes)
		: null;
}

/** Every report in an email: providers attach one file, some put it in the body. */
export async function reportsInEmail(raw: ArrayBuffer | Uint8Array | string) {
	const email = await PostalMime.parse(raw);
	const out: AggregateReport[] = [];
	const files = email.attachments.map((a) => ({
		name: a.filename ?? "",
		bytes:
			typeof a.content === "string"
				? new TextEncoder().encode(a.content)
				: new Uint8Array(a.content),
	}));
	if (!files.length && email.text?.includes("<feedback"))
		files.push({ name: "report.xml", bytes: new TextEncoder().encode(email.text) });
	for (const f of files) {
		try {
			const xml = reportXml(f.name, f.bytes);
			const report = xml ? parseAggregateReport(xml) : null;
			if (report) out.push(report);
		} catch {
			// A file that isn't a report (a logo, a broken archive): skipped.
		}
	}
	return out;
}

/** D1 binds at most 100 values per statement: 10 columns a row, so 9 rows at a time. */
const ROWS_PER_INSERT = 9;
const BATCH_STATEMENTS = 50;

function isDuplicateReport(error: unknown): boolean {
	for (let e = error, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++)
		if (
			e instanceof Error &&
			/UNIQUE constraint failed: dmarc_reports\.reporter, dmarc_reports\.report_id/i.test(
				e.message,
			)
		)
			return true;
	return false;
}

/**
 * Keeps a report when it's about a domain Mailroom sends from. The same report sent twice (a
 * provider retrying) is kept once. Returns whether it was new.
 */
export async function storeReport(r: AggregateReport, now = Date.now()): Promise<boolean> {
	const names = [...new Set([r.domain, ...r.rows.map((x) => x.header_from)])];
	const ours = new Set<string>();
	for (const part of chunk(names)) {
		const known = await db
			.select({ name: schema.domains.name })
			.from(schema.domains)
			.where(inArray(schema.domains.name, part));
		for (const k of known) ours.add(k.name);
	}
	// A report for the parent domain (acme.com) still covers a sending subdomain's rows.
	const rows = r.rows.filter((x) => ours.has(x.header_from) || ours.has(r.domain));
	if (!rows.length) return false;
	const id = crypto.randomUUID();
	const reportInsert = db.insert(schema.dmarcReports).values({
		id,
		reporter: r.reporter,
		report_id: r.report_id,
		domain: r.domain,
		policy: r.policy,
		begin_at: r.begin_at,
		end_at: r.end_at,
		received_at: new Date(now).toISOString(),
	});
	const inserts = [];
	for (let i = 0; i < rows.length; i += ROWS_PER_INSERT)
		inserts.push(
			db
				.insert(schema.dmarcRows)
				.values(
					rows
						.slice(i, i + ROWS_PER_INSERT)
						.map((x) => ({ ...x, report_id: id, begin_at: r.begin_at })),
				),
		);
	// Report header goes first in the D1 batch: a duplicate (reporter, report_id) rolls back the
	// whole batch, so a transient D1 error can retry atomically without leaving an empty report row.
	const firstChunk = inserts.slice(0, BATCH_STATEMENTS - 1);
	const remaining = inserts.slice(BATCH_STATEMENTS - 1);
	try {
		await retrying(() => db.batch([reportInsert, ...firstChunk]));
	} catch (error) {
		if (!isDuplicateReport(error)) throw error;
		if (!remaining.length) return false;
		// A drop-after-commit on the first batch of a >441-row report collides with our own row:
		// keep going to store the remaining chunks instead of leaving the report half-saved.
		const existing = await db
			.select({ id: schema.dmarcReports.id })
			.from(schema.dmarcReports)
			.where(
				and(
					eq(schema.dmarcReports.reporter, r.reporter),
					eq(schema.dmarcReports.report_id, r.report_id),
				),
			)
			.get();
		if (existing?.id !== id) return false;
	}
	if (remaining.length) {
		let insertedRows = Math.min(rows.length, firstChunk.length * ROWS_PER_INSERT);
		try {
			for (let i = 0; i < remaining.length; i += BATCH_STATEMENTS) {
				const chunk = remaining.slice(i, i + BATCH_STATEMENTS);
				const chunkRows = Math.min(
					rows.length - insertedRows,
					chunk.length * ROWS_PER_INSERT,
				);
				let attempt = 0;
				await retrying(async () => {
					if (attempt++ > 0) {
						const [countRow] = await db
							.select({ n: sql<number>`COUNT(*)` })
							.from(schema.dmarcRows)
							.where(eq(schema.dmarcRows.report_id, id));
						if (Number(countRow?.n ?? 0) >= insertedRows + chunkRows) return;
					}
					await db.batch(chunk as [(typeof chunk)[0], ...typeof chunk]);
				});
				insertedRows += chunkRows;
			}
		} catch (error) {
			// Best-effort cleanup so a failed multi-batch report doesn't block provider redelivery.
			await retrying(() =>
				db.delete(schema.dmarcReports).where(eq(schema.dmarcReports.id, id)),
			).catch(() => {});
			throw error;
		}
	}
	return true;
}

/** The Worker's email handler: a report arrived at DMARC_REPORTS_ADDRESS. */
export async function receiveDmarcEmail(message: {
	raw: ReadableStream<Uint8Array>;
	from: string;
	to: string;
}) {
	const reader = message.raw.getReader();
	const parts: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_DMARC_EMAIL) {
			await reader.cancel().catch(() => {});
			throw new Error("DMARC email exceeds size limit");
		}
		parts.push(value);
	}
	const raw = new Uint8Array(total);
	let at = 0;
	for (const p of parts) {
		raw.set(p, at);
		at += p.byteLength;
	}
	const reports = await reportsInEmail(raw);
	let kept = 0;
	for (const r of reports) if (await storeReport(r)) kept++;
	console.log(
		JSON.stringify({ event: "dmarc_report", from: message.from, found: reports.length, kept }),
	);
	return kept;
}

const pass = sql<number>`SUM(CASE WHEN ${schema.dmarcRows.dkim} = 'pass' OR ${schema.dmarcRows.spf} = 'pass' THEN ${schema.dmarcRows.count} ELSE 0 END)`;
const total = sql<number>`SUM(${schema.dmarcRows.count})`;

export interface DmarcSource {
	source_ip: string;
	dkim_domain: string | null;
	spf_domain: string | null;
	messages: number;
	passed: number;
	/** What providers did with the ones that failed. */
	quarantined: number;
	rejected: number;
}

export interface DmarcSummary {
	/** Whether the domain's record sends its reports to Mailroom (from the DNS lookup). */
	address: string | null;
	days: number;
	messages: number;
	passed: number;
	reporters: { reporter: string; messages: number; passed: number }[];
	sources: DmarcSource[];
	last_report_at: string | null;
}

/** The last `days` of reports about mail From the domain. */
export async function dmarcSummary(
	domain: string,
	days = 30,
	now = Date.now(),
): Promise<DmarcSummary> {
	const since = new Date(now - days * 86_400_000).toISOString();
	const r = schema.dmarcRows;
	const where = and(eq(r.header_from, domain.toLowerCase()), gte(r.begin_at, since));
	const [totals, reporters, sources, last] = await Promise.all([
		db.select({ messages: total, passed: pass }).from(r).where(where),
		db
			.select({ reporter: schema.dmarcReports.reporter, messages: total, passed: pass })
			.from(r)
			.innerJoin(schema.dmarcReports, eq(schema.dmarcReports.id, r.report_id))
			.where(where)
			.groupBy(schema.dmarcReports.reporter)
			.orderBy(desc(total)),
		db
			.select({
				source_ip: r.source_ip,
				dkim_domain: r.dkim_domain,
				spf_domain: r.spf_domain,
				messages: total,
				passed: pass,
				quarantined: sql<number>`SUM(CASE WHEN ${r.disposition} = 'quarantine' THEN ${r.count} ELSE 0 END)`,
				rejected: sql<number>`SUM(CASE WHEN ${r.disposition} = 'reject' THEN ${r.count} ELSE 0 END)`,
			})
			.from(r)
			.where(where)
			.groupBy(r.source_ip, r.dkim_domain, r.spf_domain)
			// Failing sources first: they're what needs a look.
			.orderBy(sql`(${total} - ${pass}) DESC`, desc(total))
			.limit(50),
		db
			.select({ at: sql<string>`MAX(${schema.dmarcReports.received_at})` })
			.from(r)
			.innerJoin(schema.dmarcReports, eq(schema.dmarcReports.id, r.report_id))
			.where(eq(r.header_from, domain.toLowerCase())),
	]);
	return {
		address: dmarcReportsAddress(),
		days,
		messages: Number(totals[0]?.messages ?? 0),
		passed: Number(totals[0]?.passed ?? 0),
		reporters: reporters.map((x) => ({
			...x,
			messages: Number(x.messages),
			passed: Number(x.passed),
		})),
		sources: sources.map((x) => ({
			...x,
			messages: Number(x.messages),
			passed: Number(x.passed),
			quarantined: Number(x.quarantined),
			rejected: Number(x.rejected),
		})),
		last_report_at: last[0]?.at ?? null,
	};
}
