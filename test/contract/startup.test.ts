import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { contractApp, firstAnswer, testWhen } from "./harness";

const app = await contractApp();

describe("starting up", () => {
	testWhen(
		app.staleSnapshotBeforeStart !== undefined &&
			app.unrelatedBeforeStart !== undefined,
		"removes a stale dump without touching unrelated files",
		"the url target does not own the app's data directory",
		async () => {
			expect(app.staleSnapshotBeforeStart).toBeTruthy();
			expect(app.unrelatedBeforeStart).toBeTruthy();
			expect(existsSync(app.staleSnapshotBeforeStart ?? "")).toBe(false);
			expect(readFileSync(app.unrelatedBeforeStart ?? "", "utf8")).toBe(
				"unrelated",
			);
		},
	);

	// A woken machine gets its first request as soon as the port accepts.
	test.if(app.canLaunch)(
		"answers the very first request it accepts",
		async () => {
			const fresh = app.launch();
			try {
				const response = await firstAnswer(
					`http://127.0.0.1:${fresh.port}/api/article-count`,
					fresh.exited,
				);
				expect(response.status).toBe(200);
				expect(await response.text()).toBe("0");
			} finally {
				fresh.stop();
			}
		},
		90_000,
	);
});
