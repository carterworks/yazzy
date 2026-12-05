import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { articleHtml, html, prose } from "./fixtures";
import { contractApp, type Line, waitFor } from "./harness";

const app = await contractApp();

const SUCCESS_MARKER = "AI-SUMMARY-CONTRACT-MARKER";
const XSS_MARKER = "AI-SUMMARY-CONTRACT-XSS";
const CACHE_MARKER = "AI-SUMMARY-CONTRACT-CACHE";
const DOWNLOAD_MARKER = "AI-SUMMARY-CONTRACT-DOWNLOAD";
const FAIL_500_MARKER = "AI-SUMMARY-CONTRACT-FAIL-500";
const BAD_JSON_MARKER = "AI-SUMMARY-CONTRACT-BAD-JSON";
const MARKERS = [
	SUCCESS_MARKER,
	XSS_MARKER,
	CACHE_MARKER,
	DOWNLOAD_MARKER,
	FAIL_500_MARKER,
	BAD_JSON_MARKER,
];

const MODEL_REQUESTED = "openai/gpt-oss-120b:presto";
const MODEL_FALLBACKS = [
	"openai/gpt-oss-20b:presto",
	"anthropic/claude-haiku-4.5",
];
const MODEL_REPORTED = "contract/fake-summary-model";
const SUMMARY_HTML =
	"<p>Contract summary paragraph.</p><ul><li>First contract point about fixtures.</li><li>Second contract point about caching.</li></ul>";
const XSS_HTML =
	'<script>document.documentElement.dataset.summaryXss = "ran"</script><p onclick="x()">hi</p>';

interface FakeCall {
	url: string;
	method: string;
	body: string;
}

const fakeCalls: FakeCall[] = [];

function completion(text: string) {
	return Response.json({
		id: "resp_contract",
		object: "response",
		created_at: Math.floor(Date.now() / 1000),
		model: MODEL_REPORTED,
		status: "completed",
		completed_at: Math.floor(Date.now() / 1000),
		output: [
			{
				id: "msg_contract",
				role: "assistant",
				type: "message",
				status: "completed",
				content: [{ type: "output_text", text }],
			},
		],
		output_text: text,
		error: null,
		incomplete_details: null,
		temperature: null,
		top_p: null,
		presence_penalty: null,
		frequency_penalty: null,
		metadata: {},
		tools: [],
		tool_choice: "auto",
		parallel_tool_calls: true,
		usage: {
			input_tokens: 111,
			input_tokens_details: { cached_tokens: 0 },
			output_tokens: 22,
			output_tokens_details: { reasoning_tokens: 0 },
			total_tokens: 133,
			cost: 0.00042,
		},
	});
}

function unauthorized() {
	return Response.json(
		{ error: { code: 401, message: "No auth credentials found" } },
		{ status: 401 },
	);
}

app.fixtures.routePrefix("/ai/", async (request) => {
	const body = await request.text();
	fakeCalls.push({ url: request.url, method: request.method, body });
	const marker = MARKERS.find((candidate) => body.includes(candidate));
	if (!marker) return unauthorized();
	if (marker === XSS_MARKER) return completion(XSS_HTML);
	if (marker === FAIL_500_MARKER) {
		return Response.json(
			{ error: { code: 500, message: "Contract provider exploded" } },
			{ status: 500 },
		);
	}
	if (marker === BAD_JSON_MARKER) {
		return new Response("{this is not json", {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}
	return completion(SUMMARY_HTML);
});

function serveArticle(pathname: string, marker: string) {
	app.fixtures.route(pathname, () =>
		html(
			articleHtml(pathname, {
				title: `AI summary ${pathname}`,
				body: `<p>${marker} ${prose}</p>`,
			}),
		),
	);
}

function callsFor(marker: string) {
	return fakeCalls.filter((call) => call.body.includes(marker));
}

interface RenderedSummary {
	text: string;
	/** Waits for the wide event of the request that asked the model for this page's summary. */
	aiEvent(): Promise<Line>;
}

/** Opens the clip page in a browser and returns its text once the summary has loaded. */
async function renderSummary(pathname: string): Promise<RenderedSummary> {
	const linesBefore = app.lines.length;
	const page = app.fixtures.clipPath(pathname);
	const { document } = parseHTML(await app.render(page));
	const text = document.body.textContent ?? "";
	const isRequest = (line: Line) => line["event"] === "http.request";
	// Logs tailed from a file can arrive late, so an earlier test's model
	// request may land after linesBefore: look only after this page's own event.
	const aiEvent = () =>
		waitFor(() => {
			const lines = app.lines.slice(linesBefore);
			const pageAt = lines.findLastIndex(
				(line) => isRequest(line) && line["url.path"] === page,
			);
			if (pageAt === -1) return undefined;
			return lines
				.slice(pageAt + 1)
				.find(
					(line) => isRequest(line) && line["ai.model_requested"] !== undefined,
				);
		}, `the model request's wide event after ${page}`);
	return { text, aiEvent };
}

function decodeDataUrl(url: string): string {
	const comma = url.indexOf(",");
	const meta = url.slice(0, comma);
	const payload = url.slice(comma + 1);
	return meta.includes(";base64")
		? Buffer.from(payload, "base64").toString("utf8")
		: decodeURIComponent(payload);
}

function downloads(pageHtml: string) {
	const { document } = parseHTML(pageHtml);
	const found: { filename: string; contents: string }[] = [];
	for (const link of Array.from(document.querySelectorAll("a[download]"))) {
		const filename = link.getAttribute("download");
		const href = link.getAttribute("href");
		if (!filename || !href?.startsWith("data:")) continue;
		found.push({ filename, contents: decodeDataUrl(href) });
	}
	return found;
}

function summaryInDatabase(url: string): string | null | undefined {
	if (!app.dbPath) return undefined;
	const database = new Database(app.dbPath, { readonly: true });
	try {
		const row = database
			.query("SELECT summary FROM articles WHERE url = ?")
			.get(url) as { summary: string | null } | null;
		return row?.summary;
	} finally {
		database.close();
	}
}

describe.if(app.hasBrowser)("the AI summary", () => {
	test("summarizes the article and names the model", async () => {
		const pathname = "/ai-summary/success";
		serveArticle(pathname, SUCCESS_MARKER);

		const summary = await renderSummary(pathname);

		expect(summary.text).toContain("AI-generated summary");
		expect(summary.text).toContain("First contract point about fixtures.");
		const noticeIndex = summary.text.indexOf("Generated on ");
		expect(noticeIndex).toBeGreaterThanOrEqual(0);
		expect(summary.text.slice(noticeIndex, noticeIndex + 200)).toContain(
			`using ${MODEL_REPORTED}`,
		);
		expect(noticeIndex).toBeLessThan(
			summary.text.indexOf("First contract point about fixtures."),
		);

		const calls = callsFor(SUCCESS_MARKER);
		expect(calls).toHaveLength(1);
		const call = calls[0]!;
		expect(call.method).toBe("POST");
		expect(new URL(call.url).pathname).toBe("/ai/v1/responses");
		const requestBody = JSON.parse(call.body) as {
			model: string;
			models: string[];
			input: string;
		};
		expect(requestBody.model).toBe(MODEL_REQUESTED);
		expect(requestBody.models).toEqual(MODEL_FALLBACKS);
		expect(requestBody.input).toContain("<article>");
		expect(requestBody.input).toContain(SUCCESS_MARKER);
		expect(requestBody.input).toContain("</article>");

		if (app.hasLogs) {
			const aiEvent = await summary.aiEvent();
			expect(aiEvent).toMatchObject({
				level: "info",
				outcome: "ok",
				"http.response.status_code": 200,
				"ai.model_requested": MODEL_REQUESTED,
				"ai.model_used": MODEL_REPORTED,
				"ai.tokens_in": 111,
				"ai.tokens_out": 22,
			});
			expect(typeof aiEvent["ai.completion_ms"]).toBe("number");
			expect(typeof aiEvent["ai.cost_usd"]).toBe("number");
		}
	}, 30_000);

	test("strips active content from the model's HTML", async () => {
		const pathname = "/ai-summary/xss";
		serveArticle(pathname, XSS_MARKER);

		const dom = await app.render(app.fixtures.clipPath(pathname));

		expect(dom).toContain("hi");
		expect(dom).not.toContain('data-summary-xss="ran"');
		expect(dom).not.toContain('onclick="x()"');
	}, 30_000);

	test("reuses the stored summary without calling the model again", async () => {
		const pathname = "/ai-summary/cache";
		const url = app.fixtures.url(pathname);
		serveArticle(pathname, CACHE_MARKER);

		const first = await renderSummary(pathname);
		expect(first.text).toContain("First contract point about fixtures.");
		expect(callsFor(CACHE_MARKER)).toHaveLength(1);

		const second = await renderSummary(pathname);
		expect(second.text).toContain("First contract point about fixtures.");
		expect(second.text).toContain(`using ${MODEL_REPORTED}`);
		expect(callsFor(CACHE_MARKER)).toHaveLength(1);

		if (app.hasDb) {
			expect(summaryInDatabase(url)).toContain(
				"First contract point about fixtures.",
			);
		}
	}, 60_000);

	test("puts the stored summary in the plain-text and Markdown downloads", async () => {
		const pathname = "/ai-summary/downloads";
		serveArticle(pathname, DOWNLOAD_MARKER);

		await renderSummary(pathname);

		const page = await app.request(app.fixtures.clipPath(pathname));
		expect(page.response.status).toBe(200);
		const files = downloads(page.text);
		const plainText = files.find((file) => file.filename.endsWith(".txt"));
		const markdown = files.find((file) => file.filename.endsWith(".md"));
		expect(plainText).toBeDefined();
		expect(markdown).toBeDefined();
		expect(plainText!.contents).toContain(
			"First contract point about fixtures.",
		);
		expect(plainText!.contents).not.toContain("Generated on");
		expect(markdown!.contents).toContain("## Summary");
		expect(markdown!.contents).toContain(
			"First contract point about fixtures.",
		);
	}, 30_000);

	test("shows and logs the failure when the model request is rejected", async () => {
		const pathname = "/ai-summary/rejected";
		serveArticle(pathname, "AI-SUMMARY-CONTRACT-REJECTED");

		const summary = await renderSummary(pathname);

		expect(summary.text).toContain("Failed to retrieve AI summary");
		expect(summary.text).toContain("No auth credentials found");
		if (app.hasLogs) {
			const aiEvent = await summary.aiEvent();
			expect(aiEvent).toMatchObject({
				"http.response.status_code": 200,
				level: "warn",
				outcome: "error",
				"ai.model_requested": MODEL_REQUESTED,
			});
			expect(typeof aiEvent["error.type"]).toBe("string");
			expect(typeof aiEvent["ai.completion_ms"]).toBe("number");
			expect(summary.text).toContain(String(aiEvent["error.message"]));
		}
	}, 30_000);

	for (const [name, marker] of [
		["a provider 500", FAIL_500_MARKER],
		["a malformed provider response", BAD_JSON_MARKER],
	] as const) {
		test(`does not store ${name} and asks again next time`, async () => {
			const pathname = `/ai-summary/${marker.toLowerCase()}`;
			const url = app.fixtures.url(pathname);
			serveArticle(pathname, marker);

			const first = await renderSummary(pathname);
			expect(first.text).toContain("Failed to retrieve AI summary");
			expect(first.text).not.toContain("First contract point about fixtures.");
			expect(callsFor(marker)).toHaveLength(1);
			if (app.hasDb)
				expect(summaryInDatabase(url) || undefined).toBeUndefined();

			const second = await renderSummary(pathname);
			expect(second.text).toContain("Failed to retrieve AI summary");
			expect(callsFor(marker)).toHaveLength(2);
		}, 60_000);
	}
});
