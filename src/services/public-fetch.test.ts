import { describe, expect, test } from "bun:test";
import { Effect, Layer, Option } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Dns from "effect/net/Dns";
import * as Host from "effect/net/Host";
import * as NetAddress from "effect/net/NetAddress";
import { AppConfig } from "../app/AppConfig";
import { NonPublicUrlError, PublicFetch } from "./public-fetch";

type Lookup = (hostname: string) => Promise<string[]>;

interface Options {
	readonly fetch?: typeof globalThis.fetch;
	readonly allowPrivateHosts?: string[];
}

/** Runs PublicFetch.get with stubbed DNS, and reads the final body before its scope closes. */
function fetchPublic(url: URL, lookup: Lookup, options: Options = {}) {
	const dns = Layer.succeed(
		Dns.Dns,
		Dns.make({
			lookup: (host) =>
				Effect.promise(() => lookup(Host.formatHost(host))).pipe(
					Effect.map((addresses) =>
						addresses.map(NetAddress.ipFromStringUnsafe),
					),
				),
		}),
	);
	const config = Layer.succeed(
		AppConfig,
		AppConfig.of({
			dbPath: ":memory:",
			aiApiKey: Option.none(),
			aiEndpoint: Option.none(),
			baseUrl: Option.none(),
			clip: {
				maxHtmlBytes: 1,
				timeoutMs: 1,
				allowPrivateHosts: options.allowPrivateHosts ?? [],
			},
		}),
	);
	const layer = PublicFetch.layer.pipe(
		Layer.provide(Layer.mergeAll(dns, config, FetchHttpClient.layer)),
	);
	return Effect.runPromise(
		PublicFetch.use((publicFetch) => publicFetch.get(url)).pipe(
			Effect.flatMap(({ response, url }) =>
				Effect.map(response.text, (text) => ({ text, url })),
			),
			Effect.scoped,
			Effect.provide(layer),
			options.fetch
				? Effect.provideService(FetchHttpClient.Fetch, options.fetch)
				: (self) => self,
		),
	);
}

function mockFetch(responses: Record<string, () => Response>) {
	const requested: string[] = [];
	const fetch = (async (input: RequestInfo | URL) => {
		const url = input instanceof Request ? input.url : String(input);
		requested.push(url);
		const respond = responses[url];
		if (!respond) throw new Error(`Unexpected request to ${url}`);
		return respond();
	}) as typeof globalThis.fetch;
	return { requested, fetch };
}

function redirect(location: string, status = 302) {
	return () => new Response(null, { status, headers: { location } });
}

const publicLookup = async () => ["93.184.215.14"];

describe("fetchPublic", () => {
	test.each([
		"http://127.0.0.1/",
		"http://10.0.0.1/",
		"http://169.254.169.254/latest/meta-data",
		"http://[::1]/",
		"http://[fdaa:0:1::3]/",
		"http://[::ffff:127.0.0.1]/",
	])("refuses the non-public address %s", async (url) => {
		const { requested, fetch } = mockFetch({});
		await expect(
			fetchPublic(new URL(url), publicLookup, { fetch }),
		).rejects.toThrow("not a public address");
		expect(requested).toEqual([]);
	});

	test("refuses hostnames that resolve to a non-public address", async () => {
		const { requested, fetch } = mockFetch({});
		await expect(
			fetchPublic(
				new URL("https://intranet.example/"),
				async () => ["93.184.215.14", "10.0.0.5"],
				{ fetch },
			),
		).rejects.toThrow("not a public address");
		expect(requested).toEqual([]);
	});

	test("refuses non-HTTP protocols", async () => {
		const { fetch } = mockFetch({});
		await expect(
			fetchPublic(new URL("ftp://example.com/file"), publicLookup, { fetch }),
		).rejects.toThrow("Unsupported protocol");
	});

	test("follows redirects between public addresses", async () => {
		const { requested, fetch } = mockFetch({
			"https://short.example/a": redirect("https://www.example.com/start", 301),
			"https://www.example.com/start": redirect("/article"),
			"https://www.example.com/article": () => new Response("article"),
		});
		const { text, url } = await fetchPublic(
			new URL("https://short.example/a"),
			publicLookup,
			{ fetch },
		);
		expect(text).toBe("article");
		expect(url.toString()).toBe("https://www.example.com/article");
		expect(requested).toHaveLength(3);
	});

	test("refuses a redirect to a non-public address", async () => {
		const { requested, fetch } = mockFetch({
			"https://evil.example/": redirect("http://127.0.0.1:4321/api/db-dump"),
		});
		await expect(
			fetchPublic(new URL("https://evil.example/"), publicLookup, { fetch }),
		).rejects.toThrow("not a public address");
		expect(requested).toEqual(["https://evil.example/"]);
	});

	// A real server, because only a real fetch cancels the body when aborted.
	test("releases the body of each redirect it skips", async () => {
		let cancelled = false;
		const server = Bun.serve({
			hostname: "localhost",
			port: 0,
			fetch: (request) =>
				new URL(request.url).pathname === "/hop"
					? new Response(
							new ReadableStream({
								start: (controller) =>
									controller.enqueue(new TextEncoder().encode("moved")),
								pull: () => new Promise(() => {}),
								cancel() {
									cancelled = true;
								},
							}),
							{ status: 302, headers: { location: "/end" } },
						)
					: new Response("end"),
		});
		try {
			const { text } = await fetchPublic(
				new URL(`http://localhost:${server.port}/hop`),
				publicLookup,
				{ allowPrivateHosts: ["localhost"] },
			);
			expect(text).toBe("end");
			for (let waited = 0; !cancelled && waited < 200; waited += 5) {
				await Bun.sleep(5);
			}
			expect(cancelled).toBe(true);
		} finally {
			server.stop(true);
		}
	});

	test("gives up after too many redirects", async () => {
		const { requested, fetch } = mockFetch({
			"https://loop.example/": redirect("https://loop.example/"),
		});
		await expect(
			fetchPublic(new URL("https://loop.example/"), publicLookup, { fetch }),
		).rejects.toThrow("Too many redirects");
		expect(requested).toHaveLength(21);
	});

	test("reports an unparseable Location as a fetch failure", async () => {
		const { fetch } = mockFetch({
			"https://broken.example/": redirect("http://[not-an-address/"),
		});
		await expect(
			fetchPublic(new URL("https://broken.example/"), publicLookup, { fetch }),
		).rejects.toMatchObject({ _tag: "PublicFetchError" });
	});

	test("follows Location headers sent as raw UTF-8", async () => {
		const paths: string[] = [];
		const server = Bun.listen({
			hostname: "localhost",
			port: 0,
			socket: {
				data(socket, data) {
					const path = data.toString().split(" ")[1] ?? "";
					paths.push(path);
					socket.end(
						Buffer.from(
							path === "/start"
								? "HTTP/1.1 302 Found\r\nLocation: /café\r\nContent-Length: 0\r\n\r\n"
								: "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
						),
					);
				},
			},
		});
		try {
			const { url } = await fetchPublic(
				new URL(`http://localhost:${server.port}/start`),
				publicLookup,
			);
			expect(paths).toEqual(["/start", "/caf%C3%A9"]);
			expect(url.pathname).toBe("/caf%C3%A9");
		} finally {
			server.stop(true);
		}
	});

	// Uses the real fetch so a regression to automatic redirect following,
	// which would skip the per-hop check, cannot hide behind a mock.
	test("checks redirect hops made by the real fetch", async () => {
		const server = Bun.serve({
			hostname: "localhost",
			port: 0,
			fetch: (request): Response =>
				new URL(request.url).pathname === "/start"
					? Response.redirect(`http://localhost:${server.port}/private`)
					: new Response("private"),
		});
		const lookups: string[] = [];
		const firstHopLooksPublic = async (hostname: string) => {
			lookups.push(hostname);
			return lookups.length === 1 ? ["93.184.215.14"] : ["127.0.0.1"];
		};
		try {
			await expect(
				fetchPublic(
					new URL(`http://localhost:${server.port}/start`),
					firstHopLooksPublic,
				),
			).rejects.toThrow("not a public address");
		} finally {
			server.stop(true);
		}
	});
});

describe("CLIP_ALLOW_PRIVATE_HOSTS", () => {
	test("lets only the listed hosts through", async () => {
		const { fetch } = mockFetch({
			"http://127.0.0.1/": () => new Response("fixture"),
		});
		const allowPrivateHosts = ["127.0.0.1", "fixture.local"];
		const { text } = await fetchPublic(
			new URL("http://127.0.0.1/"),
			publicLookup,
			{
				fetch,
				allowPrivateHosts,
			},
		);
		expect(text).toBe("fixture");
		await expect(
			fetchPublic(new URL("http://10.0.0.1/"), publicLookup, {
				fetch,
				allowPrivateHosts,
			}),
		).rejects.toBeInstanceOf(NonPublicUrlError);
	});
});
