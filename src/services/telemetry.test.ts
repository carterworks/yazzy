import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Cause, Effect, Layer, Stream } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { WideEvent } from "../http/WideEvent";
import {
	CurrentRequest,
	event,
	facet,
	log,
	type RequestEvent,
	Telemetry,
} from "./telemetry";

type Line = Record<string, unknown>;

let lines: Line[] = [];
let consoleSpy: ReturnType<typeof spyOn>;
let disposers: Array<() => Promise<void>> = [];

beforeEach(() => {
	lines = [];
	disposers = [];
	consoleSpy = spyOn(console, "log").mockImplementation((value: unknown) => {
		lines.push(JSON.parse(String(value)));
	});
});

afterEach(async () => {
	consoleSpy.mockRestore();
	await Promise.all(disposers.splice(0).map((dispose) => dispose()));
});

const withTelemetry = <A, E>(effect: Effect.Effect<A, E, Telemetry>) =>
	Effect.runPromise(Effect.provide(effect, Telemetry.layer));

const beginRequest = (path: string) =>
	Telemetry.use((telemetry) =>
		telemetry.beginRequest({
			method: "GET",
			path,
			route: path,
			header: () => undefined,
		}),
	);

const requestEvents = () => lines.filter((l) => l["event"] === "http.request");

function serve(
	handler: Effect.Effect<
		HttpServerResponse.HttpServerResponse,
		never,
		Telemetry
	>,
	init: {
		url?: string;
		headers?: Record<string, string>;
		route?: `/${string}` | "*";
		signal?: AbortSignal;
	} = {},
) {
	const web = HttpRouter.toWebHandler(
		HttpRouter.add("GET", init.route ?? "/some/:path", handler).pipe(
			Layer.provide(WideEvent.layer),
			Layer.provideMerge(Telemetry.layer),
		),
		{ disableLogger: true },
	);
	disposers.push(web.dispose);
	return web.handler(
		new Request(init.url ?? "http://localhost/some/path", {
			headers: init.headers,
			signal: init.signal,
		}),
	);
}

function slowBody(chunks: string[], delayMs: number) {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = chunks.shift();
			if (chunk === undefined) {
				await Bun.sleep(delayMs);
				controller.close();
				return;
			}
			controller.enqueue(encoder.encode(chunk));
		},
	});
}

function streaming(chunks: string[], delayMs: number) {
	return HttpServerResponse.stream(
		Stream.fromReadableStream({
			evaluate: () => slowBody(chunks, delayMs),
			onError: (error) => error,
		}),
	);
}

class UpstreamBrokeError extends Error {
	override name = "UpstreamBrokeError";
}

describe("request events", () => {
	test("emits one event only after the body has been fully read", async () => {
		const response = await serve(
			Effect.succeed(streaming(["hello ", "world"], 30)),
		);
		expect(requestEvents()).toHaveLength(0);

		const body = await response.text();
		await Bun.sleep(0);

		const events = requestEvents();
		expect(events).toHaveLength(1);
		const [e] = events;
		expect(e).toMatchObject({
			level: "info",
			outcome: "ok",
			"service.name": "yazzy",
			"http.request.method": "GET",
			"http.route": "/some/:path",
			"url.path": "/some/path",
			"http.response.status_code": 200,
			"http.response.body_bytes": new TextEncoder().encode(body).byteLength,
		});
		expect(e?.["duration_ms"]).toBeGreaterThanOrEqual(30);
		expect(typeof e?.["memory.rss_mb"]).toBe("number");
		expect(typeof e?.["ts"]).toBe("string");
	});

	test("request id is returned in the X-Request-Id header and logged", async () => {
		const response = await serve(Effect.succeed(HttpServerResponse.text("ok")));
		await response.text();
		const id = response.headers.get("x-request-id");
		expect(id).toBeTruthy();
		expect(requestEvents()[0]?.["request.id"]).toBe(id);
	});

	test("never logs query strings", async () => {
		const response = await serve(
			Effect.succeed(HttpServerResponse.text("ok")),
			{
				url: "http://localhost/some/https://example.com/post?token=secret",
				route: "/some/*",
			},
		);
		await response.text();
		expect(requestEvents()[0]?.["url.path"]).toBe(
			"/some/https://example.com/post",
		);
		expect(JSON.stringify(lines)).not.toContain("secret");
	});

	test("emits immediately for responses without a body", async () => {
		await serve(Effect.succeed(HttpServerResponse.empty({ status: 204 })));
		expect(requestEvents()).toHaveLength(1);
		expect(requestEvents()[0]?.["http.response.status_code"]).toBe(204);
	});

	test("a client disconnect still produces exactly one event", async () => {
		const response = await serve(
			Effect.succeed(streaming(["a", "b", "c"], 1000)),
		);
		const reader = response.body?.getReader();
		await reader?.read();
		await reader?.cancel();
		await Bun.sleep(0);
		expect(requestEvents()).toHaveLength(1);
		expect(requestEvents()[0]?.["outcome"]).toBe("aborted");
	});
});

test("a client that hangs up before the answer is logged as 499", async () => {
	const client = new AbortController();
	const answer = serve(Effect.never, { signal: client.signal });
	await Bun.sleep(10);
	client.abort();
	await answer.catch(() => undefined);
	await Bun.sleep(10);
	expect(requestEvents()).toHaveLength(1);
	expect(requestEvents()[0]).toMatchObject({
		level: "info",
		outcome: "aborted",
		"http.response.status_code": 499,
	});
});

describe("request ids", () => {
	test("reuses a well-formed incoming x-request-id", async () => {
		const response = await serve(
			Effect.succeed(HttpServerResponse.text("ok")),
			{
				headers: { "x-request-id": "proxy-abc-123" },
			},
		);
		await response.text();
		expect(response.headers.get("x-request-id")).toBe("proxy-abc-123");
		expect(requestEvents()[0]?.["request.id"]).toBe("proxy-abc-123");
	});

	test("replaces junk or overlong incoming ids", async () => {
		for (const junk of ["x".repeat(200), "has spaces", "<script>"]) {
			const response = await serve(
				Effect.succeed(HttpServerResponse.text("ok")),
				{ headers: { "x-request-id": junk } },
			);
			await response.text();
			expect(response.headers.get("x-request-id")).not.toBe(junk);
		}
	});

	test("uses the trace id from a W3C traceparent header", async () => {
		const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
		const response = await serve(
			Effect.succeed(HttpServerResponse.text("ok")),
			{
				headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
			},
		);
		await response.text();
		expect(requestEvents()[0]?.["request.id"]).toBe(traceId);
		expect(requestEvents()[0]?.["trace.id"]).toBe(traceId);
	});
});

describe("facets", () => {
	type WidgetFields = { color: string; size: number; shiny: boolean };
	const widget = facet<WidgetFields>("widget");

	test("namespaces fields and step timings under the facet name", async () => {
		const response = await serve(
			Effect.gen(function* () {
				widget.set({ color: "red", size: 3 });
				widget.set({ shiny: true });
				const value = yield* Effect.sleep("5 millis").pipe(
					Effect.as(42),
					widget.timed("polish"),
				);
				expect(value).toBe(42);
				return HttpServerResponse.text("ok");
			}),
		);
		await response.text();
		const e = requestEvents()[0];
		expect(e).toMatchObject({
			"widget.color": "red",
			"widget.size": 3,
			"widget.shiny": true,
		});
		expect(e?.["widget.polish_ms"]).toBeGreaterThanOrEqual(4);
	});

	test("times effects however they end, interruption included", async () => {
		const response = await serve(
			Effect.gen(function* () {
				yield* Effect.sleep("5 millis").pipe(
					widget.timed("ok"),
					widget.timed("ok"),
				);
				yield* Effect.exit(
					Effect.sleep("5 millis").pipe(
						Effect.andThen(Effect.fail("no")),
						widget.timed("failed"),
					),
				);
				yield* Effect.never.pipe(
					widget.timed("interrupted"),
					Effect.timeout("5 millis"),
					Effect.ignore,
				);
				return HttpServerResponse.text("ok");
			}),
		);
		await response.text();
		const e = requestEvents()[0];
		expect(e?.["widget.ok_ms"]).toBeGreaterThanOrEqual(8);
		expect(e?.["widget.failed_ms"]).toBeGreaterThanOrEqual(4);
		expect(e?.["widget.interrupted_ms"]).toBeGreaterThanOrEqual(4);
	});

	test("concurrent effects record into their own request", async () => {
		const work = (color: string, request: RequestEvent) =>
			Effect.gen(function* () {
				yield* Effect.sleep(5).pipe(widget.timed("dry"));
				widget.set({ color });
				event.error(new Error(color));
			}).pipe(Effect.provideService(CurrentRequest, request.state));

		await withTelemetry(
			Effect.gen(function* () {
				const first = yield* beginRequest("/first");
				const second = yield* beginRequest("/second");
				yield* Effect.all([work("green", first), work("blue", second)], {
					concurrency: "unbounded",
				});
				yield* first.finish(200, 0);
				yield* second.finish(200, 0);
			}),
		);

		const [a, b] = requestEvents();
		expect(a).toMatchObject({
			"url.path": "/first",
			"widget.color": "green",
			"error.message": "green",
		});
		expect(b).toMatchObject({
			"url.path": "/second",
			"widget.color": "blue",
			"error.message": "blue",
		});
		expect(a?.["widget.dry_ms"]).toBeGreaterThanOrEqual(4);
		expect(b?.["widget.dry_ms"]).toBeGreaterThanOrEqual(4);
	});

	test("work done after the event was written is ignored", async () => {
		await withTelemetry(
			Effect.gen(function* () {
				const request = yield* beginRequest("/late");
				yield* request.finish(200, 0);
				yield* Effect.sync(() => widget.set({ color: "late" })).pipe(
					Effect.provideService(CurrentRequest, request.state),
				);
				yield* request.finish(500, 0);
			}),
		);

		const events = requestEvents().filter((l) => l["url.path"] === "/late");
		expect(events).toHaveLength(1);
		expect(events[0]?.["widget.color"]).toBeUndefined();
	});

	test("outside a request, facets and events do nothing", async () => {
		expect(() => widget.set({ color: "blue" })).not.toThrow();
		expect(
			await Effect.runPromise(
				Effect.succeed("still runs").pipe(widget.timed("polish")),
			),
		).toBe("still runs");
		expect(() => event.error(new Error("x"))).not.toThrow();
		expect(event.id()).toBeUndefined();
		expect(lines).toHaveLength(0);
	});

	test("refuses facet names that would collide with built-in fields", () => {
		for (const reserved of ["http", "error", "memory", "request", "url"]) {
			expect(() => facet(reserved)).toThrow();
		}
	});
});

describe("errors", () => {
	test("a throwing handler still produces one event, then answers 500", async () => {
		const cause = new TypeError("connection refused");
		const failure = new UpstreamBrokeError("could not fetch", { cause });
		const response = await serve(
			Effect.sync((): HttpServerResponse.HttpServerResponse => {
				throw failure;
			}),
		);
		expect(response.status).toBe(500);
		await response.text();

		const events = requestEvents();
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			level: "error",
			outcome: "error",
			"http.response.status_code": 500,
			"error.type": "UpstreamBrokeError",
			"error.message": "could not fetch",
			"error.causes": [{ type: "TypeError", message: "connection refused" }],
		});
		expect(String(events[0]?.["error.stack"])).toContain("UpstreamBrokeError");
	});

	test("recorded errors on a 4xx response are warnings, on a 5xx are errors", async () => {
		for (const [status, level] of [
			[422, "warn"],
			[502, "error"],
		] as const) {
			lines = [];
			const response = await serve(
				Effect.sync(() => {
					event.error(new UpstreamBrokeError("bad"));
					return HttpServerResponse.text("bad", { status });
				}),
			);
			await response.text();
			expect(requestEvents()[0]).toMatchObject({
				level,
				outcome: "error",
				"error.type": "UpstreamBrokeError",
			});
		}
	});

	test("query strings in error messages, stacks and causes are redacted", async () => {
		const cause = new Error("GET https://a.test/x?token=cause-secret failed");
		const response = await serve(
			Effect.sync(() => {
				event.error(
					new UpstreamBrokeError(
						"Failed to fetch https://a.test/page?sig=message-secret&b=2#top: 404",
						{ cause },
					),
				);
				return HttpServerResponse.text("bad", { status: 502 });
			}),
		);
		await response.text();
		const logged = JSON.stringify(requestEvents()[0]);
		for (const secret of ["message-secret", "cause-secret", "b=2"]) {
			expect(logged).not.toContain(secret);
		}
		expect(requestEvents()[0]?.["error.message"]).toBe(
			"Failed to fetch https://a.test/page?[redacted]#top: 404",
		);
		expect(String(requestEvents()[0]?.["error.stack"])).toContain(
			"https://a.test/page?[redacted]#top",
		);
	});

	test("non-Error throwables are still described", async () => {
		const response = await serve(
			Effect.sync(() => {
				event.error("plain string failure");
				return HttpServerResponse.text("ok", { status: 500 });
			}),
		);
		await response.text();
		expect(requestEvents()[0]).toMatchObject({
			"error.type": "string",
			"error.message": "plain string failure",
		});
	});

	test("an error that can't be described never fails the request", async () => {
		const response = await serve(
			Effect.sync(() => {
				event.error(Object.create(null));
				return HttpServerResponse.text("still fine");
			}),
		);
		expect(await response.text()).toBe("still fine");
	});

	test("a broken log sink never fails the request", async () => {
		consoleSpy.mockImplementation(() => {
			throw new Error("stdout is gone");
		});
		const response = await serve(
			Effect.succeed(HttpServerResponse.text("still fine")),
		);
		expect(await response.text()).toBe("still fine");
	});
});

describe("log lines", () => {
	test("carry the request id when written during a request", async () => {
		let id: string | undefined;
		const response = await serve(
			Effect.gen(function* () {
				id = event.id();
				yield* log.warn("cache miss storm", { count: 3 });
				return HttpServerResponse.text("ok");
			}),
		);
		await response.text();
		const line = lines.find((l) => l["msg"] === "cache miss storm");
		expect(line).toMatchObject({
			level: "warn",
			event: "log",
			"request.id": id,
			count: 3,
		});
	});

	test("debug lines are dropped at the default level", async () => {
		await withTelemetry(
			Effect.andThen(log.debug("noisy detail"), log.info("useful detail")),
		);
		expect(
			lines.filter((l) => l["event"] === "log").map((l) => l["msg"]),
		).toEqual(["useful detail"]);
	});

	test("Effect's own logs are lines of the same shape", async () => {
		const response = await serve(
			Effect.logWarning(
				"Retrying https://a.test/x?token=hush-marker",
				Cause.fail(new UpstreamBrokeError("refused")),
			).pipe(
				Effect.annotateLogs({ module: "exporter", level: "shadowed" }),
				Effect.as(HttpServerResponse.text("ok")),
			),
			{ headers: { "x-request-id": "effect-log" } },
		);
		await response.text();
		expect(lines.filter((l) => l["event"] === "log")).toEqual([
			expect.objectContaining({
				level: "warn",
				msg: "Retrying https://a.test/x?[redacted]",
				"request.id": "effect-log",
				module: "exporter",
				"error.type": "UpstreamBrokeError",
			}),
		]);
	});
});
