# Compatibility policy

Pin the SDK and `worker_build` to the same Git revision. Use the
[feature matrix](README.md#feature-matrix) to check which operations that
revision implements. A partial feature has documented gaps; experimental
interfaces such as [streaming Tail](examples/events/tail.md#streaming) can
change with the runtime.

## What to pin

Each SDK revision supports one Blood version. A compiler upgrade replaces
the previous pin. Use the version in the checkout for builds and tests.

| Layer            | Current baseline                                                                                                                       | What it controls                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Blood            | **0.0.30** in [the workspace](workspace.blood) and [the builder](worker_build/src/bundle.blood)                                        | The compiler and standard library used for the app and the temporary Wasm workspace. Keep both pins identical.           |
| Local tools      | [pnpm 10.34.7 and Vite+ 1.12.0](package.json), [Wrangler 4.177.0](examples/basic/package.json), [workerd 1.20261217.1](pnpm-lock.yaml) | The example build and local runtime. Use `pnpm install --frozen-lockfile` and the workspace tools.                       |
| Workers behavior | The [examples](examples/basic/wrangler.jsonc) request `2026-12-29` with no explicit compatibility flags.                               | Each application selects its own `compatibility_date` and `compatibility_flags`. Review them for the target environment. |

The locked workerd binary reports `2026-12-17`. The [direct workerd test](pkg/web_sys/tests/events-workerd.mjs)
uses that date. The examples request a later date. A local pass cannot
establish behavior introduced after the local runtime was built. Record
any fallback warning and the effective date when reporting a result.
Changing Wrangler alone leaves the application's requested date unchanged.

## Blood 0.0.30

Install the [official release](https://github.com/anomalyco/blood/releases/tag/v0.0.30)
and verify the archive against `SHA256SUMS.txt`. Keep the binary and its
`std-store` together. Non-Windows ARM64 requires Clang 18+ or Apple Clang
17+. Other targets retain the Clang 16+ minimum.

This checkout supports only Blood 0.0.30. Update the consuming workspace
pin and rebuild the builder, generated bindings and Wasm together. Check
`blood --version` in the workspace. If you set `BLOOD_BIN`, use the absolute
path to that same compiler. The builder checks it before generating bindings
or compiling a Worker.

Blood now hides implementations involving private traits across packages.
`worker.RequestInfo` and `worker.CacheKeyInput` are public, sealed input
traits so existing calls with strings, URLs and requests continue to work.
Applications do not need to implement them.

## What the tests cover

- [Portable Web APIs](pkg/web_sys/STANDARDS.md) and the router run in native
  Blood tests. Check the [outbound options table](pkg/web_sys/STANDARDS.md#outbound-requestinit-behavior)
  and [observed host inputs and migrations](pkg/web_sys/OUTBOUND.md) before
  relying on a request field during dispatch. Adapter checks are SDK-only
  verification; portable `web_sys` types and native tests stay independent of
  `worker`, `worker_build` and Cloudflare.
- The [correctness checks](.github/CORRECTNESS.md) build generated adapters.
  Test binding calls against local Wrangler resources using the example
  guides. Synthetic inputs can exercise failure handling but cannot confirm
  service behavior. Dynamic Dispatch uses generated namespace accessors and a
  closed selector; native and controlled adapter tests cover target/options
  bounds, missing targets, remote exceptions, limits, isolated invocation
  state and no fallback. Pinned Wrangler 4.177.0 refuses local dispatch
  namespace development, so hosted Workers for Platforms dispatch remains
  unverified here.
- [Workflows](examples/workflows/README.md) run against local Wrangler's
  simulated engine and KV persistence. The tests cover typed bindings,
  generated `WorkflowEntrypoint` execution, `step.do`/`step.sleep`, retries,
  limits, cancellation, failure and restart-from-step replay. Local Wrangler
  does not implement hosted placement, quotas, concurrency queues, retention,
  rollback handlers, event subscriptions, `ctx.exports` calls or automatic
  resumption of an in-flight sleeping run after a process stop. Hosted Workflow
  behavior and limits need separate verification.
- Keep hosted claims separate. For example, local tests cannot confirm D1
  replica consistency, email delivery, hosted Workflow behavior or trace
  sampling. Record the SDK revision, tools, date, flags and environment with
  any such verification.

## Upgrades and breaking changes

1. Review changes between the pinned revisions. Upgrade the SDK, builder
   and templates together. Rebuild `worker.wasm` and `entrypoint.mjs` as a
   pair. Mixing generated artifacts across revisions is unsupported.
2. From the app directory, regenerate [binding accessors](worker_build/README.md#generated-bindings)
   with `blood run worker_build -- types`. Review the diff, then run
   `blood run worker_build -- types --check --strict`. Use the same `--config`
   and `--env` for generation, checks and build. The target, effective date
   and flags contribute to the [drift marker](worker_build/src/bindings.blood).
3. Run [verification](README.md#verify) and exercise the affected example.
   When changing a date or flag, compare the old and new settings with the
   same toolchain. Document differences and any behavior still unverified.

For a compiler update, change both Blood pins, the CI toolchain downloads
and checksums, examples and setup instructions together. For a Wrangler
update, review the resolved workerd change in the lockfile. Keep runtime
behavior changes separate from tool updates so regressions can be isolated.

Mark breaking changes with `!` in the [commit and squash title](AGENTS.md).
Describe the old and new API, required regeneration and migration steps in
the PR and affected guide. For example, the [typed steps guide](worker/README.md#typed-steps)
explains moving from `CacheStep` to `Step<State>`. Pin a known working
revision until the app has migrated. The project makes no cross-revision
ABI or release schedule guarantee.
