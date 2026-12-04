import { Effect, FileSystem, Path, Stream } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { AppConfig } from "../app/AppConfig";

export interface Snapshot {
	readonly source: "memory" | "file";
	readonly bytes: number;
	/** The snapshot's bytes; its file is deleted once they are read or cancelled. */
	readonly stream: Stream.Stream<Uint8Array, unknown>;
}

/**
 * A consistent copy of the whole database, taken with VACUUM INTO so it holds
 * every committed write whatever the journal mode or backend.
 */
export const snapshotDatabase = Effect.gen(function* () {
	const { dbPath } = yield* AppConfig;
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const sql = yield* SqlClient;
	const inMemory = dbPath === ":memory:";
	// Beside the database, so a large copy lands on the volume that has room for it.
	const dir = yield* fs.makeTempDirectory({
		directory: inMemory ? undefined : path.dirname(path.resolve(dbPath)),
		prefix: ".yazzy-dump-",
	});
	const removeDir = fs.remove(dir, { recursive: true }).pipe(Effect.ignore);
	const file = path.join(dir, "dump.sqlite3");
	return yield* Effect.gen(function* () {
		yield* sql`VACUUM INTO ${file}`;
		const info = yield* fs.stat(file);
		const snapshot: Snapshot = {
			source: inMemory ? "memory" : "file",
			bytes: Number(info.size),
			stream: fs.stream(file).pipe(Stream.ensuring(removeDir)),
		};
		return snapshot;
	}).pipe(Effect.onError(() => removeDir));
});
