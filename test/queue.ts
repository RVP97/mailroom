import { listDurableObjectIds, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Dispatcher } from "@/server/dispatcher";

// Apart from helpers.ts, and without the app's modules, so test/setup.ts can use it in every file.

/**
 * Empties the queue and waits for the Dispatcher and its helpers to finish what they had: a
 * broadcast one test queued would otherwise still be going out in the next.
 */
export async function emptyQueue() {
	const { DB, DISPATCHER: ns } = env as unknown as {
		DB: D1Database;
		DISPATCHER: DurableObjectNamespace<Dispatcher>;
	};
	await DB.batch([DB.prepare("DELETE FROM email_bodies"), DB.prepare("DELETE FROM emails")]);
	for (let idle = false; !idle; ) {
		idle = true;
		for (const id of await listDurableObjectIds(ns)) {
			const helper = await runInDurableObject(ns.get(id), async (_, state) => {
				if (await state.storage.get("me")) return true;
				await state.storage.deleteAlarm();
				return false;
			});
			// A helper woken but not started yet runs, finds nothing and says so: without its alarm,
			// the Dispatcher would go on leaving the account to it.
			if (helper) await runDurableObjectAlarm(ns.get(id));
			await runInDurableObject(ns.get(id), async (o: Dispatcher) => {
				if (!(await o.settle())) idle = false;
			});
		}
		if (!idle) await new Promise((r) => setTimeout(r, 5));
	}
}
