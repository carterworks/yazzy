import { Cause, Effect, Exit, Option, Stream } from "effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { HttpServerRequest as Request } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpTraceContext from "effect/http/HttpTraceContext";
import {
	CurrentRequest,
	type RequestEvent,
	Telemetry,
} from "../services/telemetry";

// What nginx logs when the client hangs up before the response is ready.
const CLIENT_CLOSED_REQUEST = 499;

// toURL keeps a path that starts with `//` as a path rather than a host.
function pathOf(request: Request): string {
	return Option.match(HttpServerRequest.toURL(request), {
		onNone: () => request.url.split("?")[0] ?? "/",
		onSome: (url) => url.pathname,
	});
}

// The event is written once the body has been sent, failed or abandoned, so
// a streamed body is counted as it goes out.
function finishWithBody(
	event: RequestEvent,
	response: HttpServerResponse.HttpServerResponse,
): Effect.Effect<HttpServerResponse.HttpServerResponse> {
	const { body, status } = response;
	switch (body._tag) {
		case "Stream": {
			let bytes = 0;
			const counted = body.stream.pipe(
				Stream.tap((chunk) =>
					Effect.sync(() => {
						bytes += chunk.byteLength;
					}),
				),
				Stream.onExit((exit) =>
					Effect.suspend(() => {
						const aborted = Exit.hasInterrupts(exit);
						if (Exit.isFailure(exit) && !aborted) {
							event.fail(Cause.squash(exit.cause));
						}
						return event.finish(status, bytes, aborted);
					}),
				),
			);
			return Effect.succeed(
				HttpServerResponse.setBody(
					response,
					HttpBody.stream(counted, body.contentType, body.contentLength),
				),
			);
		}
		case "Uint8Array":
			return Effect.as(event.finish(status, body.contentLength), response);
		case "Raw":
			return Effect.as(
				event.finish(
					status,
					body.contentLength ?? Number(response.headers["content-length"] ?? 0),
				),
				response,
			);
		default:
			return Effect.as(event.finish(status, 0), response);
	}
}

/**
 * Wraps each route in its wide event and its `http.request` span. Facets and
 * `event.error` inside the route find the event through `CurrentRequest`.
 */
export const WideEvent = HttpRouter.middleware(
	Effect.gen(function* () {
		const { beginRequest } = yield* Telemetry;
		return (app) =>
			// Only the route can be interrupted, so nothing comes between its
			// answer and the event that records it.
			Effect.uninterruptibleMask((restore) =>
				Effect.gen(function* () {
					const request = yield* HttpServerRequest.HttpServerRequest;
					const { route } = yield* HttpRouter.RouteContext;
					const event = yield* beginRequest({
						method: request.method,
						path: pathOf(request),
						route: route.path,
						header: (name) => request.headers[name],
					});
					const response = yield* app.pipe(
						Effect.tap((response) =>
							Effect.annotateCurrentSpan(
								"http.response.status_code",
								response.status,
							),
						),
						Effect.provideService(CurrentRequest, event.state),
						Effect.withSpan("http.request", {
							kind: "server",
							parent: Option.getOrUndefined(
								HttpTraceContext.fromHeaders(request.headers),
							),
							attributes: {
								"http.request.method": request.method,
								"http.route": route.path,
								"request.id": event.id,
							},
						}),
						restore,
						Effect.onError((cause) =>
							Effect.suspend(() => {
								if (Cause.hasInterruptsOnly(cause)) {
									return event.finish(CLIENT_CLOSED_REQUEST, 0, true);
								}
								event.fail(Cause.squash(cause));
								return event.finish(500, 0);
							}),
						),
					);
					return yield* finishWithBody(
						event,
						HttpServerResponse.setHeaders(response, {
							"X-Request-Id": event.id,
							"X-Response-Time": yield* event.elapsed,
						}),
					);
				}),
			);
	}),
);
