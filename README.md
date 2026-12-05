# yazzy

Article → Markdown/plain text, for easy-reading archival purposes.

Named after [Jasnah Kholin](https://coppermind.net/wiki/Jasnah_Kholin), famous historian/archivist in Brandon Sanderson's [The Stormlight Archive](https://coppermind.net/wiki/The_Stormlight_Archive).

## Features

- Extracts the main content from any web article using [Mozilla's Readability](https://github.com/mozilla/readability)
- Converts web content to clean Markdown, HTML, or plain text format.
- Simple URL pattern - just prepend the yazzy URL: "https://yazzy.carter.works/https://example.com".
- Download articles as Markdown, plain text, or copy to clipboard.
- Export in Obsidian-compatible format with frontmatter metadata.
- Dark mode support for comfortable reading.
- AI-powered article summarization.
- Easily self-hostable.
- Database dumps for backing up your article collection.
- Minimalist, distraction-free reading experience.

## Dev shell

`flake.nix` declares the tools this repo needs: `bun` (the same version Fly builds with), `node` 24, `podman`, `chromium` (on Linux), `flyctl`, `sqlite3` and `gh`.

```sh
nix develop          # enter the shell once
direnv allow         # or load it automatically on cd, via .envrc
```

Fly commands such as `flyctl logs -a yazzy` need you to sign in first, and only you can do that. Run `flyctl auth login`, or export a token as `FLY_API_TOKEN` in your own environment. Never commit a token.

To look at the production database, fetch `https://yazzy.carter.works/api/db-dump` and open it with `sqlite3`.

Bun's version is pinned once, as `BUN_VERSION` in the `Dockerfile`, and the dev shell reads it from there. To change it, run `scripts/update-bun.sh` (latest release) or `scripts/update-bun.sh 1.4.5`. The script updates the `Dockerfile`, the download hashes in `nix/bun-hashes.json` and `@types/bun` together.

## 🧞 Commands

All commands are run from the root of the project, from a terminal:

| Command                           | Action                                                                |
| :-------------------------------- | :-------------------------------------------------------------------- |
| `bun install`                     | Installs dependencies                                                 |
| `bun run dev`                     | Builds the css and starts a reloading dev server                      |
| `bun run build:css`               | Builds just the css, into `public/styles.min.css`                     |
| `bun run build`                   | Builds the css to `public/styles.min.css` and both servers to `dist/` |
| `bun run start`                   | Runs the built server on Bun                                          |
| `bun run start:node`              | Runs the built server on Node                                         |
| `bun run check`                   | Type-checks, lints and formats the project                            |
| `bun run test`                    | Runs the unit tests                                                   |
| `bun run test:contract`           | Runs the contract tests against a production build                    |
| `bun run test:contract:container` | Runs the contract tests against the `Dockerfile` image                |
| `bun run test:contract:node`      | Runs the contract tests against a production build on Node            |

## Configuration

| Variable      | Default                        | Effect                                                                  |
| :------------ | :----------------------------- | :---------------------------------------------------------------------- |
| `HOST`        | `::`                           | Listen address; `::` accepts IPv4 and IPv6 connections                  |
| `PORT`        | `4321`                         | Port to listen on                                                       |
| `DB_PATH`     | `:memory:`                     | SQLite file; in memory when unset, so articles do not survive a restart |
| `BASE_URL`    | the request's origin           | Public origin for generated links                                       |
| `AI_API_KEY`  | unset                          | API key for the AI endpoint; without it, summaries are off              |
| `AI_ENDPOINT` | `https://openrouter.ai/api/v1` | Base URL for an OpenRouter-compatible API                               |

If the host has IPv6 turned off, `::` cannot bind; set `HOST=0.0.0.0` to listen on IPv4 only.

## Self-hosting

yazzy is one server process with a SQLite file. Build it once, then run it on Bun or Node 24 from the repo root (it reads `public/`, `src/db/migrations`, `src/assets/fonts` and `node_modules` from there):

```sh
bun install && bun run build
DB_PATH=./articles.sqlite3 PORT=4321 bun dist/main.bun.js
# or on Node 24: DB_PATH=./articles.sqlite3 PORT=4321 node dist/main.node.js
```

Bun reads `.env` itself; Node 24 does not. If you keep settings there, add `--env-file=.env` (Node exits when the file is missing), or export the variables first.

Without `DB_PATH`, the app keeps articles in memory and loses them on restart.

Or run the image, keeping the database on a volume:

```sh
podman build -t yazzy .
podman run -p 4321:4321 -v yazzy-data:/data -e DB_PATH=/data/articles.sqlite3 yazzy
```

Distribution packages normally install `/etc/containers/policy.json`, but a podman from Nix does not, and then it fails with `config file not found: no policy.json file found`. For rootless podman, create `~/.config/containers/policy.json` containing `{"default":[{"type":"insecureAcceptAnything"}]}`; root reads `/etc/containers/policy.json`. `insecureAcceptAnything` accepts unsigned images, so use it only on a host that ships no policy. `podman build` also takes `--signature-policy <file>`, but `alchemy.run.ts` does not pass one, so the `selfhost` stage on that podman needs the policy file.

Or let [Alchemy](https://alchemy.run) build and run that container. `alchemy.run.ts` keeps the database in `./data` on the host and its own state in `.alchemy/`:

```sh
bun install
DOCKER_BIN=podman bunx alchemy deploy --stage selfhost --yes   # build and start, or update in place
DOCKER_BIN=podman bunx alchemy destroy --stage selfhost --yes  # stop and remove; ./data stays
```

Leave out `DOCKER_BIN` to use Docker. `HOST`, `PORT`, `AI_API_KEY`, `AI_ENDPOINT`, `BASE_URL` and the `LOG_*` and `CLIP_*` settings reach the container when they are set in the shell or in `.env`. Of the `OTEL_*` settings, only `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS` reach it; the stage does not forward the others, such as `OTEL_METRICS_EXPORTER` and `OTEL_LOGS_EXPORTER`. `SELFHOST_PORT` publishes a different host port, `SELFHOST_DATA_DIR` moves the database directory, and `SELFHOST_HOST_NETWORK=true` puts the container on the host network instead of publishing a port.

The `fly` stage runs the same image on Fly: the `yazzy` App, one shared-cpu-1x Machine with 1 GB in `sjc` that stops when idle, and the `article_cache_fork` volume at `/mnt/article_cache`. It needs `FLY_API_TOKEN` and keeps its state in the Cloudflare state store of your Alchemy profile (or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in CI). It adopts the App made by `fly launch` and refuses any plan that would replace or delete it. A stage named `fly-<name>` deploys a separate App, `yazzy-fly-<name>`, with its own volume and local state, and `alchemy destroy` removes it. `AI_API_KEY` and `OTEL_EXPORTER_OTLP_HEADERS` stay in the App's Fly secrets (`flyctl secrets set`), which Fly hands to the Machine; the stage never reads them. Other settings reach the Machine as plain env only when they are set where `alchemy deploy` runs: `DB_PATH`, `BASE_URL`, `AI_ENDPOINT`, `LOG_LEVEL`, `LOG_FORMAT`, `LOG_MEMORY_INTERVAL_MS`, `CLIP_MAX_HTML_BYTES`, `CLIP_TIMEOUT_MS`, `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`. For the production `fly` stage, set `DB_PATH` and `BASE_URL` as Fly secrets and leave them out of the deploy environment; if you set them there, the stage also passes them as plain env. A `fly-<name>` App starts with no secrets, so set `AI_API_KEY` with `flyctl secrets set` for it, and set `DB_PATH` and `BASE_URL` there or in the deploy environment. The stage does not forward `CLIP_ALLOW_PRIVATE_HOSTS` or the other `OTEL_*` settings, such as `OTEL_METRICS_EXPORTER` and `OTEL_LOGS_EXPORTER`. `HOST` and `PORT` keep their defaults. `YAZZY_LOCAL_STATE=true` plans `fly` against local state without contacting Cloudflare.

### Upgrading from the Astro version

If you ran the Astro release:

- Start it with `bun dist/main.bun.js` or `bun run start`, or `node dist/main.node.js` on Node 24, adding `--env-file=.env` if you keep settings there. The old `bun dist/server/entry.mjs` is gone.
- Delete the old `dist/` before building; `bun run build` does not clean it, so `dist/server/entry.mjs` would stay.
- The default bind address is now `::`; it was `0.0.0.0`.
- A custom layout that copies only `dist/` must also ship `public/`, `src/db/migrations`, `src/assets/fonts` and the installed `node_modules`. The build marks the app's dependencies external (`--packages=external`), so runtime imports such as `@effect/platform-node` are resolved from `node_modules` rather than bundled into `dist/`.
- `bun run preview` is gone.
- Keep the same `DB_PATH`. The existing SQLite file is upgraded in place: its articles stay available, and the first start adds an `effect_sql_migrations` table. Back the file up first.

## Contract tests

`test/contract/` pins what users see: routes, status codes, headers, rendered articles, downloads, error pages, the database dump and the logged wide events. The tests talk to yazzy only over HTTP, its stdout and its SQLite file. A local fixture server stands in for the clipped sites and the AI endpoint. Run them inside `nix develop`. `CONTRACT_TARGET` picks what they run against:

| `CONTRACT_TARGET`   | Runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| :------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `process` (default) | `bun run build`, then the server as a `bun` process. `CONTRACT_SKIP_BUILD=1` reuses `dist/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `node`              | The same build, run with `node`, so the app stays runtime-neutral                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `container`         | `podman build` of the `Dockerfile`, then the image on the host network. `CONTRACT_IMAGE=<ref>` runs an existing image instead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `url`               | A server you started at `CONTRACT_BASE_URL` with the env from `appEnv()` in `test/contract/harness.ts` and `CONTRACT_FIXTURE_PORT`. Set `CONTRACT_LOG_FILE` (its stdout; the suite reads only lines appended after it starts, so a long-lived or replayed log is fine) and `CONTRACT_DB_PATH` to include the log and database checks, and `CONTRACT_LEGACY_DB=1` if its database started as a copy of `legacy.sqlite3`. For a server that can't reach this machine's loopback, tunnel `CONTRACT_FIXTURE_PORT` and set `CONTRACT_FIXTURE_ORIGIN` to the tunnel's public origin; the two tests that make the app fetch this machine's `127.0.0.1` itself then skip. The test for the app's `service.start` line also skips, because startup happened before the suite; its JSON-only output check still runs. If the server runs with a longer `CLIP_TIMEOUT_MS` than `appEnv()`'s 1 s, set `CONTRACT_CLIP_TIMEOUT_MS` to match. Set `CONTRACT_APP_HAS_BASE_URL=1` if it runs with `BASE_URL`, which wins over a forwarded Host, so the forwarded-origin test skips |

### Legacy database fixture

`legacy.sqlite3` was written by the last Astro release and is committed, so every
target that owns a database starts from a file the old schema left behind. The
suite therefore proves that a self-hosted database upgrades in place. Regenerate
it from the last release that migrated with drizzle (the Astro release before
the Effect migration), checked out with `git worktree add`, because the
fixture must be what that release left behind:

1. In that checkout, `nix develop -c bun run build`
2. Start the build with `DB_PATH=/tmp/legacy.sqlite3 HOST=127.0.0.1 PORT=<free port> NODE_ENV=production nix develop -c bun run dist/server/entry.mjs`, wait for `GET /api/article-count` to answer, then kill that saved PID. This runs the real drizzle migrations.
3. Insert one `articles` row with `sqlite3`: url `https://legacy.yazzy.test/kept-article`, title `Legacy Kept Article`, author `Ada Legacy`, language `en`, direction `ltr`, `published` 1700000000000, tags `old|kept`, markdown/text/html content containing `This legacy sentence must survive the upgrade.`, summary `<p>Legacy stored summary.</p>`. Set `createdAt` to 4102444800000: the far-future value keeps the row inside the home page's ten most recent once the rest of the suite has clipped newer articles.
4. `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;`, confirm `SELECT count(*) FROM __drizzle_migrations` is 4, and copy the file to `test/contract/legacy.sqlite3` (never commit a `-wal` or `-shm`).

`/api/og` bundles its fonts, so its checks do not need internet.

Checks on what a browser shows after the page's scripts run, such as the AI summary, render the page in headless Chromium. The dev shell provides it on Linux; elsewhere, point `CONTRACT_CHROMIUM` at a Chrome or Chromium binary. Without one, those checks are skipped.

Known bugs are pinned with `test.failing`, which asserts the correct behavior and passes while the app still gets it wrong. When one is fixed, bun reports it, and the test becomes a plain `test`.

## Logging

yazzy writes one JSON line per request to stdout (a "wide event") with the route, status, duration, cache hit, clipping step timings, AI model and token usage, memory, and any error. Point any log collector at stdout; nothing is host-specific. Query strings are never logged.

| Variable                 | Default                               | Effect                                            |
| :----------------------- | :------------------------------------ | :------------------------------------------------ |
| `LOG_LEVEL`              | `info`                                | `debug`, `info`, `warn`, `error` or `fatal`       |
| `LOG_FORMAT`             | `json` (`pretty` under `bun run dev`) | `json` or `pretty`                                |
| `LOG_MEMORY_INTERVAL_MS` | `60000`                               | How often to log a memory sample; `0` disables it |

Incoming `x-request-id` or W3C `traceparent` headers are reused as the request ID, and every response carries it back in `X-Request-Id`.

### Tracing

yazzy can also send OpenTelemetry traces, metrics and logs to any OTLP/HTTP collector. Nothing is sent unless you set an endpoint and name `otlp` as the exporter of each signal you want:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318
OTEL_TRACES_EXPORTER=otlp
```

Each request is an `http.request` span (under the caller's `traceparent`, so its trace ID matches the log's `trace.id`), with child spans for the steps the wide event times. Spans don't carry query strings either. The other standard variables, such as `OTEL_EXPORTER_OTLP_HEADERS`, are read too.

### Clipping limits

yazzy only fetches public internet addresses, follows at most 20 redirects, and gives up on pages that are too slow or too large. Refused pages are logged with `error.type` `ResponseTooLargeError` (422, with `clip.content_length` when the site declares one) or `UpstreamTimeoutError` (504, with `clip.fetch_ms`), so you can tell when a limit is too tight.

| Variable                   | Default             | Effect                                                                                      |
| :------------------------- | :------------------ | :------------------------------------------------------------------------------------------ |
| `CLIP_MAX_HTML_BYTES`      | `13631488` (13 MiB) | Largest page body yazzy will download, after decompression                                  |
| `CLIP_TIMEOUT_MS`          | `20000`             | Time allowed for all redirects plus the body before giving up                               |
| `CLIP_ALLOW_PRIVATE_HOSTS` | unset               | Test-only allow-list of private or loopback hosts, comma-separated; never set in production |

## TODO

- Local history
- A service worker for speed and offline work.
- Reader mode preferences (font size, line spacing, font family)
- Custom CSS themes support for personalized reading experience
- Social sharing with preview cards
