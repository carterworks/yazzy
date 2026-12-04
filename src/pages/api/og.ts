import type { APIRoute } from "astro";
import { run } from "../../app/runtime";
import { cache } from "../../services/cache";
import { OgImage } from "../../services/og-image";

export const GET: APIRoute = async ({ url }) => {
	const articleUrl = url.searchParams.get("url");
	const theme = url.searchParams.get("theme") || "light";

	if (!articleUrl) {
		return new Response("Missing url parameter", { status: 400 });
	}

	const article = await cache.getArticle(articleUrl);
	if (!article) {
		return new Response("Article not found", { status: 404 });
	}

	const hostname = new URL(article.url).hostname.replace("www.", "");
	const author = url.searchParams.get("author") || article.author || null;
	const published = url.searchParams.get("published") || null;

	const png = await run(
		OgImage.use((ogImage) =>
			ogImage.render({
				hostname,
				title: article.title || "Untitled",
				author,
				published,
				theme,
			}),
		),
	);

	return new Response(png, {
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": "public, max-age=31536000, immutable",
		},
	});
};
