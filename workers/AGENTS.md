# Workers SDK

## Commits

- Use Conventional Commits for commits and the final squash title, e.g. `perf(headers): avoid copying values`. Validate the exact title from the Bloods root with `printf '%s\n' "$title" | pnpm exec commitlint` before merging.

## Verification

- From the Bloods root: `pnpm install --frozen-lockfile`, `blood pkg fetch`, `blood check --frozen`, `blood lint`, `blood test`. Blood is pinned to `0.0.30` in the root `workspace.blood` and the builder's staged workspace; keep both pins identical.
- Use only the active checkout's Blood pin for tests, verification and benchmarks, including older PRs and main. Align both pins in disposable inputs before running Blood. Report pin-only adjustments explicitly.
- Keep SDK tests and fixtures in `workers/tests` and `workers/fixtures`; portable `web_sys` and `router` stay in the root `pkg/web/` workspace. Run SDK test scripts from `workers/` as `node tests/NAME.mjs`. The [IDNA supplement](WEB.md#standards-and-verification) runs separately in a disposable copy.
- Build an example from its directory with `blood run worker_build -- <namespace>.<handler>` and the flags in its package `build` script; for example `blood run worker_build -- r2_demo.fetch --stream --tracing --typed` from `workers/examples/r2`. Each example selects its own handler, streaming, tracing and typed-binding flags. `blood check` alone misses generated adapters.
- Verify runtime bindings through the local Wrangler examples. REST, CLI and fixture results don't establish binding coverage. For D1, run `pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18935 --inspector-port 18936` from `workers/examples/d1`, then `curl -X POST http://127.0.0.1:18935/d1/init`. Keep the local placeholder IDs.
- The [proxy](examples/proxy/README.md) hardcodes the basic Worker at `127.0.0.1:18929`. Run both with distinct inspector ports. Wrangler can retain cached responses across restarts.

## Build and runtime boundaries

- Change portable Web semantics in the root `pkg/web/web_sys` or `pkg/web/router` packages. Workers policy belongs in `worker`. For example, `worker.Response.json` preserves exact `std.Json` bytes via `json_server`; portable `web_sys.Response.json` uses JavaScript number formatting.
- `workers/pkg/worker_build/src/bundle.blood` stages the consumer, `worker` from `workers/pkg/worker`, `web_sys` and `router` from the root `pkg/web/` directories, and a generated entry in a temporary workspace. It copies no lockfile and uses no package cache. Extra workspace dependencies aren't copied automatically. Edit the `.blood.in` templates and builder sources; `workers/examples/*/build/` is disposable.
- Keep binding APIs and routing in Blood. Confine host glue to `workers/pkg/worker_build/entrypoint.mjs` and closed, generated binding/method cases. Don't add JS/TS helpers or arbitrary host dispatch.
- Async operations return `Step` and continue in `<handler>_resume`. Only owned JSON state crosses the wait (64 KiB); reacquire handles from `ctx.env()` on resume. Never suspend the shared Wasm stack or replay the handler.

## Generated bindings

- KV, R2 and D1 builds use `--typed`. From the example directory, run `blood run worker_build -- types` to regenerate the versioned `src/ext/bindings.blood`; append `--check` to detect drift. Keep aliases beside Wrangler config. Use the same `--config` and `--env` for generation and build.
- Missing accessors can prevent `blood run` from loading the workspace. Build a standalone `worker_build` from a matching Bloods checkout first, then run `worker_build types` in the affected app. See [bootstrap and migration](pkg/worker_build/README.md#bootstrap-and-migration).
