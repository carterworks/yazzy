import { Database as BunDatabase } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { ArticleStore } from "./ArticleStore";
import { snapshotDatabase } from "./snapshot";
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

const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
	Stream.runCollect(stream).pipe(
		Effect.map((chunks) => Buffer.concat([...chunks])),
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
				const snapshot = yield* snapshotDatabase;
				expect(snapshot.source).toBe("memory");
				const bytes = yield* collect(snapshot.stream);
				expect(bytes.length).toBe(snapshot.bytes);
				return bytes;
			}),
		);
		expect(titlesIn(bytes)).toEqual([{ title: "Snapshotted" }]);
	});

	test("copies a file database next to it and removes the copy once read", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yazzy-snapshot-"));
		try {
			const dbPath = join(dir, "articles.sqlite3");
			const bytes = await runWith(
				testDatabase(dbPath),
				Effect.gen(function* () {
					yield* insert;
					const snapshot = yield* snapshotDatabase;
					expect(snapshot.source).toBe("file");
					expect(
						readdirSync(dir).some((name) => name.startsWith(".yazzy-dump-")),
					).toBe(true);
					return yield* collect(snapshot.stream);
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
});
