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

`flake.nix` declares the tools this repo needs: `bun` (the same version Fly builds with), `flyctl`, `sqlite3` and `gh`.

```sh
nix develop          # enter the shell once
direnv allow         # or load it automatically on cd, via .envrc
```

Fly commands such as `flyctl logs -a yazzy` need you to sign in first, and only you can do that. Run `flyctl auth login`, or export a token as `FLY_API_TOKEN` in your own environment. Never commit a token.

To look at the production database, fetch `https://yazzy.carter.works/api/db-dump` and open it with `sqlite3`.

Bun's version is pinned once, as `BUN_VERSION` in the `Dockerfile`, and the dev shell reads it from there. To change it, run `scripts/update-bun.sh` (latest release) or `scripts/update-bun.sh 1.4.5`. The script updates the `Dockerfile`, the download hashes in `nix/bun-hashes.json` and `@types/bun` together.

## 🧞 Commands

All commands are run from the root of the project, from a terminal:

| Command                           | Action                                                     |
| :-------------------------------- | :--------------------------------------------------------- |
| `bun install`                     | Installs dependencies                                      |
| `bun run dev`                     | Builds the css and starts a reloading dev server           |
| `bun run css`                     | Builds just the css                                        |
| `bun run build`                   | Builds a production-ready archive into ./dist              |
| `bun run check`                   | Format and lint the project                                |
| `bun run test`                    | Runs the unit tests                                        |
| `bun run test:contract`           | Runs the contract tests against a production build         |
| `bun run test:contract:container` | Runs the contract tests against the `Dockerfile` image     |
| `bun run test:contract:node`      | Runs the contract tests against a production build on Node |

## Contract tests

`test/contract/` pins what users see: routes, status codes, headers, rendered articles, downloads, error pages, the database dump and the logged wide events. The tests talk to yazzy only over HTTP, its stdout and its SQLite file. A local fixture server stands in for the clipped sites and the AI endpoint. Run them inside `nix develop`. `CONTRACT_TARGET` picks what they run against:

| `CONTRACT_TARGET`   | Runs                                                                                                                                                                                                                                   |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `process` (default) | `bun run build`, then the server as a `bun` process. `CONTRACT_SKIP_BUILD=1` reuses `dist/`                                                                                                                                            |
| `node`              | The same build, run with `node`, so the app stays runtime-neutral                                                                                                                                                                      |
| `container`         | `podman build` of the `Dockerfile`, then the image on the host network. `CONTRACT_IMAGE=<ref>` runs an existing image instead                                                                                                          |
| `url`               | A server you started at `CONTRACT_BASE_URL` with the env from `appEnv()` in `test/contract/harness.ts` and `CONTRACT_FIXTURE_PORT`. Set `CONTRACT_LOG_FILE` (its stdout) and `CONTRACT_DB_PATH` to include the log and database checks |

`/api/og` downloads its fonts from a CDN, so those checks need internet; `CONTRACT_OFFLINE=1` skips them.

Checks on what a browser shows after the page's scripts run, such as the AI summary, render the page in headless Chromium. The dev shell provides it on Linux; elsewhere, point `CONTRACT_CHROMIUM` at a Chrome or Chromium binary. Without one, those checks are skipped.

Known bugs are pinned with `test.failing`, which asserts the correct behavior and passes while the app still gets it wrong. When one is fixed, bun reports it, and the test becomes a plain `test`.

## Logging

yazzy writes one JSON line per request to stdout (a "wide event") with the route, status, duration, cache hit, clipping step timings, AI model and token usage, memory, and any error. Point any log collector at stdout; nothing is host-specific. Query strings are never logged.

| Variable                 | Default                             | Effect                                            |
| :----------------------- | :---------------------------------- | :------------------------------------------------ |
| `LOG_LEVEL`              | `info`                              | `debug`, `info`, `warn`, or `error`               |
| `LOG_FORMAT`             | `json` (`pretty` under `astro dev`) | `json` or `pretty`                                |
| `LOG_MEMORY_INTERVAL_MS` | `60000`                             | How often to log a memory sample; `0` disables it |
| `AI_ENDPOINT`            | OpenRouter                          | Base URL for an OpenRouter-compatible API         |

Incoming `x-request-id` or W3C `traceparent` headers are reused as the request ID, and every response carries it back in `X-Request-Id`.

### Clipping limits

yazzy only fetches public internet addresses, follows at most 20 redirects, and gives up on pages that are too slow or too large. Refused pages are logged with `error.type` `ResponseTooLargeError` (422, with `clip.content_length` when the site declares one) or `UpstreamTimeoutError` (504, with `clip.fetch_ms`), so you can tell when a limit is too tight.

| Variable              | Default             | Effect                                                        |
| :-------------------- | :------------------ | :------------------------------------------------------------ |
| `CLIP_MAX_HTML_BYTES` | `13631488` (13 MiB) | Largest page body yazzy will download, after decompression    |
| `CLIP_TIMEOUT_MS`     | `20000`             | Time allowed for all redirects plus the body before giving up |

## TODO

- Local history
- A service worker for speed and offline work.
- Reader mode preferences (font size, line spacing, font family)
- Custom CSS themes support for personalized reading experience
- Social sharing with preview cards
