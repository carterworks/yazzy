import { DateTime, Effect, FileSystem, Layer, Stream } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ArticleStore } from "../db/ArticleStore";
import type {
	DumpBusy,
	FreeSpaceUnknown,
	NotEnoughSpace,
} from "../db/snapshot";
import { snapshotDatabase } from "../db/snapshot";
import { OgImage } from "../services/og-image";
import { event, facet } from "../services/telemetry";
import { hasText } from "../utils";

const dump = facet<{ source: "memory" | "file"; bytes: number }>("dump");

const searchParams = Effect.map(
	HttpServerRequest,
	(request) => new URL(request.url, "http://localhost").searchParams,
);

const text = (body: string, status = 200, headers?: Record<string, string>) =>
	HttpServerResponse.text(body, { status, contentType: "text/plain", headers });

const clip = HttpRouter.add(
	"GET",
	"/api/clip",
	Effect.gen(function* () {
		const url = (yield* searchParams).get("url");
		if (!hasText(url)) return text(`Value '${url}' is not a valid URL`, 400);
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

// One dump at a time; a second request is told to come back rather than
// waiting on a lock a slow reader could hold indefinitely.
const RETRY_AFTER_SECONDS = "5";

/** The answer a dump that can't start is shown with; only the 500 is unexpected. */
export const dumpRefusal = (
	error: DumpBusy | NotEnoughSpace | FreeSpaceUnknown,
) => {
	switch (error._tag) {
		case "DumpBusy":
			return text("A database dump is already running; retry shortly.", 503, {
				"Retry-After": RETRY_AFTER_SECONDS,
			});
		case "NotEnoughSpace":
			return text(
				`Not enough free space for a database dump: need ${error.needed} bytes, have ${error.available}.`,
				507,
			);
		case "FreeSpaceUnknown":
			return text(
				"Free space could not be determined, so the database dump was not taken.",
				507,
			);
	}
};

const dbDump = HttpRouter.add(
	"GET",
	"/api/db-dump",
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const snapshot = yield* snapshotDatabase().pipe(dump.timed("snapshot"));
		dump.set({ source: snapshot.source, bytes: snapshot.bytes });
		const filename = `yazzy-dump-${DateTime.formatIso(yield* DateTime.now)}.sqlite3`;
		// The stream's finalizer removes the copy when the response finishes or
		// the client disconnects, so no TTL can outlive it.
		const body = fs
			.stream(snapshot.path, { chunkSize: 64 * 1024 })
			.pipe(Stream.ensuring(snapshot.remove));
		return HttpServerResponse.stream(body, {
			contentType: "application/vnd.sqlite3",
			contentLength: snapshot.bytes,
			headers: { "Content-Disposition": `attachment; filename=${filename}` },
		});
	}).pipe(
		Effect.catchTags({
			DumpBusy: (error) => Effect.succeed(dumpRefusal(error)),
			NotEnoughSpace: (error) => Effect.succeed(dumpRefusal(error)),
			FreeSpaceUnknown: (error) => Effect.succeed(dumpRefusal(error)),
		}),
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
		if (!hasText(articleUrl)) return text("Missing url parameter", 400);

		const article = yield* (yield* ArticleStore).get(articleUrl);
		if (article === undefined) return text("Article not found", 404);

		const png = yield* (yield* OgImage).render({
			hostname: new URL(article.url).hostname.replace("www.", ""),
			title: article.title || "Untitled",
			author: params.get("author") || article.author || null,
			published: params.get("published") || null,
			theme: params.get("theme") || "light",
			direction:
				article.direction === "rtl" || article.direction === "ltr"
					? article.direction
					: null,
		});
		return HttpServerResponse.uint8Array(png, {
			contentType: "image/png",
			headers: { "Cache-Control": "public, max-age=31536000, immutable" },
		});
	}),
);

export const ApiRoutes = Layer.mergeAll(clip, articleCount, dbDump, og);
