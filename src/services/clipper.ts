import { Defuddle } from "defuddle/node";
import {
	Context,
	DateTime,
	Duration,
	Effect,
	Layer,
	Option,
	Schema,
	Stream,
} from "effect";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { parseHTML } from "linkedom";
import { AppConfig } from "../app/AppConfig";
import type { ReadablePage } from "../types";
import { hasText } from "../utils";
import { getArticleLocale } from "./article-locale";
import { Markdown } from "./markdown";
import { NonPublicUrlError, PublicFetch } from "./public-fetch";
import { facet } from "./telemetry";

type ClipFields = {
	host: string;
	upstream_status: number;
	content_type: string;
	content_length: number;
	html_bytes: number;
	markdown_chars: number;
	invalid_urls: number;
};
const telemetry = facet<ClipFields>("clip");

const fields = {
	message: Schema.String,
	cause: Schema.optional(Schema.Defect()),
};

/** The site being clipped responded with an error status. */
export class UpstreamHttpError extends Schema.TaggedError<UpstreamHttpError>()(
	"UpstreamHttpError",
	fields,
) {}

/** The site being clipped couldn't be reached at all. */
export class UpstreamFetchError extends Schema.TaggedError<UpstreamFetchError>()(
	"UpstreamFetchError",
	fields,
) {}

export class UnsupportedContentTypeError extends Schema.TaggedError<UnsupportedContentTypeError>()(
	"UnsupportedContentTypeError",
	fields,
) {}

export class ExtractionError extends Schema.TaggedError<ExtractionError>()(
	"ExtractionError",
	fields,
) {}

/** The site didn't finish responding within CLIP_TIMEOUT_MS. */
export class UpstreamTimeoutError extends Schema.TaggedError<UpstreamTimeoutError>()(
	"UpstreamTimeoutError",
	fields,
) {}

/** The page is bigger than CLIP_MAX_HTML_BYTES. */
export class ResponseTooLargeError extends Schema.TaggedError<ResponseTooLargeError>()(
	"ResponseTooLargeError",
	fields,
) {}

export type ClipError =
	| NonPublicUrlError
	| UpstreamHttpError
	| UpstreamFetchError
	| UnsupportedContentTypeError
	| ExtractionError
	| UpstreamTimeoutError
	| ResponseTooLargeError;

/** The status a failed clip is shown with; anything unexpected is a 500. */
export function clipFailureStatus(error: unknown): number {
	switch ((error as Partial<ClipError> | null)?._tag) {
		case "UnsupportedContentTypeError":
		case "NonPublicUrlError":
		case "ResponseTooLargeError":
			return 422;
		case "UpstreamTimeoutError":
			return 504;
		case "UpstreamHttpError":
		case "UpstreamFetchError":
			return 502;
		default:
			return 500;
	}
}

const supportedContentTypes = [
	"text/html",
	"application/xhtml+xml",
	"text/plain",
	"application/xml", // XML that might contain HTML
	"text/xml", // XML that might contain HTML
	// text/plain is already included and handles:
	// - text/markdown
	// - text/csv
	// - other text formats
];

/** Polyfill APIs that linkedom doesn't implement but defuddle expects. */
function patchLinkedomDocument(doc: Document, url: string): void {
	const d = doc as unknown as Record<string, unknown>;
	d["styleSheets"] ??= [];
	const dv = d["defaultView"] as Record<string, unknown> | null | undefined;
	if (dv !== null && dv !== undefined) {
		dv["getComputedStyle"] ??= () => ({ display: "" });
	}
	d["URL"] = url;
}

const readBody = (
	response: HttpClientResponse.HttpClientResponse,
	url: URL,
	maxBytes: number,
) =>
	Effect.gen(function* () {
		const tooLarge = (detail: string) =>
			new ResponseTooLargeError({
				message: `${url.toString()} ${detail}; the limit is ${maxBytes} bytes`,
			});
		const declared = Number(response.headers["content-length"]);
		if (declared > 0) telemetry.set({ content_length: declared });
		if (declared > maxBytes) {
			return yield* tooLarge(`declares ${declared} bytes`);
		}
		const chunks: Uint8Array[] = [];
		let total = 0;
		yield* response.stream.pipe(
			Stream.mapError(
				(cause) =>
					new UpstreamFetchError({
						message: `Failed to fetch ${url.toString()}`,
						cause,
					}),
			),
			Stream.runForEach((chunk) => {
				total += chunk.byteLength;
				if (total > maxBytes) {
					return Effect.fail(tooLarge(`sent more than ${maxBytes} bytes`));
				}
				chunks.push(chunk);
				return Effect.void;
			}),
		);
		const bytes = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	});

function statusText(response: HttpClientResponse.HttpClientResponse): string {
	return HttpClientResponse.toWeb(response).pipe(
		Option.map((web) => web.statusText),
		Option.getOrElse(() => ""),
	);
}

function normalizePage(document: Document, url: URL): void {
	// force lazy-loaded images to load
	const LAZY_DATA_ATTRS = [
		"data-src",
		"data-lazy-src",
		"data-srcset",
		"data-td-src-property",
	];
	for (const dataAttr of LAZY_DATA_ATTRS) {
		const images = Array.from(document.querySelectorAll(`img[${dataAttr}]`));
		for (const img of images) {
			const src = img.getAttribute(dataAttr);
			if (hasText(src)) {
				img.setAttribute("src", src);
			}
		}
	}
	// make all images and videos absolute referencers
	const selectorsToNormalize = [
		["img", "src"],
		["video", "src"],
		["a", "href"],
		["img", "srcset"],
		["video", "poster"],
		["source", "src"],
		["object", "data"],
		["iframe", "src"],
		["input", "src"],
		["track", "src"],
		["embed", "src"],
	];
	let invalidUrls = 0;
	for (const [selector, attribute] of selectorsToNormalize) {
		invalidUrls += normalizeResourceUrls(document, url, selector, attribute);
	}
	telemetry.set({ invalid_urls: invalidUrls });
}

function normalizeResourceUrls(
	document: Document,
	url: URL,
	selector: string,
	attribute: string,
): number {
	let invalid = 0;
	for (const element of Array.from(document.querySelectorAll(selector))) {
		const value = element.getAttribute(attribute);
		if (!hasText(value)) {
			continue;
		}

		if (attribute === "srcset") {
			// Handle srcset which can have multiple URLs and descriptors
			const newSrcset = value
				.split(",")
				.map((part: string) => {
					const trimmedPart = part.trim();
					const urlMatch = trimmedPart.match(/^(\S+)(\s+.*)?$/);
					if (urlMatch !== null) {
						try {
							const absoluteUrl = new URL(urlMatch[1], url.href).href;
							return absoluteUrl + (urlMatch[2] || "");
						} catch {
							invalid++;
							return "";
						}
					}
					return ""; // Return empty for parts that don't match expected format
				})
				.filter((part: string) => part !== "") // Remove parts that were invalid or empty
				.join(", ");
			if (newSrcset !== "") {
				element.setAttribute(attribute, newSrcset);
			} else {
				// If all parts were invalid, remove the attribute
				element.removeAttribute(attribute);
			}
		} else {
			// Handle single URL attributes like src, href, poster
			try {
				const absoluteUrl = new URL(value, url.href).href;
				element.setAttribute(attribute, absoluteUrl);
			} catch {
				invalid++;
				element.removeAttribute(attribute);
			}
		}
	}
	return invalid;
}

// Utility function to get meta content by name or property
function getMetaContent(
	document: Document,
	attr: string,
	value: string,
): string {
	const element = document.querySelector(`meta[${attr}='${value}']`);
	const content = element?.getAttribute("content");
	if (!hasText(content)) {
		return "";
	}
	return content.trim();
}

function convertMarkdownToPlainText(markdown: string): string {
	const rules = [
		// Headers
		{ filter: /^\s*#+\s+/gm, replacement: "" },
		// Horizontal rules
		{ filter: /^\s*[-*_]{3,}\s*$/gm, replacement: "" },
		// Code blocks
		{ filter: /^\s*```[\s\S]*?```\s*$/gm, replacement: "" },
		{ filter: /^\s*`[\s\S]*?`\s*$/g, replacement: "" },
		// Links and images
		{ filter: /\[([^\]]+)\]\([^)]+\)/g, replacement: "$1" },
		{ filter: /!\[([^\]]*)\]\([^)]+\)/g, replacement: "" },
		// HTML tags
		{ filter: /<[^>]+>/g, replacement: "" },
		// Bold and italic
		{ filter: /(\*\*|__)(.*?)\1/g, replacement: "$2" },
		{ filter: /(\*|_)(.*?)\1/g, replacement: "$2" },
		// Strikethrough
		{ filter: /~~(.*?)~~/g, replacement: "$1" },
		// Blockquotes
		{ filter: /^\s*>\s*/gm, replacement: "" },
		// Lists
		{ filter: /^\s*[-*+]\s+/gm, replacement: "" },
		{ filter: /^\s*\d+\.\s+/gm, replacement: "" },
		// Tables
		{ filter: /\|.*\|/g, replacement: "" },
		{ filter: /^\s*\|[-|]+\|\s*$/gm, replacement: "" },
		// Line breaks
		{ filter: /\s{2,}$/gm, replacement: " " },
		{ filter: /\\\n/g, replacement: " " },
		// Escaped characters
		{ filter: /\\([\\`*_{}[\]()#+\-.!])/g, replacement: "$1" },
		// Clean up extra whitespace
		{ filter: /\n{3,}/g, replacement: "\n\n" },
		{ filter: /^\s+|\s+$/g, replacement: "" },
	];

	let plainText = markdown;
	for (const rule of rules) {
		plainText = plainText.replace(rule.filter, rule.replacement);
	}
	return plainText;
}

// Sites sometimes give relative text such as "19 minutes ago", which parses to
// an invalid Date that later throws in toISOString().
function parsePublished(value: string | null | undefined): Date | undefined {
	const text =
		typeof value === "string" ? value.trim().split(/,\s+/g)[0] : value;
	if (!hasText(text)) return undefined;
	// DateTime.make reads a date without a zone as UTC, not as local time, so it
	// would change the dates yazzy already shows.
	// @effect-diagnostics-next-line globalDate:off
	const date = new Date(text);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

export class Clipper extends Context.Service<
	Clipper,
	{
		/** Downloads a page within the clip limits and extracts its article. */
		readonly clip: (url: URL) => Effect.Effect<ReadablePage, ClipError>;
	}
>()("yazzy/services/clipper") {
	static readonly layer = Layer.effect(
		Clipper,
		Effect.gen(function* () {
			const { clip: limits } = yield* AppConfig;
			const publicFetch = yield* PublicFetch;
			const markdown = yield* Markdown;

			// One deadline covers every redirect hop and the body, so a slow or
			// endless response can't hold a request open. The size cap applies to
			// decoded bytes, which also bounds compressed responses that expand far
			// beyond their length.
			const download = (url: URL) =>
				Effect.gen(function* () {
					const { response, url: finalUrl } = yield* publicFetch
						.get(url, { "User-Agent": "YazzyWebClipper/0.0.1" })
						.pipe(
							Effect.catchTag("PublicFetchError", (cause) =>
								Effect.fail(
									new UpstreamFetchError({
										message: `Failed to fetch ${url.toString()}`,
										cause,
									}),
								),
							),
						);
					telemetry.set({ upstream_status: response.status });
					if (response.status < 200 || response.status > 299) {
						return yield* new UpstreamHttpError({
							message: `Failed to fetch ${url.toString()}: ${response.status} ${statusText(response)}`,
						});
					}
					const contentType = response.headers["content-type"];
					if (!hasText(contentType)) {
						return yield* new UnsupportedContentTypeError({
							message: `No content type specified for ${url.toString()}`,
						});
					}
					const baseContentType = contentType
						.split(";")[0]!
						.trim()
						.toLowerCase();
					telemetry.set({ content_type: baseContentType });
					if (!supportedContentTypes.includes(baseContentType)) {
						return yield* new UnsupportedContentTypeError({
							message: `URL "${url.toString()}" has unsupported content type: ${baseContentType}`,
						});
					}
					const bytes = yield* readBody(response, url, limits.maxHtmlBytes);
					telemetry.set({ html_bytes: bytes.byteLength });
					return { html: new TextDecoder().decode(bytes), url: finalUrl };
				}).pipe(
					Effect.scoped,
					Effect.timeoutOrElse({
						duration: Duration.millis(limits.timeoutMs),
						orElse: () =>
							Effect.fail(
								new UpstreamTimeoutError({
									message: `${url.toString()} didn't finish responding within ${limits.timeoutMs} ms`,
								}),
							),
					}),
					telemetry.timed("fetch"),
				);

			const clip = Effect.fn("Clipper.clip")(function* (url: URL) {
				telemetry.set({ host: url.hostname });
				const page = yield* download(url);
				const pageUrl = page.url;
				const pageDocument = yield* Effect.sync(() => {
					const { document } = parseHTML(page.html);
					patchLinkedomDocument(document, pageUrl.toString());
					return document;
				}).pipe(telemetry.timed("parse"));
				normalizePage(pageDocument, pageUrl);

				const article = yield* Effect.promise(() =>
					Defuddle(pageDocument, pageUrl.toString()),
				).pipe(telemetry.timed("extract"));
				if (article === null || article === undefined) {
					return yield* new ExtractionError({
						message: `Failed to parse article contents of "${url.toString()}"`,
					});
				}
				const locale = getArticleLocale(pageDocument, article.content);

				// TODO: reimplement code syntax highlighting with shiki
				// TODO: reimplement header linking

				const markdownBody = yield* markdown
					.fromHtml(article.content, pageUrl.toString())
					.pipe(telemetry.timed("markdown"));
				telemetry.set({ markdown_chars: markdownBody.length });
				if (markdownBody.trim() === "") {
					return yield* new ExtractionError({
						message: `No readable content found at "${url.toString()}"`,
					});
				}

				// Fetch byline, meta author, property author, or site name
				const author =
					article.author ||
					getMetaContent(pageDocument, "name", "author") ||
					getMetaContent(pageDocument, "property", "author") ||
					getMetaContent(pageDocument, "property", "og:site_name");

				const tags = [
					"clippings",
					...(
						pageDocument
							.querySelector("meta[name='keywords' i]")
							?.getAttribute("content")
							?.split(",") ?? []
					).map((keyword) => keyword.split(" ").join("")),
					...(article.schemaOrgData?.articleSection ?? []),
				];

				const published = parsePublished(
					article.published ||
						article.schemaOrgData?.datePublished ||
						pageDocument.querySelector("time")?.getAttribute("datetime"),
				);

				const title =
					article.title ||
					article.schemaOrgData.headline ||
					article.schemaOrgData.name ||
					pageDocument.title;

				const textContent = yield* Effect.sync(() =>
					convertMarkdownToPlainText(markdownBody),
				).pipe(telemetry.timed("plaintext"));

				const clipped: ReadablePage = {
					title,
					...locale,
					url: url.toString(),
					published,
					createdAt: yield* DateTime.nowAsDate,
					author,
					tags,
					markdownContent: markdownBody,
					textContent,
					htmlContent: article.content,
				};
				return clipped;
			});

			return Clipper.of({ clip });
		}),
	);
}
