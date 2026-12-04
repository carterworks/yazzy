import { describe, expect, test } from "bun:test";
import { sanitizeSummary } from "./sanitize";

describe("sanitizeSummary", () => {
	test("keeps the markup a summary is made of", () => {
		const summary =
			"<p><em>Generated on 01/02/2026 using m</em></p><p>Title</p><ul><li>🗒️ A: b</li></ul><blockquote>Quote</blockquote>";
		expect(sanitizeSummary(summary)).toBe(summary);
	});

	test.each([
		["script", "<script>alert(1)</script><p>hi</p>", "<p>hi</p>"],
		["event handler", '<p onclick="x()">hi</p>', "<p>hi</p>"],
		["javascript link", '<a href="javascript:x()">hi</a>', "hi"],
		["image with onerror", '<img src="x" onerror="x()"><p>hi</p>', "<p>hi</p>"],
		["svg script", "<svg><script>x()</script></svg><p>hi</p>", "<p>hi</p>"],
		[
			"iframe",
			'<iframe srcdoc="<script>x()</script>"></iframe><p>hi</p>',
			"<p>hi</p>",
		],
		[
			"style",
			'<style>body{display:none}</style><p style="color:red">hi</p>',
			"<p>hi</p>",
		],
	])("removes %s", (_, dirty, clean) => {
		expect(sanitizeSummary(dirty)).toBe(clean);
	});
});
