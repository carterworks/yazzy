import * as Docker from "@alchemy.run/docker";
import * as Alchemy from "alchemy";
import { Config, Effect, FileSystem, Option, Path, Redacted } from "effect";

/** App settings handed to the container as they are set where `alchemy deploy` runs. */
const PASSED_THROUGH = [
	"HOST",
	"PORT",
	"BASE_URL",
	"AI_ENDPOINT",
	"LOG_LEVEL",
	"LOG_FORMAT",
	"LOG_MEMORY_INTERVAL_MS",
	"CLIP_MAX_HTML_BYTES",
	"CLIP_TIMEOUT_MS",
	"CLIP_ALLOW_PRIVATE_HOSTS",
	"OTEL_TRACES_EXPORTER",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
	"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
] as const;

const SECRETS = ["AI_API_KEY", "OTEL_EXPORTER_OTLP_HEADERS"] as const;

const optional = <A>(config: Config.Config<A>) =>
	config.pipe(Config.option, Config.map(Option.getOrUndefined));

const environment = Effect.gen(function* () {
	const env: Record<string, string | Redacted.Redacted<string>> = {
		DB_PATH: "/data/articles.sqlite3",
	};
	for (const name of PASSED_THROUGH) {
		const value = yield* optional(Config.String(name));
		if (value) env[name] = value;
	}
	for (const name of SECRETS) {
		const value = yield* optional(Config.Redacted(name));
		if (value && Redacted.value(value)) env[name] = value;
	}
	return env;
});

const selfhost = Effect.gen(function* () {
	const appPort = yield* Config.Port("PORT").pipe(Config.withDefault(4321));
	const publishedPort = yield* Config.Port("SELFHOST_PORT").pipe(
		Config.withDefault(appPort),
	);
	// The contract suite's fixture sites listen on the host's loopback, which
	// only a container on the host network can reach.
	const hostNetwork = yield* Config.Boolean("SELFHOST_HOST_NETWORK").pipe(
		Config.withDefault(false),
	);

	const image = yield* Docker.Image("Image", {
		name: "yazzy",
		tag: "selfhost",
		build: { context: "." },
	});
	// A host directory rather than a Docker.Volume: the provider can't create
	// volumes on Podman (it passes `--name`), the SQLite file stays easy to back
	// up, and `alchemy destroy` never deletes it.
	const path = yield* Path.Path;
	const dataDir = path.resolve(
		yield* Config.String("SELFHOST_DATA_DIR").pipe(Config.withDefault("data")),
	);
	yield* (yield* FileSystem.FileSystem)
		.makeDirectory(dataDir, { recursive: true })
		.pipe(Effect.orDie);
	const app = yield* Docker.Container("App", {
		image,
		environment: yield* environment,
		volumes: [{ hostPath: dataDir, containerPath: "/data" }],
		...(hostNetwork
			? { networkMode: "host" }
			: { ports: [{ external: publishedPort, internal: appPort }] }),
		restart: "unless-stopped",
		start: true,
	});

	return { container: app.name, dataDir };
});

export default Alchemy.Stack(
	"yazzy",
	{ providers: Docker.providers(), state: Alchemy.localState() },
	Effect.gen(function* () {
		const stage = yield* Alchemy.Stage;
		if (stage !== "selfhost") {
			return yield* Effect.die(
				`yazzy has no "${stage}" stage; deploy with --stage selfhost`,
			);
		}
		return yield* selfhost;
	}),
);
