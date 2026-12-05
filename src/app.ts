import { Config, Context, Effect, Layer, type Scope } from "effect";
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

const Routes = Layer.mergeAll(HttpApp, StaticFiles).pipe(
	Layer.provideMerge(HttpRouter.layer),
);

type Of<R, Kind extends string> = HttpRouter.Request.Only<Kind, R>;

// Routes list what their handlers need as HttpRouter.Request markers, which
// HttpRouter.serve turns into ordinary requirements; this restates its typing.
const buildRoutes = Layer.build(Routes) as Effect.Effect<
	Context.Context<HttpRouter.HttpRouter>,
	HttpRouter.Request.Without<Layer.Error<typeof Routes>>,
	| Scope.Scope
	| Exclude<
			| HttpRouter.Request.Without<Layer.Services<typeof Routes>>
			| Of<Layer.Services<typeof Routes>, "Requires">
			| Of<Layer.Services<typeof Routes>, "GlobalRequires">,
			HttpRouter.GlobalProvided
	  >
>;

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
			const routes = yield* buildRoutes;
			const handler = Context.get(routes, HttpRouter.HttpRouter).asHttpEffect();
			return Layer.mergeAll(HttpServer.serve(handler), LogListening).pipe(
				Layer.provide(server),
				Layer.provide(Layer.succeedContext(routes)),
			);
		}),
	).pipe(Layer.provide(AppLayer));
