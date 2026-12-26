import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { settleRequestLogs } from "@/server/request-logs";
import { emptyQueue } from "./queue";

const testEnv = env as unknown as {
	DB: D1Database;
	TEST_MIGRATIONS: { name: string; queries: string[] }[];
};

// One batch for every migration (applyD1Migrations makes a round trip per migration).
await testEnv.DB.batch(
	testEnv.TEST_MIGRATIONS.flatMap((m) => m.queries.map((q) => testEnv.DB.prepare(q))),
);

// Nothing leaves the tests: each one fakes the outside calls it expects.
beforeEach(() => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		throw new Error(`Unmocked outbound request in test: ${String(input)}`);
	});
});

// API calls write their log after answering: let them finish inside the test that made them.
afterEach(() => settleRequestLogs());

// Mail a file queued doesn't go on being sent after it: a Dispatcher still running when Vitest closes
// the file's worker can import a module too late, which crashes the whole run ("Message received
// from Worker before initialisation").
afterAll(async () => {
	vi.useRealTimers();
	await emptyQueue();
});
