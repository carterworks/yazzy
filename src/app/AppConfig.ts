import { Config, Context, Effect, Layer, Option, Redacted } from "effect";

export interface ClipLimits {
	readonly maxHtmlBytes: number;
	readonly timeoutMs: number;
	/** Test-only: hosts allowed even though they aren't public addresses. */
	readonly allowPrivateHosts: ReadonlyArray<string>;
}

export interface AppConfigShape {
	readonly dbPath: string;
	readonly aiApiKey: Option.Option<Redacted.Redacted<string>>;
	readonly aiEndpoint: Option.Option<string>;
	readonly baseUrl: Option.Option<string>;
	readonly clip: ClipLimits;
}

export const DEFAULT_CLIP_LIMITS = {
	maxHtmlBytes: 13 * 1024 * 1024,
	timeoutMs: 20_000,
} as const;

// Unset and empty variables mean the same thing, as they always have here.
const text = (name: string) =>
	Config.String(name).pipe(
		Config.option,
		Config.map(Option.filter((value) => value.trim() !== "")),
	);

// A typo in a limit falls back to the default rather than stopping the app.
const positiveNumber = (name: string, fallback: number) =>
	text(name).pipe(
		Config.map((value) =>
			value.pipe(
				Option.map(Number),
				Option.filter((n) => Number.isFinite(n) && n > 0),
				Option.getOrElse(() => fallback),
			),
		),
	);

export const appConfig = Config.all({
	dbPath: text("DB_PATH").pipe(Config.map(Option.getOrElse(() => ":memory:"))),
	aiApiKey: text("AI_API_KEY").pipe(
		Config.map(Option.map((key) => Redacted.make(key))),
	),
	aiEndpoint: text("AI_ENDPOINT"),
	baseUrl: text("BASE_URL"),
	clip: Config.all({
		maxHtmlBytes: positiveNumber(
			"CLIP_MAX_HTML_BYTES",
			DEFAULT_CLIP_LIMITS.maxHtmlBytes,
		),
		timeoutMs: positiveNumber("CLIP_TIMEOUT_MS", DEFAULT_CLIP_LIMITS.timeoutMs),
		allowPrivateHosts: text("CLIP_ALLOW_PRIVATE_HOSTS").pipe(
			Config.map((value) =>
				value.pipe(
					Option.map((hosts) =>
						hosts
							.split(",")
							.map((host) => host.trim())
							.filter(Boolean),
					),
					Option.getOrElse((): string[] => []),
				),
			),
		),
	}),
});

/** yazzy's settings, read once from the environment under today's variable names. */
export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
	"yazzy/app/AppConfig",
) {
	static readonly layer = Layer.effect(
		AppConfig,
		Effect.gen(function* () {
			return AppConfig.of(yield* appConfig);
		}),
	);
}
