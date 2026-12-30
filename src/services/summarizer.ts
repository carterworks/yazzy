import {
	Context,
	DateTime,
	Effect,
	Layer,
	Option,
	Redacted,
	Schema,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { AppConfig } from "../app/AppConfig";
import { sanitizeSummary } from "./sanitize";
import { facet, log } from "./telemetry";

const DEFAULT_ENDPOINT = "https://openrouter.ai/api/v1";

const systemPrompt = `## ROLE
You are a professional summarization assistant.

## TASK
Summarize the ARTICLE provided between the <article> tags. Additionally, pick a
short quote from the article and add it to the output. The quote should be a
short snippet, 2-3 sentences, repeated exactly verbatim from the article, that
is representative of the value of the article or its key takeaway. Do not provide a new
quote, just repeat the exact text from the article. The summary and quote should be
in the same language as the article.

## TONE & STYLE
* Use concise, neutral, and professional language.
* Avoid opinions or emotive wording.

## OUTPUT FORMAT (return ONLY valid HTML)
<p>{One-sentence title}</p>
<ul>
<li>🗒️ {Theme 1}: {5-10-word summary}</li>
<li>📌 {Theme 2}: {5-10-word summary}</li>
<li>💡 {Theme 3}: {5-10-word summary}</li>
<!-- Optionally add up to 2 more items following the same pattern -->
</ul>
<blockquote>
{Important or representative quote from the article}
</blockquote>

## SUMMARY LENGTH
* ≤ 30 total words.
* 3-5 list items, each 5-10 words.

## CONSTRAINTS
* No extra text outside the specified HTML.
* Follow all length and structure rules exactly.

## EXAMPLE (reference only)
<p>China's exports to Russia are decreasing due to U.S. secondary sanctions and export controls.</p>
<ul>
<li>📊 China's exports: to Russia Exports of ball bearings and Tier 1 items have decreased significantly.</li>
<li>🔨 U.S. economic: tools Secondary sanctions and export controls are influencing China's trade with Russia.</li>
<li>👥 China's role: China is slowly shifting to the coalition side in the economic war against Russia.</li>
</ul>
<blockquote>
China's exports to Russia are decreasing due to U.S. secondary sanctions and export controls. This is a sign of China's slow shift to the coalition side in the economic war against Russia.
</blockquote>
`;

const models = Object.freeze({
	openai: {
		gpt5: {
			nano: "openai/gpt-5-nano", // $0.05/1M input, $0.40/1M output,
			mini: "openai/gpt-5-mini", // $0.25/1M input, $2.00/1M output,
		},
		gptOss: {
			presto120b: "openai/gpt-oss-120b:presto",
			presto20b: "openai/gpt-oss-20b:presto",
		},
	},
	google: {
		gemini2dot5: {
			flash: "google/gemini-2.5-flash", // $0.30/1M input, $2.50/1M output
			flashLite: "google/gemini-2.5-flash-lite", // $0.10/1M input, $0.40/1M output
		},
	},
	anthropic: {
		claude: {
			haiku45: "anthropic/claude-haiku-4.5",
		},
	},
});

const DEFAULT_MODEL = models.openai.gptOss.presto120b;
const FALLBACK_MODELS = [
	models.openai.gptOss.presto20b,
	models.anthropic.claude.haiku45,
];

type AiFields = {
	model_requested: string;
	model_used: string;
	tokens_in: number;
	tokens_out: number;
	cost_usd: number;
};
const telemetry = facet<AiFields>("ai");

const OutputItem = Schema.Struct({
	type: Schema.optional(Schema.String),
	content: Schema.optional(
		Schema.Array(
			Schema.Struct({
				type: Schema.optional(Schema.String),
				text: Schema.optional(Schema.String),
			}),
		),
	),
});

const Completion = Schema.Struct({
	model: Schema.optional(Schema.String),
	output: Schema.Array(OutputItem),
	usage: Schema.optional(
		Schema.Struct({
			input_tokens: Schema.optional(Schema.Number),
			output_tokens: Schema.optional(Schema.Number),
			cost: Schema.optional(Schema.Number),
		}),
	),
});

/** The model request failed, or its response wasn't the completion yazzy expects. */
export class SummaryError extends Schema.TaggedError<SummaryError>()(
	"SummaryError",
	{ message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

function completionText(completion: Schema.Schema.Type<typeof Completion>) {
	return completion.output
		.flatMap((item) => item.content ?? [])
		.filter((part) => part.type === "output_text" && part.text)
		.map((part) => part.text)
		.join("");
}

const ProviderError = Schema.fromJsonString(
	Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
);

// The SDK surfaced the provider's own message, so keep quoting it verbatim.
const providerMessage = (body: string) =>
	Schema.decodeUnknownOption(ProviderError)(body).pipe(
		Option.map(({ error }) => error.message),
		Option.filter((message) => message !== ""),
		Option.getOrElse(() => `API error occurred: ${body}`),
	);

const addGenerationInformation = (
	model: string,
	date: string,
	message: string,
) => `<p><em>Generated on ${date} using ${model}</em></p>${message}`;

export class Summarizer extends Context.Service<
	Summarizer,
	{
		readonly enabled: boolean;
		/** Wraps an article's text in the summary prompt and returns sanitized HTML. */
		readonly summarize: (text: string) => Effect.Effect<string, SummaryError>;
	}
>()("yazzy/services/summarizer") {
	static readonly layer = Layer.effect(
		Summarizer,
		Effect.gen(function* () {
			const { aiApiKey, aiEndpoint } = yield* AppConfig;
			const client = yield* HttpClient.HttpClient;

			yield* log.info("AI summaries configured", {
				enabled: Option.isSome(aiApiKey),
				custom_endpoint: Option.isSome(aiEndpoint),
			});

			const endpoint = Option.getOrElse(
				aiEndpoint,
				() => DEFAULT_ENDPOINT,
			).replace(/\/+$/, "");

			const summarize = Effect.fn("Summarizer.summarize")(function* (
				text: string,
			) {
				if (Option.isNone(aiApiKey) || text === "") return "";

				const model = DEFAULT_MODEL;
				telemetry.set({ model_requested: model });

				const completion = yield* Effect.gen(function* () {
					const response = yield* client.execute(
						HttpClientRequest.post(`${endpoint}/responses`, {
							headers: {
								authorization: `Bearer ${Redacted.value(aiApiKey.value)}`,
							},
						}).pipe(
							HttpClientRequest.bodyJsonUnsafe({
								model,
								models: FALLBACK_MODELS,
								instructions: systemPrompt,
								input: `<article>${text}</article>`,
								reasoning: { effort: "low" },
								store: false,
								service_tier: "auto",
								stream: false,
							}),
						),
					);
					const body = yield* response.text;
					if (response.status < 200 || response.status > 299) {
						return yield* new SummaryError({
							message: providerMessage(body),
						});
					}
					return yield* Schema.decodeUnknownEffect(
						Schema.fromJsonString(Completion),
					)(body);
				}).pipe(
					Effect.mapError((cause) =>
						Schema.is(SummaryError)(cause)
							? cause
							: new SummaryError({
									message: cause.message,
									cause,
								}),
					),
					telemetry.timed("completion"),
				);

				telemetry.set({
					model_used: completion.model ?? model,
					tokens_in: completion.usage?.input_tokens,
					tokens_out: completion.usage?.output_tokens,
					cost_usd: completion.usage?.cost,
				});

				const textOutput = completionText(completion);
				if (textOutput === "") return "";

				const generationDate = (yield* DateTime.nowAsDate)
					.toLocaleString("en-US", {
						year: "numeric",
						month: "2-digit",
						day: "2-digit",
						hour: "2-digit",
						minute: "2-digit",
					})
					.replace(",", "");
				return sanitizeSummary(
					addGenerationInformation(
						completion.model || model,
						generationDate,
						textOutput,
					),
				);
			});

			return Summarizer.of({
				enabled: Option.isSome(aiApiKey),
				summarize,
			});
		}),
	);
}
