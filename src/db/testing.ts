import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, Layer, Option } from "effect";
import { AppConfig } from "../app/AppConfig";
import { Telemetry } from "../services/telemetry";
import { ArticleStore } from "./ArticleStore";
import { Database } from "./Database";
import { DumpGuard } from "./snapshot";

/** A migrated database at `dbPath` with the store on top, for unit tests. */
export const testDatabase = (dbPath = ":memory:") =>
	ArticleStore.layer.pipe(
		Layer.provideMerge(Database),
		Layer.provideMerge(
			Layer.mergeAll(
				Layer.succeed(
					AppConfig,
					AppConfig.of({
						dbPath,
						aiApiKey: Option.none(),
						aiEndpoint: Option.none(),
						baseUrl: Option.none(),
						clip: { maxHtmlBytes: 1, timeoutMs: 1, allowPrivateHosts: [] },
					}),
				),
				NodeFileSystem.layer,
				NodePath.layer,
				DumpGuard.layer,
				Telemetry.layer,
			),
		),
	);

export const runWith = <A, E>(
	layer: ReturnType<typeof testDatabase>,
	effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof testDatabase>>>,
) => Effect.runPromise(Effect.provide(effect, layer));
