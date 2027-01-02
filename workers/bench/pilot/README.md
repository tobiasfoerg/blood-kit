# Local Deltick suite

Create fresh baselines for [Deltick v0.1.1](https://github.com/tobiasfoerg/deltick/releases/tag/v0.1.1). Keep older reports separate.

Use the [benchmark prerequisites](../README.md#setup). Run `pnpm install --frozen-lockfile` from the repository root, then run these commands from `workers/`:

```sh
node --test tests/benchmark-{report,deltick}.mjs
pnpm bench:check
pnpm bench
BENCH_BASE=origin/main pnpm bench:pr
```

The package scripts call `node bench/run.mjs` with the corresponding mode; use `node bench/run.mjs check`, `compare`, `pr`, `deltick` or `report` directly if preferred.

The runner downloads [Deltick](https://github.com/tobiasfoerg/deltick) at the [pinned revision](../deltick-pin.mjs), verifies the archive SHA-256 and extracts only `lib` into a temporary workspace. `BLOOD_BIN` optionally selects an absolute path to Blood 0.0.30 with its matching standard library. The runner compiles [the typed suite](src/main.blood) as a release host executable with the shared `pkg/web_sys` beside the driver (the trusted base checkout in CI), separately from the Wasm builds. The pilot manifest depends only on Deltick and that shared `web_sys` package; the new layout has no SDK Git dependencies. `check --json` must list the native case and all 24 HTTP cases in the same order as the Node fixture. The wire test uses a local Node responder to verify keys, lane scheduling and validation failures before running real Workers.

| Command                | Work                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bench:check`          | Build and preflight Blood, Rust and TypeScript. Run a single load on each side per selected comparison (default `get-64-c8`).                                             |
| `bench`                | Pair Blood separately with Rust and TypeScript, reversing control order between cases.                                                                                    |
| `bench:pr`             | Pair a Git base with the local Workers files or `BENCH_HEAD` using the active compiler and fixture. Stage only the four package roots. No Rust tools needed. Legacy pre-cutover commits are local-only via `BENCH_BASE=<legacy SHA> node bench/run.mjs pr`; the legacy Git lock is verified and there is no hosted legacy mode. |
| `bench:deltick`        | Require Deltick. Run native `URLSearchParams` parse + serialization and compare TypeScript with Blood. No Rust tools needed.                                             |
| `bench:deltick:report` | Run one HTTP suite, optionally save or compare a baseline, apply limits and render Markdown or JUnit. No Rust tools needed.                                              |

`BENCH_PORT` selects the first loopback port (19700 by default); each server uses two. `BENCH_CASES` selects comma-separated HTTP IDs. Deltick comparisons accept even `BENCH_PAIRS` from 2 to 1000 (default 8). `BENCH_CASE_TIMEOUT_MS` optionally caps each comparison. The CLI has a 30-second limit per HTTP sample including readiness and warmup. The runner starts local Wrangler with independently cloned KV seeds, checks all routes and limits with Node and stops the server groups on exit.

Every benchmark requires Deltick. To use a local Git checkout without a download:

```sh
# Use the pinned Git object without downloading it. Working edits are ignored.
DELTICK_DIR=/path/to/deltick pnpm bench:check
```

GitHub Actions ignores `DELTICK_DIR`. Invalid configuration or failed validation stops the run.

## Local reports and optional limits

Run all 24 HTTP cases together, or select exactly one with `BENCH_CASES`. The report command defaults to 12 repeats. It uses one CLI invocation so any adjustment for multiple comparisons covers that invocation's selected cases. Other commands still run each case separately. `BENCH_CASE_TIMEOUT_MS` does not apply to a grouped report; leave it unset.

```sh
# Paired: TypeScript base and Blood head. Keep JSON and render both formats.
pnpm bench:deltick:report -- --markdown --junit

# Independent: save one Blood run, then compare another on the same port.
BENCH_CASES=json-c8 pnpm bench:deltick:report -- --save-baseline bench/out/reference.json
BENCH_CASES=json-c8 pnpm bench:deltick:report -- --baseline bench/out/reference.json --markdown

# Opt in to a relative regression gate on the independent comparison.
BENCH_CASES=json-c8 pnpm bench:deltick:report -- --baseline bench/out/reference.json --max-regression-pct 5
```

Each invocation creates `bench/out/report-*/report.json`. `--markdown` and `--junit` render `report.md` and `report.xml` from those same observations, including failed gates. The command exits unsuccessfully on invalid input, workload failure or a failed gate. Read `warnings`, `gate_errors`, `environment` and each case's `failed_samples`. Check the CLI diagnostic if it rejects an input before producing JSON. No extra RSS probe runs in this mode.

Use a new baseline filename. Keep the same library revision, cases, endpoints, batch sizes and measurement conditions. A saved baseline and a later run are independent samples; they cannot supply paired deltas. A live TypeScript vs Blood comparison alternates sides within each round. `--max-regression-pct` takes an integer from 0 to 10000 and requires comparison evidence. No regression gate is on by default. Missing, malformed or incompatible baselines and insufficient evidence for a requested bound must be investigated before drawing conclusions.

`--budgets FILE` supplies optional per-case limits. The file names existing typed cases only. For example, to require completion p95 at most 20 ms and throughput at least 100 correct responses/s:

```json
[{ "id": "wrangler/json-c8", "max_p95_ns": 20000000, "min_correct_per_second": 100 }]
```

Each limit applies to every measured observation on both sides when paired. Zero disables that metric. Use a single-side run to enforce a limit on Blood alone.

## Reading results

The CLI compares external loopback authorities with `--warmup 0`. Each sample checks readiness on `/http`, warms its own connections with 16 unscored requests, then checks every measured response for HTTP 200, exact Content-Type and exact bytes. At concurrency 1, KV requests cycle through eight keys; at concurrency 8 each lane owns one key. Small loads use 72 or 128 measured requests respectively. The 2 MiB loads use 32 or 48. A failed side invalidates the comparison. No retries or pair trimming.

`bench/out/` contains the [usual paired summaries](../README.md#reading-results) and one raw `<control>-<case>.json` per timed comparison. Use only a successful run with `ok: true` and included observations. `sample.ns` measures the batch; `sample.latency_ns` holds individual request latencies. The adapter verifies counts, side order, throughput and nearest-rank p50/p95/p99 before writing the shared `summary.jsonl` metrics. A p99 with fewer than 100 requests is the slowest request. The shared summary uses median paired throughput changes and observed ranges. The CLI's own batch-time comparisons are separate.

Deltick measures through buffering, HTTP framing and validation. Stream measurements cover the whole response. Compare results only across runs with matching transport settings.

`ttfb_p50_ns`, `ttfb_p95_ns` and `ttfb_p99_ns` measure time to first byte; null means unavailable. `p50_ns`, `p95_ns` and `p99_ns` measure completion, including body validation. A difference between percentiles cannot establish an individual request's transfer time.

`sample.connections` and `sample.reused_requests` describe measured connection use. `client_cpu_us` measures client CPU and `client_peak_bytes` is a process lifetime peak. External server metrics of `-1` mean unavailable. The separate `rss-kib.jsonl` probe samples the KV-owning workerd during a Deltick 2 MiB GET burst, including client startup and warmup. It cannot attribute per-request allocations. `native.json` covers eight batches of 128 validated operations after one warmup; native heap counters cover the timed thread only.
