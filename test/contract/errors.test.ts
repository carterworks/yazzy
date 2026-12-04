import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { articleHtml, html } from "./fixtures";
import type { Exchange, Line } from "./harness";
import { LIMITS, contractApp, testWhen } from "./harness";

const app = await contractApp();
const encoder = new TextEncoder();

const base = "/errors";
const route = (name: string) => `${base}/${name}`;
const clipPath = (name: string) => app.fixtures.clipPath(route(name));

const deadServer = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch: () => new Response(""),
});
const deadPort = deadServer.port;
deadServer.stop(true);

app.fixtures.route(
	route("redirect-private"),
	() =>
		new Response(null, {
			status: 302,
			headers: { location: "http://10.0.0.1/" },
		}),
);
app.fixtures.route(
	route("chain-1"),
	() =>
		new Response(null, {
			status: 302,
			headers: { location: route("chain-2") },
		}),
);
app.fixtures.route(
	route("chain-2"),
	() =>
		new Response(null, {
			status: 302,
			headers: { location: route("chain-3") },
		}),
);
app.fixtures.route(
	route("redirect-loop"),
	() =>
		new Response(null, {
			status: 302,
			headers: { location: route("redirect-loop") },
		}),
);
app.fixtures.route(
	route("status-404"),
	() => new Response("gone", { status: 404 }),
);
app.fixtures.route(
	route("status-500"),
	() => new Response("broken", { status: 500 }),
);
app.fixtures.route(route("hang"), () => new Promise<Response>(() => {}));
app.fixtures.route(
	route("slow-body"),
	() =>
		new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(encoder.encode("<p>start"));
				},
			}),
			{ headers: { "content-type": "text/html" } },
		),
);
app.fixtures.route(route("too-large-declared"), () =>
	html(`<p>${"x".repeat(70_000)}</p>`),
);
app.fixtures.route(
	route("too-large-stream"),
	() =>
		new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					for (let index = 0; index < 4; index++) {
						controller.enqueue(encoder.encode("x".repeat(24_000)));
					}
					controller.close();
				},
			}),
			{ headers: { "content-type": "text/html" } },
		),
);
app.fixtures.route(
	route("document.pdf"),
	() =>
		new Response("%PDF-1.7", {
			headers: { "content-type": "application/pdf" },
		}),
);
// Bun adds application/octet-stream to an array body, so stream the bytes to
// make the content-type header really absent.
app.fixtures.route(
	route("no-content-type"),
	() =>
		new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(
						encoder.encode(articleHtml(route("no-content-type"))),
					);
					controller.close();
				},
			}),
		),
);
app.fixtures.route(route("plain"), () =>
	html(articleHtml(route("plain")), {
		headers: { "content-type": "text/plain" },
	}),
);
app.fixtures.route(route("xhtml"), () =>
	html(articleHtml(route("xhtml")), {
		headers: { "content-type": "application/xhtml+xml" },
	}),
);

async function articleCount(): Promise<number> {
	const { response, text } = await app.request("/api/article-count");
	expect(response.status).toBe(200);
	return Number(text);
}

function fixtureHits(names: string[]): number {
	return app.fixtures.requests.filter((request) =>
		names.includes(new URL(request.url).pathname),
	).length;
}

async function hit(
	path: string,
): Promise<{ exchange: Exchange; event?: Line }> {
	if (!app.hasLogs) return { exchange: await app.request(path) };
	const result = await app.requestWithEvent(path);
	const { event, ...exchange } = result;
	return { exchange, event };
}

function paragraphs(exchange: Exchange): string[] {
	const { document } = parseHTML(exchange.text);
	return Array.from(document.querySelectorAll("p")).map(
		(paragraph) => paragraph.textContent?.trim() ?? "",
	);
}

function expectFailurePage(
	exchange: Exchange,
	status: number,
	details: string[],
): void {
	const { response } = exchange;
	expect(response.status).toBe(status);
	expect(response.headers.get("content-type")).toContain("text/html");

	const { document } = parseHTML(exchange.text);
	const headings = Array.from(document.querySelectorAll("h1")).map((heading) =>
		heading.textContent?.trim(),
	);
	expect(headings).toContain("Failure to clip");

	const text = paragraphs(exchange);
	for (const detail of details) {
		expect(text.some((paragraph) => paragraph.includes(detail))).toBe(true);
	}

	const id = response.headers.get("x-request-id");
	expect(id).toBeTruthy();
	expect(document.querySelector("code")?.textContent).toBe(String(id));
}

function expectFailureEvent(
	event: Line | undefined,
	status: number,
	level: "warn" | "error",
	errorType: string | string[],
	clip: Record<string, unknown> = {},
): void {
	if (!event) return;
	expect(event).toMatchObject({
		level,
		outcome: "error",
		"http.response.status_code": status,
		"cache.hit": false,
		...clip,
	});
	if (Array.isArray(errorType)) {
		expect(errorType).toContain(event["error.type"] as string);
	} else {
		expect(event["error.type"]).toBe(errorType);
	}
}

interface FailureCase {
	name: string;
	path: string;
	status: number;
	details: string[];
	errorType: string;
	level: "warn" | "error";
	clip?: Record<string, unknown>;
	routes?: string[];
	hitsPerAttempt?: number;
	after?: (event: Line) => void;
	/** Connects to this machine's loopback, which a remote app cannot reach. */
	needsLoopback?: boolean;
}

const failureCases: FailureCase[] = [
	{
		name: "refuses a private IPv4 address",
		path: "/http://10.0.0.1/admin",
		status: 422,
		details: ["not a public address"],
		errorType: "NonPublicUrlError",
		level: "warn",
	},
	{
		name: "refuses the link-local metadata address",
		path: "/http://169.254.169.254/latest",
		status: 422,
		details: ["not a public address"],
		errorType: "NonPublicUrlError",
		level: "warn",
	},
	{
		name: "refuses an IPv6 loopback address",
		path: "/http://[::1]:1/",
		status: 422,
		details: ["not a public address"],
		errorType: "NonPublicUrlError",
		level: "warn",
	},
	{
		name: "checks redirect hops for public addresses",
		path: clipPath("redirect-private"),
		status: 422,
		details: ["not a public address"],
		errorType: "NonPublicUrlError",
		level: "warn",
		routes: [route("redirect-private")],
	},
	{
		name: "wraps an endless redirect chain as an upstream fetch error",
		path: clipPath("redirect-loop"),
		status: 502,
		details: ["Failed to fetch"],
		errorType: "UpstreamFetchError",
		level: "error",
		routes: [route("redirect-loop")],
		hitsPerAttempt: 21,
		after: (event) => {
			expect(event["error.causes"]).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						message: expect.stringContaining("Too many redirects"),
					}),
				]),
			);
		},
	},
	{
		name: "maps an upstream 404 to 502",
		path: clipPath("status-404"),
		status: 502,
		details: ["404"],
		errorType: "UpstreamHttpError",
		level: "error",
		clip: { "clip.upstream_status": 404 },
		routes: [route("status-404")],
	},
	{
		name: "maps an upstream 500 to 502",
		path: clipPath("status-500"),
		status: 502,
		details: ["500"],
		errorType: "UpstreamHttpError",
		level: "error",
		clip: { "clip.upstream_status": 500 },
		routes: [route("status-500")],
	},
	{
		name: "reports a refused connection as 502",
		path: `/http://127.0.0.1:${deadPort}/`,
		status: 502,
		details: ["Failed to fetch"],
		errorType: "UpstreamFetchError",
		level: "error",
		needsLoopback: true,
	},
	{
		name: "times out a server that never responds",
		path: clipPath("hang"),
		status: 504,
		details: ["didn't finish responding within"],
		errorType: "UpstreamTimeoutError",
		level: "error",
		routes: [route("hang")],
		after: (event) => {
			expect(event["clip.fetch_ms"]).toBeGreaterThanOrEqual(LIMITS.timeoutMs);
		},
	},
	{
		name: "times out a body that stalls after the headers",
		path: clipPath("slow-body"),
		status: 504,
		details: ["didn't finish responding within"],
		errorType: "UpstreamTimeoutError",
		level: "error",
		routes: [route("slow-body")],
		after: (event) => {
			expect(event["clip.fetch_ms"]).toBeGreaterThanOrEqual(LIMITS.timeoutMs);
		},
	},
	{
		name: "rejects an unsupported content type",
		path: clipPath("document.pdf"),
		status: 422,
		details: ["application/pdf"],
		errorType: "UnsupportedContentTypeError",
		level: "warn",
		clip: { "clip.content_type": "application/pdf" },
		routes: [route("document.pdf")],
	},
];

describe("clip failures", () => {
	for (const testCase of failureCases) {
		testWhen(
			!testCase.needsLoopback || app.fixtures.onLoopback,
			testCase.name,
			"the app must reach this machine's 127.0.0.1 fixtures",
			async () => {
				const routes = testCase.routes ?? [];
				const before = await articleCount();
				const hitsBefore = fixtureHits(routes);

				const first = await hit(testCase.path);
				expectFailurePage(first.exchange, testCase.status, testCase.details);
				expectFailureEvent(
					first.event,
					testCase.status,
					testCase.level,
					testCase.errorType,
					testCase.clip,
				);
				if (first.event && testCase.after) testCase.after(first.event);
				expect(await articleCount()).toBe(before);

				const hitsAfterFirst = fixtureHits(routes);
				if (routes.length > 0) {
					expect(hitsAfterFirst - hitsBefore).toBe(
						testCase.hitsPerAttempt ?? 1,
					);
				}

				const retry = await hit(testCase.path);
				expectFailurePage(retry.exchange, testCase.status, testCase.details);
				expectFailureEvent(
					retry.event,
					testCase.status,
					testCase.level,
					testCase.errorType,
					testCase.clip,
				);
				expect(await articleCount()).toBe(before);
				if (routes.length > 0) {
					expect(fixtureHits(routes) - hitsAfterFirst).toBe(
						testCase.hitsPerAttempt ?? 1,
					);
				}
			},
			30_000,
		);
	}

	test("never reads local files for a file: URL", async () => {
		// The exact failure depends on how the host's resolver treats the
		// hostname "file", so only the security property is pinned.
		const before = await articleCount();
		const { exchange } = await hit("/file:///etc/passwd");
		expect(exchange.response.status).toBeGreaterThanOrEqual(400);
		expect(exchange.text).not.toContain("root:");
		expect(await articleCount()).toBe(before);
	}, 30_000);

	test("rejects an oversized declared response", async () => {
		const declaredResponse = await fetch(
			app.fixtures.url(route("too-large-declared")),
		);
		await declaredResponse.arrayBuffer();
		const declared = Number(declaredResponse.headers.get("content-length"));
		expect(declared).toBeGreaterThan(LIMITS.maxHtmlBytes);

		const routes = [route("too-large-declared")];
		const before = await articleCount();
		const hitsBefore = fixtureHits(routes);

		const first = await hit(clipPath("too-large-declared"));
		expectFailurePage(first.exchange, 422, [
			"declares",
			String(declared),
			String(LIMITS.maxHtmlBytes),
		]);
		expectFailureEvent(first.event, 422, "warn", "ResponseTooLargeError", {
			"clip.content_length": declared,
		});
		expect(await articleCount()).toBe(before);

		const hitsAfterFirst = fixtureHits(routes);
		expect(hitsAfterFirst - hitsBefore).toBe(1);

		const retry = await hit(clipPath("too-large-declared"));
		expectFailurePage(retry.exchange, 422, ["declares"]);
		expectFailureEvent(retry.event, 422, "warn", "ResponseTooLargeError", {
			"clip.content_length": declared,
		});
		expect(fixtureHits(routes) - hitsAfterFirst).toBe(1);
		expect(await articleCount()).toBe(before);
	}, 30_000);

	testWhen(
		app.fixtures.onLoopback,
		"rejects an oversized chunked response",
		"a public tunnel throttles the chunked body so the clip times out before the limit",
		async () => {
			const streamedResponse = await fetch(
				app.fixtures.url(route("too-large-stream")),
			);
			expect(streamedResponse.headers.get("content-length")).toBeNull();
			await streamedResponse.arrayBuffer();

			const routes = [route("too-large-stream")];
			const before = await articleCount();
			const hitsBefore = fixtureHits(routes);

			const first = await hit(clipPath("too-large-stream"));
			expectFailurePage(first.exchange, 422, [
				`sent more than ${LIMITS.maxHtmlBytes} bytes`,
			]);
			expectFailureEvent(first.event, 422, "warn", "ResponseTooLargeError");
			if (first.event) {
				expect(first.event["clip.content_length"]).toBeUndefined();
			}
			expect(await articleCount()).toBe(before);

			const hitsAfterFirst = fixtureHits(routes);
			expect(hitsAfterFirst - hitsBefore).toBe(1);
			const retry = await hit(clipPath("too-large-stream"));
			expectFailurePage(retry.exchange, 422, ["sent more than"]);
			expect(fixtureHits(routes) - hitsAfterFirst).toBe(1);
			expect(await articleCount()).toBe(before);
		},
		30_000,
	);

	test("rejects a response with no content type", async () => {
		const untitled = await fetch(app.fixtures.url(route("no-content-type")));
		expect(untitled.headers.get("content-type")).toBeNull();
		await untitled.arrayBuffer();

		const routes = [route("no-content-type")];
		const before = await articleCount();
		const hitsBefore = fixtureHits(routes);

		const first = await hit(clipPath("no-content-type"));
		expectFailurePage(first.exchange, 422, ["No content type specified"]);
		expectFailureEvent(first.event, 422, "warn", "UnsupportedContentTypeError");
		if (first.event) {
			expect(first.event["clip.content_type"]).toBeUndefined();
		}
		expect(await articleCount()).toBe(before);

		const hitsAfterFirst = fixtureHits(routes);
		expect(hitsAfterFirst - hitsBefore).toBe(1);
		const retry = await hit(clipPath("no-content-type"));
		expectFailurePage(retry.exchange, 422, ["No content type specified"]);
		expect(fixtureHits(routes) - hitsAfterFirst).toBe(1);
		expect(await articleCount()).toBe(before);
	}, 30_000);
});

describe("successful clips through the same paths", () => {
	test("follows a redirect chain to the final article", async () => {
		const routes = [route("chain-1"), route("chain-2"), route("chain-3")];
		const before = await articleCount();
		const hitsBefore = fixtureHits(routes);

		const first = await hit(clipPath("chain-1"));
		expect(first.exchange.response.status).toBe(200);
		expect(first.exchange.response.headers.get("content-type")).toContain(
			"text/html",
		);
		const { document } = parseHTML(first.exchange.text);
		expect(document.querySelector("article h2")?.textContent?.trim()).toBe(
			`Fixture ${route("chain-3")}`,
		);
		expect(await articleCount()).toBe(before + 1);
		expect(fixtureHits(routes) - hitsBefore).toBe(3);

		const hitsAfterFirst = fixtureHits(routes);
		const retry = await hit(clipPath("chain-1"));
		expect(retry.exchange.response.status).toBe(200);
		expect(fixtureHits(routes) - hitsAfterFirst).toBe(0);
		if (retry.event) expect(retry.event["cache.hit"]).toBe(true);
		expect(await articleCount()).toBe(before + 1);
	}, 30_000);

	for (const contentType of ["text/plain", "application/xhtml+xml"]) {
		const name = contentType === "text/plain" ? "plain" : "xhtml";
		test(`renders a supported ${contentType} response`, async () => {
			const routes = [route(name)];
			const before = await articleCount();
			const hitsBefore = fixtureHits(routes);

			const first = await hit(clipPath(name));
			expect(first.exchange.response.status).toBe(200);
			expect(first.exchange.response.headers.get("content-type")).toContain(
				"text/html",
			);
			const { document } = parseHTML(first.exchange.text);
			expect(document.querySelector("article h2")?.textContent?.trim()).toBe(
				`Fixture ${route(name)}`,
			);
			if (first.event) {
				expect(first.event).toMatchObject({
					level: "info",
					outcome: "ok",
					"http.response.status_code": 200,
					"clip.content_type": contentType,
				});
			}
			expect(await articleCount()).toBe(before + 1);
			expect(fixtureHits(routes) - hitsBefore).toBe(1);

			const hitsAfterFirst = fixtureHits(routes);
			const retry = await hit(clipPath(name));
			expect(retry.exchange.response.status).toBe(200);
			expect(fixtureHits(routes) - hitsAfterFirst).toBe(0);
			if (retry.event) expect(retry.event["cache.hit"]).toBe(true);
			expect(await articleCount()).toBe(before + 1);
		}, 30_000);
	}

	test("serves the error page directly", async () => {
		const { exchange, event } = await hit("/error");
		expect(exchange.response.status).toBe(200);
		expect(exchange.response.headers.get("content-type")).toContain(
			"text/html",
		);
		const { document } = parseHTML(exchange.text);
		const headings = Array.from(document.querySelectorAll("h1")).map(
			(heading) => heading.textContent?.trim(),
		);
		expect(headings).toContain("Failure to clip");
		expect(paragraphs(exchange).join(" ")).toContain("An error occurred");
		const id = exchange.response.headers.get("x-request-id");
		expect(document.querySelector("code")?.textContent).toBe(String(id));
		if (event) {
			expect(event).toMatchObject({
				level: "info",
				outcome: "ok",
				"http.response.status_code": 200,
			});
		}
	});
});
