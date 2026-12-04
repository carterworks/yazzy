import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { articleHtml, html, prose } from "./fixtures";
import { contractApp } from "./harness";

const app = await contractApp();

const TITLE = "Title: With/Slash?";
const AUTHOR = "Ada Lovelace";
const PUBLISHED = "2024-03-01T09:30:00Z";
const ARTICLE_BODY = `<p>Intro paragraph with a <a href="/relative/target">link text</a> and some <code>inline code</code>.</p>
<h2>A Section</h2>
<ul><li>First item</li><li>Second item</li></ul>`;

function expectedTitleSlug(title: string): string {
	return title
		.replace(":", "")
		.replace(/[/\\?%*|"<>]/g, "-")
		.replace(/\s+/g, "-")
		.toLocaleLowerCase();
}

function today(): string {
	return new Date().toISOString().slice(0, 10);
}

function element(document: Document, selector: string): Element {
	const found = document.querySelector(selector);
	if (!found) throw new Error(`missing element: ${selector}`);
	return found;
}

function attribute(element: Element, name: string): string {
	const value = element.getAttribute(name);
	if (value === null) throw new Error(`missing attribute: ${name}`);
	return value;
}

function decodeDownload(href: string, format: "markdown" | "plain"): string {
	const prefix = `data:text/${format};charset=utf-8;base64,`;
	expect(href.startsWith(prefix)).toBe(true);
	return new TextDecoder().decode(
		Buffer.from(href.slice(prefix.length), "base64"),
	);
}

function markdownDownload(document: Document): string {
	return decodeDownload(
		attribute(element(document, 'a[download$=".md"]'), "href"),
		"markdown",
	);
}

function plainTextDownload(document: Document): string {
	return decodeDownload(
		attribute(element(document, 'a[download$=".txt"]'), "href"),
		"plain",
	);
}

function withoutClippedDate(markdown: string): string {
	return markdown
		.split("\n")
		.filter((line) => !line.startsWith("clipped: "))
		.join("\n");
}

interface MarkdownSections {
	lines: string[];
	body: string;
}

function markdownSections(markdown: string): MarkdownSections {
	expect(markdown.startsWith("---\n")).toBe(true);
	const close = markdown.indexOf("\n---\n", 4);
	if (close === -1) throw new Error("frontmatter is not closed");
	return {
		lines: markdown.slice(4, close).split("\n"),
		body: markdown.slice(close + 5).replace(/^\n+/, ""),
	};
}

function frontmatterValue(lines: string[], key: string): string | undefined {
	const line = lines.find((candidate) => candidate.startsWith(`${key}: `));
	return line?.slice(key.length + 2);
}

async function openArticle(
	name: string,
	options: Parameters<typeof articleHtml>[1],
): Promise<Document> {
	const pathname = `/downloads/${name}`;
	app.fixtures.route(pathname, () => html(articleHtml(pathname, options)));
	const { response, text } = await app.request(app.fixtures.clipPath(pathname));
	expect(response.status).toBe(200);
	return parseHTML(text).document;
}

describe("the clip page's downloads and export formats", () => {
	test("names the Markdown download after the sanitized title", async () => {
		const document = await openArticle("markdown-name", {
			title: TITLE,
			author: AUTHOR,
			published: PUBLISHED,
			body: ARTICLE_BODY,
		});
		const link = element(document, 'a[download$=".md"]');
		expect(attribute(link, "download")).toBe(`${expectedTitleSlug(TITLE)}.md`);
		expect(attribute(link, "title")).toBe("Download as Markdown");
		expect(attribute(link, "href")).toStartWith(
			"data:text/markdown;charset=utf-8;base64,",
		);
	});

	test("writes the Obsidian frontmatter into the Markdown payload", async () => {
		const document = await openArticle("markdown-frontmatter", {
			title: TITLE,
			author: AUTHOR,
			published: PUBLISHED,
			body: ARTICLE_BODY,
		});
		const { lines } = markdownSections(markdownDownload(document));
		const keys = lines
			.filter((line) => /^[a-z]+: /.test(line))
			.map((line) => line.slice(0, line.indexOf(":")));

		expect(keys).toEqual([
			"category",
			"author",
			"title",
			"url",
			"clipped",
			"published",
			"tags",
		]);
		expect(frontmatterValue(lines, "category")).toBe('"[[Clippings]]"');
		expect(frontmatterValue(lines, "author")).toBe(`"[[${AUTHOR}]]"`);
		expect(frontmatterValue(lines, "title")).toBe(TITLE);
		expect(frontmatterValue(lines, "url")).toBe(
			app.fixtures.url("/downloads/markdown-frontmatter"),
		);
		expect(frontmatterValue(lines, "clipped")).toBe(today());
		expect(frontmatterValue(lines, "published")).toBe("2024-03-01");
		expect(frontmatterValue(lines, "tags")).toBe("");
		expect(lines).toContain("  - clippings");
	});

	test("renders the article body as Markdown after the frontmatter", async () => {
		const document = await openArticle("markdown-body", {
			title: TITLE,
			author: AUTHOR,
			published: PUBLISHED,
			body: ARTICLE_BODY,
		});
		const { body } = markdownSections(markdownDownload(document));

		expect(body.startsWith(`# ${TITLE}\n`)).toBe(true);
		expect(body).toContain("\n## A Section\n");
		expect(body).toContain("- First item\n- Second item");
		expect(body).toContain(
			`[link text](${app.fixtures.url("/relative/target")})`,
		);
		expect(body).toContain("`inline code`");
	});

	test("keeps empty author and published keys when the article has none", async () => {
		const document = await openArticle("without-metadata", {
			title: "No Metadata",
			body: `<p>${prose}</p>`,
		});
		const { lines } = markdownSections(markdownDownload(document));

		expect(frontmatterValue(lines, "category")).toBe('"[[Clippings]]"');
		expect(frontmatterValue(lines, "title")).toBe("No Metadata");
		expect(lines).toContain("author: ");
		expect(lines).toContain("published: ");
	});

	test("exports a plain-text download with a summary and untagged body", async () => {
		const document = await openArticle("plain-text", {
			title: TITLE,
			author: AUTHOR,
			published: PUBLISHED,
			body: ARTICLE_BODY,
		});
		const link = element(document, 'a[download$=".txt"]');
		expect(attribute(link, "download")).toBe(`${expectedTitleSlug(TITLE)}.txt`);
		expect(attribute(link, "title")).toBe("Download as plain text");

		const payload = plainTextDownload(document);
		const heading = `${TITLE}\n---\nSummary\n\n`;
		expect(payload.startsWith(heading)).toBe(true);
		const summaryStart = heading.length;
		const summaryEnd = payload.indexOf("\n---\n", summaryStart);
		expect(summaryEnd).toBeGreaterThan(summaryStart);
		const summary = payload.slice(summaryStart, summaryEnd);
		const text = payload.slice(summaryEnd + 5);

		expect(summary).toContain("Intro paragraph with a link text");
		expect(summary).toContain("A Section First item");
		expect(text.startsWith("Intro paragraph with a link text")).toBe(true);
		expect(text).toContain("A Section");
		expect(text).toContain("First item");
		expect(text).toContain("Second item");
		expect(text).not.toContain("##");
		expect(text).not.toContain("[link text]");
		expect(text).not.toContain("/relative/target");
		expect(text).not.toMatch(/<\/?[a-z][^>]*>/i);
	});

	test("saves the same Markdown to Obsidian under the sanitized filename", async () => {
		const document = await openArticle("obsidian-link", {
			title: TITLE,
			author: AUTHOR,
			published: PUBLISHED,
			body: ARTICLE_BODY,
		});
		const href = attribute(
			element(document, 'a[href^="obsidian://new?"]'),
			"href",
		);
		const uri = new URL(href);
		expect(uri.protocol).toBe("obsidian:");
		expect(uri.hostname).toBe("new");
		expect(uri.searchParams.get("file")).toBe(
			`Clippings/${expectedTitleSlug(TITLE)}`,
		);
		expect(uri.searchParams.get("overwrite")).toBe("true");
		expect(withoutClippedDate(uri.searchParams.get("content") ?? "")).toBe(
			withoutClippedDate(markdownDownload(document)),
		);
	});

	test("carries the Markdown for the copy button, with an empty-content Obsidian URI", async () => {
		const document = await openArticle("copy-button", {
			title: TITLE,
			author: AUTHOR,
			published: PUBLISHED,
			body: ARTICLE_BODY,
		});
		const script = element(document, "script#obsidian-script");
		const markdown = JSON.parse(
			attribute(script, "data-markdown-content"),
		) as string;
		expect(markdown).toBe(markdownDownload(document));

		const uri = new URL(
			JSON.parse(attribute(script, "data-obsidian-uri")) as string,
		);
		expect(uri.protocol).toBe("obsidian:");
		expect(uri.hostname).toBe("new");
		expect(uri.searchParams.get("file")).toBe(
			`Clippings/${expectedTitleSlug(TITLE)}`,
		);
		expect(uri.searchParams.get("content")).toBe("");
		expect(uri.searchParams.get("overwrite")).toBe("true");
	});

	test("round-trips non-ASCII article text through the base64 downloads", async () => {
		const unicode = "Héllo 世界 🎉 — naïve façade.";
		const document = await openArticle("unicode", {
			title: "Unicode",
			body: `<p>${unicode}</p><p>${prose}</p>`,
		});
		expect(markdownDownload(document)).toContain(unicode);
		expect(plainTextDownload(document)).toContain(unicode);
	});

	test("serves a cache hit the same Markdown payload", async () => {
		const pathname = "/downloads/cached";
		app.fixtures.route(pathname, () =>
			html(
				articleHtml(pathname, {
					title: TITLE,
					author: AUTHOR,
					published: PUBLISHED,
					body: ARTICLE_BODY,
				}),
			),
		);
		const path = app.fixtures.clipPath(pathname);
		const first = await app.request(path);
		const second = await app.request(path);
		expect(first.response.status).toBe(200);
		expect(second.response.status).toBe(200);
		const firstMarkdown = markdownDownload(parseHTML(first.text).document);
		const secondMarkdown = markdownDownload(parseHTML(second.text).document);
		expect(withoutClippedDate(secondMarkdown)).toBe(
			withoutClippedDate(firstMarkdown),
		);
	});
});
