import { Database as BunDatabase } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber } from "effect";
import { ArticleStore } from "./ArticleStore";
import { DumpBusy, NotEnoughSpace, snapshotDatabase } from "./snapshot";
import { runWith, testDatabase } from "./testing";

const insert = ArticleStore.use((store) =>
	store.insert({
		url: "https://snapshot.test/",
		title: "Snapshotted",
		author: null,
		tags: [],
		markdownContent: null,
		textContent: null,
		htmlContent: null,
	}),
);

function titlesIn(bytes: Buffer) {
	const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-read-"));
	try {
		const file = join(dir, "dump.sqlite3");
		writeFileSync(file, bytes);
		const db = new BunDatabase(file, { readonly: true });
		const rows = db.query("SELECT title FROM articles").all();
		db.close();
		return rows;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("snapshotDatabase", () => {
	test("copies an in-memory database", async () => {
		const bytes = await runWith(
			testDatabase(),
			Effect.gen(function* () {
				yield* insert;
				const snapshot = yield* snapshotDatabase();
				expect(snapshot.source).toBe("memory");
				const bytes = readFileSync(snapshot.path);
				expect(bytes.length).toBe(snapshot.bytes);
				yield* snapshot.remove;
				expect(existsSync(snapshot.path)).toBe(false);
				return bytes;
			}),
		);
		expect(titlesIn(bytes)).toEqual([{ title: "Snapshotted" }]);
	});

	test("copies a file database next to it, and remove deletes the copy", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-"));
		try {
			const dbPath = join(dir, "articles.sqlite3");
			const bytes = await runWith(
				testDatabase(dbPath),
				Effect.gen(function* () {
					yield* insert;
					const snapshot = yield* snapshotDatabase();
					expect(snapshot.source).toBe("file");
					expect(
						readdirSync(dir).some((name) => name.startsWith(".yazzy-dump-")),
					).toBe(true);
					const bytes = readFileSync(snapshot.path);
					yield* snapshot.remove;
					return bytes;
				}),
			);
			expect(titlesIn(bytes)).toEqual([{ title: "Snapshotted" }]);
			expect(
				readdirSync(dir).filter((name) => name.startsWith(".yazzy-dump-")),
			).toEqual([]);
			expect(existsSync(dbPath)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("refuses a file dump that does not fit, without leaving a copy", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-full-"));
		try {
			const dbPath = join(dir, "articles.sqlite3");
			const error = await runWith(
				testDatabase(dbPath),
				Effect.flip(
					Effect.gen(function* () {
						yield* insert;
						return yield* snapshotDatabase(() => Effect.succeed(0));
					}),
				),
			);

			expect(error).toBeInstanceOf(NotEnoughSpace);
			expect(
				readdirSync(dir).filter((name) => name.startsWith(".yazzy-dump-")),
			).toEqual([]);
			expect(existsSync(dbPath)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("refuses a second snapshot until the first one is removed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-busy-"));
		try {
			const dbPath = join(dir, "articles.sqlite3");
			const error = await runWith(
				testDatabase(dbPath),
				Effect.gen(function* () {
					yield* insert;
					const plenty = () => Effect.succeed(Number.MAX_SAFE_INTEGER);
					const first = yield* Effect.forkChild(
						snapshotDatabase(() =>
							Effect.sleep("50 millis").pipe(
								Effect.as(Number.MAX_SAFE_INTEGER),
							),
						),
					);
					yield* Effect.sleep("10 millis");
					const error = yield* Effect.flip(snapshotDatabase(plenty));
					const snapshot = yield* Fiber.join(first);
					yield* snapshot.remove;

					const next = yield* snapshotDatabase(plenty);
					yield* next.remove;
					return error;
				}),
			);

			expect(error).toBeInstanceOf(DumpBusy);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("releases the guard after refusing a dump for space", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-refused-"));
		try {
			const dbPath = join(dir, "articles.sqlite3");
			const error = await runWith(
				testDatabase(dbPath),
				Effect.gen(function* () {
					yield* insert;
					const refused = yield* Effect.flip(
						snapshotDatabase(() => Effect.succeed(0)),
					);
					const next = yield* snapshotDatabase(() =>
						Effect.succeed(Number.MAX_SAFE_INTEGER),
					);
					yield* next.remove;
					return refused;
				}),
			);

			expect(error).toBeInstanceOf(NotEnoughSpace);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("removes a stale snapshot directory when the database starts", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-stale-"));
		const stale = join(dir, ".yazzy-dump-stale");
		const unrelated = join(dir, "unrelated.txt");
		const prefixedFile = join(dir, ".yazzy-dump-not-a-directory");
		try {
			mkdirSync(stale);
			writeFileSync(join(stale, "dump.sqlite3"), "stale");
			writeFileSync(unrelated, "keep");
			writeFileSync(prefixedFile, "keep");

			await runWith(testDatabase(join(dir, "articles.sqlite3")), Effect.void);

			expect(existsSync(stale)).toBe(false);
			expect(readFileSync(unrelated, "utf8")).toBe("keep");
			expect(existsSync(prefixedFile)).toBe(true);
			expect(existsSync(join(dir, "articles.sqlite3"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
