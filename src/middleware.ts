import { defineMiddleware } from "astro:middleware";
import { Effect } from "effect";
import { version } from "../package.json" with { type: "json" };
import { run } from "./app/runtime";
import { handle } from "./http/handler";
import { withRequestEvent } from "./services/telemetry";

// The pages Astro still renders itself; the Effect router serves the rest.
const ASTRO_PATHS = new Set(["/ui"]);

export const onRequest = defineMiddleware((context, next) => {
	if (!ASTRO_PATHS.has(context.url.pathname)) return handle(context.request);
	return run(
		Effect.tryPromise({
			try: () =>
				withRequestEvent(
					context.request,
					{ route: context.routePattern },
					next,
				),
			catch: (error) => error,
		}).pipe(
			Effect.tap((response) =>
				Effect.sync(() => response.headers.set("X-Yazzy-Version", version)),
			),
		),
	);
});
