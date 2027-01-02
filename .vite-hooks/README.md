# Bloods development hooks

Run `pnpm install` at the repository root with Node 24 and pnpm 12.5.1. The
prepare step sets this checkout's Git hooks path to `.vite-hooks`. Run
`pnpm run prepare` to reconnect hooks after an install that skipped scripts.
If you already have executable hooks, integrate the two entry points manually.

`pnpm run check:tooling` runs the same formatting and lint checks as CI.
`pnpm run format` writes formatting changes. The pre-commit hook uses
`vp staged` in check-only mode. Fix any reported files and stage only the
hunks you want. The commit message must follow Conventional Commits, for
example `fix(glass): restore keyboard focus`.

Run `blood pkg fetch` before staging Blood changes. The hook runs Blood
0.0.30 check and lint offline against staged source paths. Manifest changes
trigger workspace checks. Keep running the [full native checks](../README.md#check-bloods)
separately. Native packages require neither Node nor pnpm at runtime. Check generated
Web bindings with `node pkg/web/tools/webidl/generate.mjs --check` and run the
generator tests with `node pkg/web/tools/webidl/fixtures.mjs` from the checkout root.
