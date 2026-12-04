import { createServer } from "node:http";
import { NodeDns, NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { listenOn, Server } from "./app";

const HttpServerLive = Layer.unwrap(
	Effect.map(listenOn, ({ port, host }) =>
		NodeHttpServer.layer(createServer, { port, host }),
	),
);

NodeRuntime.runMain(
	Layer.launch(
		Server.pipe(Layer.provide(HttpServerLive), Layer.provide(NodeDns.layer)),
	),
);
