import { Cause, Effect, Exit, Option, Stream } from "effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { HttpServerRequest as Request } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpTraceContext from "effect/http/HttpTraceContext";
import {
	beginRequest,
	CurrentRequest,
	type RequestEvent,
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
): HttpServerResponse.HttpServerResponse {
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
					Effect.sync(() => {
						const aborted = Exit.hasInterrupts(exit);
						if (Exit.isFailure(exit) && !aborted) {
							event.fail(Cause.squash(exit.cause));
						}
						event.finish(status, bytes, aborted);
					}),
				),
			);
			return HttpServerResponse.setBody(
				response,
				HttpBody.stream(counted, body.contentType, body.contentLength),
			);
		}
		case "Uint8Array":
			event.finish(status, body.contentLength);
			return response;
		case "Raw":
			event.finish(
				status,
				body.contentLength ?? Number(response.headers["content-length"] ?? 0),
			);
			return response;
		default:
			event.finish(status, 0);
			return response;
	}
}

/**
 * Wraps each route in its wide event and its `http.request` span. Facets and
 * `event.error` inside the route find the event through `CurrentRequest`.
 */
export const WideEvent = HttpRouter.middleware((app) =>
	Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const { route } = yield* HttpRouter.RouteContext;
		const event = beginRequest({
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
			Effect.onError((cause) =>
				Effect.sync(() => {
					if (Cause.hasInterruptsOnly(cause)) {
						event.finish(CLIENT_CLOSED_REQUEST, 0, true);
						return;
					}
					event.fail(Cause.squash(cause));
					event.finish(500, 0);
				}),
			),
		);
		return finishWithBody(
			event,
			HttpServerResponse.setHeaders(response, {
				"X-Request-Id": event.id,
				"X-Response-Time": event.elapsed(),
			}),
		);
	}),
);
