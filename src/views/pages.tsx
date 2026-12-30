import { applyLocalDirections } from "../services/article-locale";
import type { ReadablePage } from "../types";
import {
	formatDate,
	getOgDescription,
	getPlainTextSummary,
	hasText,
} from "../utils";
import {
	generateObsidianContents,
	generateObsidianUri,
	generatePlainTextContents,
	getFilename,
} from "./clip-files";
import { Button, DownloadAs, Input } from "./controls";
import { BookClosed } from "./icons/BookClosed";
import { Duplicate } from "./icons/Duplicate";
import { Hourglass } from "./icons/Hourglass";
import { InboxDownload } from "./icons/InboxDownload";
import { Obsidian } from "./icons/Obsidian";
import { Layout, type Theme } from "./Layout";

const DESCRIPTION = "A simple tool to clip web pages to plain text.";

const RecentArticles = ({
	articles,
}: {
	articles: readonly ReadablePage[];
}) => (
	<section class="space-y-2">
		<h2 class="text-lg font-didone">What people are reading.</h2>
		<ol class="flex flex-column md:flex-row flex-wrap gap-2 justify-between">
			{articles.map((article) => (
				<li
					lang={article.language ?? ""}
					dir={article.direction ?? "auto"}
					class={[
						"lg:w-40",
						"md:w-60",
						"flex-auto",
						"p-2",
						"overflow-hidden",
						"text-start",
						"transition-colors duration-200 ease",
						"rounded",
						"border",
						"border-base-100 dark:border-base-900",
						"bg-paper hover:bg-base-50 ",
						"dark:bg-black hover:dark:bg-base-950 ",
					].join(" ")}
				>
					<a href={`/${article.url}`}>
						<h3 class="font-didone">{article.title}</h3>
						<p class="text-xs my-1 truncate">
							<bdi>{new URL(article.url).hostname}</bdi>
						</p>
						<p class="text-xs">{getPlainTextSummary(article, 30)}</p>
					</a>
				</li>
			))}
		</ol>
	</section>
);

export const HomePage = ({
	theme,
	recent,
}: {
	theme: Theme;
	recent: readonly ReadablePage[];
}) => (
	<Layout
		title="yazzy"
		theme={theme}
		class="space-y-2"
		head={
			<>
				<meta name="description" content={DESCRIPTION} />
				<meta
					name="keywords"
					content="clipping, markdown, web pages, plain text"
				/>
				<meta property="og:description" content={DESCRIPTION} />
				<meta property="og:title" content="yazzy" />
				<meta property="og:type" content="website" />
			</>
		}
	>
		<header class="space-y-2">
			<p>
				Tired of popups, ads, and other distractions on your page? Just put the
				URL in the box below and yazzy will clean it up so you can focus. You
				can even save it as a Markdown file to keep forever.
			</p>
		</header>
		<form action="/api/clip" method="get" class="flex gap-1 items-center">
			<Input
				type="url"
				id="url"
				name="url"
				required
				placeholder="https://paulgraham.com/submarine.html"
			/>
			<Button type="submit" extraClasses="px-4" variant="primary">
				Clip
			</Button>
		</form>
		<RecentArticles articles={recent} />
	</Layout>
);

export const ErrorPage = ({
	theme,
	message,
	requestId,
}: {
	theme: Theme;
	message: string;
	requestId: string | undefined;
}) => (
	<Layout title="Failure to clip | yazzy" theme={theme}>
		<h1 class="text-2xl font-didone">Failure to clip</h1>
		<p>{message}</p>
		{requestId && (
			<p class="text-sm text-base-600 dark:text-base-400">
				Request ID: <code>{requestId}</code>
			</p>
		)}
	</Layout>
);

/** What /api/summary answers with: the summary, the reason there is none, or nothing. */
export type SummaryResult =
	| {
			readonly _tag: "Summary";
			readonly html: string;
			readonly language: string;
	  }
	| { readonly _tag: "Failed"; readonly message: string }
	| { readonly _tag: "None" };

export const SummaryFragment = ({ result }: { result: SummaryResult }) => {
	switch (result._tag) {
		case "Failed":
			return (
				<aside class="prose" lang="en" dir="ltr">
					<details>
						<summary class="cursor-pointer select-none">
							<h2 class="inline">Failed to retrieve AI summary</h2>
						</summary>
						<p class="bg-base-50 dark:bg-base-950 rounded px-4 py-2">
							{result.message}
						</p>
					</details>
				</aside>
			);
		case "Summary":
			return (
				<aside class="prose" lang="en" dir="ltr">
					<details class="transition-details-height">
						<summary class="cursor-pointer select-none">
							<h2 class="inline">AI-generated summary</h2>
						</summary>
						<div
							lang={result.language}
							dir="auto"
							class="text-start"
							dangerouslySetInnerHTML={{
								__html: applyLocalDirections(result.html),
							}}
						/>
					</details>
				</aside>
			);
		case "None":
			return <></>;
	}
};

// Whole class names, so Tailwind finds them when it scans this file.
const SUMMARY_PLACEHOLDER_WIDTHS = [
	"w-[40cqi]",
	"w-[87cqi]",
	"w-[93cqi]",
	"w-[74cqi]",
	"w-[90cqi]",
];

const SummarySlot = ({ url }: { url: string }) => (
	<div
		id="ai-summary"
		data-src={`/api/summary?${new URLSearchParams({ url })}`}
	>
		<aside class="prose" lang="en" dir="ltr">
			<details>
				<summary class="cursor-pointer select-none">
					<h2 class="inline-block">
						AI-generated summary{" "}
						<Hourglass class="h-4 inline animate-springy-spin" />
					</h2>
				</summary>
				<div class="flex flex-col gap-1 @container">
					{SUMMARY_PLACEHOLDER_WIDTHS.map((width) => (
						<div
							class={`${width} bg-base-50 dark:bg-base-950 px-4 py-2 h-4 animate-pulse`}
						/>
					))}
				</div>
			</details>
		</aside>
	</div>
);

const ArticleHeader = ({
	article,
	summary,
}: {
	article: ReadablePage;
	summary: boolean;
}) => {
	const metadata = [
		article.author,
		article.published && formatDate(article.published),
		new URL(article.url).hostname,
	].filter(hasText);
	return (
		<header
			class="text-start"
			lang={article.language ?? ""}
			dir={article.direction ?? "auto"}
		>
			<h2 class="text-2xl font-didone" dir="auto">
				<a
					href={article.url}
					class="transition-colors duration-200 ease rounded hover:bg-base-100 dark:hover:bg-base-800"
				>
					{article.title}
				</a>
			</h2>
			<p class="text-sm">
				{metadata.map((nugget, index) => (
					<>
						{index > 0 && " ・ "}
						<bdi>{nugget}</bdi>
					</>
				))}
			</p>
			{summary && <SummarySlot url={article.url} />}
		</header>
	);
};

export const ClipPage = ({
	theme,
	article,
	summaryMarkdown,
	origin,
	now,
	summary,
}: {
	theme: Theme;
	article: ReadablePage;
	/** The stored summary as Markdown, for the downloads. */
	summaryMarkdown: string | undefined;
	/** Where visitors reach yazzy, for absolute links. */
	origin: string;
	/** When the page is rendered, which the downloads give as the clip date. */
	now: Date;
	/** Whether to load an AI summary into the page. */
	summary: boolean;
}) => {
	const ogDescription = getOgDescription(article, 200);
	const markdownContent = generateObsidianContents(
		article,
		summaryMarkdown,
		now,
	);
	const articleHostname = new URL(article.url).hostname;
	const title = article.title ?? `${now.toISOString()} Clipping`;
	const ogImageParams = new URLSearchParams({ url: article.url });
	if (hasText(article.author)) ogImageParams.set("author", article.author);
	if (article.published !== undefined) {
		ogImageParams.set("published", formatDate(article.published));
	}
	return (
		<Layout
			title={`${article.title} | yazzy`}
			theme={theme}
			head={
				<>
					<meta name="description" content={ogDescription} />
					<meta
						property="og:title"
						name="twitter:title"
						content={`${article.title} | ${articleHostname}`}
					/>
					<meta
						property="og:description"
						name="twitter:description"
						content={ogDescription}
					/>
					<meta property="og:url" content={article.url} />
					<meta property="og:type" content="article" />
					<meta
						property="og:image"
						name="twitter:image"
						content={`${origin}/api/og?${ogImageParams}`}
					/>
					<meta property="og:image:width" content="1200" />
					<meta property="og:image:height" content="630" />
					<meta name="twitter:card" content="summary_large_image" />
					{article.published && (
						<meta
							property="og:article:published_time"
							content={formatDate(article.published)}
						/>
					)}
					{article.author && (
						<meta property="og:article:author" content={article.author} />
					)}
					<script
						type="module"
						id="obsidian-script"
						data-markdown-content={JSON.stringify(markdownContent)}
						data-obsidian-uri={JSON.stringify(generateObsidianUri("", title))}
					></script>
					<script type="module" src="/clip-page.mjs"></script>
				</>
			}
			header={
				<>
					<DownloadAs
						contents={markdownContent}
						filename={`${getFilename(title)}.md`}
						title="Download as Markdown"
					>
						<BookClosed class="h-4" />
					</DownloadAs>
					<DownloadAs
						contents={generatePlainTextContents(article)}
						filename={`${getFilename(title)}.txt`}
						title="Download as plain text"
					>
						<InboxDownload class="h-4" />
					</DownloadAs>
					<Button
						href={generateObsidianUri(markdownContent, title)}
						title="Save to Obsidian"
						type="link"
					>
						<Obsidian class="h-4" />
					</Button>
					<Button
						title="Copy Markdown to clipboard"
						type="button"
						id="copy-markdown"
						extraClasses="js-only"
					>
						<Duplicate class="h-4" />
					</Button>
				</>
			}
		>
			<main>
				<article
					class="space-y-8 text-start"
					lang={article.language ?? ""}
					dir={article.direction ?? "auto"}
				>
					<ArticleHeader article={article} summary={summary} />
					<div
						class="prose"
						dir={article.direction ?? "auto"}
						dangerouslySetInnerHTML={{
							__html: applyLocalDirections(article.htmlContent ?? ""),
						}}
					/>
				</article>
			</main>
		</Layout>
	);
};
