import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Subprocess } from "bun";

const ROOT = join(import.meta.dir, "../..");

let server: Subprocess<"ignore", "pipe", "pipe">;
let origin = "";

function freePort(): number {
	const probe = Bun.serve({ port: 0, fetch: () => new Response() });
	const { port } = probe;
	probe.stop(true);
	return port ?? 0;
}

beforeEach(async () => {
	const port = freePort();
	origin = `http://127.0.0.1:${port}`;
	server = Bun.spawn(["bun", "test/support/stray-server.ts"], {
		cwd: ROOT,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		env: {
			PATH: process.env["PATH"] ?? "",
			HOME: process.env["HOME"] ?? "",
			NODE_ENV: "production",
			DB_PATH: ":memory:",
			PORT: String(port),
		},
	});
	for (let attempt = 0; ; attempt += 1) {
		try {
			await fetch(`${origin}/ok`);
			return;
		} catch (error) {
			if (attempt === 200) throw error;
			await Bun.sleep(25);
		}
	}
});

afterEach(() => {
	server.kill();
});

async function linesOnceStopped(): Promise<Record<string, unknown>[]> {
	const output = await new Response(server.stdout).text();
	return output
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line));
}

test("a stray rejection is logged and the server keeps serving", async () => {
	expect(await (await fetch(`${origin}/reject`)).text()).toBe("ok");
	await Bun.sleep(50);
	expect(await (await fetch(`${origin}/ok`)).text()).toBe("ok");
	server.kill();

	const lines = await linesOnceStopped();
	const strays = lines.filter(
		(line) => line["event"] === "process.unhandled_rejection",
	);
	expect(strays).toHaveLength(1);
	expect(strays[0]).toMatchObject({
		level: "error",
		"error.type": "Error",
		"error.message": "stray https://example.test/x?[redacted]",
	});
	expect(JSON.stringify(lines)).not.toContain("hush-marker");
});

test("an uncaught exception is logged and still ends the process", async () => {
	await (await fetch(`${origin}/crash`)).text();

	expect(await server.exited).not.toBe(0);
	const lines = await linesOnceStopped();
	expect(lines.at(-1)).toMatchObject({
		level: "fatal",
		event: "process.uncaught_exception",
		"error.type": "Error",
		"error.message": "crashed",
	});
});
