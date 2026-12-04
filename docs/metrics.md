# Memory and latency

`bun run measure` (`scripts/measure.ts`) runs the production build the way the Dockerfile does: `bun --smol` with `BUN_JSC_forceGCSlowPaths=1`. It clips local fixture pages of about 60 KB of HTML each, so no network is needed. Numbers are for comparing builds on the same machine. Fly's VM has 1 GB of memory.

Each table holds the median of three runs on a 12-thread x86-64 Linux workstation, with 200 uncached clips, 300 cached clips and 30 OG images.

## Baseline: before the Effect migration (Astro 6, Bun 1.4.5, commit 14dea80)

| Metric                                  | Value    |
| :-------------------------------------- | :------- |
| Idle RSS after startup                  | 56 MB    |
| Peak RSS during 200 uncached clips      | 275 MB   |
| RSS right after the clips               | 249 MB   |
| RSS 5 s later                           | 172 MB   |
| Uncached clip, mean                     | 37 ms    |
| Cached clip, p50                        | 7.5 ms   |
| Cached clip, p95                        | 10.3 ms  |
| First OG image (includes font download) | 2,505 ms |
| OG image, p50                           | 2,292 ms |
| OG image, p95                           | 2,363 ms |
| RSS after the OG images                 | 237 MB   |

## Step 2: libSQL and effect/sql, Bun against Node (commit 5472752)

Startup is the time from spawning the server to its first answered request, which opens and migrates the database. Node 24.22.3 ran `node dist/server/entry.mjs`, once with V8's defaults and once with `--max-old-space-size=256`.

| Metric                             | Bun `--smol` | Node     | Node, 256 MB heap |
| :--------------------------------- | :----------- | :------- | :---------------- |
| Startup to first answer            | 412 ms       | 737 ms   | 728 ms            |
| Idle RSS after startup             | 92 MB        | 178 MB   | 153 MB            |
| Peak RSS during 200 uncached clips | 319 MB       | 707 MB   | 371 MB            |
| RSS right after the clips          | 298 MB       | 707 MB   | 366 MB            |
| RSS 5 s later                      | 181 MB       | 707 MB   | 362 MB            |
| Uncached clip, mean                | 39 ms        | 49 ms    | 50 ms             |
| Cached clip, p50                   | 9.1 ms       | 12.5 ms  | 13.0 ms           |
| Cached clip, p95                   | 12.0 ms      | 19.7 ms  | 24.2 ms           |
| First OG image                     | 2,504 ms     | 2,602 ms | 2,483 ms          |
| OG image, p50                      | 2,268 ms     | 2,285 ms | 2,307 ms          |
| OG image, p95                      | 2,403 ms     | 2,417 ms | 2,359 ms          |
| RSS after the OG images            | 271 MB       | 830 MB   | 479 MB            |

**The container keeps running Bun.** It starts in about half the time and uses less memory at every point. Node with V8's defaults never returns memory and reaches 830 MB, too close to Fly's 1 GB; capping its heap helps but still leaves it above Bun. Step 7 re-measures and confirms this.

Against the baseline, Bun's idle RSS rose from 56 MB to 92 MB and its peak from 275 MB to 319 MB, from loading Effect and the libSQL native client. Cached clips went from 7.5 ms to 9.1 ms at p50. Memory settles back to about the same level (172 MB then, 181 MB now).

## Step 4: bundled fonts and wasm resvg

`/api/og` now reads two committed TTFs at layer build and renders with
`@resvg/resvg-wasm` instead of `@resvg/resvg-js`. The fonts are no longer
downloaded, so the first image no longer pays for jsDelivr.

Before choosing, both renderers were measured through `bun run measure
--clips 50 --cached 50 --og 30`, three runs each, on Bun and on Node (`--cmd
"node dist/server/entry.mjs"`). Medians:

| Runtime | Renderer | First OG image |   OG p50 |   OG p95 | RSS after OG | Idle RSS |
| :------ | :------- | -------------: | -------: | -------: | -----------: | -------: |
| Bun     | native   |       2,361 ms | 2,277 ms | 2,420 ms |       272 MB |   114 MB |
| Bun     | wasm     |         120 ms |    38 ms |    56 ms |       281 MB |   123 MB |
| Node    | native   |       2,355 ms | 2,316 ms | 2,388 ms |       308 MB |   193 MB |
| Node    | wasm     |          95 ms |    28 ms |    32 ms |       548 MB |   197 MB |

**The 2.3 s was not rendering.** Timing the steps separately gives satori
6–44 ms and resvg's `render()` about 20 ms. Almost all of the time sat in the
native `Resvg` constructor, which by default scans and parses every system
font (`loadSystemFonts: true`) for each instance. Satori already turns text
into paths, so that scan buys nothing: a native resvg constructed with
`font: { loadSystemFonts: false }` produces a byte-identical PNG (same
SHA-256), rendering in about 20 ms against wasm's 72 ms.

So the 60x gap in the table is the font scan, not native against wasm: with
the scan off, native would be a few tens of milliseconds faster per image.
**Wasm is kept anyway**, as the ADR prefers when it measures acceptable. At a 38 ms
p50 it is fast enough, it needs no per-platform binary, and it doesn't rule
out Workers. Wasm never scans system fonts, so no setting is needed. On Bun, the
container runtime, its memory after the images is within 3% of native (281 vs
272 MB). Node holds more wasm memory (548 vs 308 MB). The native dependency is
removed.
