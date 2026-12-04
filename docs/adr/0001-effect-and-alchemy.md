# 1. Move yazzy to Effect, and its infrastructure to Alchemy

- Status: proposed
- Date: 2026-12-04

## Context

yazzy is an Astro 6 SSR app on Bun (`@astrojs/node`), shipped as the `Dockerfile` image to Fly (`fly.toml`, `flyctl deploy` from a GitHub Action). Server logic is plain modules with import-time side effects: `src/db/db.ts` opens SQLite and migrates on import, `src/services/ai.ts` reads env on import, and `src/services/telemetry.ts` keeps a per-request wide event in `AsyncLocalStorage`.

The owner wants:

- Effect for the server: typed errors, dependency injection by Layer, tracing.
- Alchemy for infrastructure, so that the database and the host can each be swapped by changing a Layer or a provider.
- Self-hosting that keeps working in a container and as a plain `bun` process, with no cloud account.

Only two things are fixed: yazzy must stay deployable to Fly, and it must stay self-hostable, both in a container and as a plain process. Everything else, Astro included, can change as long as user-facing behavior doesn't.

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

- the production build as a `bun` process;
- the `Dockerfile` image under podman;
- any URL (`CONTRACT_TARGET=url`), which covers an Alchemy-deployed instance later.

Every migration step must pass it, unchanged, on the process and container targets. The suite tests only what users and operators see, so it doesn't depend on Astro. It never checks Astro markup, `_astro/` asset paths, server-island URLs or startup banners. Readiness is checked over HTTP. Content that a page loads after the first response, such as the AI summary, is checked by rendering the page in headless Chromium and reading the DOM after its scripts settle.

### 2. Go fully Effect and retire Astro, one route at a time

Two options were weighed.

**A. Keep Astro as the view layer.** One `ManagedRuntime` sits behind Astro, and pages and API routes call `runtime.runPromise`.

- It costs the least up front: about 1,900 lines of `.astro` stay as they are, and the server island and the Tailwind/Vite pipeline keep working.
- But Astro's Node adapter owns the HTTP server. Requests start outside Effect, so the request span, the wide event, the error-to-status mapping and request IDs have to be bridged through middleware and `locals`, not handled by one Effect pipeline.
- The `ManagedRuntime` lifecycle, migrations at startup and graceful shutdown are hooked around a framework that doesn't know about them.
- Astro also brings behavior we must work around. Its Node server builds `Astro.url` from `localhost`, not the `Host` header (see Consequences). Its server islands tie us to `/_server-islands/` URLs and their encrypted props.

**B. Go fully Effect.** `effect/http` (`HttpRouter`, and `HttpApi` for the JSON/text endpoints) runs on `@effect/platform-bun`'s server and renders HTML on the server.

- One runtime owns the request from socket to response. Tracing, the wide event, typed errors and mapping them to statuses happen in one place, as router middleware.
- `HttpApi` gives schema-validated endpoints with an OpenAPI description at no extra cost.
- The app becomes a single Effect program, which is what Alchemy deploys natively. It can still ship as the same Docker image.
- It drops `astro`, `@astrojs/node` and Vite from the runtime image, and opens the door to a single `bun build --compile` executable for plain-process self-hosting (still to be verified with the native `@resvg/resvg-js`).
- The cost is porting the templates (about 1,900 lines, 760 of them the `/ui` component gallery) to a JSX-to-string renderer. Templates are markup only, and the contract suite checks their output semantically.

**Decision: B.** The owner chose Effect for vertical integration and observability, and those benefits sit in the request pipeline, which option A leaves with Astro. The cost of B is mostly mechanical template porting, and the contract suite guards it.

We take B in strangler order, so every step ships:

1. Build the Effect services behind Astro first. They are the same in A and B.
2. Mount an Effect `HttpRouter` inside Astro via `HttpRouter.toWebHandler`. Astro middleware hands matched routes to it, and everything else falls through to Astro.
3. Move routes over one at a time: APIs first, then `/error`, `/`, `/ui` and the clip page.
4. When nothing is left in Astro, serve the router with `HttpRouter.serve` on Bun and delete Astro.

For the views:

- Templates are JSX rendered to strings with escaping by default. The leading candidate is `hono/jsx`, which the tsconfig already names (see the open questions).
- Tailwind is built with `@tailwindcss/cli` into one static stylesheet.
- Client scripts (theme toggle, copy to clipboard, article count) become static modules.
- The AI summary is loaded after the page renders by a small script calling a summary endpoint, or streamed at the end of the page. Either way, the browser-rendered contract checks it.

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

Plain-process self-hosting stays "build, then run one `bun` command with env vars". Today that command is `bun dist/server/entry.mjs`; after Astro is gone it is `bun dist/server.js`, or a compiled binary. No Alchemy, Docker or account is involved. `podman build` / `podman run` of the Dockerfile keeps working throughout.

Fly stays deployable at every step. `fly.toml` and the `flyctl deploy` GitHub Action are untouched until the Alchemy `fly` stage has been run as a shadow deploy and passed the contract suite with `CONTRACT_TARGET=url`.

### 5. Observability: Effect spans underneath, with the wide event kept

Every request runs in an `http.request` span. Each clip phase is a child span: `clip.fetch`, `clip.parse`, `clip.extract`, `clip.markdown`, `cache.lookup`, `cache.insert` and `ai.completion`.

The `WideEvent` service stays the source of the one JSON line per request. Phase timings come from span durations, and facet fields come from `WideEvent.annotate`, which also sets span attributes. Field names, levels, `outcome`, request-id and `traceparent` handling, the query-string stripping and the secret redaction do not change, because the contract pins them.

Export is opt-in. `Otlp.layerFromConfig` reads the standard `OTEL_EXPORTER_OTLP_*` env vars, and with nothing set it is a no-op. A self-hoster can point that at any collector. The Fly stage can create Axiom datasets and a token with `@alchemy.run/axiom` and pass them in as those env vars. The wide event's `trace.id` becomes the span's trace id, so logs and traces join.

## Migration plan

Each step is its own PR. Each one keeps `bun test`, `bun run check`, `test:contract` and `test:contract:container` green, and changes no user-facing behavior unless it says so.

0. **Contract suite** (this change).
1. **Runtime skeleton.** Add `effect` and `@effect/platform-bun`, plus `AppConfig` and one `ManagedRuntime` that Astro middleware runs through. Nothing else moves.
2. **Database.** Add `Database` and `ArticleStore` on `effect/sql` (SQLite on Bun), with a migrator, and drop `drizzle-orm` at runtime.
3. **Fetching and clipping.** Make `PublicFetch`, `Clipper` and `Markdown` Effect services with tagged errors, and add a single function that maps errors to statuses.
4. **Summaries and OG images.** Make `Summarizer` (HttpClient) and `OgImage` (with bundled fonts) Effect services.
5. **Effect router inside Astro.** Add `HttpRouter`, plus `WideEvent` as router middleware with request spans and optional OTLP. Move `/api/*` onto it. Astro middleware forwards those routes, and the old `AsyncLocalStorage` telemetry is kept only for the routes still in Astro.
6. **Views.** Port `/error`, `/`, `/ui` and the clip page to JSX templates on the router, one PR each, with the AI summary loaded or streamed in place of the server island.
7. **Remove Astro.** Serve the router with `HttpRouter.serve` on Bun, and build CSS with the Tailwind CLI. Update the Dockerfile's `CMD` and the README's self-hosting command. Retire `src/e2e/logging.test.ts`.
8. **Alchemy `selfhost` stage.** Add `alchemy.run.ts` with the Docker provider and local state. Run the contract suite with `CONTRACT_TARGET=url` against the container Alchemy starts.
9. **Alchemy `fly` stage.** Needs the owner's approval and Fly credentials. Do a shadow deploy to a second Fly app, run the contract suite against it, then move CI to `alchemy deploy --stage fly` and delete `fly.toml`.
10. Optional: a libSQL/Turso layer behind `DATABASE_URL`, with the contract suite also run against a local libSQL file, and evaluating Cloudflare.

## Consequences

- Self-hosters see the same env vars and image. The plain-process start command changes once, in step 7, and the README says so. OTLP and `DATABASE_URL` are new, optional variables.
- Found while writing the contract suite: `og:image` on clip pages is `http://localhost:<port>/api/og?...` even for requests with `Host: yazzy.carter.works`, because Astro's Node server ignores the `Host` header unless `security.allowedDomains` is set. Social previews are probably broken in production. The contract checks only the path and query, so a fix in either option doesn't fight it.
- Also found: the AI summary is not sanitized. DOMPurify reports itself unsupported under linkedom and returns its input unchanged, so script in a model response runs on yazzy's origin. A clipped page could get there by prompt injection. Clipped article bodies are safe, because defuddle strips script and handlers, and a contract test pins that. Failed clips also log their full URL, query string included, in `error.message`. Both bugs are pinned as `test.failing`.
- Effect 4.2 is two days old, and Alchemy 2 is in beta. Exact versions are pinned, and Alchemy stays out of the runtime, so a breaking beta change affects deploys only.
- `CLIP_ALLOW_PRIVATE_HOSTS` is a test-only escape hatch. The contract suite depends on it, and the migrated app must keep it.

## Open questions

1. **Beta tolerance.** Do we accept Alchemy 2.0 beta for production deploys, or only for the `selfhost` stage until 2.0 is stable?
2. **Drizzle.** Do we drop `drizzle-orm` at runtime for `effect/sql`, as recommended, or upgrade to drizzle 1.0 RC to use `@alchemy.run/drizzle`?
3. **`/api/db-dump` on Turso/D1.** Do we keep it, by generating a SQLite snapshot, or make it file-backend-only?
4. **OG fonts.** `/api/og` fetches fonts from cdn.jsdelivr.net on first use, so it fails offline. Can we bundle them (the OFL licence allows it)?
5. **Alchemy state in CI.** `localState()` doesn't persist between CI runners. Which store should the `fly` stage use: `Cloudflare.state()` (needs a Cloudflare account) or another remote store?
6. **Cloudflare.** Is it a real goal? It means wasm resvg, no Bun APIs, and either Containers or a full Workers port.
7. **Templating.** Should we use `hono/jsx` (escapes by default and renders async components to strings) or `@kitajs/html` (faster, but escaping is opt-in)?
8. **Docker provider on podman.** We need to verify that `@alchemy.run/docker` works against podman's Docker-compatible socket on the owner's machine.
