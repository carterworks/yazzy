import { Cause, DateTime, Effect, Exit, Layer, Option } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { JSX } from "hono/jsx/jsx-runtime";
import { AppConfig } from "../app/AppConfig";
import { ArticleStore } from "../db/ArticleStore";
import { Clipper, clipFailureStatus } from "../services/clipper";
import { Markdown } from "../services/markdown";
import { Summarizer } from "../services/summarizer";
import { event } from "../services/telemetry";
import { getArticleUrlFromPath, hasText, publicOrigin } from "../utils";
import { themeFromCookie } from "../views/Layout";
import {
	ClipPage,
	ErrorPage,
	HomePage,
	SummaryFragment,
	type SummaryResult,
} from "../views/pages";
import { UiPage } from "../views/UiPage";

const HTML = "text/html; charset=utf-8";

const markup = (node: JSX.Element) =>
	Effect.map(
		Effect.promise(() => Promise.resolve(node)),
		String,
	);

const render = (node: JSX.Element, status = 200) =>
	Effect.map(markup(node), (html) =>
		HttpServerResponse.text(`<!DOCTYPE html>${html}`, {
			status,
			contentType: HTML,
		}),
	);

const fragment = (node: JSX.Element) =>
	Effect.map(markup(node), (html) =>
		HttpServerResponse.text(html, { contentType: HTML }),
	);

/** The request's URL, keeping a path that starts with `//` as a path. */
const requestUrl = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
	Option.getOrElse(
		HttpServerRequest.toURL(request),
		() => new URL("http://localhost/"),
	),
);

const theme = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
	themeFromCookie(request.cookies["theme"]),
);

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const home = HttpRouter.add(
	"GET",
	"/",
	Effect.gen(function* () {
		const recent = yield* (yield* ArticleStore).recent();
		return yield* render(<HomePage theme={yield* theme} recent={recent} />);
	}),
);

const errorPage = HttpRouter.add(
	"GET",
	"/error",
	Effect.gen(function* () {
		const message =
			(yield* requestUrl).searchParams.get("message") ?? "An error occurred";
		return yield* render(
			<ErrorPage
				theme={yield* theme}
				message={message}
				requestId={event.id()}
			/>,
		);
	}),
);

const summary = HttpRouter.add(
	"GET",
	"/api/summary",
	Effect.gen(function* () {
		const summarizer = yield* Summarizer;
		const url = (yield* requestUrl).searchParams.get("url") ?? "";
		if (!summarizer.enabled) {
			return yield* fragment(<SummaryFragment result={{ _tag: "None" }} />);
		}
		const store = yield* ArticleStore;
		const result: SummaryResult = yield* Effect.gen(function* () {
			const article = yield* store.get(url);
			if (article === undefined) {
				return {
					_tag: "Failed",
					message: `Article not found for URL ${url}`,
				} as const;
			}
			const language = article.language ?? "";
			if (hasText(article.summary)) {
				return { _tag: "Summary", html: article.summary, language } as const;
			}
			if (!hasText(article.textContent)) return { _tag: "None" } as const;
			const html = yield* summarizer.summarize(article.textContent);
			if (html !== "") yield* store.setSummary(url, html);
			return { _tag: "Summary", html, language } as const;
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					event.error(error);
					return { _tag: "Failed", message: errorMessage(error) } as const;
				}),
			),
		);
		return yield* fragment(<SummaryFragment result={result} />);
	}),
);

/** The URL a clip path names: `/<url>` plus the request's own query string. */
function articleUrl(request: URL): URL | undefined {
	const path = getArticleUrlFromPath(request.pathname);
	if (path === "") return undefined;
	const withScheme =
		path.startsWith("http://") || path.startsWith("https://")
			? path
			: `https://${path}`;
	try {
		const url = new URL(withScheme);
		for (const [key, value] of request.searchParams.entries()) {
			url.searchParams.append(key, value);
		}
		return url;
	} catch {
		return undefined;
	}
}

const clip = HttpRouter.add(
	"GET",
	"/*",
	Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const url = articleUrl(yield* requestUrl);
		if (url === undefined)
			return HttpServerResponse.redirect("/", { status: 302 });

		const store = yield* ArticleStore;
		const clipper = yield* Clipper;
		const visitorTheme = yield* theme;
		const clipped = yield* store.get(url.toString()).pipe(
			Effect.flatMap((cached) =>
				cached === undefined
					? clipper.clip(url).pipe(Effect.tap(store.insert))
					: Effect.succeed(cached),
			),
			Effect.exit,
		);
		if (Exit.isFailure(clipped)) {
			const error = Cause.squash(clipped.cause);
			event.error(error);
			return yield* render(
				<ErrorPage
					theme={visitorTheme}
					message={errorMessage(error)}
					requestId={event.id()}
				/>,
				clipFailureStatus(error),
			);
		}
		const article = clipped.value;

		const summaryMarkdown = hasText(article.summary)
			? yield* (yield* Markdown).fromHtml(article.summary, article.url)
			: undefined;
		const { baseUrl } = yield* AppConfig;
		const origin = publicOrigin(
			{
				url: (yield* requestUrl).href,
				headers: new Headers(request.headers),
			},
			Option.getOrUndefined(baseUrl),
		);
		return yield* render(
			<ClipPage
				theme={visitorTheme}
				article={article}
				summaryMarkdown={summaryMarkdown}
				origin={origin}
				now={yield* DateTime.nowAsDate}
				summary={(yield* Summarizer).enabled}
			/>,
		);
	}),
);

const ui = HttpRouter.add(
	"GET",
	"/ui",
	Effect.gen(function* () {
		return yield* render(<UiPage theme={yield* theme} />);
	}),
);

export const PageRoutes = Layer.mergeAll(home, errorPage, summary, clip, ui);
