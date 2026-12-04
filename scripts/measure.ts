/**
 * Measures the production build's memory and cached-clip latency, run the way
 * the Dockerfile runs it, against local fixture pages so no network is needed.
 *
 *   bun run measure                      # build, then measure
 *   bun run measure -- --skip-build --clips 300 --cached 500
 *   bun run measure -- --cmd "bun dist/server.js"   # a different entrypoint
 *
 * Prints a JSON summary. Run it on an otherwise idle machine; the numbers are
 * for comparing builds on the same machine, not absolute capacity.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	articleHtml,
	FixtureServer,
	html,
	prose,
} from "../test/contract/fixtures";

const ROOT = resolve(import.meta.dir, "..");

const { values } = parseArgs({
	options: {
		"skip-build": { type: "boolean", default: false },
		clips: { type: "string", default: "200" },
		cached: { type: "string", default: "300" },
		og: { type: "string", default: "30" },
		cmd: { type: "string", default: "bun --smol run dist/server/entry.mjs" },
	},
});
const clips = Number(values.clips);
const cachedRequests = Number(values.cached);
const ogRequests = Number(values.og);

function rssMb(pid: number): number {
	const out = Bun.spawnSync(["ps", "-o", "rss=", "-p", String(pid)]);
	return Math.round(Number(out.stdout.toString().trim()) / 1024);
}

function percentile(sorted: number[], p: number): number {
	const index = Math.min(
		sorted.length - 1,
		Math.ceil((p / 100) * sorted.length) - 1,
	);
	return Math.round(sorted[Math.max(0, index)]! * 100) / 100;
}

function freePort(): number {
	const probe = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Response(),
	});
	const port = probe.port!;
	probe.stop(true);
	return port;
}

if (!values["skip-build"]) {
	const build = Bun.spawnSync(["bun", "run", "build"], {
		cwd: ROOT,
		stdout: "ignore",
		stderr: "pipe",
	});
	if (build.exitCode !== 0) throw new Error(build.stderr.toString());
}

const fixtures = new FixtureServer();
// A page closer to a real article than the default fixture: ~60 KB of HTML
// with headings, links, lists and images for the extractor to work through.
const section = (n: number) =>
	`<h2>Section ${n}</h2><p>${prose}</p><p><a href="/related/${n}">Related ${n}</a> <img src="/img/${n}.png" alt="Figure ${n}"></p><ul><li>Point one ${n}</li><li>Point two ${n}</li></ul>`;
const body = Array.from({ length: 24 }, (_, n) => section(n)).join("");
fixtures.routePrefix("/measure/", (request) => {
	const { pathname } = new URL(request.url);
	return html(
		articleHtml(pathname, {
			title: `Measured ${pathname}`,
			author: "Measure",
			body,
		}),
	);
});

const workDir = mkdtempSync(join(tmpdir(), "yazzy-measure-"));
const port = freePort();
const baseUrl = `http://127.0.0.1:${port}`;
const [command, ...args] = values.cmd.split(" ");
const spawnedAt = performance.now();
const app = Bun.spawn([command!, ...args], {
	cwd: ROOT,
	stdin: "ignore",
	stdout: "ignore",
	stderr: "ignore",
	env: {
		PATH: process.env["PATH"] ?? "",
		HOME: process.env["HOME"] ?? "",
		NODE_ENV: "production",
		HOST: "127.0.0.1",
		PORT: String(port),
		DB_PATH: join(workDir, "articles.sqlite3"),
		LOG_FORMAT: "json",
		LOG_MEMORY_INTERVAL_MS: "0",
		CLIP_ALLOW_PRIVATE_HOSTS: "127.0.0.1",
		BUN_JSC_forceGCSlowPaths: "1",
	},
});

try {
	const deadline = Date.now() + 30_000;
	for (;;) {
		try {
			await fetch(`${baseUrl}/api/article-count`);
			break;
		} catch {
			if (Date.now() > deadline)
				throw new Error("the app never started serving");
			await Bun.sleep(50);
		}
	}
	// Until the first answer, which opens and migrates the database.
	const startupMs = Math.round(performance.now() - spawnedAt);
	await Bun.sleep(2000);
	const idleRssMb = rssMb(app.pid);

	let peakRssMb = idleRssMb;
	const clipStart = performance.now();
	for (let i = 0; i < clips; i++) {
		const response = await fetch(
			`${baseUrl}/${fixtures.url(`/measure/article-${i}`)}`,
		);
		if (response.status !== 200)
			throw new Error(`clip ${i} returned ${response.status}`);
		await response.arrayBuffer();
		if (i % 10 === 0) peakRssMb = Math.max(peakRssMb, rssMb(app.pid));
	}
	const clipSeconds = (performance.now() - clipStart) / 1000;
	const afterClipsRssMb = rssMb(app.pid);
	await Bun.sleep(5000);
	const settledRssMb = rssMb(app.pid);

	const cachedPath = `/${fixtures.url("/measure/article-0")}`;
	const latencies: number[] = [];
	for (let i = 0; i < cachedRequests; i++) {
		const start = performance.now();
		const response = await fetch(`${baseUrl}${cachedPath}`);
		await response.arrayBuffer();
		latencies.push(performance.now() - start);
	}
	latencies.sort((a, b) => a - b);

	// The first image also loads fonts, so it is timed on its own.
	const ogPath = `/api/og?url=${encodeURIComponent(fixtures.url("/measure/article-0"))}`;
	const ogLatencies: number[] = [];
	let ogFirstMs: number | undefined;
	for (let i = 0; i <= ogRequests && ogRequests > 0; i++) {
		const start = performance.now();
		const response = await fetch(`${baseUrl}${ogPath}`);
		await response.arrayBuffer();
		if (response.status !== 200)
			throw new Error(`og returned ${response.status}`);
		const elapsed = performance.now() - start;
		if (i === 0) ogFirstMs = Math.round(elapsed);
		else ogLatencies.push(elapsed);
	}
	ogLatencies.sort((a, b) => a - b);
	const afterOgRssMb = rssMb(app.pid);

	console.log(
		JSON.stringify(
			{
				command: values.cmd,
				bun: Bun.version,
				clips,
				cachedRequests,
				startupMs,
				idleRssMb,
				peakRssMbDuringClips: Math.max(peakRssMb, afterClipsRssMb),
				afterClipsRssMb,
				settledRssMb5s: settledRssMb,
				uncachedClipMeanMs: Math.round((clipSeconds * 1000) / clips),
				cachedClipP50Ms: percentile(latencies, 50),
				cachedClipP95Ms: percentile(latencies, 95),
				...(ogRequests > 0 && {
					ogFirstMs,
					ogP50Ms: percentile(ogLatencies, 50),
					ogP95Ms: percentile(ogLatencies, 95),
					afterOgRssMb,
				}),
			},
			null,
			2,
		),
	);
} finally {
	app.kill();
	await app.exited;
	fixtures.stop();
	rmSync(workDir, { recursive: true, force: true });
}
