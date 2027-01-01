# Portable web API microbenchmarks

Dev-only [Deltick](https://github.com/tobiasfoerg/deltick) `0.1.1` suite for the
portable `web_sys` package. It stages the package's
`package.blood` and `src/` into an isolated temporary workspace, builds a
release host executable with Blood `0.0.30`, and runs checked native fixtures.
It is not a package dependency, a consumer build step, or a CI gate.

## Prerequisites

- Blood `0.0.30` on `PATH`, or set `BLOOD_BIN` to that compiler. The generated
  workspace pins `toolchain: "0.0.30"` and the runner rejects any other version.
- Node 24, Git, tar and curl. No Bun, Python or Ruby is used.
- Unix host (Deltick targets 64-bit macOS and Linux; verified here on Apple Silicon
  macOS with Blood `0.0.30`).

## Commands

Run from `pkg/web_sys`:

```sh
# Compile, verify the exact registration IDs, and validate one sample per case.
node bench/run.mjs --check

# Compile and run all five cases with Deltick defaults (1 warmup, 6 repeats).
node bench/run.mjs

# Forward Deltick options for a longer or focused run.
node bench/run.mjs --repeats 8 --filter native/url --json
node bench/run.mjs --warmup 2 --repeats 8 --markdown
```

`bench/run.mjs` prints only the suite output on stdout, so `--json`, `--markdown`
and `--junit` reports can be redirected. Build and regression diagnostics go to
stderr. There is no performance threshold; inspect `ok`, `error`, `warnings`,
`failed_samples`, `excluded_rounds` and each observation's `sample.error`.

## Deltick source pin and offline use

The portable package has no dependency on Deltick.
The runner sources Deltick's `lib` directory from the public commit pinned in
[`pin.mjs`](pin.mjs) (`8349a1b77f47c79e37afe151a41303b856ecf0bf`, tag `v0.1.1`,
tool `deltick/0.1.1`).

By default it downloads the codeload commit archive over HTTPS, verifies the
SHA-256 of the compressed archive (`84c5a8ab96f85a98d583908cfe848ecce25c9f8cfe922ae62c0ec3dd0f16ab09`)
before extraction, extracts only `lib`, and checks the staged manifest and tool
identity.

For offline use, point `DELTICK_DIR` at a local Git checkout that contains the
pinned commit (for example the adjacent checkout):

```sh
DELTICK_DIR=../deltick node bench/run.mjs --check
```

The runner verifies the exact commit with `git --no-replace-objects`, archives
only that commit's `lib` tree, and ignores working-tree edits. As in the Workers
benchmarks, `DELTICK_DIR` is ignored when `GITHUB_ACTIONS=true`.

## Isolated workspace

Each invocation creates a temporary directory under the OS temporary directory
and removes it on exit. It contains:

- `lib/` — Deltick `v0.1.1` from the verified pin.
- `web_sys/` — a copy of the package's `package.blood` and `src/`.
- `suite/` — [`suite/package.blood.in`](suite/package.blood.in) and
  [`suite/src/main.blood`](suite/src/main.blood).
- `workspace.blood` — toolchain `0.0.30`, members `lib`, `web_sys`, `suite`.

The runner builds `web_sys_bench.main` with `--release`, then runs the compiled
suite. The benchmark always measures the current repository `web_sys` sources
(including uncommitted edits). On stderr it reports the Blood version, Deltick
tool/commit and staging source, and a SHA-256 fingerprint of the copied
`package.blood` plus `src/` files.

The package sources were seeded from workers-blood commit
`5b845180aa603c6c25c6df4f0d20e7a52721e911` (`pkg/web_sys/src` and
`pkg/web_sys/package.blood`, since renamed to `web_sys`). The benchmark binds only to
the public portable `web_sys` API, not to Workers host adapters.

## Cases

All cases use typed Deltick fixtures with a fixed batch of 128 operations.
Setup, result hashing, validation and teardown stay outside the timed loop.
Every result is validated against an exact expected value; a mismatch fails the
sample and the report.

| ID | Portable API measured | Validation |
|---|---|---|
| `native/headers/init-entries` | `Headers.new` on mixed-case names, whitespace and duplicate values, then sorted/combined `entries()` with separate `Set-Cookie` lines | Exact entry list |
| `native/text-decoder/utf8` | `TextDecoder.new("utf-8").decode` on a BOM, multi-byte UTF-8 and malformed/truncated sequences | Exact replacement-character string |
| `native/url/idna-canonicalize` | `URL.parse` on an international authority, escaped path and query serialization | Exact canonical `href` |
| `native/url-search-params/append-encode` | `URLSearchParams.new`, `append` and form `to_string()` encoding | Exact form-encoded output |
| `native/url-search-params/parse-serialize` | `URLSearchParams.new` query parsing and form `to_string()` serialization | Exact serialized query |

`--check` runs `check --json` and asserts the exact five IDs in order, then runs
one `--warmup 0 --repeats 1` sample and validates `tool`, `ok`, zero failed
samples, zero errors and the 128-operation count for each case.

## Limits

- These are single-threaded native microbenchmarks on the host, not Wasm,
  Wrangler, Workers runtime or HTTP throughput measurements.
- There is no baseline file, regression gate, budget, RSS probe or stream/network
  workload. Use Deltick CLI flags such as `--baseline`, `--save-baseline` and
  `--max-regression-pct` explicitly if a local comparison is useful.
- Fixture benchmarks include loop, barrier, result storage and harness overhead;
  compare values only within the same compiler, Deltick pin, host and load.
- Deltick reports host load warnings. Timings are sensitive to background work
  on a shared machine.
