# Memory and latency

`bun run measure` (`scripts/measure.ts`) runs the production build the way the Dockerfile does: `bun --smol` with `BUN_JSC_forceGCSlowPaths=1`. It clips local fixture pages of about 60 KB of HTML each, so no network is needed. Numbers are for comparing builds on the same machine. Fly's VM has 1 GB of memory.

Every table before step 9 holds the median of three runs on a 12-thread x86-64 Linux workstation, with 200 uncached clips, 300 cached clips and 30 OG images. Step 9 ran on Fly instead, and step 10 says how its numbers were taken.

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

**Superseded by steps 9 and 10.** Step 9 brought native resvg back, and step 10 replaced satori and both resvg builds with Takumi. This section records why wasm replaced native resvg at the time.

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

## Step 7: own HTTP server, no Astro (commit 28e1aa5)

Same machine and settings as step 2, medians of three runs. Bun ran `bun --smol dist/main.bun.js`, Node 24.22.2 ran `node dist/main.node.js`, once with V8's defaults and once with `--max-old-space-size=256`.

| Metric                             | Bun `--smol` | Node    | Node, 256 MB heap |
| :--------------------------------- | :----------- | :------ | :---------------- |
| Startup to first answer            | 383 ms       | 867 ms  | 879 ms            |
| Idle RSS after startup             | 107 MB       | 184 MB  | 175 MB            |
| Peak RSS during 200 uncached clips | 285 MB       | 548 MB  | 365 MB            |
| RSS right after the clips          | 261 MB       | 480 MB  | 353 MB            |
| RSS 5 s later                      | 144 MB       | 464 MB  | 354 MB            |
| Uncached clip, mean                | 36 ms        | 45 ms   | 45 ms             |
| Cached clip, p50                   | 9.9 ms       | 12.6 ms | 12.5 ms           |
| Cached clip, p95                   | 12.1 ms      | 19.5 ms | 19.8 ms           |
| First OG image                     | 89 ms        | 108 ms  | 101 ms            |
| OG image, p50                      | 32 ms        | 27 ms   | 28 ms             |
| OG image, p95                      | 41 ms        | 38 ms   | 34 ms             |
| RSS after the OG images            | 227 MB       | 550 MB  | 395 MB            |

**The container keeps running Bun**, as step 2 chose. It starts in less than half Node's time, serves cached clips about a fifth faster, and uses less memory at every point; Node with V8's defaults still holds 550 MB after the OG images, over half of Fly's 1 GB. Node renders OG images a few milliseconds faster, which doesn't change the choice.

Against step 2 on Bun, peak RSS fell from 319 MB to 285 MB and settled RSS from 181 MB to 144 MB, below the Astro baseline's 172 MB. Idle RSS rose from 92 MB to 107 MB. Every service is built before the first answer, and since step 2 they include step 4's wasm renderer and its fonts, which added 9 MB of idle RSS when step 4 measured them. Startup to first answer, which always included opening the database, went from 412 ms to 383 ms.

The image built from the `Dockerfile` went from 696 MB (commit c3c77fc, the last with Astro) to 397 MB: it no longer installs build tools, and it carries production dependencies only. Each server bundle in `dist/` is about 160 KB.

## Step 9: on Fly, against main

Two temporary apps ran side by side on shared-cpu-1x Machines with 1 GB in `sjc`: main's image (Astro, commit 719a486) and this branch deployed to the temporary `fly-ab-branch-tmp` stage (`fly` is production). Both clipped the same 60 random Wikipedia articles per run, uncached and then cached, then rendered 60 OG images, at the same time, from one client. Each Machine had a full CPU burst balance at the start. Memory is the bun process's RSS, sampled every second inside the Machine.

| Concurrency 1      | main           | branch         |
| :----------------- | :------------- | :------------- |
| Uncached p50 / p95 | 529 / 2,123 ms | 503 / 1,230 ms |
| Cached p50 / p95   | 38 / 99 ms     | 34 / 67 ms     |
| OG p50 / p95       | 67 / 117 ms    | 67 / 108 ms    |
| Peak RSS           | 354 MB         | 350 MB         |

| Concurrency 4                  | main                | branch               |
| :----------------------------- | :------------------ | :------------------- |
| Uncached p50 / p95             | 1,260 / 3,168 ms    | 1,072 / 2,832 ms     |
| Cached p50 / p95, 4 runs       | 48–51 / 117–151 ms  | 35–47 / 89–196 ms    |
| OG p50 / p95, 6 runs           | 98–117 / 139–184 ms | 112–130 / 171–208 ms |
| OG time inside the server, p50 | 22.3 ms             | 26.5 ms              |
| Peak RSS                       | 457 MB              | 547 MB               |
| RSS 60 s after the load        | 324 MB              | 291 MB               |

**Bun now renders OG images with native resvg** (superseded by step 10). An earlier round on wasm had the branch's OG images 20–30% slower under load. `SvgRasterizer.native` loads `@resvg/resvg-js` with the system-font scan off (step 4) and falls back to wasm when its binary doesn't load. Node keeps wasm. Locally, on an i7-8700K, `bun run measure`'s `/api/og` p50 end to end (HTTP included) was 20.6 ms with native resvg against 33.5 ms with wasm.

The branch's remaining 4 ms per OG image is the host, not the code. main's Machine landed on a 2.5 GHz EPYC and the branch's on a 2.0 GHz one, and the gap scales with that clock. On one machine, main's render code and the branch's take 38.4 and 39.3 ms at p50. Cached clips are faster on the branch even on the slower host (2.9 against 7.1 ms inside the server).

The branch's peak RSS at concurrency 4 was 90 MB (20%) higher in this round, and its Machine's total memory peaked 50 MB higher in an earlier one. Both stay under 60% of the Machine's 1 GB, and the branch settles lower afterwards. Peaks under concurrent load depend on when the garbage collector runs; locally (step 7) the branch's peak was within 4% of the Astro baseline's.

**Sustained load throttles both.** A shared-cpu-1x Machine bursts on a balance of about 5,000 and is throttled once that runs out. Rounds of load back to back drained both balances, after which uncached p50 at concurrency 4 rose past 15 s on both apps. Comparisons only mean something when both Machines start with a similar balance (`fly_instance_cpu_balance` in Fly's Prometheus).

## Step 10: Takumi for Open Graph images

`/api/og` now renders with Takumi: the native `@takumi-rs/core` binding by default, and `@takumi-rs/wasm` when the native binding cannot load. Satori, `@resvg/resvg-js` and `@resvg/resvg-wasm` are gone, on Bun and Node alike.

Measured on one Fly `shared-cpu-1x` Machine with 1 GB in `sjc` (AMD EPYC at 2.5 GHz), three repeats, with the renderer switched by env on the same image and the same load:

| Metric                             | Takumi native | satori + native resvg |
| :--------------------------------- | ------------: | --------------------: |
| OG render in the server, p50 at c1 |        7.4 ms |               31.0 ms |
| OG render in the server, p50 at c4 |       17.8 ms |               32.3 ms |
| RSS after a mixed load             |        140 MB |                344 MB |
| PNG for the same article           |        7.1 KB |               19.1 KB |

Takumi's wasm build takes 13.6 ms p50, so it also beats satori plus native resvg and is a good fallback when the native binding is missing. On real articles the pixels differ by 0.07–1.9%, from antialiasing; Takumi also orders right-to-left words correctly where satori did not. Locally, on an i7-8700K, the same comparison picked Takumi for the same reasons.

The container image is 3.7 MB smaller with only Takumi than with satori and both resvg builds, even though it now carries Takumi's native binding and its wasm.
