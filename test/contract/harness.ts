import { expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { FixtureServer } from "./fixtures";

/**
 * Boots yazzy once per test run and drives it only from the outside: HTTP,
 * the JSON lines it writes to stdout, and its SQLite file. CONTRACT_TARGET
 * picks what runs:
 *
 * - `process` (default): `bun run build`, then the server on Bun.
 * - `node`: the same build, run with `node` instead.
 * - `container`: `podman build` the Dockerfile under a tag unique to this run,
 *   then run that image on the host network. CONTRACT_IMAGE skips the build and
 *   runs that image instead.
 * - `url`: an app already running at CONTRACT_BASE_URL, started with the env
 *   from `appEnv()` and CONTRACT_FIXTURE_PORT fixed. Log assertions need
 *   CONTRACT_LOG_FILE (its stdout; only lines appended after the suite starts
 *   count, so a long-lived or replayed log is fine) and database ones
 *   CONTRACT_DB_PATH; tests that need what isn't given are skipped.
 *   CONTRACT_LEGACY_DB=1 says the app's database started as a copy of
 *   `legacy.sqlite3`. For a remote app,
 *   CONTRACT_FIXTURE_ORIGIN is the tunnel to the fixtures; tests that make the
 *   app fetch this machine's 127.0.0.1 then skip, because a remote app can't
 *   reach it (and production refuses private hosts). CONTRACT_CLIP_TIMEOUT_MS
 *   must match the app's CLIP_TIMEOUT_MS when it is longer than appEnv()'s 1 s,
 *   and CONTRACT_APP_HAS_BASE_URL=1 marks an app started with BASE_URL, which
 *   wins over a forwarded Host and so skips the forwarded-origin test.
 *
 * Every target that owns a database starts it from `legacy.sqlite3`, a file
 * written by the current release, so the suite exercises the in-place upgrade.
 */

export type Line = Record<string, unknown>;

const BROWSER =
	process.env["CONTRACT_CHROMIUM"] ??
	Bun.which("chromium") ??
	Bun.which("chromium-browser") ??
	Bun.which("google-chrome");
export type Target = "process" | "node" | "container" | "url";

export const ROOT = resolve(import.meta.dir, "../..");
export const SECRET_KEY = "sk-contract-must-never-be-logged";
export const LIMITS = {
	maxHtmlBytes: 65_536,
	// A remote url target fetches fixtures through a tunnel, where 1 s is too
	// tight. It must match the CLIP_TIMEOUT_MS the app was started with.
	timeoutMs:
		process.env["CONTRACT_TARGET"] === "url"
			? Number(process.env["CONTRACT_CLIP_TIMEOUT_MS"] ?? 1_000)
			: 1_000,
} as const;

/**
 * Registers a test only when `condition` holds, and otherwise registers a
 * skipped test whose name carries the reason, so a target that can't prove the
 * behavior says why in its summary.
 */
export function testWhen(
	condition: boolean,
	name: string,
	reason: string,
	fn: () => Promise<void> | void,
	timeout?: number,
): void {
	if (condition) {
		if (timeout === undefined) test(name, fn);
		else test(name, fn, timeout);
		return;
	}
	test.skip(`${name} [skipped: ${reason}]`, () => {});
}

// Teardown runs `podman rm --force --time 2` once per container: the app plus
// the two copies the suite launches, so the stop graces alone total 6s. Podman
// can also queue behind another concurrent run's build in the shared image
// store, and the untag and work-dir removal follow.
export const TEARDOWN_TIMEOUT_MS = 120_000;

const LEGACY_DATABASE = join(import.meta.dir, "legacy.sqlite3");

// Starting from a file the previous release wrote is what makes the suite an
// upgrade test: the app only serves these rows if its migrations kept them.
function seedLegacyDatabase(app: ContractApp): void {
	if (!app.dbPath) throw new Error("seedLegacyDatabase needs app.dbPath");
	copyFileSync(LEGACY_DATABASE, app.dbPath);
	app.hasLegacyDb = true;
}

/** Leaves a snapshot a crashed process would have left, plus a file it must not touch. */
function plantStartupEntries(app: ContractApp): void {
	if (!app.dbPath) return;
	const directory = dirname(app.dbPath);
	const stale = join(directory, ".yazzy-dump-contract-stale");
	mkdirSync(stale);
	writeFileSync(join(stale, "dump.sqlite3"), "stale snapshot");
	writeFileSync(join(stale, "dump.sqlite3-journal"), "stale journal");
	const unrelated = join(directory, "keep-startup-entry");
	writeFileSync(unrelated, "unrelated");
	app.staleSnapshotBeforeStart = stale;
	app.unrelatedBeforeStart = unrelated;
}

export function appEnv(fixtureOrigin: string, dbPath: string, port: number) {
	return {
		NODE_ENV: "production",
		HOST: "127.0.0.1",
		PORT: String(port),
		DB_PATH: dbPath,
		AI_API_KEY: SECRET_KEY,
		AI_ENDPOINT: `${fixtureOrigin}/ai/v1`,
		LOG_FORMAT: "json",
		CLIP_ALLOW_PRIVATE_HOSTS: "127.0.0.1",
		CLIP_MAX_HTML_BYTES: String(LIMITS.maxHtmlBytes),
		CLIP_TIMEOUT_MS: String(LIMITS.timeoutMs),
	};
}

class LogSink {
	readonly lines: Line[] = [];
	readonly raw: string[] = [];
	#buffered = "";
	readonly #decoder = new TextDecoder();

	push(chunk: Uint8Array | string): void {
		this.#buffered +=
			typeof chunk === "string"
				? chunk
				: this.#decoder.decode(chunk, { stream: true });
		let newline = this.#buffered.indexOf("\n");
		while (newline !== -1) {
			const line = this.#buffered.slice(0, newline);
			this.#buffered = this.#buffered.slice(newline + 1);
			this.raw.push(line);
			try {
				const parsed = JSON.parse(line);
				if (parsed && typeof parsed === "object") this.lines.push(parsed);
			} catch {
				// Startup banners and podman's own output are plain text.
			}
			newline = this.#buffered.indexOf("\n");
		}
	}

	async drain(stream: ReadableStream<Uint8Array>): Promise<void> {
		const reader = stream.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			this.push(value);
		}
	}

	tail(path: string): () => void {
		// The file is the operator's long-lived stdout, which can hold events
		// from earlier runs (and is replayed when a log shipper restarts), while
		// tests pin exact request ids. Only lines appended after the suite starts
		// belong to this run.
		let offset = existsSync(path) ? statSync(path).size : 0;
		const timer = setInterval(() => {
			if (!existsSync(path)) return;
			const content = readFileSync(path);
			if (content.byteLength > offset) {
				this.push(content.subarray(offset));
				offset = content.byteLength;
			}
		}, 20);
		return () => clearInterval(timer);
	}
}

export async function waitFor<T>(
	find: () => T | undefined,
	what: string,
	ms = 5000,
	context: () => string = () => "",
): Promise<T> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		const found = find();
		if (found !== undefined) return found;
		await Bun.sleep(10);
	}
	throw new Error(`Timed out waiting for ${what}\n${context()}`);
}

/** The first HTTP answer from an app that is still starting, polling until its port accepts. */
export async function firstAnswer(
	url: string,
	exited: Promise<number>,
): Promise<Response> {
	let exitCode: number | undefined;
	void exited.then((code) => {
		exitCode = code;
	});
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		if (exitCode !== undefined) {
			throw new Error(`The app exited with code ${exitCode} before answering`);
		}
		try {
			return await fetch(url, { signal: AbortSignal.timeout(10_000) });
		} catch {
			await Bun.sleep(2);
		}
	}
	throw new Error(`Nothing answered at ${url}`);
}

export interface Exchange {
	response: Response;
	body: Uint8Array;
	text: string;
	id: string | null;
}

/** Another copy of the app, started by `ContractApp.launch()`. */
export interface LaunchedApp {
	readonly port: number;
	readonly exited: Promise<number>;
	/** Every line this copy has written to stdout so far, JSON or not. */
	readonly output: readonly string[];
	/** Asks the app to shut down with SIGTERM, as a container runtime does. */
	terminate(): void;
	stop(): void;
}

export class ContractApp {
	readonly #logs = new LogSink();
	readonly #cleanups: (() => void)[] = [];
	baseUrl = "";
	dbPath: string | undefined;
	hasLegacyDb = false;
	hasLogs = true;
	/** A stale snapshot and an unrelated file planted before a file-backed app starts. */
	staleSnapshotBeforeStart: string | undefined;
	unrelatedBeforeStart: string | undefined;
	/** Whether the app runs with BASE_URL, which wins over a forwarded origin. */
	hasBaseUrl = false;
	workDir = "";
	launcher:
		| ((port: number, env: Record<string, string>) => Omit<LaunchedApp, "port">)
		| undefined;

	constructor(
		readonly target: Target,
		readonly fixtures: FixtureServer,
	) {}

	get lines(): Line[] {
		return this.#logs.lines;
	}

	/** Every line the app has written so far, JSON or not. */
	get output(): string {
		return this.#logs.raw.join("\n");
	}

	/** Whether `render()` can run: needs Chromium on PATH or CONTRACT_CHROMIUM. */
	get hasBrowser(): boolean {
		return BROWSER != null;
	}

	/**
	 * The page as a browser shows it once its scripts have run and settled,
	 * serialized as HTML. Use it for anything the page loads after the first
	 * response (like the AI summary), so tests don't depend on how it's loaded.
	 */
	async render(path: string): Promise<string> {
		if (!BROWSER) throw new Error("render() needs Chromium; check hasBrowser");
		const child = Bun.spawn(
			[
				BROWSER,
				"--headless",
				"--disable-gpu",
				"--no-sandbox",
				"--no-first-run",
				`--user-data-dir=${mkdtempSync(join(this.workDir, "browser-"))}`,
				"--virtual-time-budget=10000",
				"--dump-dom",
				this.url(path),
			],
			{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
		);
		// A page that opens a dialog stalls headless Chromium indefinitely.
		const timer = setTimeout(() => child.kill(), 20_000);
		const [dom, errors, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		clearTimeout(timer);
		if (exitCode !== 0) {
			throw new Error(`Chromium exited with ${exitCode}:\n${errors}`);
		}
		return dom;
	}

	get hasDb(): boolean {
		return this.dbPath !== undefined;
	}

	/** Whether `launch()` can start another copy: not for the url target. */
	get canLaunch(): boolean {
		return this.launcher !== undefined;
	}

	/**
	 * Starts another copy of the app, the way this target runs it, on a free
	 * loopback port with an empty in-memory database and `env` on top of
	 * `appEnv()`. It writes nothing to `lines`, and stops with the suite if the
	 * test doesn't stop it first.
	 */
	launch(env: Record<string, string> = {}): LaunchedApp {
		if (!this.launcher) throw new Error("launch() needs canLaunch");
		const port = freePort();
		const launched = { port, ...this.launcher(port, env) };
		this.onStop(() => launched.stop());
		return launched;
	}

	onStop(cleanup: () => void): void {
		this.#cleanups.push(cleanup);
	}

	stop(): void {
		for (const cleanup of this.#cleanups.splice(0).reverse()) {
			try {
				cleanup();
			} catch {
				// Keep tearing down the rest.
			}
		}
	}

	collect(stream: ReadableStream<Uint8Array>): void {
		void this.#logs.drain(stream);
	}

	tailLogFile(path: string): void {
		this.onStop(this.#logs.tail(path));
	}

	async waitUntilServing(
		baseUrl: string,
		ms: number,
		exited: Promise<number>,
	): Promise<void> {
		let exitCode: number | undefined;
		void exited.then((code) => {
			exitCode = code;
		});
		const deadline = Date.now() + ms;
		while (Date.now() < deadline) {
			if (exitCode !== undefined) {
				throw new Error(
					`The app exited with code ${exitCode} before serving\n${this.output}`,
				);
			}
			let response: Response;
			try {
				response = await fetch(`${baseUrl}/`, {
					redirect: "manual",
					signal: AbortSignal.timeout(2000),
				});
			} catch {
				await Bun.sleep(50);
				continue;
			}
			// Once the port accepts, the app must answer for real.
			if (response.status === 503) {
				throw new Error(
					`${baseUrl} answered 503 while starting\n${this.output}`,
				);
			}
			this.baseUrl = baseUrl;
			return;
		}
		throw new Error(
			`Timed out waiting for ${baseUrl} to serve\n${this.output}`,
		);
	}

	url(path: string): string {
		return `${this.baseUrl}${path}`;
	}

	/** Fetches from the app without following redirects and reads the whole body. */
	async request(path: string, init?: RequestInit): Promise<Exchange> {
		const response = await fetch(this.url(path), {
			redirect: "manual",
			...init,
		});
		const body = new Uint8Array(await response.arrayBuffer());
		return {
			response,
			body,
			text: new TextDecoder().decode(body),
			id: response.headers.get("x-request-id"),
		};
	}

	eventsFor(id: string | null): Line[] {
		return this.lines.filter(
			(l) => l["event"] === "http.request" && l["request.id"] === id,
		);
	}

	/** The single wide event logged for a request, once it has been written. */
	async eventFor(id: string | null): Promise<Line> {
		const event = await waitFor(
			() => this.eventsFor(id)[0],
			`the http.request event for request ${id}`,
			5000,
			() => this.output,
		);
		await Bun.sleep(50);
		expect(this.eventsFor(id)).toHaveLength(1);
		return event;
	}

	async requestWithEvent(
		path: string,
		init?: RequestInit,
	): Promise<Exchange & { event: Line }> {
		const exchange = await this.request(path, init);
		return { ...exchange, event: await this.eventFor(exchange.id) };
	}
}

function run(cmd: string[], what: string): void {
	const result = Bun.spawnSync(cmd, {
		cwd: ROOT,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) {
		throw new Error(
			`${what} failed (${cmd.join(" ")}):\n${result.stdout.toString()}\n${result.stderr.toString()}`,
		);
	}
}

// Readiness is detected over HTTP rather than from a startup banner, so the
// port is chosen here. Another process could take it in between; unlikely.
function freePort(): number {
	const probe = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Response(),
	});
	const { port } = probe;
	probe.stop(true);
	if (port === undefined) throw new Error("Could not find a free port");
	return port;
}

function hostEnv() {
	return { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" };
}

async function startProcess(
	app: ContractApp,
	workDir: string,
	runtime: "bun" | "node",
) {
	if (!process.env["CONTRACT_SKIP_BUILD"]) {
		run(["bun", "run", "build"], "Build");
	}
	app.dbPath = join(workDir, "articles.sqlite3");
	seedLegacyDatabase(app);
	plantStartupEntries(app);
	const spawnApp = (
		port: number,
		dbPath: string,
		extraEnv: Record<string, string> = {},
	): Subprocess<"ignore", "pipe", "pipe"> =>
		Bun.spawn(
			runtime === "bun"
				? ["bun", "dist/main.bun.js"]
				: ["node", "dist/main.node.js"],
			{
				cwd: ROOT,
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...hostEnv(),
					...appEnv(app.fixtures.origin, dbPath, port),
					...extraEnv,
				},
			},
		);
	const port = freePort();
	const child = spawnApp(port, app.dbPath);
	app.onStop(() => child.kill());
	app.launcher = (port, env) => {
		const launched = spawnApp(port, ":memory:", env);
		const logs = new LogSink();
		void logs.drain(launched.stdout);
		void new Response(launched.stderr).arrayBuffer();
		return {
			exited: launched.exited,
			output: logs.raw,
			terminate: () => launched.kill("SIGTERM"),
			stop: () => launched.kill("SIGKILL"),
		};
	};
	app.collect(child.stdout);
	app.collect(child.stderr);
	await app.waitUntilServing(`http://127.0.0.1:${port}`, 15_000, child.exited);
}

// Without a containers policy (a fresh Nix or CI machine), podman refuses to
// pull; accept any image rather than asking for host-wide configuration.
function podmanPolicyArgs(workDir: string): string[] {
	const searched = [
		join(process.env["HOME"] ?? "", ".config/containers/policy.json"),
		"/etc/containers/policy.json",
		"/usr/share/containers/policy.json",
	];
	if (searched.some(existsSync)) return [];
	const policy = join(workDir, "policy.json");
	writeFileSync(
		policy,
		JSON.stringify({ default: [{ type: "insecureAcceptAnything" }] }),
	);
	return ["--signature-policy", policy];
}

async function startContainer(app: ContractApp, workDir: string) {
	const policy = podmanPolicyArgs(workDir);
	let image = process.env["CONTRACT_IMAGE"];
	if (!image) {
		// Concurrent runs share podman's image store, so a fixed tag lets one
		// run's build replace another's between its build and its run.
		image = `localhost/yazzy-contract:${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
		run(["podman", "build", ...policy, "-t", image, "."], "podman build");
		const built = image;
		// Untag only, so an image another run still uses keeps its own tag.
		app.onStop(() => {
			Bun.spawnSync(["podman", "rmi", built]);
		});
	}
	const dataDir = join(workDir, "data");
	mkdirSync(dataDir);
	app.dbPath = join(dataDir, "articles.sqlite3");
	seedLegacyDatabase(app);
	plantStartupEntries(app);
	const name = `yazzy-contract-${process.pid}`;
	const port = freePort();
	const env = appEnv(app.fixtures.origin, "/data/articles.sqlite3", port);
	const child = Bun.spawn(
		[
			"podman",
			"run",
			...policy,
			"--rm",
			"--name",
			name,
			"--network",
			"host",
			"--volume",
			`${dataDir}:/data:Z`,
			...Object.entries(env).flatMap(([key, value]) => [
				"--env",
				`${key}=${value}`,
			]),
			image,
		],
		{ cwd: ROOT, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
	);
	app.onStop(() => {
		Bun.spawnSync(["podman", "rm", "--force", "--time", "2", name]);
		child.kill();
	});
	app.collect(child.stdout);
	app.collect(child.stderr);
	await app.waitUntilServing(`http://127.0.0.1:${port}`, 60_000, child.exited);
	// Published the way a self-hoster's `podman run -p` does, on loopback only,
	// with the image's own HOST and PORT.
	app.launcher = (port, extraEnv) => {
		const name = `yazzy-contract-${process.pid}-${port}`;
		const {
			HOST: _host,
			PORT: _port,
			...env
		} = appEnv(app.fixtures.origin, ":memory:", port);
		const launched = Bun.spawn(
			[
				"podman",
				"run",
				...policy,
				"--rm",
				"--name",
				name,
				"--publish",
				`127.0.0.1:${port}:4321`,
				"--publish",
				`[::1]:${port}:4321`,
				...Object.entries({ ...env, ...extraEnv }).flatMap(([key, value]) => [
					"--env",
					`${key}=${value}`,
				]),
				image,
			],
			{ cwd: ROOT, stdin: "ignore", stdout: "pipe", stderr: "ignore" },
		);
		const logs = new LogSink();
		void logs.drain(launched.stdout);
		return {
			exited: launched.exited,
			output: logs.raw,
			// `podman run` passes signals on to the app.
			terminate: () => launched.kill("SIGTERM"),
			stop: () => {
				Bun.spawnSync(["podman", "rm", "--force", "--time", "2", name]);
				launched.kill();
			},
		};
	};
}

function startUrl(app: ContractApp) {
	const baseUrl = process.env["CONTRACT_BASE_URL"];
	if (!baseUrl) throw new Error("CONTRACT_TARGET=url needs CONTRACT_BASE_URL");
	app.baseUrl = baseUrl.replace(/\/$/, "");
	app.dbPath = process.env["CONTRACT_DB_PATH"];
	app.hasLegacyDb = process.env["CONTRACT_LEGACY_DB"] === "1";
	app.hasBaseUrl = process.env["CONTRACT_APP_HAS_BASE_URL"] === "1";
	const logFile = process.env["CONTRACT_LOG_FILE"];
	app.hasLogs = Boolean(logFile);
	if (logFile) app.tailLogFile(logFile);
}

async function boot(): Promise<ContractApp> {
	const target = (process.env["CONTRACT_TARGET"] ?? "process") as Target;
	if (!["process", "node", "container", "url"].includes(target)) {
		throw new Error(`Unknown CONTRACT_TARGET "${target}"`);
	}
	const fixtures = new FixtureServer(
		Number(process.env["CONTRACT_FIXTURE_PORT"] ?? 0),
		process.env["CONTRACT_FIXTURE_ORIGIN"],
	);
	// The AI endpoint fails by default; tests that need a summary route it.
	fixtures.routePrefix("/ai/", () =>
		Response.json(
			{ error: { code: 401, message: "No auth credentials found" } },
			{ status: 401 },
		),
	);
	const app = new ContractApp(target, fixtures);
	app.onStop(() => fixtures.stop());
	const workDir = mkdtempSync(join(tmpdir(), "yazzy-contract-"));
	app.workDir = workDir;
	app.onStop(() => rmSync(workDir, { recursive: true, force: true }));
	try {
		if (target === "process") await startProcess(app, workDir, "bun");
		else if (target === "node") await startProcess(app, workDir, "node");
		else if (target === "container") await startContainer(app, workDir);
		else startUrl(app);
	} catch (err) {
		app.stop();
		throw err;
	}
	return app;
}

const shared = globalThis as { yazzyContractApp?: Promise<ContractApp> };

/** The app under test, booted on first use and shared by every contract file. */
export function contractApp(): Promise<ContractApp> {
	shared.yazzyContractApp ??= boot();
	return shared.yazzyContractApp;
}

/** Called once after every contract file has run; see setup.ts. */
export async function stopContractApp(): Promise<void> {
	const app = await shared.yazzyContractApp?.catch(() => undefined);
	app?.stop();
}
