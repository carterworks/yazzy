import { Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ArticleStore } from "../db/ArticleStore";
import { snapshotDatabase } from "../db/snapshot";
import { OgImage } from "../services/og-image";
import { event, facet } from "../services/telemetry";

const dump = facet<{ source: "memory" | "file"; bytes: number }>("dump");

const searchParams = Effect.map(
	HttpServerRequest,
	(request) => new URL(request.url, "http://localhost").searchParams,
);

const text = (body: string, status = 200) =>
	HttpServerResponse.text(body, { status, contentType: "text/plain" });

const clip = HttpRouter.add(
	"GET",
	"/api/clip",
	Effect.gen(function* () {
		const url = (yield* searchParams).get("url");
		if (!url) return text(`Value '${url}' is not a valid URL`, 400);
		return HttpServerResponse.redirect(`/${url}`, { status: 302 });
	}),
);

const articleCount = HttpRouter.add(
	"GET",
	"/api/article-count",
	Effect.gen(function* () {
		const store = yield* ArticleStore;
		return text((yield* store.count).toString());
	}),
);

const dbDump = HttpRouter.add(
	"GET",
	"/api/db-dump",
	Effect.gen(function* () {
		const snapshot = yield* snapshotDatabase.pipe(dump.timed("snapshot"));
		dump.set({ source: snapshot.source, bytes: snapshot.bytes });
		const filename = `yazzy-dump-${new Date().toISOString()}.sqlite3`;
		return HttpServerResponse.stream(snapshot.stream, {
			contentType: "application/vnd.sqlite3",
			contentLength: snapshot.bytes,
			headers: { "Content-Disposition": `attachment; filename=${filename}` },
		});
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				event.error(error);
				return text(`Database dump failed: ${error}`, 500);
			}),
		),
	),
);

const og = HttpRouter.add(
	"GET",
	"/api/og",
	Effect.gen(function* () {
		const params = yield* searchParams;
		const articleUrl = params.get("url");
		if (!articleUrl) return text("Missing url parameter", 400);

		const article = yield* (yield* ArticleStore).get(articleUrl);
		if (!article) return text("Article not found", 404);

		const png = yield* (yield* OgImage).render({
			hostname: new URL(article.url).hostname.replace("www.", ""),
			title: article.title || "Untitled",
			author: params.get("author") || article.author || null,
			published: params.get("published") || null,
			theme: params.get("theme") || "light",
		});
		return HttpServerResponse.uint8Array(png, {
			contentType: "image/png",
			headers: { "Cache-Control": "public, max-age=31536000, immutable" },
		});
	}),
);

/** Every path these routes answer, so a host can send just those here. */
export const API_PATHS: ReadonlySet<string> = new Set([
	"/api/clip",
	"/api/article-count",
	"/api/db-dump",
	"/api/og",
]);

export const ApiRoutes = Layer.mergeAll(clip, articleCount, dbDump, og);
