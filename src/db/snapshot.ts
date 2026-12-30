// Effect's FileSystem can't report free space.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { statfs } from "node:fs/promises";
import {
	Context,
	Effect,
	Exit,
	FileSystem,
	Layer,
	Path,
	Ref,
	Schema,
} from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { AppConfig } from "../app/AppConfig";

export interface Snapshot {
	readonly source: "memory" | "file";
	readonly bytes: number;
	/** Where the copy is. It stays until `remove` runs. */
	readonly path: string;
	readonly remove: Effect.Effect<void>;
}

/** Another request is already writing a snapshot; the route answers 503. */
export class DumpBusy extends Schema.TaggedError<DumpBusy>()("DumpBusy", {}) {}

/** One snapshot cannot fit beside the live database; the route answers 507. */
export class NotEnoughSpace extends Schema.TaggedError<NotEnoughSpace>()(
	"NotEnoughSpace",
	{ available: Schema.Number, needed: Schema.Number },
) {}

/** The filesystem wouldn't report its free space; the route answers 507. */
export class FreeSpaceUnknown extends Schema.TaggedError<FreeSpaceUnknown>()(
	"FreeSpaceUnknown",
	{},
) {}

/** Bytes free on the filesystem holding a directory. */
export type FreeBytes = (
	directory: string,
) => Effect.Effect<number, FreeSpaceUnknown>;

export const diskFreeBytes: FreeBytes = (directory) =>
	Effect.tryPromise(() => statfs(directory)).pipe(
		Effect.map((stats) => Number(stats.bavail) * Number(stats.bsize)),
		// Refusing is safer than guessing when the platform can't report space.
		Effect.mapError(() => new FreeSpaceUnknown()),
	);

const SNAPSHOT_PREFIX = ".yazzy-dump-";

/**
 * Removes copies a previous process left beside the database. Only directories
 * with our own prefix are touched, so a restart cannot delete anything else.
 */
export const sweepStaleSnapshots = Effect.gen(function* () {
	const { dbPath } = yield* AppConfig;
	if (dbPath === ":memory:") return;
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const directory = path.dirname(path.resolve(dbPath));
	const entries = yield* fs
		.readDirectory(directory)
		.pipe(Effect.orElseSucceed(() => [] as string[]));
	for (const entry of entries) {
		if (!entry.startsWith(SNAPSHOT_PREFIX)) continue;
		const target = path.join(directory, entry);
		const info = yield* fs
			.stat(target)
			.pipe(Effect.orElseSucceed(() => undefined));
		if (info?.type !== "Directory") continue;
		yield* fs.remove(target, { recursive: true }).pipe(Effect.ignore);
	}
});

// Room for the live database's WAL growth and SQLite's pages while the copy
// streams. Ten percent of the copy, never less than 16 MiB, covers a small
// database on a volume with little left.
const MARGIN_BYTES = 16 * 1024 * 1024;
const MARGIN_FRACTION = 0.1;

const marginFor = (bytes: number) =>
	Math.max(MARGIN_BYTES, Math.ceil(bytes * MARGIN_FRACTION));

const sizeOf = (fs: FileSystem.FileSystem, file: string) =>
	fs.stat(file).pipe(
		Effect.map((info) => Number(info.size)),
		Effect.orElseSucceed(() => 0),
	);

interface DumpGuardShape {
	readonly acquire: Effect.Effect<symbol | null>;
	readonly release: (token: symbol) => Effect.Effect<void>;
}

/**
 * One dump at a time per app. The token makes release idempotent: a delayed
 * second finalizer can never clear the lock a later dump now owns.
 */
export class DumpGuard extends Context.Service<DumpGuard, DumpGuardShape>()(
	"yazzy/db/snapshot/DumpGuard",
) {
	static readonly layer = Layer.effect(
		DumpGuard,
		Effect.map(Ref.make<symbol | null>(null), (owner) =>
			DumpGuard.of({
				acquire: Ref.modify(owner, (current) => {
					if (current !== null) return [null, current] as const;
					const token = Symbol("dump");
					return [token, token] as const;
				}),
				release: (token) =>
					Ref.update(owner, (current) => (current === token ? null : current)),
			}),
		),
	);
}

const takeSnapshot = (freeBytes: FreeBytes) =>
	Effect.gen(function* () {
		const { dbPath } = yield* AppConfig;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const sql = yield* SqlClient;
		const inMemory = dbPath === ":memory:";
		const database = inMemory ? undefined : path.resolve(dbPath);
		const directory =
			database === undefined ? undefined : path.dirname(database);
		if (database !== undefined && directory !== undefined) {
			const bytes =
				(yield* sizeOf(fs, database)) + (yield* sizeOf(fs, `${database}-wal`));
			const needed = bytes + marginFor(bytes);
			const available = yield* freeBytes(directory);
			if (available < needed) {
				return yield* new NotEnoughSpace({ available, needed });
			}
		}
		// Beside the database, so a large copy lands on the volume that has room for it.
		const dir = yield* fs.makeTempDirectory({
			directory,
			prefix: SNAPSHOT_PREFIX,
		});
		const removeDir = fs.remove(dir, { recursive: true }).pipe(Effect.ignore);
		const file = path.join(dir, "dump.sqlite3");
		return yield* Effect.gen(function* () {
			yield* sql`VACUUM INTO ${file}`;
			const info = yield* fs.stat(file);
			const snapshot: Snapshot = {
				source: inMemory ? "memory" : "file",
				bytes: Number(info.size),
				path: file,
				remove: removeDir,
			};
			return snapshot;
		}).pipe(
			Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : removeDir)),
		);
	});

/**
 * A consistent copy of the whole database, taken with VACUUM INTO so it holds
 * every committed write whatever the journal mode or backend. Only one copy
 * exists at a time, and `remove` deletes it and releases the next dump.
 */
export const snapshotDatabase = (freeBytes: FreeBytes = diskFreeBytes) =>
	Effect.gen(function* () {
		const guard = yield* DumpGuard;
		const token = yield* guard.acquire;
		if (token === null) return yield* new DumpBusy();
		return yield* takeSnapshot(freeBytes).pipe(
			Effect.map((snapshot) => ({
				...snapshot,
				remove: snapshot.remove.pipe(Effect.ensuring(guard.release(token))),
			})),
			Effect.onExit((exit) =>
				Exit.isSuccess(exit) ? Effect.void : guard.release(token),
			),
		);
	});
