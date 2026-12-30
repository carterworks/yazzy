import { Config, Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { AppLayer } from "./app/AppLayer";
import { HttpApp, NoRouterSpan } from "./http/HttpApp";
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

const Routes = Layer.mergeAll(HttpApp, StaticFiles);

/**
 * yazzy served by `server`, for any runtime. Every service and route is built
 * before `server`, so the port only accepts connections once it can answer
 * them: a woken machine's first request would otherwise get the platform's
 * startup 503. Beyond the platform's FileSystem, Path, HttpPlatform and Dns,
 * the entrypoint provides nothing: services such as the Takumi OG renderer
 * are built here.
 */
export const serveOn = <E, R>(
	server: Layer.Layer<HttpServer.HttpServer, E, R>,
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const handler = yield* HttpRouter.toHttpEffect(Routes);
			return Layer.mergeAll(HttpServer.serve(handler), LogListening).pipe(
				Layer.provide(server),
				// toHttpEffect keeps only the handler, not what else HttpApp provides.
				Layer.provide(NoRouterSpan),
			);
		}),
	).pipe(Layer.provide(AppLayer));
