import { Effect, Layer } from "effect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { version } from "../../package.json" with { type: "json" };
import { ApiRoutes } from "./api";
import { PageRoutes } from "./pages";
import { WideEvent } from "./WideEvent";

const VersionHeader = HttpRouter.middleware(
	(app) =>
		Effect.map(app, HttpServerResponse.setHeader("X-Yazzy-Version", version)),
	{ global: true },
);

// The router's own server span records the query string, which can carry
// tokens; WideEvent opens the http.request span without it instead.
export const NoRouterSpan = Layer.succeed(
	HttpMiddleware.TracerDisabledWhen,
	() => true,
);

/** yazzy's routes, with everything they need but the app's services. */
export const HttpApp = Layer.mergeAll(
	Layer.mergeAll(ApiRoutes, PageRoutes).pipe(Layer.provide(WideEvent.layer)),
	VersionHeader,
	NoRouterSpan,
);
