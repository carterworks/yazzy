import { Effect, FileSystem, Layer, Path } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const PUBLIC_DIR = "public";

/**
 * A route for each file in public/, read once at startup. Exact paths win
 * over the clip route's wildcard, and these requests write no wide event.
 */
export const StaticFiles = Layer.unwrap(
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const entries = yield* fs.readDirectory(PUBLIC_DIR, { recursive: true });
		const names = yield* Effect.filter(entries, (name) =>
			Effect.map(
				fs.stat(path.join(PUBLIC_DIR, name)),
				(info) => info.type === "File",
			),
		);
		return Layer.mergeAll(
			Layer.empty,
			...names.map((name) =>
				HttpRouter.add(
					"GET",
					`/${name.split(path.sep).join("/")}`,
					HttpServerResponse.file(path.join(PUBLIC_DIR, name)),
				),
			),
		);
	}),
);
