# Local telemetry bindings

The [handler](src/main.blood) uses generated [binding
accessors](src/ext/bindings.blood) for deployment **Version Metadata**, **Rate
Limiting** and **Analytics Engine**. All three bindings run in local Wrangler
with local placeholder settings; no Cloudflare credentials or remote writes
are used.

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/telemetry` start Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18941 --inspector-port 18942
```

In another terminal:

```sh
BASE=http://127.0.0.1:18941
```

| Route                                              | Check                                                                                        | Expected                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `GET /metadata`                                    | reads `env.VERSION_METADATA().read()` from the `version_metadata` binding                    | `200` JSON with `id`, `tag`, `timestamp`         |
| `GET /context`                                     | reads the optional invocation context `ctx.version<str>()`                                   | `200 none` or the invocation value               |
| `GET /metadata/wrong`                              | selects the rate limiter via dynamic `worker.Env.version_metadata`                           | `409 wrong_binding`                              |
| `GET /metadata/missing`                            | selects an undeclared version metadata name                                                  | `404 missing_binding`                            |
| `GET /rate?key=K&delta=N`                          | checks `env.RATE_LIMITER().limit(RateLimitOptions)` and resumes with `worker.RateLimitEvent` | `200 allowed`, `429 denied` or an error category |
| `GET /rate/wrong`, `GET /rate/missing`             | selects the wrong family or an undeclared rate limiter                                       | `409 wrong_binding`, `404 missing_binding`       |
| `POST /analytics`                                  | writes a bounded data point with `env.ANALYTICS().write(...)`                                | `200 written`                                    |
| `POST /analytics/limit`                            | submits 21 blobs, exceeding the 20-blob point limit                                          | `413 limit_exceeded`                             |
| `POST /analytics/invalid`                          | submits a non-finite double                                                                  | `400 invalid`                                    |
| `POST /analytics/wrong`, `POST /analytics/missing` | selects the wrong family or an undeclared dataset                                            | `409 wrong_binding`, `404 missing_binding`       |

The Wrangler fixture uses a period of 10 seconds with a limit of 2 per key.
Keys are independent. A call with `delta=2` consumes two units and is allowed
when the preceding count is below the threshold; a denied call adds nothing.
Use a fresh key or wait for the next 10-second window when repeating:

```sh
curl -i "$BASE/metadata"
curl -i "$BASE/context"
curl -i "$BASE/rate?key=alice&delta=2"
curl -i "$BASE/rate?key=alice"
curl -i "$BASE/rate?key=alice"
curl -i "$BASE/rate?key=bob"
curl -i -X POST "$BASE/analytics"
curl -i -X POST "$BASE/analytics/limit"
```

## Local runtime support

| Binding                                        | Local Wrangler 4.177.0                                                                                                                                                                                                                      | Hosted behavior                                                                                                                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Version Metadata (`version_metadata`)          | **Supported locally.** Wrangler injects a synthetic object with a random UUID `id`, empty `tag` and startup ISO `timestamp`. Local-only; Wrangler rejects `remote`.                                                                         | A deployed Worker receives the actual version ID, tag and upload timestamp. Local values do not identify a deployment.                                                                                                                                       |
| Rate Limiting (`ratelimits`)                   | **Supported locally.** Local decisions use one process/namespace and support weighted `delta`. Config `scope: "global"` is accepted but ignored locally.                                                                                    | Counters are approximate per Cloudflare location, eventually consistent and shared by `namespace_id`. Global scope needs account access. Cross-location and background synchronization are hosted-only and unverified here.                                  |
| Analytics Engine (`analytics_engine_datasets`) | **Supported locally with a simulator.** Local `writeDataPoint` accepts the call and discards the point; there is no local dataset storage or query. SDK validation runs before the host call, so local limits and errors are deterministic. | Hosted Analytics Engine ingests points asynchronously and exposes them to SQL queries with three-month retention. Ingestion, sampling, querying and retention are hosted-only and unverified here. `remote: true` and remote dataset writes were not tested. |

`version_metadata` is deployment metadata, not invocation context. The existing
`worker.Context.version<T>()` reads an optional version supplied on the current
execution context (for example by a service or dynamic dispatch caller); the
`version_metadata` binding describes the deployed Worker version.

## Errors and limits

Version Metadata reads fail with `worker.VersionMetadataError`: `MissingBinding`,
`WrongBinding`, `Invalid`, `LimitExceeded` or `Unavailable`. They need
`worker.Environment` and never expose native error text.

Rate limit checks return `worker.RateLimitResult`: `.Allowed`, `.Denied` or
`.Error(worker.RateLimitError)` with `MissingBinding`, `WrongBinding`, `Invalid`,
`LimitExceeded`, `Scope` or `Unavailable`. `RateLimitOptions.delta` is a `u32`
defaulting to 1; zero is invalid. Keys are limited to 65,536 UTF-8 bytes in the
SDK. The SDK keeps host errors out of responses and logs.

Analytics Engine writes fail with `worker.AnalyticsError`: `MissingBinding`,
`WrongBinding`, `Invalid`, `LimitExceeded`, `Scope` or `Unavailable`. Each
`worker.AnalyticsDataPoint` is checked in Blood before the host call:

- at most 20 blobs, with at most 16,000 cumulative UTF-8 blob bytes;
- at most 20 finite `f64` doubles (NaN and infinities are `Invalid`);
- at most 1 index of at most 96 UTF-8 bytes;
- at most 250 successful writes per invocation.

Analytics Engine writes are not diagnostic logs. `std.Log` emits console or
structured log records; `AnalyticsEngine.write` sends a data point to the
configured dataset binding and does not log. No SDK diagnostic includes the
point, binding values, dataset name or native exception text.

## Tests and reproducibility

- `node tests/telemetry.mjs` builds a temporary fixture and drives
  the generated Wasm adapter with controlled fake bindings. It checks metadata
  success and invocation-context separation, absent and wrong binding types,
  unavailable getters and rejected calls, allowed and denied weighted rate-limit
  decisions, deferred promises, every Analytics point bound and the 250-write
  invocation limit, and that writes emit no console records. This suite is
  synthetic; it does not exercise Wrangler or hosted services.
- `node tests/telemetry-wrangler.mjs` starts the built example in
  local Wrangler and checks real local version metadata fields, local rate-limit
  allow/deny decisions, weighted deltas, and local Analytics Engine acceptance
  plus SDK validation errors. It uses local placeholders only.
- `fixtures/bindings_telemetry_tests.blood.in` covers configuration
  validation, aliases, collisions and generated accessors/selectors through the
  native builder tests run by `node tests/events.mjs` (from `workers/`).

After installing the workspace from the Bloods root, build the example and
run both checks:

```sh
cd workers/examples/telemetry
blood run worker_build -- telemetry_demo.fetch --tracing --typed
cd ../..
node tests/telemetry.mjs
node tests/telemetry-wrangler.mjs
```
