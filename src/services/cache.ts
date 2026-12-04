import { Effect } from "effect";
import { run } from "../app/runtime";
import { ArticleStore } from "../db/ArticleStore";
import type { ReadablePage } from "../types";
import { facet } from "./telemetry";

type CacheFields = { hit: boolean };
const telemetry = facet<CacheFields>("cache");

/** The article store for code outside Effect, with today's cache.* telemetry. */
export const cache = {
	insertArticle: (article: ReadablePage) =>
		telemetry.time("insert", () =>
			run(ArticleStore.use((store) => store.insert(article))),
		),

	async getArticle(url: string) {
		const article = await telemetry.time("lookup", () =>
			run(ArticleStore.use((store) => store.get(url))),
		);
		telemetry.set({ hit: article !== undefined });
		return article;
	},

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
