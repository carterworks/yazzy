import { LibsqlClient, LibsqlMigrator } from "@effect/sql-libsql";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { AppConfig } from "../app/AppConfig";
import { log } from "../services/telemetry";
import { sweepStaleSnapshots } from "./snapshot";

/** drizzle-kit writes the migrations here; Alchemy's database resources read them too. */
export const MIGRATIONS_DIR = "src/db/migrations";

const Journal = Schema.fromJsonString(
	Schema.Struct({
		entries: Schema.Array(
			Schema.Struct({
				idx: Schema.Number,
				when: Schema.Number,
				tag: Schema.String,
			}),
		),
	}),
);

/** The newest migration drizzle applied here, or 0 when drizzle never ran. */
const lastDrizzleMigration = Effect.gen(function* () {
	const sql = yield* SqlClient;
	const tables =
		yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'`;
	if (tables.length === 0) return 0;
	const [row] = yield* sql<{
		last: number | null;
	}>`SELECT max(created_at) AS last FROM __drizzle_migrations`;
	return Number(row?.last ?? 0);
});

/**
 * Reads drizzle-kit's journal and SQL files. A migration drizzle already
 * applied to this database is recorded as done without running again, using
 * drizzle's own rule: everything up to its newest timestamp has run.
 */
const loadMigrations = (directory: string, drizzleApplied: number) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const journal = yield* fs
			.readFileString(path.join(directory, "meta", "_journal.json"))
			.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Journal)));
		return yield* Effect.forEach(journal.entries, (entry) =>
			fs.readFileString(path.join(directory, `${entry.tag}.sql`)).pipe(
				Effect.map((file) => {
					const statements = file
						.split("--> statement-breakpoint")
						.map((statement) => statement.trim())
						.filter(Boolean);
					const apply = Effect.gen(function* () {
						if (entry.when <= drizzleApplied) return;
						const sql = yield* SqlClient;
						for (const statement of statements) yield* sql.unsafe(statement);
					});
					return [entry.idx + 1, entry.tag, Effect.succeed(apply)] as const;
				}),
			),
		);
	}).pipe(
		Effect.mapError(
			(cause) =>
				new LibsqlMigrator.MigrationError({
					kind: "ImportError",
					message: `Could not read the migrations in ${directory}`,
					cause,
				}),
		),
	);

export const migrate = (directory = MIGRATIONS_DIR) =>
	Effect.gen(function* () {
		const drizzleApplied = yield* lastDrizzleMigration;
		return yield* LibsqlMigrator.run({
			loader: loadMigrations(directory, drizzleApplied),
		});
	});

const client = Layer.unwrap(
	Effect.gen(function* () {
		const { dbPath } = yield* AppConfig;
		return LibsqlClient.layer({
			url: dbPath === ":memory:" ? ":memory:" : `file:${dbPath}`,
		});
	}),
);

const ready = Layer.effectDiscard(
	Effect.gen(function* () {
		const { dbPath } = yield* AppConfig;
		yield* sweepStaleSnapshots;
		const sql = yield* SqlClient;
		if (dbPath !== ":memory:") yield* sql`PRAGMA journal_mode=WAL`;
		yield* migrate();
		yield* log.info("Database ready", { path: dbPath });
	}),
);

/** The article database at DB_PATH, migrated to the current schema. */
export const Database = ready.pipe(Layer.provideMerge(client));
