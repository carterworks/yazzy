import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { contractApp } from "./harness";

const app = await contractApp();

const ARTICLE_URL = "https://legacy.yazzy.test/kept-article";
const TITLE = "Legacy Kept Article";
const SENTENCE = "This legacy sentence must survive the upgrade.";
const SUMMARY = "<p>Legacy stored summary.</p>";
const PUBLISHED = 1_700_000_000_000;

describe.if(app.hasLegacyDb)("a database from the current release", () => {
	test("serves the stored article without clipping it again", async () => {
		const { response, text } = await app.request(`/${ARTICLE_URL}`);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");

		const { document } = parseHTML(text);
		expect(document.querySelector("title")?.textContent).toBe(
			`${TITLE} | yazzy`,
		);
		const article = document.querySelector("main article");
		expect(article).toBeDefined();
		expect(article?.textContent).toContain(SENTENCE);
		expect(article?.getAttribute("lang")).toBe("en");
	});

	test("lists the stored article on the home page", async () => {
		const { response, text } = await app.request("/");
		expect(response.status).toBe(200);

		const { document } = parseHTML(text);
		const link = Array.from(document.querySelectorAll("a")).find(
			(anchor) => anchor.getAttribute("href") === `/${ARTICLE_URL}`,
		);
		expect(link).toBeDefined();
		expect(link?.textContent).toContain(TITLE);
	});

	test("dumps a database that still holds the stored summary", async () => {
		const { response, body } = await app.request("/api/db-dump");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"application/vnd.sqlite3",
		);

		const dir = mkdtempSync(join(tmpdir(), "yazzy-upgrade-contract-"));
		const file = join(dir, "dump.sqlite3");
		writeFileSync(file, body);
		try {
			const db = new Database(file, { readonly: true });
			try {
				const row = db
					.query(
						"select title, summary, markdownContent from articles where url = ?",
					)
					.get(ARTICLE_URL) as {
					title: string | null;
					summary: string | null;
					markdownContent: string | null;
				} | null;
				expect(row?.title).toBe(TITLE);
				expect(row?.summary).toBe(SUMMARY);
				expect(row?.markdownContent).toContain(SENTENCE);
			} finally {
				db.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.if(app.hasDb)("keeps the stored row in the live database", async () => {
		const db = new Database(app.dbPath ?? "", { readonly: true });
		try {
			const row = db
				.query(
					"select title, published, language, direction from articles where url = ?",
				)
				.get(ARTICLE_URL) as {
				title: string | null;
				published: number | null;
				language: string | null;
				direction: string | null;
			} | null;
			expect(row).toEqual({
				title: TITLE,
				published: PUBLISHED,
				language: "en",
				direction: "ltr",
			});
		} finally {
			db.close();
		}
	});
});
