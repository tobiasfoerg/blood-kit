# Moving Workers to Bloods

The cutover is pending. Keep existing pins until a reviewed Bloods revision
containing the SDK is available. The [original repository](https://github.com/tobiasfoerg/workers-blood)
retains its source history, issues and pull requests.

| Former Workers path | Bloods path |
| --- | --- |
| `worker/` | `workers/pkg/worker/` |
| `worker_build/` | `workers/pkg/worker_build/` |
| `examples/` | `workers/examples/` |
| `pkg/web_sys/tests/`, `pkg/web_sys/fixtures/` | `workers/tests/`, `workers/fixtures/` |
| `bench/`, `pkg/web_sys/bench/` | `workers/bench/`, `workers/bench/fixture/` |
| Git dependencies on Web and router | Workspace members `pkg/web/web_sys/` and `pkg/web/router/` |

## Move an app

Follow the [external app example](EXTERNAL.md). Pin `workers/pkg/worker`
to a full Bloods commit with `caps: []` and explicitly set `src: "src"`.
Blood resolves `web_sys` and `router` from the same commit. If the app imports
either directly, pin its path to that revision too. Regenerate and review
the app's lock, then run `blood pkg fetch` on fresh machines.

Use the matching checkout's `workers/tools/build-external.mjs` from the app
directory. Blood 0.0.30 reserves `std.sys.Host` for project code, so keep
`worker_build` out of the app's dependency list. For a workspace app, use
the [builder](pkg/worker_build/README.md) directly. Review generated bindings
and callback signatures before adopting the six changes below.

Inside Bloods, run [workspace checks](../README.md#check-bloods) from the
root with Blood 0.0.30 and the shared `package.lock`. Use Node 24 and pnpm
12.5.1 with the root `pnpm-lock.yaml`. Run SDK commands from [workers/](README.md).

## Provenance

The [MIT-licensed](LICENSE) import starts at [Workers #129](https://github.com/tobiasfoerg/workers-blood/pull/129)
(`87e1b8f164071b2212c50b2d3786b3cfdecee100`, [#105](https://github.com/tobiasfoerg/workers-blood/issues/105)).
The following changes by Tobias Foerg were stacked through
[`080fab14d8321231d25f072d3da27a8e1ec385b3`](https://github.com/tobiasfoerg/workers-blood/commit/080fab14d8321231d25f072d3da27a8e1ec385b3).
All issue and PR numbers in this table belong to `workers-blood`.

| Feature | Source PR | Original issue | Head |
| --- | --- | --- | --- |
| Send Email | [#130](https://github.com/tobiasfoerg/workers-blood/pull/130) | [#106](https://github.com/tobiasfoerg/workers-blood/issues/106) | `c57b158` |
| Binary queues and metrics | [#131](https://github.com/tobiasfoerg/workers-blood/pull/131) | [#107](https://github.com/tobiasfoerg/workers-blood/issues/107) | `5755567` |
| Workers AI and Vectorize | [#132](https://github.com/tobiasfoerg/workers-blood/pull/132) | [#108](https://github.com/tobiasfoerg/workers-blood/issues/108) | `575175b` |
| Hyperdrive | [#133](https://github.com/tobiasfoerg/workers-blood/pull/133) | [#109](https://github.com/tobiasfoerg/workers-blood/issues/109) | `3178232` |
| Dynamic dispatch | [#134](https://github.com/tobiasfoerg/workers-blood/pull/134) | [#110](https://github.com/tobiasfoerg/workers-blood/issues/110) | `ea70d72` |
| Workflows | [#135](https://github.com/tobiasfoerg/workers-blood/pull/135) | [#111](https://github.com/tobiasfoerg/workers-blood/issues/111) | `080fab1` |

Preserve the original discussions about [hosted verification](https://github.com/tobiasfoerg/workers-blood/issues/112),
[performance budgets](https://github.com/tobiasfoerg/workers-blood/issues/113)
and [releases](https://github.com/tobiasfoerg/workers-blood/issues/114).

## Historical pointer for maintainers

After cutover approval and verification on Bloods main, the following text
can go in the original repository's README:

> The Workers SDK moved to [Bloods](https://github.com/tobiasfoerg/bloods/tree/main/workers).
> Follow the [migration guide](https://github.com/tobiasfoerg/bloods/blob/main/workers/MIGRATION.md)
> and open new issues and pull requests in [Bloods](https://github.com/tobiasfoerg/bloods).
> This repository preserves the original implementation and discussions.
