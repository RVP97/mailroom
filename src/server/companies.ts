import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { isSharedMailDomain } from "../lib/shared-mail-domains";
import { chunk, db, schema } from "./db";
import { ApiError, notFound, validation } from "./errors";
import { contains } from "./queries";
import { iso } from "./time";

/**
 * B2B Companies / Accounts: group contacts by corporate email domain (or explicit company_id),
 * track plan, MRR, seats & renewal date, and surface account context inside the Inbox sidebar.
 *
 * An email domain only files people under a company for the team to see. What a company's people
 * may read of each other's in the customer portal is a teammate's decision (setCompanyPortal).
 */

export type CompanyRow = typeof schema.companies.$inferSelect;

const DOMAIN_RE =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/;

export const companyInput = z.object({
	name: z.string().trim().min(1, "name: give the company a name").max(120),
	domain: z.string().trim().toLowerCase().max(120).nullable().optional(),
	plan: z.string().trim().max(60).nullable().optional(),
	mrr: z.number().min(0).max(100_000_000).nullable().optional(),
	seats: z.number().int().min(0).max(1_000_000).nullable().optional(),
	renewal_at: z.string().trim().max(40).nullable().optional(),
	website: z.string().trim().max(300).nullable().optional(),
	notes: z.string().max(10_000).nullable().optional(),
	properties: z.record(z.string().max(64), z.union([z.string().max(500), z.number()])).optional(),
});

/** The domain a company may be worked out from: null for one unrelated people share. */
export function domainFromEmail(email: string): string | null {
	const at = email.lastIndexOf("@");
	if (at < 0) return null;
	const dom = email
		.slice(at + 1)
		.trim()
		.toLowerCase();
	if (!dom || !DOMAIN_RE.test(dom) || isSharedMailDomain(dom)) return null;
	return dom;
}

/** For a contact's insert: the brand's company at their email domain, or null, in one statement. */
export function companyIdFor(brandId: string, email: string) {
	const domain = domainFromEmail(email);
	const c = schema.companies;
	return domain
		? sql<
				string | null
			>`(SELECT ${c.id} FROM ${c} WHERE ${c.organization_id} = ${brandId} AND ${c.domain} = ${domain})`
		: null;
}

function cleanDomain(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const d = raw
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.replace(/^www\./, "")
		.replace(/\/.*$/, "");
	if (!d) return null;
	if (!DOMAIN_RE.test(d)) throw validation("domain: enter a valid domain like acme.com");
	return d;
}

export function companyView(
	c: CompanyRow,
	counts?: { contacts?: number; open_conversations?: number },
) {
	return {
		object: "company" as const,
		id: c.id,
		brand_id: c.organization_id,
		name: c.name,
		domain: c.domain,
		plan: c.plan,
		mrr: c.mrr,
		seats: c.seats,
		renewal_at: c.renewal_at,
		website: c.website,
		notes: c.notes,
		properties: c.properties ?? {},
		/** Its included people read each other's tickets in the customer portal. */
		portal_sharing: c.portal_sharing,
		contacts_count: counts?.contacts ?? 0,
		open_conversations: counts?.open_conversations ?? 0,
		created_at: c.created_at,
		updated_at: c.updated_at,
	};
}

/** Contacts at the company's own domain (exact suffix match: avoids D1's 50-byte LIKE limit and _/% wildcards). */
const atDomain = (domain: string | null) => {
	if (!domain || isSharedMailDomain(domain)) return undefined;
	const suffix = `@${domain.toLowerCase()}`;
	return sql`substr(lower(${schema.contacts.email}), -${suffix.length}) = ${suffix}`;
};

export async function listCompanies(
	brands: string[],
	o: { search?: string; plan?: string; limit?: number } = {},
) {
	if (!brands.length) return [];
	const q = o.search?.trim();
	const rows = await db
		.select()
		.from(schema.companies)
		.where(
			and(
				inArray(schema.companies.organization_id, brands),
				o.plan ? eq(schema.companies.plan, o.plan) : undefined,
				q
					? or(
							contains(schema.companies.name, q),
							contains(schema.companies.domain, q),
							contains(schema.companies.plan, q),
						)
					: undefined,
			),
		)
		.orderBy(desc(schema.companies.mrr), desc(schema.companies.updated_at))
		.limit(Math.min(o.limit ?? 100, 200));

	if (!rows.length) return [];
	const ids = rows.map((r) => r.id);
	const countMap = new Map<string, number>();
	const partSize = Math.max(1, 90 - brands.length);
	for (const part of chunk(ids, partSize)) {
		const counts = await db
			.select({
				company_id: schema.contacts.company_id,
				n: sql<number>`count(*)`,
			})
			.from(schema.contacts)
			.where(
				and(
					inArray(schema.contacts.organization_id, brands),
					inArray(schema.contacts.company_id, part),
				),
			)
			.groupBy(schema.contacts.company_id);
		for (const c of counts) if (c.company_id) countMap.set(c.company_id, Number(c.n));
	}
	return rows.map((r) => companyView(r, { contacts: countMap.get(r.id) ?? 0 }));
}

export async function getCompany(brands: string[], id: string) {
	if (!brands.length) throw notFound("Company");
	const row = await db
		.select()
		.from(schema.companies)
		.where(and(inArray(schema.companies.organization_id, brands), eq(schema.companies.id, id)))
		.get();
	if (!row) throw notFound("Company");

	const members = await db
		.select()
		.from(schema.contacts)
		.where(
			and(
				eq(schema.contacts.organization_id, row.organization_id),
				or(eq(schema.contacts.company_id, row.id), atDomain(row.domain)),
			),
		)
		// The people the portal shares tickets with first: they must never fall off the list.
		.orderBy(
			sql`${schema.contacts.portal_company_id} IS ${row.id} DESC`,
			desc(schema.contacts.updated_at),
		)
		.limit(100);

	const emails = [...new Set(members.map((m) => m.email.toLowerCase()))];
	// D1 binds at most 100 parameters per statement (organization_id + emails + limit).
	const convParts = [];
	for (let i = 0; i < emails.length; i += 90) {
		const part = await db
			.select({
				id: schema.conversations.id,
				subject: schema.conversations.subject,
				contact: schema.conversations.contact,
				status: schema.conversations.status,
				channel: schema.conversations.channel,
				priority: schema.conversations.priority,
				last_message_at: schema.conversations.last_message_at,
			})
			.from(schema.conversations)
			.where(
				and(
					eq(schema.conversations.organization_id, row.organization_id),
					inArray(schema.conversations.contact_address, emails.slice(i, i + 90)),
				),
			)
			.orderBy(desc(schema.conversations.last_message_at))
			.limit(30);
		convParts.push(...part);
	}
	const convs = convParts
		.sort((a, b) => (a.last_message_at < b.last_message_at ? 1 : -1))
		.slice(0, 30);

	const openCount = convs.filter((x) => x.status === "open").length;
	return {
		company: companyView(row, { contacts: members.length, open_conversations: openCount }),
		contacts: members.map((m) => ({
			id: m.id,
			email: m.email,
			first_name: m.first_name,
			last_name: m.last_name,
			unsubscribed: m.unsubscribed,
			/** A teammate included them: with sharing on, they read the company's tickets. */
			portal_access: m.portal_company_id === row.id,
			created_at: m.created_at,
		})),
		conversations: convs,
	};
}

export async function upsertCompany(
	brandId: string,
	raw: unknown,
	o: { id?: string; now?: number } = {},
) {
	const now = o.now ?? Date.now();
	const v = companyInput.parse(raw ?? {});
	const domain = cleanDomain(v.domain);
	const existing = o.id
		? await db
				.select()
				.from(schema.companies)
				.where(
					and(
						eq(schema.companies.id, o.id),
						eq(schema.companies.organization_id, brandId),
					),
				)
				.get()
		: domain
			? await db
					.select()
					.from(schema.companies)
					.where(
						and(
							eq(schema.companies.organization_id, brandId),
							eq(schema.companies.domain, domain),
						),
					)
					.get()
			: null;
	if (o.id && !existing) throw notFound("Company");

	if (domain && domain !== existing?.domain) {
		const conflict = await db
			.select({ id: schema.companies.id })
			.from(schema.companies)
			.where(
				and(
					eq(schema.companies.organization_id, brandId),
					eq(schema.companies.domain, domain),
				),
			)
			.get();
		if (conflict && conflict.id !== existing?.id)
			throw new ApiError(
				409,
				"domain_taken",
				`A company with domain ${domain} already exists`,
			);
	}

	const row: CompanyRow = {
		id: existing?.id ?? `cmp_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
		organization_id: brandId,
		name: v.name,
		domain: v.domain !== undefined ? domain : (existing?.domain ?? null),
		plan: v.plan !== undefined ? v.plan || null : (existing?.plan ?? null),
		mrr: v.mrr !== undefined ? v.mrr : (existing?.mrr ?? null),
		seats: v.seats !== undefined ? v.seats : (existing?.seats ?? null),
		renewal_at:
			v.renewal_at !== undefined ? v.renewal_at || null : (existing?.renewal_at ?? null),
		website: v.website !== undefined ? v.website || null : (existing?.website ?? null),
		notes: v.notes !== undefined ? v.notes || null : (existing?.notes ?? null),
		properties:
			v.properties !== undefined
				? { ...(existing?.properties ?? {}), ...v.properties }
				: (existing?.properties ?? null),
		portal_sharing: existing?.portal_sharing ?? false,
		created_at: existing?.created_at ?? iso(now),
		updated_at: iso(now),
	};

	if (existing) {
		// Not portal_sharing: only setCompanyPortal writes it.
		const { portal_sharing: _kept, ...set } = row;
		await db
			.update(schema.companies)
			.set(set)
			.where(
				and(
					eq(schema.companies.id, existing.id),
					eq(schema.companies.organization_id, brandId),
				),
			);
	} else {
		await db.insert(schema.companies).values(row);
	}

	// Auto-associate unlinked contacts matching this company's corporate domain
	const domainMatch = atDomain(row.domain);
	if (domainMatch) {
		await db
			.update(schema.contacts)
			.set({ company_id: row.id })
			.where(
				and(
					eq(schema.contacts.organization_id, brandId),
					domainMatch,
					sql`${schema.contacts.company_id} IS NULL`,
				),
			);
	}

	return companyView(row);
}

export async function deleteCompany(brands: string[], id: string) {
	if (!brands.length) throw notFound("Company");
	const [removed] = await db
		.delete(schema.companies)
		.where(and(eq(schema.companies.id, id), inArray(schema.companies.organization_id, brands)))
		.returning({
			id: schema.companies.id,
			organization_id: schema.companies.organization_id,
		});
	if (!removed) throw notFound("Company");
	// Its people belong to no company now, so one made again for the domain finds them.
	await db
		.update(schema.contacts)
		.set({ company_id: null })
		.where(
			and(
				eq(schema.contacts.organization_id, removed.organization_id),
				eq(schema.contacts.company_id, removed.id),
			),
		);
	await db
		.update(schema.contacts)
		.set({ portal_company_id: null })
		.where(
			and(
				eq(schema.contacts.organization_id, removed.organization_id),
				eq(schema.contacts.portal_company_id, removed.id),
			),
		);
	return { deleted: true, id: removed.id };
}

export const companyPortalInput = z.object({
	/** Let the company's included people read each other's tickets in the customer portal. */
	sharing: z.boolean().optional(),
	/** Contacts (ids) to include, and to leave out. */
	include: z.array(z.string().min(1).max(64)).max(200).optional(),
	exclude: z.array(z.string().min(1).max(64)).max(200).optional(),
});

/**
 * Who reads whose tickets in the customer portal. Both halves are a teammate's: the company's
 * switch, and each person in it. Being at the company's email domain, or filed under it by one,
 * never counts: anyone at a university or an internet provider would be in.
 */
export async function setCompanyPortal(
	brands: string[],
	id: string,
	raw: unknown,
	now = Date.now(),
) {
	const v = companyPortalInput.parse(raw ?? {});
	const { company } = await getCompany(brands, id);
	const ct = schema.contacts;
	const mine = eq(ct.organization_id, company.brand_id);
	const include = [...new Set(v.include ?? [])];
	const found: { id: string; email: string; company_id: string | null }[] = [];
	for (const part of chunk(include, 80))
		found.push(
			...(await db
				.select({ id: ct.id, email: ct.email, company_id: ct.company_id })
				.from(ct)
				.where(and(mine, inArray(ct.id, part)))),
		);
	if (found.length !== include.length) throw notFound("Contact");
	const elsewhere = found.find((x) => x.company_id && x.company_id !== id);
	if (elsewhere) throw validation(`include: ${elsewhere.email} belongs to another company`);
	for (const part of chunk(include, 80))
		await db
			.update(ct)
			.set({ company_id: id, portal_company_id: id })
			.where(and(mine, inArray(ct.id, part)));
	for (const part of chunk([...new Set(v.exclude ?? [])], 80))
		await db
			.update(ct)
			.set({ portal_company_id: null })
			.where(and(mine, eq(ct.portal_company_id, id), inArray(ct.id, part)));
	if (v.sharing !== undefined)
		await db
			.update(schema.companies)
			.set({ portal_sharing: v.sharing, updated_at: iso(now) })
			.where(
				and(
					eq(schema.companies.id, id),
					eq(schema.companies.organization_id, company.brand_id),
				),
			);
	return getCompany(brands, id);
}

/** The company whose tickets someone may read in the portal, as it stands right now. */
export async function portalCompanyFor(brandId: string, email: string) {
	const row = await db
		.select({ id: schema.companies.id, name: schema.companies.name })
		.from(schema.contacts)
		.innerJoin(schema.companies, eq(schema.companies.id, schema.contacts.portal_company_id))
		.where(
			and(
				eq(schema.contacts.organization_id, brandId),
				eq(schema.contacts.email, email.trim().toLowerCase()),
				eq(schema.companies.organization_id, brandId),
				eq(schema.companies.portal_sharing, true),
			),
		)
		.get();
	return row ?? null;
}

/** Look up the Company card for a contact email (explicit company_id OR corporate email domain). */
export async function companyForEmail(brandId: string, email: string | null | undefined) {
	if (!email) return null;
	const lower = email.trim().toLowerCase();
	const contact = await db
		.select({ company_id: schema.contacts.company_id })
		.from(schema.contacts)
		.where(and(eq(schema.contacts.organization_id, brandId), eq(schema.contacts.email, lower)))
		.get();
	let row: CompanyRow | undefined;
	if (contact?.company_id) {
		row = await db
			.select()
			.from(schema.companies)
			.where(
				and(
					eq(schema.companies.id, contact.company_id),
					eq(schema.companies.organization_id, brandId),
				),
			)
			.get();
	}
	if (!row) {
		const dom = domainFromEmail(lower);
		if (dom) {
			row = await db
				.select()
				.from(schema.companies)
				.where(
					and(
						eq(schema.companies.organization_id, brandId),
						eq(schema.companies.domain, dom),
					),
				)
				.get();
		}
	}
	if (!row) return null;
	const countRow = await db
		.select({ n: sql<number>`count(*)` })
		.from(schema.contacts)
		.where(
			and(
				eq(schema.contacts.organization_id, brandId),
				or(eq(schema.contacts.company_id, row.id), atDomain(row.domain)),
			),
		)
		.get();
	return companyView(row, { contacts: Number(countRow?.n ?? 0) });
}
