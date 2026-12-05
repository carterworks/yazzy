import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibsqlClient } from "@effect/sql-libsql";
import { Effect } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { MIGRATIONS_DIR } from "./Database";
import { runWith, testDatabase } from "./testing";

const journal = JSON.parse(
	readFileSync(join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"),
) as { entries: { tag: string; when: number }[] };

let dir: string | undefined;
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

const columns = Effect.gen(function* () {
	const sql = yield* SqlClient;
	const rows = yield* sql<{ name: string }>`PRAGMA table_info(articles)`;
	return rows.map((row) => row.name);
});

const appliedMigrations = Effect.gen(function* () {
	const sql = yield* SqlClient;
	const rows = yield* sql<{
		migration_id: number;
	}>`SELECT migration_id FROM effect_sql_migrations ORDER BY migration_id`;
	return rows.map((row) => row.migration_id);
});

/** Builds the database the way drizzle did, through its first `count` migrations. */
async function drizzleDatabase(count: number) {
	dir = mkdtempSync(join(tmpdir(), "yazzy-db-test-"));
	const dbPath = join(dir, "articles.sqlite3");
	const layer = LibsqlClient.layer({ url: `file:${dbPath}` });
	await Effect.runPromise(
		Effect.gen(function* () {
			const sql = yield* SqlClient;
			yield* sql`CREATE TABLE "__drizzle_migrations" (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)`;
			for (const entry of journal.entries.slice(0, count)) {
				const file = readFileSync(
					join(MIGRATIONS_DIR, `${entry.tag}.sql`),
					"utf8",
				);
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) yield* sql.unsafe(statement);
				}
				yield* sql`INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (${entry.tag}, ${entry.when})`;
			}
			yield* count === journal.entries.length
				? sql`INSERT INTO articles (url, title, language, direction, createdAt) VALUES ('https://kept.test/', 'Kept', 'ar', 'rtl', 1700000000000)`
				: sql`INSERT INTO articles (url, title, createdAt) VALUES ('https://kept.test/', 'Kept', 1700000000000)`;
		}).pipe(Effect.provide(layer)),
	);
	return dbPath;
}

describe("Database", () => {
	test("migrates a new database to the current schema", async () => {
		const result = await runWith(
			testDatabase(),
			Effect.all({ columns, applied: appliedMigrations }),
		);
		expect(result.columns).toEqual(
			expect.arrayContaining([
				"url",
				"title",
				"language",
				"direction",
				"summary",
				"createdAt",
			]),
		);
		expect(result.applied).toEqual(
			journal.entries.map((_, index) => index + 1),
		);
	});

	test("adopts a database drizzle fully migrated, keeping its articles", async () => {
		const dbPath = await drizzleDatabase(journal.entries.length);
		const result = await runWith(
			testDatabase(dbPath),
			Effect.gen(function* () {
				const sql = yield* SqlClient;
				const rows =
					yield* sql`SELECT title, language, direction, createdAt FROM articles`;
				return { rows, applied: yield* appliedMigrations };
			}),
		);
		expect(result.rows).toEqual([
			{
				title: "Kept",
				language: "ar",
				direction: "rtl",
				createdAt: 1700000000000,
			},
		]);
		expect(result.applied).toEqual(
			journal.entries.map((_, index) => index + 1),
		);
	});

	test("runs only the migrations drizzle had not applied yet", async () => {
		const dbPath = await drizzleDatabase(journal.entries.length - 1);
		const before = await Effect.runPromise(
			columns.pipe(
				Effect.provide(LibsqlClient.layer({ url: `file:${dbPath}` })),
			),
		);
		expect(before).not.toContain("language");
		const after = await runWith(testDatabase(dbPath), columns);
		expect(after).toContain("language");
		expect(after).toContain("direction");
	});

	test("opening a migrated database again changes nothing", async () => {
		dir = mkdtempSync(join(tmpdir(), "yazzy-db-test-"));
		const dbPath = join(dir, "articles.sqlite3");
		await runWith(testDatabase(dbPath), appliedMigrations);
		const applied = await runWith(testDatabase(dbPath), appliedMigrations);
		expect(applied).toEqual(journal.entries.map((_, index) => index + 1));
	});
});
