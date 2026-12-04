# Memory and latency

`bun run measure` (`scripts/measure.ts`) runs the production build the way the Dockerfile does: `bun --smol` with `BUN_JSC_forceGCSlowPaths=1`. It clips local fixture pages of about 60 KB of HTML each, so no network is needed except for `/api/og`'s fonts until they are bundled. Numbers are for comparing builds on the same machine. Fly's VM has 1 GB of memory.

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
