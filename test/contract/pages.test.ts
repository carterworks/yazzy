import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { articleHtml, html, prose } from "./fixtures";
import { contractApp, testWhen } from "./harness";

const app = await contractApp();
const fixtures = app.fixtures;

function documentOf(text: string) {
	return parseHTML(text).document;
}

function meta(document: Document, key: string): string | null {
	return (
		document
			.querySelector(`meta[property="${key}"], meta[name="${key}"]`)
			?.getAttribute("content") ?? null
	);
}

function serve(pathname: string, options: Parameters<typeof articleHtml>[1]) {
	fixtures.route(pathname, () => html(articleHtml(pathname, options)));
}

const clip = (pathname: string, query = "", init?: RequestInit) =>
	app.request(fixtures.clipPath(pathname, query), init);

describe("the home page", () => {
	test("advertises the clipping form", async () => {
		const { response, text } = await app.request("/");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		const document = documentOf(text);
		expect(document.querySelector("title")?.textContent).toBe("yazzy");
		expect(meta(document, "description")).toBeTruthy();
		const form = document.querySelector("form");
		expect(form?.getAttribute("action")).toBe("/api/clip");
		expect(form?.getAttribute("method")?.toLowerCase()).toBe("get");
		const input = form?.querySelector("input[name='url']");
		expect(input?.getAttribute("type")).toBe("url");
	});

	test("lists an article that was just clipped", async () => {
		const pathname = "/pages/home/recent";
		const title = "A Freshly Clipped Home Article";
		serve(pathname, { title });
		const articleUrl = fixtures.url(pathname);
		expect((await clip(pathname)).response.status).toBe(200);

		const { response, text } = await app.request("/");
		expect(response.status).toBe(200);
		const link = Array.from(documentOf(text).querySelectorAll("a")).find(
			(anchor) => anchor.getAttribute("href") === `/${articleUrl}`,
		);
		expect(link).toBeDefined();
		expect(link?.querySelector("h3")?.textContent?.trim()).toBe(title);
		expect(link?.textContent).toContain(new URL(articleUrl).hostname);
	});
});

describe("the static pages", () => {
	test("the UI gallery renders HTML", async () => {
		const { response, text } = await app.request("/ui");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(documentOf(text).querySelector("title")?.textContent).toContain(
			"yazzy",
		);
	});

	test("the error page shows the default message", async () => {
		const { response, text } = await app.request("/error");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(documentOf(text).body.textContent).toContain("An error occurred");
	});

	test("the error page shows a message from the query string", async () => {
		const { response, text } = await app.request("/error?message=hello");
		expect(response.status).toBe(200);
		expect(documentOf(text).body.textContent).toContain("hello");
	});
});

describe("the clip page", () => {
	test("renders the extracted article with metadata", async () => {
		const pathname = "/pages/render/article";
		const title = "Rendered Contract Article";
		const author = "Grace Hopper";
		const sentence = "Distinctive sentence about nautical navigation.";
		serve(pathname, {
			title,
			author,
			published: "2023-11-07T09:30:00Z",
			lang: "fr",
			body: `<p>${sentence}</p><p>${prose}</p><img src="/asset.png">`,
		});
		const articleUrl = fixtures.url(pathname);

		const { response, text } = await clip(pathname);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");

		const document = documentOf(text);
		expect(document.querySelector("title")?.textContent).toBe(
			`${title} | yazzy`,
		);
		const article = document.querySelector("main article");
		expect(article).toBeDefined();
		expect(article?.textContent).toContain(title);
		expect(article?.textContent).toContain(sentence);
		expect(article?.getAttribute("lang")).toBe("fr");

		expect(meta(document, "description")).toBeTruthy();
		expect(meta(document, "og:title")).toBe(
			`${title} | ${new URL(articleUrl).hostname}`,
		);
		expect(meta(document, "og:url")).toBe(articleUrl);
		expect(meta(document, "og:type")).toBe("article");
		const image = new URL(String(meta(document, "og:image")));
		expect(image.origin).toBe(app.baseUrl);
		expect(image.pathname).toBe("/api/og");
		expect(image.searchParams.get("url")).toBe(articleUrl);
		expect(image.searchParams.get("author")).toBe(author);
		expect(image.searchParams.get("published")).toBe("2023-11-07");
		expect(meta(document, "og:image:width")).toBe("1200");
		expect(meta(document, "og:image:height")).toBe("630");
		expect(meta(document, "og:article:author")).toBe(author);
		expect(meta(document, "og:article:published_time")).toBe("2023-11-07");

		const imageSources = Array.from(article?.querySelectorAll("img") ?? []).map(
			(img) => img.getAttribute("src"),
		);
		expect(imageSources).toContain(`${new URL("/asset.png", articleUrl)}`);
	});

	// BASE_URL wins over the forwarded Host, so only an app without it can prove
	// that a proxy's origin reaches og:image.
	testWhen(
		!app.hasBaseUrl,
		"points og:image at the public origin a proxy forwards",
		"the app runs with BASE_URL, which wins over a forwarded Host",
		async () => {
			const pathname = "/pages/render/proxied";
			serve(pathname, { title: "Proxied Article" });
			const { response, text } = await clip(pathname, "", {
				headers: { host: "yazzy.example", "x-forwarded-proto": "https" },
			});
			expect(response.status).toBe(200);
			const image = new URL(String(meta(documentOf(text), "og:image")));
			expect(image.origin).toBe("https://yazzy.example");
			expect(image.pathname).toBe("/api/og");
		},
	);

	test("renders a right-to-left article with direction", async () => {
		const pathname = "/pages/render/rtl";
		const title = "مقال بالعربية";
		const arabic =
			"هذه فقرة عربية أطول من غيرها ليتعرف عليها المستخرج. ".repeat(10);
		serve(pathname, { title, lang: "ar", body: `<p>${arabic}</p>` });

		const { response, text } = await clip(pathname);
		expect(response.status).toBe(200);
		const article = documentOf(text).querySelector("main article");
		expect(article?.getAttribute("lang")).toBe("ar");
		expect(article?.getAttribute("dir")).toBe("rtl");
		expect(article?.textContent).toContain(title);
	});

	test("forwards query strings to the upstream site", async () => {
		const pathname = "/pages/query/article";
		serve(pathname, { title: "Query Article" });
		const { response } = await clip(pathname, "?alpha=1&beta=two");
		expect(response.status).toBe(200);
		const upstream = fixtures.requests.find(
			(request) => new URL(request.url).pathname === pathname,
		);
		expect(upstream).toBeDefined();
		const forwarded = new URL(String(upstream?.url));
		expect(forwarded.searchParams.get("alpha")).toBe("1");
		expect(forwarded.searchParams.get("beta")).toBe("two");
	});

	test("keeps a .html extension when clipping", async () => {
		const pathname = "/pages/html/document.html";
		serve(pathname, { title: "HTML Extension Article" });
		const { response, text } = await clip(pathname);
		expect(response.status).toBe(200);
		expect(documentOf(text).querySelector("title")?.textContent).toBe(
			"HTML Extension Article | yazzy",
		);
		const upstream = fixtures.requests.find(
			(request) => new URL(request.url).pathname === pathname,
		);
		expect(upstream).toBeDefined();
	});

	// A remote app can't reach this machine's loopback (and production refuses
	// private hosts), so only a target whose fixtures are on loopback can run it.
	testWhen(
		fixtures.onLoopback,
		"treats a scheme-less path as https and reports the fetch failure",
		"the app must reach this machine's 127.0.0.1 fixtures",
		async () => {
			const pathname = "/pages/schemeless/article";
			const port = new URL(fixtures.origin).port;
			const { response, text } = await app.request(
				`/127.0.0.1:${port}${pathname}`,
			);
			// The fixture only speaks http, so https fails and becomes a bad gateway.
			expect(response.status).toBe(502);
			expect(text).toContain("Failure to clip");
		},
	);

	test("redirects to the home page when the URL cannot be parsed", async () => {
		const { response, text } = await app.request("/http://a:bad");
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("/");
		expect(text).toBe("");
	});
});

describe.if(app.hasBrowser)("clipped article safety", () => {
	test("never runs scripts or event handlers from the clipped page", async () => {
		const pathname = "/pages/safety/active-content";
		const mark = (how: string) =>
			`document.documentElement.dataset.clippedXss='${how}'`;
		serve(pathname, {
			title: "Active Content Article",
			body: `<p>${prose}</p>
				<p>Tail <img src="/missing.png" onerror="${mark("onerror")}">
				<a href="javascript:${mark("href")}">link</a>
				<span onmouseover="${mark("mouseover")}">hover</span></p>
				<script>${mark("script")}</script>
				<svg><script>${mark("svg")}</script></svg>
				<iframe srcdoc="<script>parent.${mark("iframe")}</script>"></iframe>`,
		});

		const dom = await app.render(fixtures.clipPath(pathname));
		const { document } = parseHTML(dom);
		expect(document.querySelector("main article")?.textContent).toContain(
			"Tail",
		);
		expect(dom).not.toContain("data-clipped-xss");
		const article = document.querySelector("main article");
		for (const element of Array.from(article?.querySelectorAll("*") ?? [])) {
			for (const name of element.getAttributeNames()) {
				expect(name.startsWith("on")).toBe(false);
			}
		}
		expect(
			Array.from(article?.querySelectorAll("a") ?? []).map((a) =>
				a.getAttribute("href"),
			),
		).not.toContainEqual(expect.stringMatching(/^javascript:/i));
	}, 30_000);
});
