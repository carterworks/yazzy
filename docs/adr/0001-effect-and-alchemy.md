# 1. Move server logic to Effect and infrastructure to Alchemy

- Status: proposed
- Date: 2026-12-04

## Context

yazzy is an Astro 6 SSR app on Bun (`@astrojs/node`), shipped as the `Dockerfile` image to Fly (`fly.toml`, `flyctl deploy` from a GitHub Action). Server logic is plain modules with import-time side effects: `src/db/db.ts` opens SQLite and migrates on import, `src/services/ai.ts` reads env on import, and `src/services/telemetry.ts` keeps a per-request wide event in `AsyncLocalStorage`.

The owner wants:

- Effect for the server: typed errors, dependency injection by Layer, tracing.
- Alchemy for infrastructure, so that the database and the host can each be swapped by changing a Layer or a provider.
- Self-hosting that keeps working in a container and as a plain `bun` process, with no cloud account.

Versions checked on npm on 2026-12-04:

| Package                                                                   | Version       | Notes                                                                                                       |
| :------------------------------------------------------------------------ | :------------ | :---------------------------------------------------------------------------------------------------------- |
| `effect`                                                                  | 4.2.0         | Published 2026-12-02. `effect/http`, `effect/sql` and `effect/observability` (OTLP) are now in core         |
| `@effect/platform-bun`                                                    | 4.2.0         |                                                                                                             |
| `@effect/sql-sqlite-bun`, `@effect/sql-libsql`, `@effect/sql-d1`          | 4.2.0         |                                                                                                             |
| `alchemy`, `@alchemy.run/{docker,fly,cloudflare,turso,axiom,sql,drizzle}` | 2.0.0-beta.88 | Peer dependency `effect ~4.2.0`; `@alchemy.run/drizzle` needs `drizzle-orm` 1.0.0-rc.5, and yazzy uses 0.45 |
| `@effect/sql-drizzle`                                                     | 0.51.1        | Effect 3 only, so it is not an option                                                                       |

## Decision

### 1. Behavior is pinned before anything moves

`test/contract/` is a black-box suite. It drives the app only through HTTP, stdout JSON lines and the SQLite file. It runs against:

- the build as a `bun` process;
- the `Dockerfile` image under podman;
- any URL (`CONTRACT_TARGET=url`), which covers an Alchemy-deployed instance later.

Every migration step must pass it, unchanged, on the process and container targets.

### 2. Astro stays as the view layer; all server logic moves into Effect

Astro keeps routing, `.astro` rendering and the server island. `src/runtime.ts` builds one `ManagedRuntime` from `AppLayer`. Middleware, pages and API routes call `runtime.runPromise(effect)` and do nothing else.

Replacing Astro, for example with `effect/http` for the API plus Astro static output, can be revisited once every service is in Effect. By then it is a routing change only.

Services are written with `Context.Service`, one Layer per concern:

| Service        | Responsibility                                                                                                                       | Layers                                                                       |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------- |
| `AppConfig`    | Today's env var names, read through `Config`. `AI_API_KEY` is `Config.Redacted`                                                      | env                                                                          |
| `WideEvent`    | Per-request event: `annotate(facet, fields)`, phase timings, the JSON line                                                           | stdout JSON / pretty                                                         |
| `Database`     | `SqlClient` from `effect/sql`, plus a migrator for `src/db/migrations`                                                               | `SqliteBun` (default), `LibSql` (Turso or a local file), `D1` (Workers only) |
| `ArticleStore` | get, insert, `addSummary`, count, recent, dump                                                                                       | SQL implementation over `Database`                                           |
| `PublicFetch`  | SSRF-guarded fetch through `HttpClient` that checks each redirect hop. DNS resolution is its own small service, so tests can stub it | live                                                                         |
| `Clipper`      | Download with size and time limits, then defuddle/linkedom extraction                                                                | live                                                                         |
| `Markdown`     | turndown conversion                                                                                                                  | live                                                                         |
| `Summarizer`   | OpenRouter-compatible completion through `HttpClient`, then sanitizing                                                               | live, or disabled when there is no key                                       |
| `OgImage`      | satori and resvg rendering, with fonts bundled in the repo instead of fetched from jsDelivr                                          | native (`@resvg/resvg-js`); a wasm layer if Workers are ever targeted        |

Errors become `Schema.TaggedError`s. Their `_tag` keeps today's names (`UpstreamHttpError`, `NonPublicUrlError` and so on), because those names are logged as `error.type` and pinned by the contract suite. Error-to-status mapping (422/502/504/500) lives in one function.

### 3. The database is chosen by Layer, and SQLite on a file stays the default

`DB_PATH` keeps its meaning: a SQLite file opened with `@effect/sql-sqlite-bun`, in WAL mode, migrated at startup. A new `DATABASE_URL` (`libsql://…`, `file:…`) selects `@effect/sql-libsql` for Turso. D1 is reachable only from a Worker, through `@effect/sql-d1`.

The five queries move from `drizzle-orm` to `effect/sql`, which is the same code on all three drivers. Schema and migration SQL stay generated by `drizzle-kit`. Alchemy's `Turso.Database` and `Cloudflare.D1.Database` apply the same `migrations` folder at deploy time. This avoids both the Effect-3-only drizzle bridge and the drizzle 1.0 RC.

`/api/db-dump` streams the file for the SQLite file backend. On other backends it builds a snapshot with `VACUUM INTO` or an export (see the open questions).

### 4. The host is chosen by Alchemy stage, and the image stays the one artifact

The `Dockerfile` image is the unit everywhere.

`alchemy.run.ts` lives at the repo root, and Alchemy is a dev dependency only. The app never imports `alchemy` at runtime: it reads env through `AppConfig`, and each stage passes that env in.

| Stage                   | Resources                                                                                                                                                                                | Credentials                                         |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------- |
| `selfhost`              | `Docker.Image` from the Dockerfile, `Docker.Volume` for `/data`, `Docker.Container`                                                                                                      | None. State is `Alchemy.localState()` (`.alchemy/`) |
| `fly`                   | `Docker.Image` pushed to `registry.fly.io`, `Fly.App`, `Fly.Machine` with a 1 GB `mounts` volume and `services` matching `fly.toml`. Replaces `fly.toml` and `flyctl deploy` once proven | Fly token, owner only                               |
| `cloudflare` (deferred) | `Cloudflare.Container` running the same image behind a thin Worker                                                                                                                       | Cloudflare account                                  |

Pure Workers are not a target. Today the app needs Bun (`bun:sqlite`, `Bun.file`) and the native `@resvg/resvg-js`, and neither runs on Workers.

Plain-process self-hosting stays `bun run build && bun dist/server/entry.mjs` with env vars. No Alchemy, Docker or account is involved. `podman build` / `podman run` of the Dockerfile keeps working as it does today.

### 5. Observability: Effect spans underneath, with the wide event kept

Every request runs in an `http.request` span. Each clip phase is a child span: `clip.fetch`, `clip.parse`, `clip.extract`, `clip.markdown`, `cache.lookup`, `cache.insert` and `ai.completion`.

The `WideEvent` service stays the source of the one JSON line per request. Phase timings come from span durations, and facet fields come from `WideEvent.annotate`, which also sets span attributes. Field names, levels, `outcome`, request-id and `traceparent` handling, the query-string stripping and the secret redaction do not change, because the contract pins them.

Export is opt-in. `Otlp.layerFromConfig` reads the standard `OTEL_EXPORTER_OTLP_*` env vars, and with nothing set it is a no-op. A self-hoster can point that at any collector. The Fly stage can create Axiom datasets and a token with `@alchemy.run/axiom` and pass them in as those env vars. The wide event's `trace.id` becomes the span's trace id, so logs and traces join.

## Migration plan

Each step is its own PR. Each one keeps `bun test`, `bun run check`, `test:contract` and `test:contract:container` green, and changes no user-facing behavior unless it says so.

0. **Contract suite** (this change).
1. **Runtime skeleton.** Add `effect` and `@effect/platform-bun`, plus `AppConfig` and `src/runtime.ts`. Middleware runs through the runtime. Nothing else moves.
2. **Telemetry.** Move `WideEvent` onto Effect, with request spans and optional OTLP. Delete the `AsyncLocalStorage` module. Retire `src/e2e/logging.test.ts`, which the contract suite supersedes.
3. **Fetching and clipping.** Make `PublicFetch` and `Clipper` Effect services with tagged errors, and move the status mapping into one place.
4. **Database.** Add `Database` and `ArticleStore` on `effect/sql` (SQLite on Bun), with a migrator, and drop `drizzle-orm` at runtime. Then add the libSQL layer behind `DATABASE_URL`, with the contract suite run against a local libSQL file as well.
5. **Summaries and OG images.** Make `Summarizer` (HttpClient) and `OgImage` (bundled fonts) services. At this point the pages only render.
6. **Alchemy `selfhost` stage.** Add `alchemy.run.ts` with the Docker provider and local state. Run the contract suite with `CONTRACT_TARGET=url` against the container Alchemy starts.
7. **Alchemy `fly` stage.** Needs the owner's approval and Fly credentials. Do a shadow deploy to a second Fly app first, then move CI to `alchemy deploy --stage fly` and delete `fly.toml`.
8. Optional: a Turso stage, and evaluating Cloudflare.

## Consequences

- Self-hosters see no change: the same env vars, image and process. OTLP and `DATABASE_URL` are new, optional variables.
- Effect 4.2 is two days old, and Alchemy 2 is in beta. Exact versions are pinned, and Alchemy stays out of the runtime, so a breaking beta change affects deploys only.
- `CLIP_ALLOW_PRIVATE_HOSTS` is a test-only escape hatch. The contract suite depends on it, and the migrated app must keep it.

## Open questions

1. **Beta tolerance.** Do we accept Alchemy 2.0 beta for production deploys, or only for the `selfhost` stage until 2.0 is stable?
2. **Drizzle.** Do we drop `drizzle-orm` at runtime for `effect/sql`, as recommended, or upgrade to drizzle 1.0 RC to use `@alchemy.run/drizzle`?
3. **`/api/db-dump` on Turso/D1.** Do we keep it, by generating a SQLite snapshot, or make it file-backend-only?
4. **OG fonts.** `/api/og` fetches fonts from cdn.jsdelivr.net on first use, so it fails offline. Can we bundle them (the OFL licence allows it)?
5. **Alchemy state in CI.** `localState()` doesn't persist between CI runners. Which store should the `fly` stage use: `Cloudflare.state()` (needs a Cloudflare account) or another remote store?
6. **Cloudflare.** Is it a real goal? It means wasm resvg, no Bun APIs, and either Containers or a full Workers port.
7. **Docker provider on podman.** We need to verify that `@alchemy.run/docker` works against podman's Docker-compatible socket on the owner's machine.
