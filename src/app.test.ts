import { expect, spyOn, test } from "bun:test";
import { BunDns, BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Tracer } from "effect";
import * as HttpServer from "effect/http/HttpServer";
import { serveOn } from "./app";

test("the served app opens one server span per request, without its query", async () => {
	const spans: Tracer.NativeSpan[] = [];
	const tracer = Tracer.make({
		span(options) {
			const span = new Tracer.NativeSpan(options);
			spans.push(span);
			return span;
		},
	});
	const server = BunHttpServer.layerServer({ port: 0, hostname: "127.0.0.1" });
	const consoleSpy = spyOn(console, "log").mockImplementation(() => {});
	try {
		const status = await Effect.gen(function* () {
			const { address } = yield* HttpServer.HttpServer;
			const origin = HttpServer.formatAddress(address);
			return yield* Effect.promise(async () => {
				const response = await fetch(
					`${origin}/api/og?url=https://example.test/x&note=hush-marker`,
				);
				await response.text();
				return response.status;
			});
		}).pipe(
			Effect.provide(
				Layer.unwrap(
					Effect.map(Layer.build(server), (context) => {
						const shared = Layer.succeedContext(context);
						return Layer.merge(serveOn(shared), shared);
					}),
				).pipe(
					Layer.provide(
						Layer.mergeAll(
							BunHttpServer.layerHttpServices,
							BunDns.layer,
							Layer.succeed(Tracer.Tracer, tracer),
						),
					),
				),
			),
			Effect.scoped,
			Effect.runPromise,
		);

		expect(status).toBe(404);
		expect(
			spans.filter((span) => span.kind === "server").map((span) => span.name),
		).toEqual(["http.request"]);
		for (const span of spans) {
			expect(JSON.stringify([...span.attributes])).not.toContain("hush");
		}
	} finally {
		consoleSpy.mockRestore();
	}
});
