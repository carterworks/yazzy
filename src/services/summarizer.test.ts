import { describe, expect, test } from "bun:test";
import { Effect, Layer, Option, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { AppConfig, DEFAULT_CLIP_LIMITS } from "../app/AppConfig";
import { Summarizer } from "./summarizer";
import { Telemetry } from "./telemetry";

const MODEL_REQUESTED = "openai/gpt-oss-120b:presto";
const MODEL_FALLBACKS = [
	"openai/gpt-oss-20b:presto",
	"anthropic/claude-haiku-4.5",
];
const MODEL_REPORTED = "contract/fake-summary-model";
const API_KEY = "sk-test-must-never-be-logged";

interface Options {
	readonly enabled?: boolean;
	readonly endpoint?: string;
	readonly fetch: typeof globalThis.fetch;
}

function completion(text: string) {
	return Response.json({
		id: "resp_test",
		object: "response",
		model: MODEL_REPORTED,
		status: "completed",
		output: [
			{
				id: "msg_test",
				role: "assistant",
				type: "message",
				status: "completed",
				content: [{ type: "output_text", text }],
			},
		],
		usage: {
			input_tokens: 111,
			output_tokens: 22,
			total_tokens: 133,
			cost: 0.00042,
		},
	});
}

/** Runs Summarizer.summarize with a stubbed config and fetch, rejecting with its own error. */
async function summarize(text: string, options: Options): Promise<string> {
	const config = Layer.succeed(
		AppConfig,
		AppConfig.of({
			dbPath: ":memory:",
			aiApiKey:
				options.enabled === false
					? Option.none()
					: Option.some(Redacted.make(API_KEY)),
			aiEndpoint: options.endpoint
				? Option.some(options.endpoint)
				: Option.none(),
			baseUrl: Option.none(),
			clip: { ...DEFAULT_CLIP_LIMITS, allowPrivateHosts: [] },
		}),
	);
	const layer = Summarizer.layer.pipe(
		Layer.provide(
			Layer.mergeAll(config, FetchHttpClient.layer, Telemetry.layer),
		),
	);
	return Effect.runPromise(
		Summarizer.use((summarizer) => summarizer.summarize(text)).pipe(
			Effect.provide(layer),
			Effect.provideService(FetchHttpClient.Fetch, options.fetch),
		),
	);
}

/** Captures each request the client sends, and answers every one the same way. */
function capture(respond: () => Response) {
	const requests: Request[] = [];
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(input, init);
		requests.push(request.clone());
		return respond();
	}) as typeof globalThis.fetch;
	return { requests, fetch };
}

describe("summarize", () => {
	test("returns an empty summary when AI is disabled", async () => {
		const { requests, fetch } = capture(() => completion("<p>unused</p>"));
		expect(await summarize("An article.", { enabled: false, fetch })).toBe("");
		expect(requests).toHaveLength(0);
	});

	test("returns an empty summary for empty text without asking the model", async () => {
		const { requests, fetch } = capture(() => completion("<p>unused</p>"));
		expect(await summarize("", { fetch })).toBe("");
		expect(requests).toHaveLength(0);
	});

	test("posts the prompt to the responses endpoint with the model fallbacks", async () => {
		const { requests, fetch } = capture(() => completion("<p>Summary.</p>"));
		await summarize("Body text", {
			endpoint: "https://example.test/v1/",
			fetch,
		});

		expect(requests).toHaveLength(1);
		const request = requests[0]!;
		expect(request.method).toBe("POST");
		expect(request.url).toBe("https://example.test/v1/responses");
		expect(request.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);

		const body = JSON.parse(await request.text()) as {
			model: string;
			models: string[];
			instructions: string;
			input: string;
			reasoning: { effort: string };
		};
		expect(body.model).toBe(MODEL_REQUESTED);
		expect(body.models).toEqual(MODEL_FALLBACKS);
		expect(body.instructions).toContain("professional summarization assistant");
		expect(body.input).toBe("<article>Body text</article>");
		expect(body.reasoning).toEqual({ effort: "low" });
	});

	test("defaults to the OpenRouter endpoint", async () => {
		const { requests, fetch } = capture(() => completion("<p>Summary.</p>"));
		await summarize("Body text", { fetch });
		expect(requests[0]!.url).toBe("https://openrouter.ai/api/v1/responses");
	});

	test("returns the model's HTML with the generation notice, sanitized", async () => {
		const { fetch } = capture(() =>
			completion(
				'<script>alert("xss")</script><p>Contract summary.</p><ul><li>Point one.</li></ul>',
			),
		);
		const summary = await summarize("Body text", { fetch });

		expect(summary).toContain(`using ${MODEL_REPORTED}`);
		expect(summary).toContain("<p>Contract summary.</p>");
		expect(summary).not.toContain("<script>");
		expect(summary).not.toContain("alert");
	});

	test("surfaces the provider's own error message", async () => {
		const { fetch } = capture(() =>
			Response.json(
				{ error: { code: 401, message: "No auth credentials found" } },
				{ status: 401 },
			),
		);
		await expect(summarize("Body text", { fetch })).rejects.toMatchObject({
			_tag: "SummaryError",
			message: "No auth credentials found",
		});
	});

	test("fails on a malformed response body", async () => {
		const { fetch } = capture(
			() =>
				new Response("{this is not json", {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		await expect(summarize("Body text", { fetch })).rejects.toMatchObject({
			_tag: "SummaryError",
		});
	});

	test("fails when the response is missing the output text", async () => {
		const { fetch } = capture(() =>
			Response.json({ model: MODEL_REPORTED, output: [] }),
		);
		expect(await summarize("Body text", { fetch })).toBe("");
	});
});
