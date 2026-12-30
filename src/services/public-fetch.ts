import { Context, Effect, Exit, Layer, Option, Schema, Scope } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import { Dns } from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";
import ipaddr from "ipaddr.js";
import { AppConfig } from "../app/AppConfig";

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** The URL points somewhere yazzy refuses to fetch: not HTTP(S), or not a public address. */
export class NonPublicUrlError extends Schema.TaggedError<NonPublicUrlError>()(
	"NonPublicUrlError",
	{ message: Schema.String },
) {}

/** The request could not be sent or answered: DNS, connection, TLS or too many redirects. */
export class PublicFetchError extends Schema.TaggedError<PublicFetchError>()(
	"PublicFetchError",
	{ message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface PublicResponse {
	readonly response: HttpClientResponse;
	/** Where the last redirect led. */
	readonly url: URL;
}

// Header values arrive as latin1, but servers commonly send raw UTF-8 in
// Location; automatic redirects decode it as UTF-8, so match that.
function decodeLocation(location: string): string {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(
			Uint8Array.from(location, (char) => char.charCodeAt(0)),
		);
	} catch {
		return location;
	}
}

// Allow-list public unicast rather than deny-listing private ranges, so every
// special-purpose range (loopback, private, link-local, Fly's fdaa::/16, ...)
// is refused without naming it.
function isPublicAddress(address: string): boolean {
	return ipaddr.process(address).range() === "unicast";
}

export class PublicFetch extends Context.Service<
	PublicFetch,
	{
		/**
		 * GETs a URL, following redirects itself so every hop is checked to point
		 * at a public address. The response body stays open until the caller's
		 * scope closes; skipped redirect bodies are released at once. The
		 * resolved address is not pinned for the request itself, so a DNS server
		 * that answers differently on the second lookup can still slip past.
		 */
		readonly get: (
			url: URL,
			headers?: Record<string, string>,
		) => Effect.Effect<
			PublicResponse,
			NonPublicUrlError | PublicFetchError,
			Scope.Scope
		>;
	}
>()("yazzy/services/public-fetch/PublicFetch") {
	static readonly layer = Layer.effect(
		PublicFetch,
		Effect.gen(function* () {
			const { clip } = yield* AppConfig;
			const dns = yield* Dns;
			const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);

			const refuse = (message: string) =>
				Effect.fail(new NonPublicUrlError({ message }));

			const assertPublic = Effect.fn("PublicFetch.assertPublic")(function* (
				url: URL,
			) {
				if (url.protocol !== "http:" && url.protocol !== "https:") {
					return yield* refuse(
						`Unsupported protocol "${url.protocol}" for ${url}`,
					);
				}
				const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
				if (clip.allowPrivateHosts.includes(hostname)) return;
				const addresses = ipaddr.isValid(hostname)
					? [hostname]
					: (yield* dns.lookup(hostname).pipe(
							Effect.mapError(
								(cause) =>
									new PublicFetchError({
										message: `Failed to fetch ${url}`,
										cause,
									}),
							),
						)).map(NetAddress.formatIp);
				if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
					return yield* refuse(
						`Refusing to fetch ${url}: not a public address`,
					);
				}
			});

			const get = Effect.fn("PublicFetch.get")(
				function* (url: URL, headers: Record<string, string> = {}) {
					const scope = yield* Scope.Scope;
					let currentUrl = url;
					for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
						yield* assertPublic(currentUrl);
						const hopScope = yield* Scope.fork(scope);
						const response = yield* client
							.execute(HttpClientRequest.get(currentUrl, { headers }))
							.pipe(
								Scope.provide(hopScope),
								Effect.mapError(
									(cause) =>
										new PublicFetchError({
											message: `Failed to fetch ${url}`,
											cause,
										}),
								),
							);
						const location = Option.fromNullishOr(response.headers["location"]);
						if (
							!REDIRECT_STATUSES.has(response.status) ||
							Option.isNone(location)
						) {
							return { response, url: currentUrl };
						}
						yield* Scope.close(hopScope, Exit.void);
						const from = currentUrl;
						currentUrl = yield* Effect.try({
							try: () => new URL(decodeLocation(location.value), from),
							catch: (cause) =>
								new PublicFetchError({
									message: `Failed to fetch ${url}`,
									cause,
								}),
						});
					}
					return yield* new PublicFetchError({
						message: `Too many redirects fetching ${url}`,
					});
				},
				Effect.provideService(FetchHttpClient.RequestInit, {
					redirect: "manual",
				}),
			);

			return PublicFetch.of({ get });
		}),
	);
}
