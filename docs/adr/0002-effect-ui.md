# 2. Don't adopt Effect UI yet

- Status: proposed
- Date: 2026-12-04

## Context

yazzy renders every page on the server with hono/jsx (`src/views/`) and serves it from its own Effect `HttpRouter` server (ADR 0001, step 7). The browser gets about 3 KB of script: the theme toggle, the article count and the AI summary. Pages read without JavaScript.

[Effect UI](https://ui.effect.website) (source: `Effect-TS/ui`) is the Effect team's UI framework, launched as a public preview. It renders on the server, hydrates in the browser and shares an `HttpApi` with the server. The owner asked whether it would make yazzy simpler or better. This ADR answers from Effect UI's source at commit `9a74c82` (2026-12-01) and from a throwaway spike that ported one yazzy view.

### What the source says

- **Publishing.** Effect UI is not on npm. `packages/ui/package.json` is version `0.0.0`, and every commit to `main` is published as a pkg.pr.new snapshot (`.github/workflows/snapshot.yml`), installed by commit. There are no tags and no releases. Every export is marked experimental. The packages will move into the Effect monorepo and release in step with `effect`.
- **Versions.** `@effect/ui` peers `effect ^4.1.4`, and `@effect/ui-kit` peers `^4.1.6`. The research run upgraded Effect UI to `effect` 4.2.0, and its tests passed (8/8 `HtmlServerHttp`, 108/108 `HtmlHydrate` and `HtmlServer`).
- **Server rendering.** `HtmlServer.renderToHtml` renders a view to escaped HTML strings, and `HtmlServerHttp.layerHttp` adds a `GET *` route to an existing `HttpRouter`. It does not own the server. Vite is only a build and dev plugin. The spike bundled the client with `bun build --target=browser` in about 40 ms and needed no Vite. The emitted handler ran the same on Node 24 and Bun 1.4. Bun is not in Effect UI's CI.
- **Hydration.** `HtmlHydrate` adopts the server's nodes and the serialized Model, and `HtmlServer.document` always appends a JSON state script. Server output is readable with JavaScript off. Interactivity needs the client runtime.
- **No raw HTML.** Nothing in `packages/ui/src` or `packages/ui-kit/src` inserts an HTML string: no `innerHTML`, `dangerouslySetInnerHTML` or anything equivalent. Its Markdown is "CommonMark without raw HTML" (`packages/ui/src/html/Markdown.ts:5`).

### What the spike measured

The spike (branch `spike/effect-ui`, since deleted) tried the clip page first and could not port it, because of the raw-HTML gap. A clip is sanitized article HTML (`src/services/sanitize.ts`), and Effect UI has no way to put that string into a page. The options were to inject it with client script, which breaks reading without JavaScript, or to re-render it as Markdown, which changes the output. So it ported `/ui` and the theme toggle instead, rendered with `HtmlServer.renderToHtml` on yazzy's server and hydrated with a `bun build` bundle. It took medians of three `bun run measure -- --skip-build --clips 50 --cached 50 --og 10` runs, on the same machine before and after:

| Metric                    | hono/jsx (6aa10e4) | Effect UI spike |
| :------------------------ | -----------------: | --------------: |
| `/ui` client JS, raw      |            2,655 B |       303,315 B |
| `/ui` client JS, gzip     |            1,409 B |       106,107 B |
| Image size                |             397 MB |          411 MB |
| Idle RSS                  |             105 MB |          113 MB |
| Peak RSS, 50 clips        |             256 MB |          283 MB |
| RSS 5 s after the clips   |             149 MB |          157 MB |
| RSS after the OG images   |             207 MB |          212 MB |
| `bun run build`, median   |             0.31 s |          0.26 s |
| Lines for the ported view |              1,033 |           1,129 |

The clip page was unchanged in the spike, so its latencies only differed by run-to-run noise and are left out. The research run separately measured Effect UI's own examples: the smallest hydrated component, a counter, ships 62.6 kB gzip with `effect` 4.2.0, and the `domains` example ships 192 kB.

With the spike in place, the contract suite passed in full: 83 pass and 1 container-only skip on the process target, and 84/84 on the container target. `curl` of `/ui` returned the whole gallery and the toggle button with no script run. In a browser the toggle cycled system, light and dark, and set the cookie. The suite mostly covers pages the spike didn't touch, so passing shows Effect UI can sit beside the existing views, not that it improves them.

Friction the spike hit:

- The pkg.pr.new tarballs carry `src/` and docs into the production install (+14 MB image).
- Two API shapes differ from their types: `head` and `subscriptions` receive one object at runtime.
- Effect UI's README asks for `exactOptionalPropertyTypes`, which yazzy fails in 5 places today.

## Decision

Don't adopt Effect UI now: not for whole pages, and not for the toggle.

- **It can't render yazzy's main page.** The clip page is sanitized HTML from somewhere else, and Effect UI has no way to insert it while keeping the page readable without JavaScript.
- **It costs far more script than it saves.** One interactive button went from 1.4 kB to 106 kB gzip. Any hydrated component costs at least about 62 kB gzip. yazzy's interactivity is a few small scripts, and its readers mostly come for a page that should load fast and work without script.
- **It isn't released.** Snapshots by commit, version `0.0.0`, everything experimental. ADR 0001 pins exact versions so that the contract suite decides upgrades; a moving snapshot works against that.
- **It doesn't simplify what we have.** The ported view grew by 9% in lines, the server grew by 8 MB idle and 27 MB peak, and the build gained a client bundle step.

What we lose by waiting is small. The server already shares typed `HttpApi` endpoints with the code that calls them, which is the part of Effect UI's pitch yazzy would use most.

## Revisit when

Adopt later, and start with one island mounted into an existing hono page (`BrowserHost.mount`), not with whole pages, once **all** of these hold:

1. Effect UI is published to npm with versions that track `effect`, so yazzy can pin it like its other Effect packages.
2. It can render a trusted, already-sanitized HTML string on the server, or yazzy no longer needs to.
3. Its smallest hydrated island costs well under 20 kB gzip, or a planned feature needs enough client state to pay for the runtime. Re-measure with the spike's commands.

The README's to-do items are the likely trigger for condition 3:

- **Reader preferences and custom themes** are CSS variables plus storage. They stay small without a framework, and would cost the runtime with one.
- **Local history** is the best fit. If it lives in the browser rather than in yazzy's SQLite, `BrowserRouter` and `QueryPersistence` already handle navigation state and cached queries.
- **A service worker for offline reading** gets nothing from Effect UI, which has no service-worker, precache or manifest support. It is the same work either way.

If local history is built as a client-heavy feature, re-run this evaluation then.

## Consequences

- Views stay on hono/jsx, with the contract suite pinning their output, and client script stays hand-written and small.
- Nothing is added to `package.json`, so no snapshot dependency enters the image.
- A future island needs no server changes: `HtmlServer.renderToHtml` and `layerHttp` fit the existing `HttpRouter`.
