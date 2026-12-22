/**
 * The demo's data: one organization with everything in it, made by the app's own code (its API
 * and server functions) at the times it happened, into the SQLite the demo opens. Dates are moved
 * up to today when the demo loads (demo/shift.ts), so charts always end today.
 */
import { eq, lt } from "drizzle-orm";
import { purge } from "@/server/cron";
import { db, schema } from "@/server/db";
import { indexTurn } from "@/server/message-index";
import { at, realNow } from "../clock";
import { flushSes } from "../ses";
import { settle } from "../shims/cloudflare-workers";
import { extras } from "./extras";
import { help } from "./help";
import { inbox } from "./inbox";
import { setup } from "./setup";
import { timeline } from "./timeline";

const DAY = 86_400_000;

/**
 * As if this Mailroom had been updated to tell people from machines sixty days ago: what came
 * before doesn't say which was which, so it counts as it did then.
 */
async function splitSince(at: number) {
	const since = new Date(at).toISOString();
	const day = since.slice(0, 10);
	await db.batch([
		db
			.update(schema.emails)
			.set({
				human_opened_at: null,
				human_clicked_at: null,
				auto_open_count: 0,
				auto_click_count: 0,
			})
			.where(lt(schema.emails.created_at, since)),
		db
			.update(schema.emailEvents)
			.set({ actor: null, actor_reason: null })
			.where(lt(schema.emailEvents.at, since)),
		...[schema.dailyStats, schema.domainStats].map((t) =>
			db.update(t).set({ auto_opened: 0, auto_clicked: 0 }).where(lt(t.day, day)),
		),
		db
			.update(schema.providerStats)
			.set({ auto_opened: 0 })
			.where(lt(schema.providerStats.day, day)),
		db
			.update(schema.appSettings)
			.set({ value: since, updated_at: since })
			.where(eq(schema.appSettings.key, "human_split_at")),
	]);
}

export async function seed() {
	const now = realNow();
	const ctx = await setup(now);
	await timeline(ctx);
	await inbox(ctx);
	await extras(ctx);
	await help(ctx);
	await flushSes();
	await settle();
	await splitSince(now - 60 * DAY);
	// The nightly clean-up, as on the last night: old bodies and logs go, as they would.
	await at(now - 60_000, () => purge(Date.now()));
	// Every message searchable, those the seed wrote straight to the database too.
	while (!(await indexTurn(now + 3_600_000)));
	return ctx;
}
