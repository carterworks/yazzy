import type { ReadablePage } from "../types";
import { formatDate, getPlainTextSummary, hasText } from "../utils";

export function getFilename(title: string): string {
	return title
		.replace(":", "")
		.replace(/[/\\?%*|"<>]/g, "-")
		.replace(/\s+/g, "-")
		.toLocaleLowerCase();
}

export function generatePlainTextContents(article: ReadablePage): string {
	const plainTextSummary = getPlainTextSummary(article, 1000);
	return `${article.title}\n---\nSummary\n\n${plainTextSummary}\n---\n${article.textContent}`;
}

function escapeDoubleQuotes(value: string): string {
	return value.replace(/"/g, '\\"');
}

export function generateObsidianContents(
	article: ReadablePage,
	summaryMarkdown: string | undefined,
	clippedAt: Date,
): string {
	const authorBrackets = hasText(article.author) ? `[[${article.author}]]` : "";
	const frontmatter = {
		category: "[[Clippings]]",
		author: `${authorBrackets}`,
		title: `${article.title}`,
		url: article.url,
		clipped: clippedAt,
		published: article.published,
		tags: article.tags,
	};
	let fileContent = "---\n";
	for (const [key, value] of Object.entries(frontmatter)) {
		fileContent += `${key}: `;
		if (
			value === null ||
			value === undefined ||
			(typeof value === "string" && value.trim().length === 0)
		) {
			// skip empty values
		} else if (typeof value === "string") {
			fileContent += escapeDoubleQuotes(value);
		} else if (Array.isArray(value)) {
			fileContent += "\n";
			fileContent += value
				.map((v) => `  - ${escapeDoubleQuotes(v)}`)
				.join("\n");
		} else if (value instanceof Date) {
			fileContent += formatDate(value);
		} else {
			fileContent += `${value}`;
		}
		fileContent += "\n";
	}
	fileContent = fileContent.replace(/(\[\[.*?\]\])/g, '"$1"');
	fileContent += "\n---\n";
	fileContent += `\n# ${article.title}\n`;
	if (hasText(summaryMarkdown)) {
		fileContent += "\n---\n";
		fileContent += "\n## Summary\n";
		fileContent += `\n${summaryMarkdown}\n`;
		fileContent += "\n---\n";
	}
	fileContent += `\n${article.markdownContent}\n`;

	return fileContent;
}

export function generateObsidianUri(
	fileContent: string,
	title: string,
	folder = "Clippings/",
	vault = "",
): string {
	let obsidianUri = `obsidian://new?file=${encodeURIComponent(
		`${folder}${getFilename(title)}`,
	)}`;
	const vaultParam = vault === "" ? "" : `&vault=${encodeURIComponent(vault)}`;
	obsidianUri += vaultParam;
	obsidianUri += `&content=${encodeURIComponent(fileContent)}`;
	obsidianUri += "&overwrite=true";
	return obsidianUri;
}
