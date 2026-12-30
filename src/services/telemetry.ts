import {
	Cause,
	Clock,
	Config,
	Context,
	Duration,
	Effect,
	Fiber,
	Inspectable,
	Layer,
	Logger,
	LogLevel,
	References,
	Schedule,
} from "effect";
import pkg from "../../package.json" with { type: "json" };
import { hasText } from "../utils";

type Scalar = string | number | boolean;
type Level = LogLevel.Severity;
type Outcome = "ok" | "error" | "aborted";
type Fields = Record<string, unknown>;

export interface Facet<F> {
	/** Adds fields to the current request's event as `<facet>.<key>`. */
	set(fields: Partial<F>): void;
	/** Adds the effect's duration to `<facet>.<step>_ms` however it ends, interruption included. */
	timed(
		step: string,
	): <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}

export interface RequestState {
	readonly id: string;
	readonly fields: Map<string, unknown>;
	error?: unknown;
	done: boolean;
}

const LEVELS = new Map<string, Level>([
	["debug", "Debug"],
	["info", "Info"],
	["warn", "Warn"],
	["error", "Error"],
	["fatal", "Fatal"],
]);

const RESERVED_NAMESPACES = new Set([
	"ts",
	"level",
	"event",
	"msg",
	"outcome",
	"service",
	"request",
	"trace",
	"http",
	"url",
	"user_agent",
	"error",
	"memory",
	"process",
	"log",
]);

const setting = (name: string) =>
	Config.String(name).pipe(Config.withDefault(""));

const settings = Config.all({
	level: setting("LOG_LEVEL").pipe(
		Config.map((value): Level => LEVELS.get(value.toLowerCase()) ?? "Info"),
	),
	pretty: Config.all([setting("LOG_FORMAT"), setting("NODE_ENV")]).pipe(
		Config.map(([format, mode]) =>
			format === "" ? mode === "development" : format === "pretty",
		),
	),
	// Anything that isn't a positive number turns the samples off.
	memoryIntervalMs: Config.String("LOG_MEMORY_INTERVAL_MS").pipe(
		Config.withDefault("60000"),
		Config.map(Number),
	),
});

const round = (ms: number) => Math.round(ms * 100) / 100;

const millisSince = (start: bigint) =>
	Effect.map(Clock.monotonicTimeNanos, (now) => Number(now - start) / 1e6);

function rssBytes(): number | undefined {
	try {
		return globalThis.process?.memoryUsage?.rss();
	} catch {
		return undefined;
	}
}

const toMb = (bytes: number) => Math.round(bytes / 1048576);

/** The request event of the running fiber. */
export const CurrentRequest = Context.Reference<RequestState | undefined>(
	"yazzy/telemetry/CurrentRequest",
	{ defaultValue: () => undefined },
);

function current(): RequestState | undefined {
	return Fiber.getCurrent()?.getRef(CurrentRequest);
}

function active(): RequestState | undefined {
	const state = current();
	return state?.done === false ? state : undefined;
}

// ---------- output ----------

function formatPretty(record: Fields): string {
	const time = String(record["ts"]).slice(11, 23);
	const level = String(record["level"]).toUpperCase().padEnd(5);
	const skip = new Set(["ts", "level", "event", "msg", "error.stack"]);
	let headline: string;
	if (record["event"] === "http.request") {
		headline = `${record["http.request.method"]} ${record["url.path"]} ${record["http.response.status_code"]} ${record["duration_ms"]}ms`;
		for (const key of [
			"http.request.method",
			"url.path",
			"http.response.status_code",
			"duration_ms",
			"service.name",
			"service.version",
		]) {
			skip.add(key);
		}
	} else {
		headline = String(record["msg"] ?? record["event"]);
	}
	const rest = Object.entries(record)
		.filter(([key, value]) => !skip.has(key) && value !== undefined)
		.map(([key, value]) => `${key}=${JSON.stringify(value)}`)
		.join(" ");
	const stack =
		record["error.stack"] === undefined ? "" : `\n${record["error.stack"]}`;
	return `${time} ${level} ${headline}${rest === "" ? "" : `  ${rest}`}${stack}`;
}

/** One of yazzy's own lines, as the message of an Effect log. */
class Line {
	constructor(
		readonly event: string,
		/** Called while logging, so that describing a hostile error is guarded too. */
		readonly fields: () => Fields,
	) {}
}

const LINE_KEYS = new Set(["ts", "level", "event", "msg", "request.id"]);

const logFields = (msg: string, fields: Readonly<Fields>): Fields => ({
	msg,
	"request.id": current()?.id,
	...Object.fromEntries(
		Object.entries(fields).filter(([key]) => !LINE_KEYS.has(key)),
	),
});

function toRecord(options: Logger.Options<unknown>): Fields {
	const { cause, date, fiber, logLevel, message } = options;
	const messages = Array.isArray(message) ? message : [message];
	const head = { ts: date.toISOString(), level: logLevel.toLowerCase() };
	const [line] = messages;
	if (line instanceof Line) {
		return { ...head, event: line.event, ...line.fields() };
	}
	const msg = messages
		.map((part) => Inspectable.toStringUnknown(part, 0))
		.join(" ");
	return {
		...head,
		event: "log",
		...logFields(redact(msg), fiber.getRef(References.CurrentLogAnnotations)),
		...(cause.reasons.length === 0 ? {} : describeError(Cause.squash(cause))),
	};
}

/** Writes each log at or above `level` to stdout as one of yazzy's lines. */
function makeLogger(options: {
	readonly level: Level;
	readonly pretty: boolean;
}) {
	const format = options.pretty
		? formatPretty
		: (record: Fields) => JSON.stringify(record);
	const output = Logger.make((log: Logger.Options<unknown>) =>
		format(toRecord(log)),
	).pipe(Logger.withConsoleLog);
	return Logger.make((log: Logger.Options<unknown>) => {
		if (LogLevel.isLessThan(log.logLevel, options.level)) return;
		try {
			output.log(log);
		} catch {
			// Logging must never take the request down with it.
		}
	});
}

type Write = (
	level: Level,
	event: string,
	fields: () => Fields,
) => Effect.Effect<void>;

// Only yazzy's own logger sees these lines. The current set can also hold the
// OTLP exporter, which would send clipped URLs and user agents to the
// collector, and the tracer's, which would copy each line onto the open span.
const writeTo =
	(logger: Logger.Logger<unknown, void>, minimum: Level): Write =>
	(level, event, fields) =>
		Effect.logWithLevel(level)(new Line(event, fields)).pipe(
			Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
			Effect.provideService(References.MinimumLogLevel, minimum),
		);

// ---------- errors ----------

// Errors often quote the URL they failed on, and query strings can carry
// tokens or signatures, so they never reach the logs.
const URL_QUERY = /(\b[a-z][a-z\d+.-]*:\/\/[^\s?#"'<>]*)\?[^\s#"'<>]*/gi;

function redact(text: string): string {
	return text.replace(URL_QUERY, "$1?[redacted]");
}

function describeError(err: unknown): Fields {
	if (!(err instanceof Error)) {
		return {
			"error.type": err === null ? "null" : typeof err,
			"error.message": redact(String(err)),
		};
	}
	const described: Fields = {
		"error.type": err.name || err.constructor.name,
		"error.message": redact(err.message),
	};
	if (hasText(err.stack)) described["error.stack"] = redact(err.stack);
	const causes: { type: string; message: string }[] = [];
	let cause: unknown = err.cause;
	while (cause !== undefined && causes.length < 5) {
		causes.push(
			cause instanceof Error
				? { type: cause.name, message: redact(cause.message) }
				: { type: typeof cause, message: redact(String(cause)) },
		);
		cause = cause instanceof Error ? cause.cause : undefined;
	}
	if (causes.length > 0) described["error.causes"] = causes;
	return described;
}

function recordError(state: RequestState, err: unknown): void {
	state.error ??= err;
}

// ---------- process-level events ----------

const serviceStart = (level: Level): Fields => ({
	"service.name": pkg.name,
	"service.version": pkg.version,
	"process.runtime.name": hasText(globalThis.process?.versions?.bun)
		? "bun"
		: "node",
	"process.runtime.version":
		globalThis.process?.versions?.bun ?? globalThis.process?.version,
	"process.pid": globalThis.process?.pid,
	"log.level": level.toLowerCase(),
});

const watchProcess = Effect.fnUntraced(function* (write: Write) {
	const proc = globalThis.process;
	if (typeof proc?.on !== "function") return;
	const runSync = Effect.runSyncWith(yield* Effect.context<never>());

	const report = (level: Level, name: string, err: unknown) => {
		// Read before runSync, whose own fiber belongs to no request.
		const id = current()?.id;
		runSync(
			write(level, name, () => ({ "request.id": id, ...describeError(err) })),
		);
	};
	const onException = (err: unknown) =>
		report("Fatal", "process.uncaught_exception", err);
	const onRejection = (reason: unknown) => {
		event.error(reason);
		report("Error", "process.unhandled_rejection", reason);
	};

	yield* Effect.acquireRelease(
		Effect.sync(() => {
			// The monitor variant observes without replacing the default crash behaviour.
			proc.on("uncaughtExceptionMonitor", onException);
			// Listening also keeps one stray rejection from taking the server down,
			// as the old Node adapter did.
			proc.on("unhandledRejection", onRejection);
		}),
		() =>
			Effect.sync(() => {
				proc.off("uncaughtExceptionMonitor", onException);
				proc.off("unhandledRejection", onRejection);
			}),
	);
});

const memorySample = (write: Write, proc: NodeJS.Process) =>
	write("Info", "runtime.memory", () => {
		const usage = proc.memoryUsage();
		return {
			"memory.rss_mb": toMb(usage.rss),
			"memory.heap_used_mb": toMb(usage.heapUsed),
			"memory.heap_total_mb": toMb(usage.heapTotal),
			"memory.external_mb": toMb(usage.external),
		};
	});

// The sampler ends with the layer's scope, so it can't hold up a shutdown.
const sampleMemory = Effect.fnUntraced(function* (
	write: Write,
	intervalMs: number,
) {
	const proc = globalThis.process;
	if (!(intervalMs > 0) || typeof proc?.memoryUsage !== "function") return;
	yield* memorySample(write, proc).pipe(
		Effect.schedule(Schedule.fixed(Duration.millis(intervalMs))),
		Effect.forkScoped,
	);
});

// ---------- request ids ----------

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const TRACEPARENT = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/;

function requestIds(header: (name: string) => string | undefined): {
	id: string;
	traceId?: string;
} {
	const traceId = header("traceparent")?.trim().match(TRACEPARENT)?.[1];
	const validTraceId =
		hasText(traceId) && !/^0+$/.test(traceId) ? traceId : undefined;
	const incoming = header("x-request-id")?.trim();
	if (hasText(incoming) && REQUEST_ID.test(incoming)) {
		return { id: incoming, traceId: validTraceId };
	}
	if (validTraceId !== undefined)
		return { id: validTraceId, traceId: validTraceId };
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	return {
		id: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
	};
}

// ---------- public interface ----------

const addDuration = (
	state: RequestState | undefined,
	key: string,
	start: bigint,
) =>
	Effect.map(millisSince(start), (elapsed) => {
		if (state === undefined || state.done) return;
		const previous = Number(state.fields.get(key) ?? 0);
		state.fields.set(key, round(previous + elapsed));
	});

/**
 * A domain's own section of the request event. Fields are written as
 * `<name>.<key>`, so the domain owns its schema and telemetry stays ignorant of it.
 */
export function facet<F extends { [K in keyof F]: Scalar }>(
	name: string,
): Facet<F> {
	if (!/^[a-z][a-z0-9_]*$/.test(name) || RESERVED_NAMESPACES.has(name)) {
		throw new Error(`Invalid or reserved telemetry facet name "${name}"`);
	}
	return {
		set(fields) {
			const state = active();
			if (state === undefined) return;
			for (const [key, value] of Object.entries(fields)) {
				if (value !== undefined) state.fields.set(`${name}.${key}`, value);
			}
		},
		timed: (step) => (self) =>
			Effect.flatMap(Clock.monotonicTimeNanos, (start) => {
				const state = active();
				return self.pipe(
					Effect.withSpan(`${name}.${step}`),
					Effect.ensuring(addDuration(state, `${name}.${step}_ms`, start)),
				);
			}),
	};
}

export const event = {
	/** Marks the current request as failed. The first error recorded wins. */
	error(err: unknown): void {
		const state = active();
		if (state !== undefined) recordError(state, err);
	},
	id(): string | undefined {
		return active()?.id;
	},
};

const logAt =
	(level: Level) =>
	(msg: string, fields: Record<string, Scalar> = {}) =>
		Effect.flatMap(Telemetry, ({ write }) =>
			write(level, "log", () => logFields(msg, fields)),
		);

/** Standalone lines for things that aren't part of a single request. */
export const log = {
	debug: logAt("Debug"),
	info: logAt("Info"),
	warn: logAt("Warn"),
	error: logAt("Error"),
};

export interface RequestInfo {
	readonly method: string;
	readonly path: string;
	readonly route: string;
	readonly header: (name: string) => string | undefined;
}

/** One request's wide event, from its first byte in to its last byte out. */
export interface RequestEvent {
	readonly state: RequestState;
	readonly id: string;
	readonly traceId: string | undefined;
	/** Time since the request began, formatted for X-Response-Time. */
	readonly elapsed: Effect.Effect<string>;
	fail(err: unknown): void;
	/** Writes the event; only the first call counts. */
	finish(
		status: number,
		bodyBytes: number,
		aborted?: boolean,
	): Effect.Effect<void>;
}

const makeBeginRequest = (write: Write) =>
	Effect.fnUntraced(function* (info: RequestInfo) {
		const start = yield* Clock.monotonicTimeNanos;
		const rssStart = rssBytes();
		const { id, traceId } = requestIds(info.header);
		const userAgent = info.header("user-agent");
		const state: RequestState = { id, fields: new Map(), done: false };
		const elapsedMs = Effect.map(millisSince(start), round);

		const finish = Effect.fnUntraced(function* (
			status: number,
			bodyBytes: number,
			aborted: boolean = false,
		) {
			if (state.done) return;
			state.done = true;
			const duration = yield* elapsedMs;
			const failed = state.error !== undefined;
			const outcome: Outcome = aborted
				? "aborted"
				: failed || status >= 500
					? "error"
					: "ok";
			const level: Level = status >= 500 ? "Error" : failed ? "Warn" : "Info";
			yield* write(level, "http.request", () => {
				const rssEnd = rssBytes();
				return {
					"service.name": pkg.name,
					"service.version": pkg.version,
					"request.id": id,
					"trace.id": traceId,
					"http.request.method": info.method,
					"http.route": info.route,
					"url.path": info.path,
					"user_agent.original": hasText(userAgent)
						? userAgent.slice(0, 256)
						: undefined,
					"http.response.status_code": status,
					"http.response.body_bytes": bodyBytes,
					duration_ms: duration,
					outcome,
					...Object.fromEntries(state.fields),
					"memory.rss_mb": rssEnd === undefined ? undefined : toMb(rssEnd),
					"memory.rss_delta_mb":
						rssEnd === undefined || rssStart === undefined
							? undefined
							: toMb(rssEnd - rssStart),
					...(failed ? describeError(state.error) : {}),
				};
			});
		});

		const event: RequestEvent = {
			state,
			id,
			traceId,
			elapsed: Effect.map(elapsedMs, (elapsed) => `${elapsed}ms`),
			fail: (err) => recordError(state, err),
			finish,
		};
		return event;
	});

/**
 * Where yazzy's log lines are written. Building it writes `service.start`, so
 * nothing that needs it can log anything sooner. Its layer also takes over from
 * Effect's default logger, whose plain text would break up the JSON lines.
 */
export class Telemetry extends Context.Service<
	Telemetry,
	{
		readonly write: Write;
		readonly beginRequest: (info: RequestInfo) => Effect.Effect<RequestEvent>;
	}
>()("yazzy/services/telemetry") {
	static readonly layer = Layer.unwrap(
		Effect.gen(function* () {
			const { level, pretty, memoryIntervalMs } = yield* settings;
			const logger = makeLogger({ level, pretty });
			const write = writeTo(logger, level);
			const telemetry = Layer.effect(
				Telemetry,
				Effect.gen(function* () {
					yield* write("Info", "service.start", () => serviceStart(level));
					yield* watchProcess(write);
					yield* sampleMemory(write, memoryIntervalMs);
					return Telemetry.of({
						write,
						beginRequest: makeBeginRequest(write),
					});
				}),
			);
			return Layer.merge(
				telemetry,
				Logger.layer([logger, Logger.tracerLogger]),
			);
		}),
	);
}
