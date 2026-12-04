import { defineMiddleware } from "astro:middleware";
import { Effect } from "effect";
import { version } from "../package.json" with { type: "json" };
import { run } from "./app/runtime";
import { withRequestEvent } from "./services/telemetry";

export const onRequest = defineMiddleware((context, next) =>
	run(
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
	),
);
