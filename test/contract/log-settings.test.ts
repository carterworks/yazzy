import { describe, expect, test } from "bun:test";
import {
	contractApp,
	firstAnswer,
	type LaunchedApp,
	type Line,
	waitFor,
} from "./harness";

const app = await contractApp();
const TIMEOUT_MS = 90_000;

const COUNT = "/api/article-count";

async function answer(launched: LaunchedApp, path: string): Promise<void> {
	const response = await firstAnswer(
		`http://127.0.0.1:${launched.port}${path}`,
		launched.exited,
	);
	await response.arrayBuffer();
}

const parsed = (launched: LaunchedApp): Line[] =>
	launched.output.map((line) => JSON.parse(line) as Line);

const settled = <T>(launched: LaunchedApp, find: () => T | undefined) =>
	waitFor(find, "the log line", 5000, () => launched.output.join("\n"));

/** Runs `body` against a copy of the app started with `env`. */
const withApp = (
	name: string,
	env: Record<string, string>,
	body: (launched: LaunchedApp) => Promise<void>,
) =>
	test.if(app.canLaunch)(
		name,
		async () => {
			const launched = app.launch(env);
			try {
				await body(launched);
			} finally {
				launched.stop();
			}
		},
		TIMEOUT_MS,
	);

describe("log settings", () => {
	withApp(
		"writes service.start once, first, and nothing but JSON lines",
		{},
		async (launched) => {
			await answer(launched, COUNT);
			await settled(launched, () =>
				launched.output.find((line) => line.includes('"http.request"')),
			);
			const events = parsed(launched).map((line) => line["event"]);
			expect(events[0]).toBe("service.start");
			expect(events.filter((name) => name === "service.start")).toHaveLength(1);
			expect(events).toContain("log");
		},
	);

	withApp(
		"LOG_LEVEL drops the lines below it",
		{ LOG_LEVEL: "ERROR" },
		async (launched) => {
			await answer(launched, COUNT);
			app.fixtures.route(
				"/log-settings/gone",
				() => new Response("gone", { status: 404 }),
			);
			await answer(launched, app.fixtures.clipPath("/log-settings/gone"));
			await settled(launched, () => launched.output[0]);
			expect(parsed(launched)).toHaveLength(1);
			expect(parsed(launched)[0]).toMatchObject({
				level: "error",
				event: "http.request",
				"http.response.status_code": 502,
			});
		},
	);

	withApp(
		"an unknown LOG_LEVEL means info",
		{ LOG_LEVEL: "loud" },
		async (launched) => {
			await answer(launched, COUNT);
			expect(parsed(launched)[0]).toMatchObject({
				event: "service.start",
				"log.level": "info",
			});
		},
	);

	withApp(
		"LOG_FORMAT=pretty writes readable lines",
		{ LOG_FORMAT: "pretty" },
		async (launched) => {
			await answer(launched, COUNT);
			const request = await settled(launched, () =>
				launched.output.find((line) => line.includes(COUNT)),
			);
			expect(request).toMatch(
				/^\d\d:\d\d:\d\d\.\d{3} INFO {2}GET \/api\/article-count 200 [\d.]+ms {2}request\.id="[\da-f]{16}" /,
			);
			expect(request).toContain('outcome="ok"');
		},
	);

	withApp(
		"NODE_ENV=development is pretty by default",
		{ NODE_ENV: "development", LOG_FORMAT: "" },
		async (launched) => {
			await answer(launched, COUNT);
			expect(launched.output[0]).toMatch(
				/^\d\d:\d\d:\d\d\.\d{3} INFO {2}service\.start {2}service\.name="yazzy"/,
			);
		},
	);

	withApp(
		"LOG_MEMORY_INTERVAL_MS sets how often memory is sampled",
		{ LOG_MEMORY_INTERVAL_MS: "200" },
		async (launched) => {
			const samples = () =>
				parsed(launched).filter((line) => line["event"] === "runtime.memory");
			await answer(launched, COUNT);
			await settled(launched, () => samples()[2]);
			const [first, second] = samples();
			expect(first?.["level"]).toBe("info");
			for (const field of [
				"memory.rss_mb",
				"memory.heap_used_mb",
				"memory.heap_total_mb",
				"memory.external_mb",
			]) {
				expect(typeof first?.[field]).toBe("number");
			}
			const time = (line: Line | undefined) => Date.parse(String(line?.["ts"]));
			const started = parsed(launched)[0];
			expect(time(first) - time(started)).toBeGreaterThanOrEqual(150);
			expect(time(second) - time(first)).toBeGreaterThanOrEqual(100);
		},
	);

	for (const value of ["0", "", "soon"]) {
		withApp(
			`LOG_MEMORY_INTERVAL_MS="${value}" turns memory samples off`,
			{ LOG_MEMORY_INTERVAL_MS: value },
			async (launched) => {
				await answer(launched, COUNT);
				await Bun.sleep(300);
				expect(launched.output.join("\n")).toContain("http.request");
				expect(launched.output.join("\n")).not.toContain("runtime.memory");
			},
		);
	}
});

describe("shutting down", () => {
	withApp(
		"SIGTERM ends the app promptly, memory sampler included",
		{ LOG_MEMORY_INTERVAL_MS: "60000" },
		async (launched) => {
			await answer(launched, COUNT);
			const asked = performance.now();
			launched.terminate();
			await launched.exited;
			expect(performance.now() - asked).toBeLessThan(5000);
		},
	);
});
