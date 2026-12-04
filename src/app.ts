import { Config, Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { AppLayer } from "./app/AppLayer";
import { HttpApp } from "./http/HttpApp";
import { StaticFiles } from "./http/StaticFiles";
import { log } from "./services/telemetry";

/** Where to listen: PORT and HOST, defaulting to every IPv4 and IPv6 address on 4321. */
export const listenOn = Config.all({
	port: Config.Port("PORT").pipe(Config.withDefault(4321)),
	host: Config.String("HOST").pipe(Config.withDefault("::")),
});

const LogListening = Layer.effectDiscard(
	HttpServer.addressFormattedWith((address) =>
		Effect.sync(() => log.info("Listening", { address })),
	),
);

/**
 * yazzy as a server, for any runtime: it needs an HttpServer, the platform's
 * FileSystem and Path (which the server layers provide) and a Dns.
 */
export const Server = Layer.mergeAll(
	HttpRouter.serve(Layer.mergeAll(HttpApp, StaticFiles), {
		disableLogger: true,
		disableListenLog: true,
	}),
	LogListening,
).pipe(Layer.provide(AppLayer));
