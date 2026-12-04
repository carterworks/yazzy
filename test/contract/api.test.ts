import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { articleHtml, html } from "./fixtures";
import { contractApp } from "./harness";

const app = await contractApp();
const offline = Boolean(process.env["CONTRACT_OFFLINE"]);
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
		expect(Number(response.headers.get("content-length"))).toBe(
			body.byteLength,
		);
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
	test.if(!offline)(
		"renders a 1200x630 PNG that differs by theme",
		async () => {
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
		},
		// The first OG request downloads fonts from cdn.jsdelivr.net.
		30_000,
	);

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
