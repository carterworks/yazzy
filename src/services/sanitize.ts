import sanitizeHtml from "sanitize-html";

// sanitize-html parses with htmlparser2 and needs no DOM. DOMPurify did need
// one, and under linkedom it reported itself unsupported and returned its
// input unchanged.
const SUMMARY_POLICY: sanitizeHtml.IOptions = {
	allowedTags: [
		"p",
		"br",
		"em",
		"strong",
		"b",
		"i",
		"code",
		"ul",
		"ol",
		"li",
		"blockquote",
	],
	allowedAttributes: {},
	disallowedTagsMode: "discard",
};

/** Keeps only the markup an AI summary is asked to produce. */
export function sanitizeSummary(html: string): string {
	return sanitizeHtml(html, SUMMARY_POLICY);
}
