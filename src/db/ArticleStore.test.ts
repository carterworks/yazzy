import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { ReadablePage } from "../types";
import { ArticleStore } from "./ArticleStore";
import { runWith, testDatabase } from "./testing";

const article: ReadablePage = {
	url: "https://store.test/article",
	title: "Stored",
	language: "fr",
	direction: "ltr",
	author: "Ada",
	published: new Date("2023-11-07T09:30:00Z"),
	tags: ["one", "two"],
	markdownContent: "Body",
	textContent: "Body",
	htmlContent: "<p>Body</p>",
};

describe("ArticleStore", () => {
	test("returns an article as it was stored, with a creation time", async () => {
		const stored = await runWith(
			testDatabase(),
			ArticleStore.use((store) =>
				store.insert(article).pipe(Effect.andThen(store.get(article.url))),
			),
		);
		expect(stored).toMatchObject({ ...article, summary: null });
		expect(stored?.createdAt).toBeInstanceOf(Date);
		expect(
			Math.abs(Date.now() - (stored?.createdAt?.getTime() ?? 0)),
		).toBeLessThan(60_000);
	});

	test("returns undefined for an unknown URL", async () => {
		const missing = await runWith(
			testDatabase(),
			ArticleStore.use((store) => store.get("https://store.test/missing")),
		);
		expect(missing).toBeUndefined();
	});

	test("refuses a second article with the same URL", async () => {
		const result = await runWith(
			testDatabase(),
			ArticleStore.use((store) =>
				store
					.insert(article)
					.pipe(Effect.andThen(store.insert(article)), Effect.exit),
			),
		);
		expect(result._tag).toBe("Failure");
	});

	test("stores a summary and counts articles", async () => {
		const result = await runWith(
			testDatabase(),
			ArticleStore.use((store) =>
				Effect.gen(function* () {
					const before = yield* store.count;
					yield* store.insert(article);
					yield* store.setSummary(article.url, "<p>Summary</p>");
					return {
						before,
						after: yield* store.count,
						stored: yield* store.get(article.url),
					};
				}),
			),
		);
		expect(result.after).toBe(result.before + 1);
		expect(result.stored?.summary).toBe("<p>Summary</p>");
	});

	test("lists recent titled articles, newest first", async () => {
		const at = (
			url: string,
			title: string | null,
			createdAt: string,
		): ReadablePage => ({
			...article,
			url,
			title,
			createdAt: new Date(createdAt),
		});
		const urls = await runWith(
			testDatabase(),
			ArticleStore.use((store) =>
				Effect.gen(function* () {
					yield* store.insert(
						at("https://store.test/old", "Old", "2020-01-01T00:00:00Z"),
					);
					yield* store.insert(
						at("https://store.test/new", "New", "2021-01-01T00:00:00Z"),
					);
					yield* store.insert(
						at("https://store.test/blank", "  ", "2022-01-01T00:00:00Z"),
					);
					yield* store.insert(
						at("https://store.test/null", null, "2022-01-01T00:00:00Z"),
					);
					return (yield* store.recent(2)).map((stored) => stored.url);
				}),
			),
		);
		expect(urls).toEqual(["https://store.test/new", "https://store.test/old"]);
	});
});
