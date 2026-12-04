import { Effect } from "effect";
import { run } from "../app/runtime";
import { ArticleStore } from "../db/ArticleStore";
import type { ReadablePage } from "../types";

/** The article store for code outside Effect. */
export const cache = {
	insertArticle: (article: ReadablePage) =>
		run(ArticleStore.use((store) => store.insert(article))),

	getArticle: (url: string) => run(ArticleStore.use((store) => store.get(url))),

	addSummary: (url: string, summary: string) =>
		run(ArticleStore.use((store) => store.setSummary(url, summary))),

	getArticleCount: () => run(ArticleStore.use((store) => store.count)),

	getRecentArticles: (limit?: number) =>
		run(
			ArticleStore.use((store) => store.recent(limit)).pipe(
				Effect.map((articles) => [...articles]),
			),
		),
};
