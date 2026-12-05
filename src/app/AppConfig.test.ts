import { describe, expect, test } from "bun:test";
import { ConfigProvider, Effect, Option, Redacted } from "effect";
import { DEFAULT_CLIP_LIMITS, appConfig } from "./AppConfig";

const parse = (env: Record<string, string>) =>
	Effect.runSync(appConfig.parse(ConfigProvider.fromEnv({ env })));

describe("AppConfig", () => {
	test("defaults to an in-memory database, no AI and the standard limits", () => {
		const config = parse({});
		expect(config.dbPath).toBe(":memory:");
		expect(Option.isNone(config.aiApiKey)).toBe(true);
		expect(Option.isNone(config.baseUrl)).toBe(true);
		expect(config.clip).toEqual({
			...DEFAULT_CLIP_LIMITS,
			allowPrivateHosts: [],
		});
	});

	test("reads every variable under its existing name", () => {
		const config = parse({
			DB_PATH: "/data/articles.sqlite3",
			AI_API_KEY: "sk-test",
			AI_ENDPOINT: "http://127.0.0.1:1/ai/v1",
			BASE_URL: "https://yazzy.example",
			CLIP_MAX_HTML_BYTES: "65536",
			CLIP_TIMEOUT_MS: "1000",
			CLIP_ALLOW_PRIVATE_HOSTS: "127.0.0.1, ::1,",
		});
		expect(config.dbPath).toBe("/data/articles.sqlite3");
		expect(config.aiApiKey.pipe(Option.map(Redacted.value))).toEqual(
			Option.some("sk-test"),
		);
		expect(config.aiEndpoint).toEqual(Option.some("http://127.0.0.1:1/ai/v1"));
		expect(config.baseUrl).toEqual(Option.some("https://yazzy.example"));
		expect(config.clip).toEqual({
			maxHtmlBytes: 65536,
			timeoutMs: 1000,
			allowPrivateHosts: ["127.0.0.1", "::1"],
		});
	});

	test("treats empty variables as unset", () => {
		const config = parse({ DB_PATH: "", AI_API_KEY: "", BASE_URL: " " });
		expect(config.dbPath).toBe(":memory:");
		expect(Option.isNone(config.aiApiKey)).toBe(true);
		expect(Option.isNone(config.baseUrl)).toBe(true);
	});

	test("falls back to the default for limits that aren't positive numbers", () => {
		for (const value of ["abc", "0", "-5", "Infinity"]) {
			const config = parse({
				CLIP_MAX_HTML_BYTES: value,
				CLIP_TIMEOUT_MS: value,
			});
			expect(config.clip.maxHtmlBytes).toBe(DEFAULT_CLIP_LIMITS.maxHtmlBytes);
			expect(config.clip.timeoutMs).toBe(DEFAULT_CLIP_LIMITS.timeoutMs);
		}
	});

	test("never shows the AI key when printed", () => {
		const config = parse({ AI_API_KEY: "sk-must-not-print" });
		expect(String(config.aiApiKey)).not.toContain("sk-must-not-print");
		expect(JSON.stringify(config)).not.toContain("sk-must-not-print");
	});
});
