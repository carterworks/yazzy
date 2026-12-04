import { Cause, type Effect, Exit, Layer, ManagedRuntime } from "effect";
import { AppConfig } from "./AppConfig";

export const AppLayer = Layer.mergeAll(AppConfig.layer);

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
