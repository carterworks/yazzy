import { createServer } from "node:http";
import { NodeDns, NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { listenOn, serveOn } from "./app";
import { SvgRasterizer } from "./services/og-image";

const listen = Layer.unwrap(
	Effect.map(listenOn, ({ port, host }) =>
		NodeHttpServer.layerServer(createServer, { port, host }),
	),
);

NodeRuntime.runMain(
	Layer.launch(
		serveOn(listen).pipe(
			Layer.provide(SvgRasterizer.wasm),
			Layer.provide(
				Layer.mergeAll(NodeHttpServer.layerHttpServices, NodeDns.layer),
			),
		),
	),
);
