import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { BunDns, BunHttpServer } from "@effect/platform-bun";
import { ConfigProvider, Context, Layer, Tracer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { version } from "../../package.json" with { type: "json" };
import { AppLayer } from "../app/AppLayer";
import { DumpBusy, FreeSpaceUnknown, NotEnoughSpace } from "../db/snapshot";
import { dumpRefusal } from "./api";
import { HttpApp } from "./HttpApp";

const webHandler = <A>(extra: Layer.Layer<A> = Layer.empty as Layer.Layer<A>) =>
	HttpRouter.toWebHandler(
		HttpApp.pipe(
			Layer.provideMerge(AppLayer),
			Layer.provideMerge(
				Layer.mergeAll(BunHttpServer.layerHttpServices, BunDns.layer),
			),
			Layer.provideMerge(extra),
		),
		{ disableLogger: true },
	);

const app = webHandler();
afterAll(() => app.dispose());

type Line = Record<string, unknown>;

let lines: Line[] = [];
let consoleSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
	lines = [];
	consoleSpy = spyOn(console, "log").mockImplementation((value: unknown) => {
		lines.push(JSON.parse(String(value)));
	});
});

afterEach(() => {
	consoleSpy.mockRestore();
});

const requestEvents = () => lines.filter((l) => l["event"] === "http.request");

const get = (path: string, headers?: Record<string, string>) =>
	app.handler(new Request(`http://localhost${path}`, { headers }));

describe("the Effect router", () => {
	test("answers with the common headers and writes one wide event", async () => {
		const response = await get("/api/article-count", {
			"user-agent": "router-test/1.0",
		});
		const body = await response.text();

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("text/plain");
		expect(Number.parseInt(body, 10)).toBeGreaterThanOrEqual(0);
		expect(response.headers.get("x-yazzy-version")).toBe(version);
		expect(response.headers.get("x-response-time")).toMatch(/^\d+(\.\d+)?ms$/);
		const id = response.headers.get("x-request-id");
		expect(id).toMatch(/^[\da-f]{16}$/);

		expect(requestEvents()).toHaveLength(1);
		expect(requestEvents()[0]).toMatchObject({
			level: "info",
			outcome: "ok",
			"request.id": id,
			"http.request.method": "GET",
			"http.route": "/api/article-count",
			"url.path": "/api/article-count",
			"user_agent.original": "router-test/1.0",
			"http.response.status_code": 200,
			"http.response.body_bytes": body.length,
		});
	});

	test("redirects /api/clip without logging the query string", async () => {
		const marker = "router-secret-marker";
		const response = await get(
			`/api/clip?url=${encodeURIComponent(`https://example.test/a?sig=${marker}`)}`,
		);

		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(
			`/https://example.test/a?sig=${marker}`,
		);
		expect(requestEvents()[0]?.["url.path"]).toBe("/api/clip");
		expect(JSON.stringify(lines)).not.toContain(marker);
	});

	test("records cache facets from the store on the route's fiber", async () => {
		const response = await get(
			`/api/og?url=${encodeURIComponent("https://example.test/never")}`,
		);

		expect(response.status).toBe(404);
		expect(await response.text()).toBe("Article not found");
		const [event] = requestEvents();
		expect(event).toMatchObject({ "cache.hit": false, outcome: "ok" });
		expect(typeof event?.["cache.lookup_ms"]).toBe("number");
	});

	test("sends the db-dump with its length and records the snapshot", async () => {
		const response = await get("/api/db-dump");
		expect(response.status).toBe(200);
		const body = new Uint8Array(await response.arrayBuffer());
		expect(Number(response.headers.get("content-length"))).toBe(
			body.byteLength,
		);
		expect(new TextDecoder().decode(body.slice(0, 15))).toBe("SQLite format 3");
		const [event] = requestEvents();
		expect(event).toMatchObject({
			outcome: "ok",
			"http.route": "/api/db-dump",
			"http.response.body_bytes": body.byteLength,
			"dump.bytes": body.byteLength,
			"dump.source": "memory",
		});
		expect(typeof event?.["dump.snapshot_ms"]).toBe("number");
	});

	test("maps a refused dump to 503 or 507 with a clear reason", async () => {
		const web = (response: HttpServerResponse.HttpServerResponse) =>
			HttpServerResponse.toWeb(response, { context: Context.empty() });

		const busy = web(dumpRefusal(new DumpBusy()));
		expect(busy.status).toBe(503);
		expect(busy.headers.get("retry-after")).toBe("5");

		const full = web(
			dumpRefusal(new NotEnoughSpace({ available: 100, needed: 200 })),
		);
		expect(full.status).toBe(507);
		expect(await full.text()).toContain("Not enough free space");

		const unknown = web(dumpRefusal(new FreeSpaceUnknown()));
		expect(unknown.status).toBe(507);
		expect(await unknown.text()).toContain("could not be determined");
	});
});

describe("request spans", () => {
	test("open http.request under the caller's trace, with phase spans and no query", async () => {
		const spans: Tracer.NativeSpan[] = [];
		const tracer = Tracer.make({
			span(options) {
				const span = new Tracer.NativeSpan(options);
				spans.push(span);
				return span;
			},
		});
		const web = webHandler(Layer.succeed(Tracer.Tracer, tracer));
		try {
			const traceId = "0123456789abcdef0123456789abcdef";
			const response = await web.handler(
				new Request(
					`http://localhost/api/og?url=${encodeURIComponent("https://example.test/x")}&note=hush-marker`,
					{ headers: { traceparent: `00-${traceId}-0123456789abcdef-01` } },
				),
			);
			await response.text();

			const root = spans.find((span) => span.name === "http.request");
			expect(root?.traceId).toBe(traceId);
			expect(root?.kind).toBe("server");
			expect(root?.attributes.get("http.route")).toBe("/api/og");
			expect(root?.attributes.get("http.response.status_code")).toBe(404);
			expect(spans.map((span) => span.name)).toContain("cache.lookup");
			for (const span of spans) {
				expect(span.attributes.has("url.query")).toBe(false);
				expect(JSON.stringify([...span.attributes])).not.toContain("hush");
			}
		} finally {
			await web.dispose();
		}
	});
});

describe("OTLP export", () => {
	/** What a collector receives for one request with `exporters` turned on. */
	async function exported(
		exporters: Record<string, string>,
		traceId: string,
		status = 200,
	) {
		const received: { path: string; body: string }[] = [];
		const collector = Bun.serve({
			port: 0,
			async fetch(request) {
				received.push({
					path: new URL(request.url).pathname,
					body: await request.text(),
				});
				return Response.json({}, { status });
			},
		});
		const otel = ConfigProvider.layerAdd(
			ConfigProvider.fromEnv({
				env: {
					OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector.port}`,
					...exporters,
				},
			}),
			{ asPrimary: true },
		);
		const web = webHandler(otel);
		try {
			const response = await web.handler(
				new Request("http://localhost/api/article-count", {
					headers: { traceparent: `00-${traceId}-0123456789abcdef-01` },
				}),
			);
			await response.text();
		} finally {
			await web.dispose();
			await collector.stop();
		}
		return (path: string) =>
			received.filter((sent) => sent.path === path).map(({ body }) => body);
	}

	test("sends the request's spans to the configured collector", async () => {
		const traceId = "fedcba9876543210fedcba9876543210";
		const sent = await exported({ OTEL_TRACES_EXPORTER: "otlp" }, traceId);

		const traces = sent("/v1/traces").join("\n");
		expect(traces).toContain('"http.request"');
		expect(traces).toContain(traceId);
	});

	test("keeps yazzy's own log lines out of exported logs and spans", async () => {
		const sent = await exported(
			{ OTEL_TRACES_EXPORTER: "otlp", OTEL_LOGS_EXPORTER: "otlp" },
			"fedcba9876543210fedcba9876543211",
		);

		expect(requestEvents()).toHaveLength(1);
		expect(sent("/v1/logs")).toEqual([]);
		const events = sent("/v1/traces")
			.flatMap((body) => JSON.parse(body).resourceSpans)
			.flatMap((resource) => resource.scopeSpans)
			.flatMap((scope) => scope.spans)
			.flatMap((span) => span.events);
		expect(events).toEqual([]);
	});

	test("reports a collector that refuses as one JSON line", async () => {
		await exported(
			{ OTEL_TRACES_EXPORTER: "otlp", OTEL_LOGS_EXPORTER: "otlp" },
			"fedcba9876543210fedcba9876543212",
			400,
		);

		expect(lines.filter((line) => line["level"] === "warn")).toEqual([
			expect.objectContaining({
				event: "log",
				msg: "Disabling exporter for 60 seconds",
				module: "OtlpTracer",
			}),
		]);
	});
});
