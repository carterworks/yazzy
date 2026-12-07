import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import * as Fly from "@alchemy.run/fly";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import {
	Config,
	Effect,
	FileSystem,
	Layer,
	Option,
	Path,
	Redacted,
} from "effect";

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

const passedThrough = (names: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const env: Record<string, string> = {};
		for (const name of names) {
			const value = yield* optional(Config.String(name));
			if (value) env[name] = value;
		}
		return env;
	});

const environment = Effect.gen(function* () {
	const env: Record<string, string | Redacted.Redacted<string>> = {
		DB_PATH: "/data/articles.sqlite3",
		...(yield* passedThrough(PASSED_THROUGH)),
	};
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

const FLY_PORT = 4321;

/**
 * Settings a Fly stage passes to the Machine as plain env. Secrets such as
 * AI_API_KEY live in the App's Fly secrets (`fly secrets set`), which Fly
 * injects at boot; the stage never reads or writes them. DB_PATH and BASE_URL
 * are among those secrets in production, so they are only set here for a
 * stage that asks for them.
 */
const FLY_PASSED_THROUGH = [
	"DB_PATH",
	"BASE_URL",
	"AI_ENDPOINT",
	"LOG_LEVEL",
	"LOG_FORMAT",
	"LOG_MEMORY_INTERVAL_MS",
	"CLIP_MAX_HTML_BYTES",
	"CLIP_TIMEOUT_MS",
	"OTEL_TRACES_EXPORTER",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
	"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
] as const;

const fly = (stage: string) =>
	Effect.gen(function* () {
		const appName = stage === "fly" ? "yazzy" : `yazzy-${stage}`;
		const app = yield* Fly.App("App", { name: appName });
		yield* Fly.IpAssignment("Ipv4", { app, type: "shared_v4" });
		yield* Fly.IpAssignment("Ipv6", { app, type: "v6" });

		const image = yield* Docker.Image("Image", {
			// From the App's output, so the push waits until its repository exists.
			name: Output.interpolate`registry.fly.io/${app.appName}`,
			tag: "alchemy",
			build: { context: ".", platform: "linux/amd64" },
			registry: {
				server: "registry.fly.io",
				username: "x",
				password: yield* Config.Redacted("FLY_API_TOKEN"),
			},
		});

		const machine = yield* Fly.Machine("Web", {
			app,
			region: "sjc",
			// A digest, so that a rebuilt image under the same tag still rolls out.
			image: Output.all(image.repoDigest, image.imageRef).pipe(
				Output.map(([digest, ref]) => digest ?? ref),
			),
			guest: { cpuKind: "shared", cpus: 1, memoryMb: 1024 },
			env: yield* passedThrough(FLY_PASSED_THROUGH),
			services: [
				{
					protocol: "tcp",
					internalPort: FLY_PORT,
					autostart: true,
					autostop: "suspend",
					minMachinesRunning: 0,
					ports: [
						{ port: 80, handlers: ["http"], forceHttps: true },
						{ port: 443, handlers: ["tls", "http"] },
					],
					checks: [
						{
							type: "http",
							port: FLY_PORT,
							method: "GET",
							path: "/api/article-count",
							protocol: "http",
							interval: "30s",
							timeout: "5s",
							gracePeriod: "20s",
						},
					],
				},
			],
			// The name is the Fly volume group. Production mounts the fork of the
			// `article_cache` volume that `fly launch` made, because that volume's
			// host has no capacity left to place a Machine.
			mounts: [
				{
					path: "/mnt/article_cache",
					name: "article_cache_fork",
					sizeGb: 1,
					encrypted: true,
				},
			],
		});

		return {
			app: app.appName,
			url: app.url,
			machine: machine.machineId,
			volumes: machine.mounts.pipe(
				Output.map((mounts) => mounts.map((mount) => mount.volumeId)),
			),
		};
	});

const isFly = (stage: string) => stage === "fly" || stage.startsWith("fly-");

export default Alchemy.Stack(
	"yazzy",
	{
		providers: Layer.mergeAll(Docker.providers(), Fly.providers()),
		state: Layer.unwrap(
			Effect.gen(function* () {
				const stage = yield* Alchemy.Stage;
				// Production state lives in Cloudflare so CI and laptops share it.
				// Plain local state serves a stage on one machine, and lets a
				// read-only `alchemy plan` run before that store can be reached.
				const local = yield* Config.Boolean("YAZZY_LOCAL_STATE").pipe(
					Config.withDefault(false),
					Effect.orDie,
				);
				return stage === "fly" && !local
					? Cloudflare.state()
					: Alchemy.localState();
			}),
		),
	},
	Effect.gen(function* () {
		const stage = yield* Alchemy.Stage;
		if (stage === "selfhost") return yield* selfhost;
		if (isFly(stage)) {
			// Production already exists, made by `fly launch`: take it over, and
			// refuse any plan that would replace or delete it.
			const production = stage === "fly";
			return yield* fly(stage).pipe(
				Alchemy.AdoptPolicy.adopt(production),
				Alchemy.RemovalPolicy.protect(production),
			);
		}
		return yield* Effect.die(
			`yazzy has no "${stage}" stage; deploy with --stage selfhost, fly or fly-<name>`,
		);
	}),
);
