import { NodeDns, NodeFileSystem, NodePath } from "@effect/platform-node";
import { Cause, type Effect, Exit, Layer, ManagedRuntime } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { ArticleStore } from "../db/ArticleStore";
import { Database } from "../db/Database";
import { Clipper } from "../services/clipper";
import { Markdown } from "../services/markdown";
import { OgImage } from "../services/og-image";
import { PublicFetch } from "../services/public-fetch";
import { Summarizer } from "../services/summarizer";
import { AppConfig } from "./AppConfig";
import { Observability } from "./observability";

// Astro's Node adapter is the entrypoint until it is retired, so the platform
// layer lives here for now; it moves to main.node.ts and main.bun.ts then.
const Platform = Layer.mergeAll(
	NodeFileSystem.layer,
	NodePath.layer,
	NodeDns.layer,
	FetchHttpClient.layer,
);

export const AppLayer = Layer.mergeAll(
	ArticleStore.layer.pipe(Layer.provideMerge(Database)),
	Clipper.layer.pipe(
		Layer.provideMerge(Layer.mergeAll(PublicFetch.layer, Markdown.layer)),
	),
	OgImage.layer,
	Summarizer.layer,
	Observability,
).pipe(Layer.provideMerge(Layer.mergeAll(AppConfig.layer, Platform)));

/** The one runtime the server runs its effects in, built on first use. */
export const runtime = ManagedRuntime.make(AppLayer);

export type AppServices = ManagedRuntime.ManagedRuntime.Services<
	typeof runtime
>;

/**
 * Runs an effect for code outside Effect (Astro pages, routes, middleware).
 * Failures reject with the original error, not a wrapper, so callers and
 * Astro see exactly what they saw before the effect was introduced.
 */
export async function run<A, E>(
	effect: Effect.Effect<A, E, AppServices>,
): Promise<A> {
	const exit = await runtime.runPromiseExit(effect);
	if (Exit.isSuccess(exit)) return exit.value;
	throw Cause.squash(exit.cause);
}
