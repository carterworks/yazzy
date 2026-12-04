import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { AppConfig } from "./AppConfig";
import { run } from "./runtime";

class Original extends Error {}

describe("run", () => {
	test("provides the app's services", async () => {
		const config = await run(
			Effect.gen(function* () {
				return yield* AppConfig;
			}),
		);
		expect(typeof config.dbPath).toBe("string");
	});

	test("rejects with the original error, not a wrapper", async () => {
		const failure = new Original("boom");
		await expect(run(Effect.fail(failure))).rejects.toBe(failure);
		await expect(
			run(
				Effect.tryPromise({
					try: () => Promise.reject(failure),
					catch: (e) => e,
				}),
			),
		).rejects.toBe(failure);
	});
});
