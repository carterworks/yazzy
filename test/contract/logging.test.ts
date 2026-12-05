import { describe, expect, test } from "bun:test";
import pkg from "../../package.json" with { type: "json" };
import { contractApp, SECRET_KEY, testWhen, waitFor } from "./harness";

const app = await contractApp();
const VERSION = pkg.version;
const HEX_ID = /^[0-9a-f]{16}$/;
const RESPONSE_TIME = /^\d+(\.\d+)?ms$/;

const logged = test.if(app.hasLogs);

function expectCommonHeaders(response: Response): string {
	const id = response.headers.get("x-request-id");
	expect(typeof id).toBe("string");
	expect(id).not.toBe("");
	expect(response.headers.get("x-yazzy-version")).toBe(VERSION);
	expect(response.headers.get("x-response-time")).toMatch(RESPONSE_TIME);
	return id as string;
}

function expectIsoTimestamp(value: unknown): void {
	expect(typeof value).toBe("string");
	expect(new Date(value as string).toISOString()).toBe(value as string);
}

describe("response headers", () => {
	test("carries the tracing headers on every kind of response", async () => {
		app.fixtures.route(
			"/logging/headers/error",
			() => new Response("gone", { status: 404 }),
		);

		const cases = [
			{ name: "home", path: "/", status: 200 },
			{
				name: "clip page",
				path: app.fixtures.clipPath("/logging/headers/clip"),
				status: 200,
			},
			{
				name: "error page",
				path: app.fixtures.clipPath("/logging/headers/error"),
				status: 502,
			},
			{ name: "API text", path: "/api/article-count", status: 200 },
			{ name: "db dump", path: "/api/db-dump", status: 200 },
			{ name: "OG image", path: "/api/og", status: 400 },
		];

		for (const testCase of cases) {
			const exchange = await app.request(testCase.path);
			expect(exchange.response.status).toBe(testCase.status);
			expectCommonHeaders(exchange.response);
		}
	});
});

describe("request ids", () => {
	logged(
		"generates a unique 16-character lowercase hex id per request",
		async () => {
			const ids = new Set<string>();
			for (let i = 0; i < 8; i += 1) {
				const exchange = await app.requestWithEvent("/api/article-count");
				const id = exchange.id as string;
				expect(id).toMatch(HEX_ID);
				expect(exchange.event["request.id"]).toBe(id);
				expect(exchange.event["trace.id"]).toBeUndefined();
				ids.add(id);
			}
			expect(ids.size).toBe(8);
		},
	);

	logged("echoes a valid incoming request id", async () => {
		const exchange = await app.requestWithEvent("/", {
			headers: { "x-request-id": "edge-proxy-42" },
		});
		expect(exchange.response.headers.get("x-request-id")).toBe("edge-proxy-42");
		expect(exchange.event["request.id"]).toBe("edge-proxy-42");
		expect(exchange.event["trace.id"]).toBeUndefined();
	});

	logged("replaces an invalid incoming request id", async () => {
		const tooLong = "a".repeat(65);
		const withSpace = "bad id<with space";

		for (const incoming of [tooLong, withSpace]) {
			const exchange = await app.requestWithEvent("/api/article-count", {
				headers: { "x-request-id": incoming },
			});
			const id = exchange.response.headers.get("x-request-id") as string;
			expect(id).not.toBe(incoming);
			expect(id).toMatch(HEX_ID);
			expect(exchange.event["request.id"]).toBe(id);
		}
	});

	logged("uses a valid W3C traceparent as the request id", async () => {
		const traceId = "0123456789abcdef0123456789abcdef";
		const traceparent = `00-${traceId}-0123456789abcdef-01`;

		const exchange = await app.requestWithEvent("/api/article-count", {
			headers: { traceparent },
		});
		expect(exchange.response.headers.get("x-request-id")).toBe(traceId);
		expect(exchange.event["request.id"]).toBe(traceId);
		expect(exchange.event["trace.id"]).toBe(traceId);
	});

	logged("ignores an all-zero traceparent trace id", async () => {
		const traceId = "0".repeat(32);
		const exchange = await app.requestWithEvent("/api/article-count", {
			headers: { traceparent: `00-${traceId}-0123456789abcdef-01` },
		});
		const id = exchange.response.headers.get("x-request-id") as string;
		expect(id).not.toBe(traceId);
		expect(id).toMatch(HEX_ID);
		expect(exchange.event["request.id"]).toBe(id);
		expect(exchange.event["trace.id"]).toBeUndefined();
	});

	logged(
		"keeps a valid request id and records the trace id together",
		async () => {
			const traceId = "fedcba9876543210fedcba9876543210";
			const exchange = await app.requestWithEvent("/api/article-count", {
				headers: {
					"x-request-id": "edge-proxy-43",
					traceparent: `00-${traceId}-0123456789abcdef-01`,
				},
			});
			expect(exchange.response.headers.get("x-request-id")).toBe(
				"edge-proxy-43",
			);
			expect(exchange.event["request.id"]).toBe("edge-proxy-43");
			expect(exchange.event["trace.id"]).toBe(traceId);
		},
	);
});

describe("wide events", () => {
	logged("pins the http.route of every route", async () => {
		const cases = [
			{ path: "/", route: "/", status: 200 },
			{ path: "/api/article-count", route: "/api/article-count", status: 200 },
			{ path: "/api/db-dump", route: "/api/db-dump", status: 200 },
			{ path: "/api/og", route: "/api/og", status: 400 },
			{ path: "/error", route: "/error", status: 200 },
			{ path: "/ui", route: "/ui", status: 200 },
		];

		for (const testCase of cases) {
			const exchange = await app.requestWithEvent(testCase.path);
			expect(exchange.response.status).toBe(testCase.status);
			expect(exchange.event["http.route"]).toBe(testCase.route);
		}
	});

	logged("records the wide event of a first clip", async () => {
		const fixturePath = "/logging/first-clip";
		const path = app.fixtures.clipPath(fixturePath);
		const userAgent = "logging-contract-agent/1.0";

		const exchange = await app.requestWithEvent(path, {
			headers: { "user-agent": userAgent },
		});
		const event = exchange.event;

		expect(exchange.response.status).toBe(200);
		expectIsoTimestamp(event["ts"]);
		expect(event).toMatchObject({
			level: "info",
			event: "http.request",
			outcome: "ok",
			"service.name": "yazzy",
			"service.version": VERSION,
			"request.id": exchange.id,
			"http.request.method": "GET",
			"url.path": path,
			"user_agent.original": userAgent,
			"http.response.status_code": 200,
			"http.response.body_bytes": exchange.body.byteLength,
			"cache.hit": false,
			"clip.host": new URL(app.fixtures.origin).hostname,
			"clip.content_type": "text/html",
		});

		for (const field of [
			"duration_ms",
			"memory.rss_mb",
			"clip.html_bytes",
			"clip.markdown_chars",
			"clip.fetch_ms",
			"clip.parse_ms",
			"clip.extract_ms",
			"clip.markdown_ms",
			"cache.lookup_ms",
			"cache.insert_ms",
		]) {
			expect(typeof event[field]).toBe("number");
		}
		// The route is a low-cardinality pattern, never the clipped URL itself.
		expect(typeof event["http.route"]).toBe("string");
		expect(event["http.route"]).not.toContain("127.0.0.1");
		expect(Number(event["clip.html_bytes"])).toBeGreaterThan(0);
		expect(Number(event["clip.markdown_chars"])).toBeGreaterThan(0);
	});

	logged("serves a repeat clip from cache without upstream work", async () => {
		const fixturePath = "/logging/cache-hit";
		const path = app.fixtures.clipPath(fixturePath);
		const upstreamRequests = () =>
			app.fixtures.requests.filter(
				(request) => new URL(request.url).pathname === fixturePath,
			).length;
		const before = upstreamRequests();

		const first = await app.requestWithEvent(path);
		const second = await app.requestWithEvent(path);

		expect(first.event["cache.hit"]).toBe(false);
		expect(second.event["cache.hit"]).toBe(true);
		expect(second.event["clip.fetch_ms"]).toBeUndefined();
		expect(second.event["cache.insert_ms"]).toBeUndefined();
		expect(typeof second.event["cache.lookup_ms"]).toBe("number");
		expect(upstreamRequests() - before).toBe(1);
	});

	logged("truncates a long user agent to 256 characters", async () => {
		const longAgent = "y".repeat(300);
		const long = await app.requestWithEvent("/api/article-count", {
			headers: { "user-agent": longAgent },
		});
		expect(long.event["user_agent.original"]).toBe(longAgent.slice(0, 256));

		const shortAgent = "logging-contract-agent/2.0";
		const short = await app.requestWithEvent("/api/article-count", {
			headers: { "user-agent": shortAgent },
		});
		expect(short.event["user_agent.original"]).toBe(shortAgent);
	});

	logged("logs an upstream 404 as an error event", async () => {
		app.fixtures.route(
			"/logging/upstream-404",
			() => new Response("gone", { status: 404 }),
		);
		const exchange = await app.requestWithEvent(
			app.fixtures.clipPath("/logging/upstream-404"),
		);

		expect(exchange.response.status).toBe(502);
		expect(exchange.event).toMatchObject({
			level: "error",
			outcome: "error",
			"http.response.status_code": 502,
			"error.type": "UpstreamHttpError",
		});
		expect(typeof exchange.event["error.message"]).toBe("string");
		expect(typeof exchange.event["error.stack"]).toBe("string");
		expect(exchange.event["http.response.body_bytes"]).toBe(
			exchange.body.byteLength,
		);
	});

	async function expectJsonOnlyOutput(): Promise<void> {
		const nonEmpty = () =>
			app.output.split("\n").filter((line) => line.trim() !== "");
		for (const line of nonEmpty()) {
			let parsed: Record<string, unknown>;
			try {
				parsed = JSON.parse(line) as Record<string, unknown>;
			} catch {
				continue;
			}
			expect(typeof parsed["ts"]).toBe("string");
			expect(typeof parsed["level"]).toBe("string");
		}

		// Startup may print a plain-text banner; once serving, stdout is JSON only.
		const before = nonEmpty().length;
		await app.requestWithEvent("/");
		await app.requestWithEvent(app.fixtures.clipPath("/logging/json-only"));
		await app.requestWithEvent("/api/og");
		for (const line of nonEmpty().slice(before)) {
			expect(() => JSON.parse(line)).not.toThrow();
		}
	}

	testWhen(
		app.target !== "url",
		"logs service.start, and only JSON lines once serving",
		"the app was already serving, so its service.start line was written before the suite started",
		async () => {
			const start = await waitFor(
				() => app.lines.find((line) => line["event"] === "service.start"),
				"the service.start event",
				5000,
				() => app.output,
			);

			expectIsoTimestamp(start["ts"]);
			expect(start).toMatchObject({
				level: "info",
				"service.name": "yazzy",
				"service.version": VERSION,
				"log.level": "info",
			});
			expect(typeof start["process.runtime.name"]).toBe("string");
			expect(String(start["process.runtime.name"]).length).toBeGreaterThan(0);
			expect(typeof start["process.runtime.version"]).toBe("string");
			expect(String(start["process.runtime.version"]).length).toBeGreaterThan(
				0,
			);

			await expectJsonOnlyOutput();
		},
	);

	if (app.target === "url") {
		logged("only appends JSON lines once serving", expectJsonOnlyOutput);
	}
});

describe("privacy", () => {
	logged("does not log query strings for a successful clip", async () => {
		const marker = "query-secret-value-success";
		const path = app.fixtures.clipPath(
			"/logging/signed",
			`?sig=${marker}&token=abc`,
		);
		const exchange = await app.requestWithEvent(path);

		expect(exchange.response.status).toBe(200);
		expect(exchange.event["url.path"]).toBe(
			app.fixtures.clipPath("/logging/signed"),
		);
		expect(exchange.event["url.path"] as string).not.toContain("?");
		expect(JSON.stringify(exchange.event)).not.toContain(marker);
		expect(app.output).not.toContain(marker);
	});

	logged("does not log query strings for a failed clip", async () => {
		const marker = "query-secret-value-failure";
		app.fixtures.route(
			"/logging/signed-404",
			() => new Response("gone", { status: 404 }),
		);
		const exchange = await app.requestWithEvent(
			app.fixtures.clipPath("/logging/signed-404", `?sig=${marker}&token=abc`),
		);

		expect(exchange.response.status).toBe(502);
		expect(exchange.event["url.path"] as string).not.toContain("?");
		expect(app.output).not.toContain(marker);
	});

	test.if(app.hasLogs && app.hasBrowser)(
		"logs the AI summary request on its own without leaking the API key",
		async () => {
			const path = app.fixtures.clipPath("/logging/summary");
			const linesBefore = app.lines.length;
			await app.render(path);
			const summaryEvent = await waitFor(
				() =>
					app.lines
						.slice(linesBefore)
						.find(
							(line) =>
								line["event"] === "http.request" &&
								line["ai.model_requested"] !== undefined,
						),
				"the wide event of the AI summary request",
				5000,
				() => app.output,
			);
			const pageEvent = app.lines
				.slice(linesBefore)
				.find(
					(line) =>
						line["event"] === "http.request" && line["url.path"] === path,
				);

			expect(pageEvent).toBeDefined();
			expect(summaryEvent["request.id"]).not.toBe(pageEvent?.["request.id"]);
			expect(summaryEvent).toMatchObject({
				"http.response.status_code": 200,
				level: "warn",
				outcome: "error",
			});
			expect(typeof summaryEvent["ai.model_requested"]).toBe("string");
			expect(typeof summaryEvent["ai.completion_ms"]).toBe("number");
			expect(typeof summaryEvent["error.type"]).toBe("string");
			expect(app.output).not.toContain(SECRET_KEY);
		},
		30_000,
	);
});
