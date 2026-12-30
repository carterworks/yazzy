/**
 * The app's services behind routes that go wrong outside their own request,
 * which none of yazzy's real routes can be made to do. telemetry.test.ts runs
 * this as its own process.
 */
import { BunDns, BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { AppLayer } from "../../src/app/AppLayer";
import { WideEvent } from "../../src/http/WideEvent";

const routeThat = (path: `/${string}`, misbehave: () => void) =>
	HttpRouter.add(
		"GET",
		path,
		Effect.sync(() => {
			misbehave();
			return HttpServerResponse.text("ok");
		}),
	);

const routes = Layer.mergeAll(
	routeThat("/ok", () => {}),
	routeThat("/reject", () => {
		void Promise.reject(
			new Error("stray https://example.test/x?token=hush-marker"),
		);
	}),
	routeThat("/crash", () => {
		setTimeout(() => {
			throw new Error("crashed");
		}, 0);
	}),
).pipe(Layer.provide(WideEvent.layer));

const server = BunHttpServer.layerServer({
	port: Number(process.env["PORT"]),
	hostname: "127.0.0.1",
});

BunRuntime.runMain(
	Layer.launch(
		HttpRouter.serve(routes, {
			disableLogger: true,
			disableListenLog: true,
		}).pipe(
			Layer.provide(server),
			Layer.provide(AppLayer),
			Layer.provide(
				Layer.mergeAll(BunHttpServer.layerHttpServices, BunDns.layer),
			),
		),
	),
);
