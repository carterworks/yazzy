import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseHTML } from "linkedom";
import { articleHtml, html } from "./fixtures";
import { contractApp, waitFor } from "./harness";

const app = await contractApp();
const version = (
	JSON.parse(
		readFileSync(join(import.meta.dir, "../../package.json"), "utf8"),
	) as { version: string }
).version;

const ARTICLE_COLUMNS = [
	"url",
	"title",
	"language",
	"direction",
	"author",
	"published",
	"topics",
	"tags",
	"markdownContent",
	"textContent",
	"htmlContent",
	"createdAt",
	"summary",
];

let counter = 0;
function fixturePath(label: string): string {
	counter += 1;
	return `/api-fixture/${label}-${process.pid}-${counter}`;
}

/** Registers an article fixture and clips it, returning the requested URL. */
async function clipFixture(
	pathname: string,
	options: Parameters<typeof articleHtml>[1] = {},
): Promise<string> {
	app.fixtures.route(pathname, () => html(articleHtml(pathname, options)));
	const { response } = await app.request(app.fixtures.clipPath(pathname));
	expect(response.status).toBe(200);
	return app.fixtures.url(pathname);
}

async function articleCount(): Promise<number> {
	const { response, text } = await app.request("/api/article-count");
	expect(response.status).toBe(200);
	return Number.parseInt(text, 10);
}

function readDump<T>(bytes: Uint8Array, read: (db: Database) => T): T {
	const dir = mkdtempSync(join(tmpdir(), "yazzy-dump-contract-"));
	const file = join(dir, "dump.sqlite3");
	writeFileSync(file, bytes);
	try {
		const db = new Database(file, { readonly: true });
		try {
			return read(db);
		} finally {
			db.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * A file-backed app shares its database with this process, so a large row
 * makes the dump body outlast the socket buffers: an unread response keeps
 * its snapshot in flight, which makes two overlapping dumps deterministic.
 */
function writeLargeArticle(url: string, bodyBytes: number): void {
	const db = new Database(app.dbPath ?? "", { create: false });
	try {
		db.exec("PRAGMA busy_timeout = 5000");
		db.query(
			`INSERT INTO articles
				(url, title, language, direction, tags, markdownContent, textContent, createdAt)
			 VALUES (?, 'Large Dump Article', 'en', 'ltr', '', ?, 'x', 0)`,
		).run(url, "x".repeat(bodyBytes));
	} finally {
		db.close();
	}
}

function deleteLargeArticle(url: string): void {
	const db = new Database(app.dbPath ?? "", { create: false });
	try {
		db.exec("PRAGMA busy_timeout = 5000");
		db.query("DELETE FROM articles WHERE url = ?").run(url);
		db.exec("VACUUM");
	} finally {
		db.close();
	}
}

/** Everything in the data directory except SQLite's own live-database files. */
function dataEntries(): string[] {
	if (!app.dbPath) return [];
	const database = basename(app.dbPath);
	const sqliteFiles = new Set([
		database,
		`${database}-wal`,
		`${database}-shm`,
		`${database}-journal`,
	]);
	return readdirSync(dirname(app.dbPath))
		.filter((name) => !sqliteFiles.has(name))
		.sort();
}

function pngHeader(body: Uint8Array) {
	const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

describe("GET /api/clip", () => {
	test("redirects to the clip page for the encoded article URL", async () => {
		const pathname = fixturePath("clip-redirect");
		const target = app.fixtures.url(pathname);
		const { response, text } = await app.request(
			`/api/clip?url=${encodeURIComponent(target)}`,
		);

		expect(response.status).toBe(302);
		expect(text).toBe("");
		const location = response.headers.get("location");
		expect(location).toBe(`/${target}`);

		const page = await app.request(location ?? "");
		expect(page.response.status).toBe(200);
		const { document } = parseHTML(page.text);
		expect(document.title).toContain(`Fixture ${pathname}`);
	});

	test("rejects a missing url with a 400 and the null value in the body", async () => {
		const { response, text } = await app.request("/api/clip");
		expect(response.status).toBe(400);
		expect(text).toBe("Value 'null' is not a valid URL");
	});

	test("keeps the article URL's own query string in the redirect", async () => {
		const pathname = fixturePath("clip-query");
		const target = `${app.fixtures.url(pathname)}?a=1`;
		const { response } = await app.request(
			`/api/clip?url=${encodeURIComponent(target)}`,
		);

		expect(response.status).toBe(302);
		const location = response.headers.get("location");
		expect(location).toBe(`/${target}`);

		const page = await app.request(location ?? "");
		expect(page.response.status).toBe(200);

		const upstream = app.fixtures.requests
			.map((request) => new URL(request.url))
			.filter((url) => url.pathname === pathname);
		expect(upstream.length).toBeGreaterThan(0);
		expect(upstream.every((url) => url.search === "?a=1")).toBe(true);
	});
});

describe("GET /api/article-count", () => {
	test("returns a non-negative integer as text/plain", async () => {
		const { response, text } = await app.request("/api/article-count");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("text/plain");
		const count = Number.parseInt(text, 10);
		expect(Number.isInteger(count)).toBe(true);
		expect(count).toBeGreaterThanOrEqual(0);
		expect(count.toString()).toBe(text);
	});

	test("grows by exactly one for a new article and stays put on a cache hit", async () => {
		const before = await articleCount();
		const pathname = fixturePath("count-new");
		app.fixtures.route(pathname, () => html(articleHtml(pathname)));

		const first = await app.request(app.fixtures.clipPath(pathname));
		expect(first.response.status).toBe(200);
		expect(await articleCount()).toBe(before + 1);

		const second = await app.request(app.fixtures.clipPath(pathname));
		expect(second.response.status).toBe(200);
		expect(await articleCount()).toBe(before + 1);
	});

	test("stays put when the upstream clip fails", async () => {
		const before = await articleCount();
		const pathname = fixturePath("count-fail");
		app.fixtures.route(pathname, () => new Response("gone", { status: 404 }));

		const { response } = await app.request(app.fixtures.clipPath(pathname));
		expect(response.status).toBe(502);
		expect(await articleCount()).toBe(before);
	});
});

describe("GET /api/db-dump", () => {
	test("streams a valid SQLite database with the clipped article", async () => {
		const pathname = fixturePath("dump");
		const articleUrl = await clipFixture(pathname, {
			title: "Dump Article",
			author: "Ada Lovelace",
		});

		const { response, body, text } = await app.request("/api/db-dump");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"application/vnd.sqlite3",
		);
		expect(response.headers.get("content-disposition")).toMatch(
			/^attachment; filename=yazzy-dump-\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\.sqlite3$/,
		);
		const contentLength = response.headers.get("content-length");
		if (contentLength !== null) {
			expect(Number(contentLength)).toBe(body.byteLength);
		}
		expect(text.startsWith("SQLite format 3\u0000")).toBe(true);

		const dir = mkdtempSync(join(tmpdir(), "yazzy-dump-contract-"));
		const file = join(dir, "dump.sqlite3");
		writeFileSync(file, body);
		try {
			const db = new Database(file, { readonly: true });
			try {
				const columns = db.query("pragma table_info(articles)").all() as {
					name: string;
				}[];
				expect(columns.map((column) => column.name).sort()).toEqual(
					[...ARTICLE_COLUMNS].sort(),
				);

				const row = db
					.query("select title, markdownContent from articles where url = ?")
					.get(articleUrl) as {
					title: string | null;
					markdownContent: string | null;
				} | null;
				expect(row?.title).toBe("Dump Article");
				expect(row?.markdownContent?.length ?? 0).toBeGreaterThan(0);
			} finally {
				db.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("downloads a complete database whose article count matches /api/article-count", async () => {
		const pathname = fixturePath("dump-complete");
		await clipFixture(pathname, { title: "Complete Dump" });
		const count = await articleCount();

		const { response, body } = await app.request("/api/db-dump");
		expect(response.status).toBe(200);

		const dump = readDump(body, (db) => ({
			check: db.query("pragma quick_check").all(),
			count: (
				db.query("select count(*) as count from articles").get() as {
					count: number;
				}
			).count,
		}));
		expect(dump.check).toEqual([{ quick_check: "ok" }]);
		expect(dump.count).toBe(count);
	});

	test.if(app.hasDb)(
		"holds one snapshot at a time, cleans it up, and keeps clips working",
		async () => {
			const pathname = fixturePath("dump-concurrent");
			app.fixtures.route(pathname, () => html(articleHtml(pathname)));
			const url = `https://dump.test/${process.pid}-${crypto.randomUUID()}`;
			writeLargeArticle(url, 32 * 1024 * 1024);
			await clipFixture(`${pathname}-before`, { title: "Before The Dump" });
			const count = await articleCount();
			const entriesBefore = dataEntries();

			const settled = (what: string) =>
				waitFor(
					() => {
						const now = dataEntries();
						return now.length === entriesBefore.length &&
							now.every((name, index) => name === entriesBefore[index])
							? true
							: undefined;
					},
					what,
					10_000,
					() => dataEntries().join(", "),
				);

			try {
				// Unread, this response keeps its snapshot in flight, so the
				// second dump reaches the server while the first one is open.
				const first = await fetch(app.url("/api/db-dump"));
				expect(first.status).toBe(200);

				const second = await app.request("/api/db-dump");
				expect(second.response.status).toBe(503);
				expect(second.response.headers.get("retry-after")).toBe("5");

				// The live database keeps taking writes while the dump streams.
				const clip = await app.request(app.fixtures.clipPath(pathname));
				expect(clip.response.status).toBe(200);

				const body = new Uint8Array(await first.arrayBuffer());
				const contentLength = first.headers.get("content-length");
				if (contentLength !== null) {
					expect(Number(contentLength)).toBe(body.byteLength);
				}
				expect(body.byteLength).toBeGreaterThan(32 * 1024 * 1024);
				const dump = readDump(body, (db) => ({
					check: db.query("pragma quick_check").all(),
					count: (
						db.query("select count(*) as count from articles").get() as {
							count: number;
						}
					).count,
				}));
				expect(dump.check).toEqual([{ quick_check: "ok" }]);
				expect(dump.count).toBe(count);
				await settled("the completed dump's snapshot to be removed");

				// The next dump is accepted once the first response has finished.
				const third = await app.request("/api/db-dump");
				expect(third.response.status).toBe(200);
				await settled("the second dump's snapshot to be removed");

				// A client that disconnects mid-download frees the snapshot too.
				const controller = new AbortController();
				const abandoned = await fetch(app.url("/api/db-dump"), {
					signal: controller.signal,
				});
				expect(abandoned.status).toBe(200);
				controller.abort();
				await settled("a disconnected client's snapshot to be removed");

				const fourth = await app.request("/api/db-dump");
				expect(fourth.response.status).toBe(200);
				await settled("the last dump's snapshot to be removed");
			} finally {
				deleteLargeArticle(url);
			}
		},
		120_000,
	);
});

describe("the app's SQLite file", () => {
	test.if(app.hasDb)(
		"holds the clipped article with epoch-ms createdAt and pipe-joined tags",
		async () => {
			const pathname = fixturePath("file");
			app.fixtures.route(pathname, () =>
				html(
					articleHtml(pathname, { title: "File Article" }).replace(
						"<head>",
						'<head><meta name="keywords" content="alpha, beta">',
					),
				),
			);
			const articleUrl = app.fixtures.url(pathname);
			const page = await app.request(app.fixtures.clipPath(pathname));
			expect(page.response.status).toBe(200);

			const db = new Database(app.dbPath ?? "", { readonly: true });
			try {
				const row = db
					.query(
						"select title, markdownContent, createdAt, tags from articles where url = ?",
					)
					.get(articleUrl) as {
					title: string | null;
					markdownContent: string | null;
					createdAt: number | null;
					tags: string | null;
				} | null;
				expect(row?.title).toBe("File Article");
				expect(row?.markdownContent?.length ?? 0).toBeGreaterThan(0);
				expect(row?.createdAt ?? 0).toBeGreaterThan(Date.now() - 600_000);
				expect(row?.createdAt ?? 0).toBeLessThanOrEqual(Date.now() + 60_000);
				expect(row?.tags).toBe("clippings|alpha|beta");
			} finally {
				db.close();
			}
		},
	);
});

describe("GET /api/og", () => {
	test("renders a 1200x630 PNG that differs by theme", async () => {
		const pathname = fixturePath("og");
		const articleUrl = await clipFixture(pathname, {
			title: "OG Article",
			author: "Ada Lovelace",
			published: "2024-01-02",
		});

		const ogPath = (theme?: string) =>
			`/api/og?url=${encodeURIComponent(articleUrl)}${theme ? `&theme=${theme}` : ""}`;
		const light = await app.request(ogPath());
		expect(light.response.status).toBe(200);
		expect(light.response.headers.get("content-type")).toBe("image/png");
		expect(light.response.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(Array.from(light.body.slice(0, 8))).toEqual([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		expect(pngHeader(light.body)).toEqual({ width: 1200, height: 630 });

		const dark = await app.request(ogPath("dark"));
		expect(dark.response.status).toBe(200);
		expect(pngHeader(dark.body)).toEqual({ width: 1200, height: 630 });
		expect(Buffer.compare(light.body, dark.body)).not.toBe(0);
	}, 30_000);

	test("rejects a missing url with a 400", async () => {
		const { response, text } = await app.request("/api/og");
		expect(response.status).toBe(400);
		expect(text).toBe("Missing url parameter");
	});

	test("returns 404 for an article that was never clipped", async () => {
		const url = `${app.fixtures.url(fixturePath("og-unclipped"))}`;
		const { response, text } = await app.request(
			`/api/og?url=${encodeURIComponent(url)}`,
		);
		expect(response.status).toBe(404);
		expect(text).toBe("Article not found");
	});
});

describe("X-Yazzy-Version", () => {
	test("is stamped on API responses", async () => {
		const count = await app.request("/api/article-count");
		const clip = await app.request(
			`/api/clip?url=${encodeURIComponent(app.fixtures.url("/api-fixture/version"))}`,
		);
		const og = await app.request("/api/og");

		for (const exchange of [count, clip, og]) {
			expect(exchange.response.headers.get("x-yazzy-version")).toBe(version);
		}
	});
});
