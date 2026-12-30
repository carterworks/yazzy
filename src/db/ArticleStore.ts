import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { facet } from "../services/telemetry";
import type { ReadablePage } from "../types";

const LIST_DELIMITER = "|";

const telemetry = facet<{ hit: boolean }>("cache");

interface ArticleRow {
	readonly url: string;
	readonly title: string | null;
	readonly language: string | null;
	readonly direction: string | null;
	readonly author: string | null;
	readonly published: number | null;
	readonly topics: string | null;
	readonly tags: string | null;
	readonly markdownContent: string | null;
	readonly textContent: string | null;
	readonly htmlContent: string | null;
	readonly createdAt: number | null;
	readonly summary: string | null;
}

const storedDate = (epochMillis: number | null): Date | undefined =>
	Option.fromNullOr(epochMillis).pipe(
		Option.flatMap(DateTime.make),
		Option.map(DateTime.toDateUtc),
		Option.getOrUndefined,
	);

function toReadablePage(row: ArticleRow): ReadablePage {
	return {
		...row,
		direction: row.direction as ReadablePage["direction"],
		published: storedDate(row.published),
		createdAt: storedDate(row.createdAt),
		tags: (row.tags ?? "").split(LIST_DELIMITER),
	};
}

function toRow(article: ReadablePage) {
	const row: Record<string, string | number | null> = {
		url: article.url,
		title: article.title,
		author: article.author,
		tags: article.tags.join(LIST_DELIMITER),
		markdownContent: article.markdownContent,
		textContent: article.textContent,
		htmlContent: article.htmlContent,
	};
	// Left out rather than null, so createdAt still gets its column default.
	if (article.language !== undefined) row["language"] = article.language;
	if (article.direction !== undefined) row["direction"] = article.direction;
	if (article.published !== undefined)
		row["published"] = article.published.getTime();
	if (article.createdAt !== undefined)
		row["createdAt"] = article.createdAt.getTime();
	if (article.summary !== undefined) row["summary"] = article.summary;
	return row;
}

export interface ArticleStoreShape {
	readonly insert: (article: ReadablePage) => Effect.Effect<void, SqlError>;
	readonly get: (
		url: string,
	) => Effect.Effect<ReadablePage | undefined, SqlError>;
	readonly setSummary: (
		url: string,
		summary: string,
	) => Effect.Effect<void, SqlError>;
	readonly count: Effect.Effect<number, SqlError>;
	readonly recent: (
		limit?: number,
	) => Effect.Effect<ReadonlyArray<ReadablePage>, SqlError>;
}

/** Clipped articles, keyed by their URL. */
export class ArticleStore extends Context.Service<
	ArticleStore,
	ArticleStoreShape
>()("yazzy/db/ArticleStore") {
	static readonly layer = Layer.effect(
		ArticleStore,
		Effect.gen(function* () {
			const sql = yield* SqlClient;
			return ArticleStore.of({
				insert: Effect.fn("ArticleStore.insert")(function* (article) {
					yield* sql`INSERT INTO articles ${sql.insert(toRow(article))}`.pipe(
						telemetry.timed("insert"),
					);
				}),
				get: Effect.fn("ArticleStore.get")(function* (url) {
					const [row] =
						yield* sql<ArticleRow>`SELECT * FROM articles WHERE url = ${url} LIMIT 1`.pipe(
							telemetry.timed("lookup"),
						);
					telemetry.set({ hit: row !== undefined });
					return row === undefined ? undefined : toReadablePage(row);
				}),
				setSummary: Effect.fn("ArticleStore.setSummary")(
					function* (url, summary) {
						yield* sql`UPDATE articles SET summary = ${summary} WHERE url = ${url}`;
					},
				),
				count: sql<{
					count: number;
				}>`SELECT count(*) AS count FROM articles`.pipe(
					Effect.map(([row]) => Number(row?.count ?? 0)),
				),
				recent: (limit = 10) =>
					sql<ArticleRow>`SELECT * FROM articles
						WHERE trim(coalesce(title, '')) != ''
						ORDER BY CASE WHEN createdAt IS NULL THEN published ELSE createdAt END DESC
						LIMIT ${limit}`.pipe(
						Effect.map((rows) => rows.map(toReadablePage)),
					),
			});
		}),
	);
}
