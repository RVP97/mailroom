/**
 * What people buy, sent by Acme's app and the Journal's shop as events with a value, so Insights ›
 * Revenue has months to show. Most follow an email the person opened or clicked, and the app's own
 * code (src/server/revenue.ts) finds which one to credit; the rest come on their own.
 */
import { and, gt, inArray, lte } from "drizzle-orm";
import { db, schema } from "@/server/db";
import { clickedByPerson, openedByPerson } from "@/server/human";
import { at } from "../clock";
import { api } from "./api";
import { ORG } from "./ids";
import type { Person } from "./people";
import { type Ctx, DAY, HOUR } from "./setup";
import { random } from "./time";

type Order = { product: string; value: number };

const ANNUAL = (team: boolean): Order =>
	team ? { product: "Team, one year", value: 960 } : { product: "Pro, one year", value: 240 };
const seats = (n: number): Order => ({
	product: `${n} more ${n === 1 ? "seat" : "seats"}`,
	value: 8 * n,
});
const HANDBOOK: Order = { product: "The Planning Handbook", value: 29 };
const MEMBERSHIP: Order = { product: "Supporting membership, one year", value: 60 };

/** One purchase, as the brand's app sends it. */
export const buy = (ctx: Ctx, email: string, o: Order, brand?: string) =>
	api(
		ctx.token,
		"POST",
		"/events",
		{
			event: "purchase",
			email,
			value: o.value,
			currency: "USD",
			data: { product: o.product },
		},
		{ brand },
	);

/** Every day's purchases, on the timeline's agenda. It draws its own numbers, so the rest of the
 * timeline stays as it was. */
export function purchases(
	ctx: Ctx,
	o: {
		add: (t: number, label: string, run: () => Promise<unknown>) => void;
		customers: Person[];
		founding: Person[];
	},
) {
	const r = random(31);
	const one = <T>(list: T[]) => list[Math.floor(r() * list.length)] as T;
	const team = new Set(o.customers.filter((c) => c.plan === "team").map((c) => c.email));
	/** Nobody buys the same year, book or membership twice. */
	const had = new Set<string>();
	const once = (email: string, x: Order, or: Order | null) => {
		const key = `${email} ${x.product}`;
		if (had.has(key)) return or;
		had.add(key);
		return x;
	};
	const acme = (email: string) =>
		r() < 0.45
			? (once(email, ANNUAL(team.has(email)), seats(2)) as Order)
			: seats(1 + Math.floor(r() * (team.has(email) ? 12 : 4)));
	const journal = (email: string) => once(email, r() < 0.72 ? HANDBOOK : MEMBERSHIP, null);

	for (let d = 150; d >= 0; d--) {
		// Late in the day: some of those who opened or clicked an email since yesterday.
		o.add(ctx.ago(d, 22), "purchases", async () => {
			const until = Date.now() - 6 * HOUR;
			const rows = await db
				.select({
					id: schema.emails.id,
					brand: schema.emails.organization_id,
					source: schema.emails.source,
					to: schema.emails.recipient,
					subject: schema.emails.subject,
					opened: openedByPerson,
					clicked: clickedByPerson,
				})
				.from(schema.emails)
				.where(
					and(
						inArray(schema.emails.organization_id, [ORG, ctx.journal]),
						inArray(schema.emails.source, ["broadcast", "automation"]),
						gt(openedByPerson, new Date(until - DAY).toISOString()),
						lte(openedByPerson, new Date(until).toISOString()),
					),
				)
				// Ids are new at each build: an order that stays keeps the numbers drawn the same.
				.orderBy(openedByPerson, schema.emails.recipient);
			for (const e of rows) {
				const [roll, wait] = [r(), r()];
				const email = e.to;
				if (!email) continue;
				const mine = e.brand === ORG;
				// A trial buys by upgrading (timeline.ts); this is for those who already have.
				if (mine && e.source === "automation" && !/Acme Pro/.test(e.subject)) continue;
				const big = /3\.0 is here/.test(e.subject) ? 2 : 1;
				const chance = mine
					? (e.clicked ? 0.12 : 0.012) * big
					: e.source === "automation"
						? e.clicked
							? 0.14
							: 0.05
						: e.clicked
							? 0.05
							: 0.008;
				if (roll >= chance) continue;
				const x = mine ? acme(email) : journal(email);
				if (!x) continue;
				const touched = Date.parse(e.clicked ?? e.opened ?? "");
				await at(Math.min(touched + (0.1 + wait * 5) * HOUR, until + 5 * HOUR), () =>
					buy(ctx, email, x, mine ? undefined : e.brand),
				);
			}
		});
		// And some who hadn't heard from anyone.
		const [a, j, h1, h2] = [r(), r(), r(), r()];
		if (d <= 125 && a < 0.5) {
			const c = one(o.customers);
			o.add(ctx.ago(d, 8 + Math.floor(h1 * 11)), "purchase", () =>
				buy(ctx, c.email, seats(1 + Math.floor(h2 * (team.has(c.email) ? 12 : 5)))),
			);
		}
		if (j < 0.16) {
			const reader = one(o.founding);
			o.add(ctx.ago(d, 7 + Math.floor(h2 * 13)), "journal purchase", async () => {
				const x = journal(reader.email);
				if (x) await buy(ctx, reader.email, x, ctx.journal);
			});
		}
	}
}
