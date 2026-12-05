import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Cause, Effect, Exit, Layer, Option } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Dns from "effect/net/Dns";
import {
	AppConfig,
	type ClipLimits,
	DEFAULT_CLIP_LIMITS,
} from "../app/AppConfig";
import type { ReadablePage } from "../types";
import {
	Clipper,
	ResponseTooLargeError,
	UpstreamTimeoutError,
	clipFailureStatus,
} from "./clipper";
import { Markdown } from "./markdown";
import { PublicFetch } from "./public-fetch";

interface Options {
	readonly fetch?: typeof globalThis.fetch;
	readonly limits?: Partial<ClipLimits>;
}

/** Clips with the real services, rejecting with the clip's own error as the app sees it. */
async function clip(url: URL, options: Options = {}): Promise<ReadablePage> {
	const config = Layer.succeed(
		AppConfig,
		AppConfig.of({
			dbPath: ":memory:",
			aiApiKey: Option.none(),
			aiEndpoint: Option.none(),
			baseUrl: Option.none(),
			clip: {
				...DEFAULT_CLIP_LIMITS,
				allowPrivateHosts: [],
				...options.limits,
			},
		}),
	);
	const dns = Dns.layerStatic({}).pipe(Layer.orDie);
	const layer = Clipper.layer.pipe(
		Layer.provide(Layer.mergeAll(PublicFetch.layer, Markdown.layer)),
		Layer.provide(Layer.mergeAll(config, dns, FetchHttpClient.layer)),
	);
	const exit = await Effect.runPromiseExit(
		Clipper.use((clipper) => clipper.clip(url)).pipe(
			Effect.provide(layer),
			options.fetch
				? Effect.provideService(FetchHttpClient.Fetch, options.fetch)
				: (self) => self,
		),
	);
	if (Exit.isSuccess(exit)) return exit.value;
	throw Cause.squash(exit.cause);
}

const prose =
	"This is the article text used to verify extraction and locale handling. ".repeat(
		20,
	);

async function clipHtml(html: string) {
	// A public IP literal skips DNS, which the public-address check would need.
	const url = new URL("https://93.184.215.14/article");
	const fetch = (async (input: RequestInfo | URL) => {
		const requestedUrl = input instanceof Request ? input.url : String(input);
		if (requestedUrl !== url.toString()) {
			throw new Error("Unexpected network request during extraction test");
		}
		return new Response(html, { headers: { "content-type": "text/html" } });
	}) as typeof globalThis.fetch;
	return clip(url, { fetch });
}

describe("clip article locale", () => {
	test.each([
		{
			name: "article-local RTL rather than English page metadata",
			attributes: 'lang="en" dir="ltr"',
			head: "",
			body: `<article lang="fa" dir="rtl"><h1>Article</h1><p>${prose}</p></article>`,
			expected: { language: "fa", direction: "rtl" },
		},
		{
			name: "explicit ancestor direction",
			attributes: 'lang="en" dir="rtl"',
			head: "",
			body: `<main dir="auto"><h1>Article</h1><p>${prose}</p></main>`,
			expected: { language: "en", direction: "auto" },
		},
		{
			name: "Open Graph locale fallback",
			attributes: "",
			head: '<meta property="og:locale" content="fa_IR">',
			body: `<article><h1>Article</h1><p>${prose}</p></article>`,
			expected: { language: "fa-IR", direction: "rtl" },
		},
		{
			name: "unknown locale rather than adopting schema language",
			attributes: "",
			head: '<script type="application/ld+json">{"@type":"Article","inLanguage":"fa","headline":"Article"}</script>',
			body: `<article><h1>Article</h1><p>${prose}</p></article>`,
			expected: { language: null, direction: null },
		},
	])("preserves $name after extraction", async (fixture) => {
		const article = await clipHtml(
			`<!doctype html><html ${fixture.attributes}><head><title>Article</title>${fixture.head}</head><body>${fixture.body}</body></html>`,
		);
		expect(article.language).toBe(fixture.expected.language);
		expect(article.direction).toBe(fixture.expected.direction);
		expect(article.htmlContent).toContain("article text");
	});
});

test("clipping preserves all ragged-table columns in Markdown exports", async () => {
	const article = await clipHtml(
		`<html><head><title>Article</title></head><body><article><h1>Article</h1><p>${prose}</p><table><thead><tr><th>A</th></tr></thead><tbody><tr><td>B</td><td>C</td></tr></tbody></table></article></body></html>`,
	);
	expect(article.markdownContent).toContain(
		"| A |  |\n| --- | --- |\n| B | C |",
	);
});

test("clipping rejects pages with no extractable content", async () => {
	await expect(
		clipHtml(
			'<!DOCTYPE html><html lang="en"><head><title></title></head><body><section class="error-section--hide" id="en"><h1></h1><h2>Transferring to the website...</h2></section><script>window.location.reload()</script></body></html>',
		),
	).rejects.toThrow("No readable content");
});

test("clipping keeps image-only articles", async () => {
	const article = await clipHtml(
		'<html><head><title>Photo</title></head><body><article><h1>Photo</h1><img src="https://example.test/photo.jpg" alt="A photo"></article></body></html>',
	);
	expect(article.markdownContent).toContain("photo.jpg");
});

test("clipping refuses non-public addresses", async () => {
	await expect(clip(new URL("http://127.0.0.1/api/db-dump"))).rejects.toThrow(
		"not a public address",
	);
});

test("clipping resolves relative links against the redirected URL", async () => {
	const start = "https://93.184.215.14/goto";
	const final = "https://93.184.215.15/news/article";
	const fetch = (async (input: RequestInfo | URL) => {
		const requestedUrl = input instanceof Request ? input.url : String(input);
		if (requestedUrl === start) {
			return new Response(null, { status: 302, headers: { location: final } });
		}
		return new Response(
			`<html><head><title>Article</title></head><body><article><h1>Article</h1><p>${prose}<a href="/related">Related</a></p><img src="photo.jpg"></article></body></html>`,
			{ headers: { "content-type": "text/html" } },
		);
	}) as typeof globalThis.fetch;
	const article = await clip(new URL(start), { fetch });
	expect(article.htmlContent).toContain('href="https://93.184.215.15/related"');
	expect(article.htmlContent).toContain(
		'src="https://93.184.215.15/news/photo.jpg"',
	);
});

describe("clip limits", () => {
	const page = `<html><head><title>Article</title></head><body><article><h1>Article</h1><p>${prose}</p></article></body></html>`;
	let server: ReturnType<typeof Bun.serve>;
	let cancelled = false;
	let chunks = 0;

	beforeAll(() => {
		server = Bun.serve({
			hostname: "localhost",
			port: 0,
			idleTimeout: 30,
			fetch(request): Response | Promise<Response> {
				const html = { "content-type": "text/html" };
				switch (new URL(request.url).pathname) {
					case "/no-response":
						return new Promise(() => {});
					case "/stalled-body":
						return new Response(
							new ReadableStream({
								start(controller) {
									controller.enqueue(new TextEncoder().encode("<html>"));
								},
							}),
							{ headers: html },
						);
					case "/declared-too-large":
						return new Response(new Uint8Array(200_000), { headers: html });
					case "/streamed-too-large":
						return new Response(
							new ReadableStream({
								pull(controller) {
									// Stop after 1 MiB (10x the limit) but stay open: Bun.serve before 1.4
									// ignores backpressure and would otherwise allocate until OOM.
									if (++chunks > 64) return new Promise(() => {});
									controller.enqueue(new Uint8Array(16_384).fill(32));
								},
								cancel() {
									cancelled = true;
								},
							}),
							{ headers: html },
						);
					default:
						return new Response(page, { headers: html });
				}
			},
		});
	});

	afterAll(() => {
		server.stop(true);
	});

	const limits = {
		allowPrivateHosts: ["localhost"],
		timeoutMs: 300,
		maxHtmlBytes: 100_000,
	};
	const limited = (path: string) =>
		clip(new URL(`http://localhost:${server.port}${path}`), { limits });

	test("gives up on a server that never responds", async () => {
		await expect(limited("/no-response")).rejects.toBeInstanceOf(
			UpstreamTimeoutError,
		);
	});

	test("gives up on a body that stops arriving", async () => {
		await expect(limited("/stalled-body")).rejects.toBeInstanceOf(
			UpstreamTimeoutError,
		);
	});

	test("refuses a declared size over the limit before reading it", async () => {
		await expect(limited("/declared-too-large")).rejects.toBeInstanceOf(
			ResponseTooLargeError,
		);
		await expect(limited("/declared-too-large")).rejects.toThrow(
			"declares 200000 bytes",
		);
	});

	test("stops reading a body that streams past the limit", async () => {
		await expect(limited("/streamed-too-large")).rejects.toBeInstanceOf(
			ResponseTooLargeError,
		);
		// Without an explicit cancel the stream stays open until the timeout or GC.
		for (let waited = 0; !cancelled && waited < 100; waited += 5) {
			await Bun.sleep(5);
		}
		expect(cancelled).toBe(true);
	});

	test("still clips pages within the limits", async () => {
		const article = await limited("/article");
		expect(article.title).toBe("Article");
	});
});

test.each([
	["an unparseable published date", "19 minutes ago", undefined],
	[
		"a parseable published date",
		"2026-11-20T10:00:00Z",
		"2026-11-20T10:00:00.000Z",
	],
])("clipping handles %s", async (_name, value, expected) => {
	const article = await clipHtml(
		`<html><head><title>Article</title><meta property="article:published_time" content="${value}"></head><body><article><h1>Article</h1><time datetime="${value}">${value}</time><p>${prose}</p></article></body></html>`,
	);
	expect(article.published?.toISOString()).toBe(expected);
});

describe("clipFailureStatus", () => {
	test.each([
		["NonPublicUrlError", 422],
		["UnsupportedContentTypeError", 422],
		["ResponseTooLargeError", 422],
		["UpstreamTimeoutError", 504],
		["UpstreamHttpError", 502],
		["UpstreamFetchError", 502],
		["ExtractionError", 500],
	])("maps %s to %d", (tag, status) => {
		expect(clipFailureStatus({ _tag: tag })).toBe(status);
	});

	test("maps anything else to 500", () => {
		expect(clipFailureStatus(new TypeError("boom"))).toBe(500);
		expect(clipFailureStatus(undefined)).toBe(500);
	});
});
