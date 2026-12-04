# 1. Move yazzy to Effect, and its infrastructure to Alchemy

- Status: accepted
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

| Service        | Responsibility                                                                                                                       | Layers                                                                                             |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| `AppConfig`    | Today's env var names, read through `Config`. `AI_API_KEY` is `Config.Redacted`                                                      | env                                                                                                |
| `WideEvent`    | Per-request event: `annotate(facet, fields)`, phase timings, the JSON line                                                           | stdout JSON / pretty                                                                               |
| `Database`     | `SqlClient` from `effect/sql`, plus a migrator for `src/db/migrations`                                                               | `Libsql` (default: the local `DB_PATH` file, or Turso), `D1` (Workers only)                        |
| `ArticleStore` | get, insert, `addSummary`, count, recent, dump                                                                                       | SQL implementation over `Database`                                                                 |
| `PublicFetch`  | SSRF-guarded fetch through `HttpClient` that checks each redirect hop. DNS resolution is its own small service, so tests can stub it | live                                                                                               |
| `Clipper`      | Download with size and time limits, then defuddle/linkedom extraction                                                                | live                                                                                               |
| `Markdown`     | turndown conversion                                                                                                                  | live                                                                                               |
| `Summarizer`   | OpenRouter-compatible completion through `HttpClient`, then sanitizing                                                               | live, or disabled when there is no key                                                             |
| `OgImage`      | satori and resvg rendering, with fonts bundled in the repo instead of fetched from jsDelivr                                          | `@resvg/resvg-wasm` if its measured speed and memory are acceptable, else native `@resvg/resvg-js` |

Errors become `Schema.TaggedError`s. Their `_tag` keeps today's names (`UpstreamHttpError`, `NonPublicUrlError` and so on), because those names are logged as `error.type` and pinned by the contract suite. Error-to-status mapping (422/502/504/500) lives in one function.

### 3. The database is chosen by Layer, and SQLite on a file stays the default

The driver is `@effect/sql-libsql`. It runs on Node and Bun, opens a local file, and talks to Turso through the same client.

| Driver                    | Node 24.22 | Bun 1.4.5                            | Local file  | Turso                                  | Dependencies                                             |
| :------------------------ | :--------- | :----------------------------------- | :---------- | :------------------------------------- | :------------------------------------------------------- |
| `@effect/sql-libsql`      | works      | works                                | `file:` URL | the same Layer, with a `libsql://` URL | `@libsql/client` and its prebuilt native `libsql` binary |
| `@effect/sql-sqlite-node` | works      | works (Bun implements `node:sqlite`) | yes         | needs a different Layer                | none (`node:sqlite` is built in)                         |

Both were checked on 2026-12-04: create a table, insert and select, WAL mode and `VACUUM INTO`, run under `bun` and Node 24. `sql-sqlite-node` has no dependencies, but libSQL makes Turso a URL change rather than a Layer swap. D1 stays a Layer swap (`@effect/sql-d1`), reachable only from a Worker.

- `DB_PATH` keeps its meaning and becomes `file:<DB_PATH>`, in WAL mode and migrated at startup.
- A new, optional `DATABASE_URL` (`libsql://…`, plus an auth token) points the same Layer at Turso.

The five queries move from `drizzle-orm` to `effect/sql`, which is the same code on every driver. Schema and migration SQL stay generated by `drizzle-kit`. Alchemy's `Turso.Database` and `Cloudflare.D1.Database` apply the same `migrations` folder at deploy time.

`/api/db-dump` always serves a snapshot, never the live file:

- **Local files:** `VACUUM INTO` writes a consistent copy to a temporary file, which is streamed through `FileSystem` and then deleted. This replaces today's WAL checkpoint plus `Bun.file`.
- **Remote backends:** the rows are copied into a fresh local libSQL file, which is streamed the same way.

### 4. The host is chosen by Alchemy stage, and the image stays the one artifact

The `Dockerfile` image is the unit everywhere.

`alchemy.run.ts` lives at the repo root, and Alchemy is a dev dependency only. The app never imports `alchemy` at runtime: it reads env through `AppConfig`, and each stage passes that env in.

| Stage                   | Resources                                                                                                                                                                                | Credentials                                         |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------- |
| `selfhost`              | `Docker.Image` from the Dockerfile, a host directory (`./data` by default) bind-mounted at `/data`, `Docker.Container`. Not a `Docker.Volume`: see resolved question 8                   | None. State is `Alchemy.localState()` (`.alchemy/`) |
| `fly`                   | `Docker.Image` pushed to `registry.fly.io`, `Fly.App`, `Fly.Machine` with a 1 GB `mounts` volume and `services` matching `fly.toml`. Replaces `fly.toml` and `flyctl deploy` once proven | `FLY_API_TOKEN`, plus Cloudflare for state (below)  |
| `cloudflare` (deferred) | `Cloudflare.Container` running the same image behind a thin Worker                                                                                                                       | Cloudflare account                                  |

Workers are not a target, but the app is kept from ruling them out (see section 6).

The `fly` stage keeps its state in `Cloudflare.state()`. This is the account-wide store the owner's other Alchemy v2 projects already use: Alchemy keeps one per Cloudflare account, and every stack shares it, so yazzy joins it and creates nothing. CI follows the owner's other repos: `CI: true`, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from GitHub secrets, `FLY_API_TOKEN` (already a yazzy repo secret), and `alchemy deploy --stage fly --yes`. The `selfhost` stage keeps `Alchemy.localState()` and needs no account.

Plain-process self-hosting stays "build, then run one command with env vars", using either `node` or `bun`. Today that command is `bun dist/server/entry.mjs`. After Astro is gone it is `node dist/main.node.js` or `bun dist/main.bun.js`. No Alchemy, Docker or account is involved. `podman build` / `podman run` of the Dockerfile keeps working throughout.

Fly stays deployable at every step. `fly.toml` and the `flyctl deploy` GitHub Action are untouched until the Alchemy `fly` stage has been run as a shadow deploy and passed the contract suite with `CONTRACT_TARGET=url`.

### 5. Observability: Effect spans underneath, with the wide event kept

Every request runs in an `http.request` span. Each clip phase is a child span: `clip.fetch`, `clip.parse`, `clip.extract`, `clip.markdown`, `cache.lookup`, `cache.insert` and `ai.completion`.

The `WideEvent` service stays the source of the one JSON line per request. Phase timings come from span durations, and facet fields come from `WideEvent.annotate`, which also sets span attributes. Field names, levels, `outcome`, request-id and `traceparent` handling, the query-string stripping and the secret redaction do not change, because the contract pins them.

Export is opt-in. `Otlp.layerFromConfig` reads the standard `OTEL_EXPORTER_OTLP_*` env vars, and with nothing set it is a no-op. A self-hoster can point that at any collector. The Fly stage can create Axiom datasets and a token with `@alchemy.run/axiom` and pass them in as those env vars. The wide event's `trace.id` becomes the span's trace id, so logs and traces join.

### 6. App code doesn't depend on its runtime

App code uses no `bun:*` modules and no `Bun.*` globals. It reaches the outside world only through Effect services:

- `FileSystem` and `Path` for files;
- `HttpClient` for outbound HTTP;
- `SqlClient` for the database;
- `HttpRouter` / `HttpServer` for serving.

Where neither Effect nor a Web API covers something, a Node API is used only when Bun implements it as well. Web or Effect APIs come first, so Workers stay within reach.

There is one shared program, `src/app.ts`: the router plus `AppLayer`. Two entrypoints of a few lines each pick the runtime by Layer:

- `src/main.node.ts`: `NodeHttpServer.layer` and `NodeRuntime.runMain` from `@effect/platform-node`;
- `src/main.bun.ts`: `BunHttpServer.layer` and `BunRuntime.runMain` from `@effect/platform-bun`.

Until Astro is removed, its Node adapter is the server, and app code is runtime-neutral from step 2. The dev shell pins Node 24 (`nodejs_24`, 24.22.3 on 2026-12-04) next to Bun.

The contract suite gains a `node` target: the same build, run with `node` instead of `bun`. It is required from step 2 on, alongside `process` (Bun) and `container`.

`OgImage` moves to `@resvg/resvg-wasm` if `bun run measure` shows its render time and memory are acceptable against the native `@resvg/resvg-js` baseline. The comparison is recorded in `docs/metrics.md`, and the native Layer stays available if wasm loses.

**Container runtime.** The image runs whichever runtime `bun run measure` shows is better on idle RSS, peak RSS under clipping, and startup time, measured as Fly runs it. The first comparison is at step 2, when both runtimes can run the app; it is repeated at step 7, and the result is recorded in `docs/metrics.md`. The 1 GB Fly VM makes peak RSS the deciding number.

Dev tooling stays on Bun: `bun install`, `bun test` and the scripts. Moving the unit tests to `@effect/vitest` is deferred unless a step makes it free.

## Migration plan

Each step is its own set of small commits. Each commit that changes internals keeps four checks green: `bun run check`, `bun run test`, `test:contract` and `test:contract:container`. From step 2, `test:contract:node` is required too. No step changes user-facing behavior unless it says so.

0. **Contract suite**, then the three bugs it found, then a baseline from `bun run measure`.
1. **Runtime skeleton.**
   - Add `effect`, `AppConfig` and one `ManagedRuntime` that Astro middleware runs through.
   - Add Node to the dev shell and a `node` contract target. It isn't required yet.
2. **Database.**
   - Add `Database` (`@effect/sql-libsql`) and `ArticleStore` on `effect/sql`, with a migrator, and drop `drizzle-orm` and `bun:sqlite` at runtime.
   - `/api/db-dump` streams a `VACUUM INTO` snapshot through `FileSystem`.
   - The `node` contract target becomes required. Measure Node against Bun and pick the container runtime.
3. **Fetching and clipping.** Make `PublicFetch` (`HttpClient`), `Clipper` and `Markdown` Effect services with tagged errors, and add a single function that maps errors to statuses.
4. **Summaries and OG images.**
   - Make `Summarizer` (`HttpClient`) an Effect service.
   - Make `OgImage` an Effect service with bundled fonts, and decide wasm or native resvg by measurement.
5. **Effect router inside Astro.**
   - Add `HttpRouter`, plus `WideEvent` as router middleware with request spans and optional OTLP.
   - Move `/api/*` onto the router. Astro middleware forwards those routes, and the old `AsyncLocalStorage` telemetry is kept only for the routes still in Astro.
6. **Views.** Port `/error`, `/`, `/ui` and the clip page to `hono/jsx` templates on the router, with the AI summary loaded or streamed in place of the server island.
7. **Remove Astro.**
   - Add `src/app.ts`, `src/main.node.ts` and `src/main.bun.ts`, and build CSS with the Tailwind CLI.
   - Update the Dockerfile and the README's self-hosting commands. Retire `src/e2e/logging.test.ts`.
   - Re-measure, and confirm the container runtime choice.
8. **Alchemy `selfhost` stage.** Add `alchemy.run.ts` with the Docker provider and local state. Run the contract suite with `CONTRACT_TARGET=url` against the container Alchemy starts. The `fly` stage may be written here too, on `Cloudflare.state()`, but it is only type-checked: no plan or deploy against Cloudflare or Fly.
9. **Alchemy `fly` stage.** Needs the owner's approval and Fly credentials. Do a shadow deploy to a second Fly app, run the contract suite against it, then move CI to `alchemy deploy --stage fly --yes` (with `CI: true` and the secrets in section 4) and delete `fly.toml`.
10. Optional: Turso through `DATABASE_URL`, with the contract suite also run against it, and evaluating Cloudflare.

## Consequences

- Self-hosters see the same env vars and image. The plain-process start command changes once, in step 7, and the README says so. OTLP and `DATABASE_URL` are new, optional variables.
- Found while writing the contract suite: `og:image` on clip pages is `http://localhost:<port>/api/og?...` even for requests with `Host: yazzy.carter.works`, because Astro's Node server ignores the `Host` header unless `security.allowedDomains` is set. Social previews are probably broken in production. The contract checks only the path and query, so a fix in either option doesn't fight it.
- Also found: the AI summary was not sanitized. DOMPurify reports itself unsupported under linkedom and returns its input unchanged, so script in a model response ran on yazzy's origin. A clipped page could get there by prompt injection. Failed clips also logged their full URL, query string included, in `error.message`.
  - Clipped article bodies were already safe, because defuddle strips script and handlers, and a contract test pins that.
  - All three bugs were fixed before step 1, each with its contract test turned from `test.failing` into a passing test. The summary now goes through `sanitize-html`. The clipper's own DOMPurify call is the same no-op, so it is removed in step 3.
- Effect 4.2 is two days old, and Alchemy 2 is in beta. Exact versions are pinned, and Alchemy stays out of the runtime, so a breaking beta change affects deploys only.
- `CLIP_ALLOW_PRIVATE_HOSTS` is a test-only escape hatch. The contract suite depends on it, and the migrated app must keep it.

## Resolved questions

Answered by the PM on behalf of the owner when the ADR was accepted.

1. **Alchemy beta.** Accepted for the `fly` stage, with exact version pins, but only after a shadow deploy passes the contract suite.
2. **Drizzle.** Move the queries to `effect/sql` and drop `drizzle-orm` at runtime. `drizzle-kit` keeps generating migrations.
3. **`/api/db-dump`.** Kept on every backend. Non-file backends produce a SQLite snapshot, so users see the same behavior.
4. **OG fonts.** Bundled in the repo, not fetched from a CDN.
5. **Alchemy state in CI.** Answered by the owner: the `fly` stage uses `Cloudflare.state()`, the existing account-wide store shared by the owner's other Alchemy v2 stacks, and yazzy bootstraps or creates nothing. CI sets `CI: true` and takes `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `FLY_API_TOKEN` from GitHub secrets, then runs `alchemy deploy --stage fly --yes`. `selfhost` keeps `Alchemy.localState()`.
6. **Cloudflare.** Not a goal for now. `Database` and `OgImage` stay swappable Layers, and no work goes into Workers. Runtime-neutral app code (section 6) and a wasm resvg keep Workers within reach, but don't build for them.
7. **Templates.** `hono/jsx`, because it escapes by default.
8. **Docker provider on podman.** Verified in step 8, with `@alchemy.run/docker` 2.0.0-beta.88 and Podman 6.1.4. With `DOCKER_BIN=podman` the provider builds the image and runs the container, but it cannot create a `Docker.Volume`: it runs `volume create --name <name>`, and Podman takes the name only as an argument. The `docker` CLI against Podman's API socket fails earlier, because the provider builds with `buildx`, which needs BuildKit in the daemon. So `selfhost` bind-mounts a host directory at `/data` instead. That also keeps the SQLite file where a self-hoster can back it up, and `alchemy destroy` can't delete it. On a machine with no containers `policy.json` (a fresh Nix or CI machine), Podman refuses to build until `CONTAINERS_POLICY_JSON` points at one. Deployed this way, the stage passes all 82 contract tests with `CONTRACT_TARGET=url`.
