// NodeHttpServer runs on a server made by Node itself.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createServer } from "node:http";
import { NodeDns, NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { listenOn, serveOn } from "./app";

const listen = Layer.unwrap(
	Effect.map(listenOn, ({ port, host }) =>
		NodeHttpServer.layerServer(createServer, { port, host }),
	),
);

NodeRuntime.runMain(
	Layer.launch(
		serveOn(listen).pipe(
			Layer.provide(
				Layer.mergeAll(NodeHttpServer.layerHttpServices, NodeDns.layer),
			),
		),
	),
);
