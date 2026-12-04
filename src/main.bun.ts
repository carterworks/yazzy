import { BunDns, BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { listenOn, Server } from "./app";

const HttpServerLive = Layer.unwrap(
	Effect.map(listenOn, ({ port, host }) =>
		BunHttpServer.layer({ port, hostname: host }),
	),
);

BunRuntime.runMain(
	Layer.launch(
		Server.pipe(Layer.provide(HttpServerLive), Layer.provide(BunDns.layer)),
	),
);
