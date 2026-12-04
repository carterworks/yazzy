import { BunDns, BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { listenOn, serveOn } from "./app";
import { SvgRasterizer } from "./services/og-image";

const listen = Layer.unwrap(
	Effect.map(listenOn, ({ port, host }) =>
		BunHttpServer.layerServer({ port, hostname: host }),
	),
);

BunRuntime.runMain(
	Layer.launch(
		serveOn(listen).pipe(
			Layer.provide(SvgRasterizer.nativeOrWasm),
			Layer.provide(
				Layer.mergeAll(BunHttpServer.layerHttpServices, BunDns.layer),
			),
		),
	),
);
