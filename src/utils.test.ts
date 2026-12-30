import { describe, expect, test } from "bun:test";
import type { ReadablePage } from "./types";
import {
	formatDate,
	getArticleUrlFromPath,
	getOgDescription,
	getPlainTextSummary,
	hasText,
	publicOrigin,
} from "./utils";

function articleWithSummary(summary: string): ReadablePage {
	return {
		title: "Title",
		url: "https://example.test/article",
		author: null,
		tags: [],
		markdownContent: null,
		textContent: null,
		htmlContent: null,
		summary,
	};
}

const summaryWithVariantModel =
	"<p><em>Generated on 11/24/2026 04:53 PM using openai/gpt-oss-120b:presto</em></p><p>Black Friday streaming discounts unveiled.</p>\n<ul>\n<li>📌 Ad-free tier: saves $84/year.</li>\n</ul>";

describe("getPlainTextSummary", () => {
	test("removes the generation notice for model IDs with a variant suffix", () => {
		expect(
			getPlainTextSummary(articleWithSummary(summaryWithVariantModel), 30),
		).toStartWith("Black Friday streaming discounts unveiled.");
	});

	test("keeps text that follows the notice when it mentions 'using'", () => {
		const summary =
			"<p><em>Generated on 02/06/2025 08:21 PM using google/gemini-2.0-flash-001</em></p><p>Teams using Rust/C++ ship faster.</p>";
		expect(getPlainTextSummary(articleWithSummary(summary), 30)).toStartWith(
			"Teams using Rust/C++ ship faster.",
		);
	});
});

describe("getOgDescription", () => {
	test("removes the generation notice for model IDs with a variant suffix", () => {
		expect(
			getOgDescription(articleWithSummary(summaryWithVariantModel)),
		).toStartWith("Black Friday streaming discounts unveiled.");
	});
});

describe("generation notice stripping", () => {
	const text = "Generated on demand using esbuild, our pages stay fast.";

	test("leaves article text alone in descriptions", () => {
		const article = { ...articleWithSummary(""), textContent: text };
		expect(getOgDescription(article)).toBe(text);
	});

	test("leaves article text alone in plain-text summaries", () => {
		const article = {
			...articleWithSummary(""),
			summary: null,
			textContent: text,
		};
		expect(getPlainTextSummary(article, 100)).toStartWith(text);
	});
});

describe("getArticleUrlFromPath", () => {
	test.each([
		[
			"/https://paulgraham.com/submarine.html",
			"https://paulgraham.com/submarine.html",
		],
		["/https://example.com/index.html", "https://example.com/index.html"],
		["/example.com/a/b", "example.com/a/b"],
		[
			"/https://fa.wikipedia.org/wiki/%D9%85%D8%A7%D9%87",
			"https://fa.wikipedia.org/wiki/ماه",
		],
		["/https://example.com/%E0%A4%A", "https://example.com/%E0%A4%A"],
		["/", ""],
	])("%s -> %s", (path, expected) => {
		expect(getArticleUrlFromPath(path)).toBe(expected);
	});
});

describe("formatDate", () => {
	test("formats a valid date", () => {
		expect(formatDate(new Date("2026-11-20T10:00:00Z"))).toBe("2026-11-20");
	});

	test("returns an empty string for an invalid date instead of throwing", () => {
		expect(formatDate(new Date("19 minutes ago"))).toBe("");
	});
});

describe("hasText", () => {
	test("is false only for null, undefined and the empty string", () => {
		expect([null, undefined, ""].map((value) => hasText(value))).toEqual([
			false,
			false,
			false,
		]);
		expect([" ", "0", "text"].map((value) => hasText(value))).toEqual([
			true,
			true,
			true,
		]);
	});
});

describe("publicOrigin", () => {
	const request = (headers: Record<string, string> = {}) =>
		new Request("http://localhost:4321/https://example.com", { headers });

	test("prefers BASE_URL, keeping only its origin", () => {
		expect(
			publicOrigin(
				request({ host: "evil.test" }),
				"https://yazzy.carter.works/some/path",
			),
		).toBe("https://yazzy.carter.works");
	});

	test("uses the Host header and X-Forwarded-Proto behind a proxy like Fly's", () => {
		expect(
			publicOrigin(
				request({ host: "yazzy.carter.works", "x-forwarded-proto": "https" }),
				undefined,
			),
		).toBe("https://yazzy.carter.works");
	});

	test("prefers X-Forwarded-Host, and the first of several forwarded values", () => {
		expect(
			publicOrigin(
				request({
					host: "internal:8080",
					"x-forwarded-host": "public.test, internal:8080",
					"x-forwarded-proto": "https, http",
				}),
				undefined,
			),
		).toBe("https://public.test");
	});

	test("keeps a port and an IPv6 host", () => {
		expect(publicOrigin(request({ host: "127.0.0.1:4321" }), undefined)).toBe(
			"http://127.0.0.1:4321",
		);
		expect(publicOrigin(request({ host: "[::1]:4321" }), undefined)).toBe(
			"http://[::1]:4321",
		);
	});

	test("ignores malformed hosts and protocols", () => {
		expect(
			publicOrigin(
				request({
					host: "evil.test/<script>",
					"x-forwarded-proto": "javascript",
				}),
				undefined,
			),
		).toBe("http://localhost:4321");
	});

	test("falls back to the request when BASE_URL is not a URL", () => {
		expect(publicOrigin(request(), "not a url")).toBe("http://localhost:4321");
	});
});
