import { Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { ArticleStore } from "../db/ArticleStore";
import { Database } from "../db/Database";
import { DumpGuard } from "../db/snapshot";
import { Clipper } from "../services/clipper";
import { Markdown } from "../services/markdown";
import { OgImage } from "../services/og-image";
import { PublicFetch } from "../services/public-fetch";
import { Summarizer } from "../services/summarizer";
import { Telemetry } from "../services/telemetry";
import { AppConfig } from "./AppConfig";
import { Observability } from "./observability";

/**
 * Every service the routes use. The entrypoint only supplies the platform's
 * FileSystem, Path and Dns; HTTP goes through fetch on every runtime, and the
 * OG renderer builds its own Takumi renderer here.
 */
export const AppLayer = Layer.mergeAll(
	ArticleStore.layer.pipe(Layer.provideMerge(Database)),
	Clipper.layer.pipe(
		Layer.provideMerge(Layer.mergeAll(PublicFetch.layer, Markdown.layer)),
	),
	OgImage.layer,
	Summarizer.layer,
	Observability,
	DumpGuard.layer,
).pipe(
	Layer.provideMerge(Layer.mergeAll(AppConfig.layer, FetchHttpClient.layer)),
	Layer.provideMerge(Telemetry.layer),
);
