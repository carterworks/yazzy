# Agent notes for yazzy

- Run Bun, tests and `bun run check` inside `nix develop`. The tests need Bun 1.4 or newer, and the dev shell pins it from the `Dockerfile`.
- Use `podman`, not docker. It is in the dev shell.
- `bun run check` runs tsc, the Effect language service (its warnings fail the check), oxlint and oxfmt, and so does the lefthook pre-commit hook. Never commit with `--no-verify`.
- `src/tsconfig.json` holds the app to stricter Effect rules than the root `tsconfig.json`, which covers tests and scripts. A file must belong to only one of them: the Effect CLI crashes when they overlap.
- User-facing behavior is pinned by the contract suite in `test/contract/` (see “Contract tests” in `README.md`). Any change to server internals must pass both:
  - `bun run test:contract`
  - `bun run test:contract:container`

  If you change user-facing behavior on purpose, change the contract test in the same commit and say why in the commit message.

- Contract tests drive the app only over HTTP, its stdout JSON lines and its SQLite file. Never import app code into them. Assert on meaning (statuses, headers, parsed elements, decoded payloads, log fields), not on snapshots or CSS classes.
- Contract tests must not depend on the web framework, so it can be swapped without touching them, as Astro was. That rules out `_astro/` paths, `/_server-islands/` URLs, `astro-*` markup, the startup banner and Astro route patterns. For anything a page loads after its first response, use `app.render(path)`, which returns the DOM after headless Chromium has run the page's scripts.
- Contract test files share one app and one database, and run in any order. Give each file its own fixture path prefix. Compare counts before and after; never assume absolute counts.
- Architecture direction and the migration plan are in `docs/adr/0001-effect-and-alchemy.md`.
