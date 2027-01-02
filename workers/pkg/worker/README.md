# Workers SDK

`worker` is a workspace package in Bloods under `workers/pkg/worker`. It
depends on the sibling `web_sys` and `router` packages in the root `pkg/web/`
directory; the builder stages all three from the checkout with the consumer and
a generated entry.

Start with the [basic handler](../../examples/basic/src/main.blood). Use
`fetch(req)` for a direct response or `fetch(req, env, ctx)` for bindings
and lifecycle hooks. `@derive(worker.Start)` runs once per Wasm instance.
A Wasm trap or an exception escaping a host import retires the instance.
The adapter skips further Wasm calls, including buffer and reply cleanup,
so a second trap cannot mask the first. Subsequent requests start fresh.
The host doesn't replay interrupted work.

After building the KV example from `workers/examples/kv`
(`blood run worker_build -- kv_demo.fetch --tracing --typed`), run
`node tests/adapter-retirement.mjs` from `workers/` to check timer expiry,
cleanup and recovery after injected failures in the generated adapter.

## Observability

Use Blood's `std.Log` directly. Remove the former instrumentation dependency
and derive from consumers. Replace field helpers with `std.log.Field` variants
and wrap synchronous work with `std.Log.with_span` or a linear `std.Log.span`:

```blood
pub fn render(count: u64) needs { std.Log } {
    let span = std.Log.span("render", [.Uint("count", count)])
    defer span.end()
    std.Log.log(.Info, "page", "ready", [.Bool("cached", false)], span.context())
}
```

By default the console prints text and spans are disabled. `--tracing`
selects structured console objects and Cloudflare's
[native custom spans](https://developers.cloudflare.com/workers/observability/traces/custom-spans/).
Configure [logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
and [traces](https://developers.cloudflare.com/workers/observability/traces/)
separately in Wrangler. The platform instruments bindings and handles
[optional export](https://developers.cloudflare.com/workers/observability/opentelemetry-export/).
No SDK exporter runs.

The handler callback includes async resumes. Background tasks have their
own callback, and the response stream ends its manual span at EOF, error or
cancellation. Each synchronous Wasm turn closes outstanding spans even on
a trap. Never store a span in continuation state. `std.Log.span` uses an
inactive native span: Cloudflare chooses its parent from the JS callback.
An explicit Blood parent cannot change that hierarchy. Pass `span.context()`
to `std.Log.log` for explicit IDs in the record. When native IDs are unavailable,
the context is absent. No synthetic IDs or span boundary logs are emitted.
IDs do not establish sampling, and flags are not for downstream propagation.

Use static names (≤64 UTF-8 bytes) and small scalar fields (≤16 KiB per
span update). Keep secrets, identifiers, raw errors and payloads out of both
messages and fields. Integers beyond JavaScript's safe range can lose
precision. Review automatic platform attributes separately: URLs, email
addresses, storage keys and SQL can be captured without application logs.
Run `node tests/background-cache.mjs --tracing` from `workers/` for a synthetic
adapter check. It cannot verify hosted sampling, retention or delivery.

## Typed steps

For asynchronous I/O, return `worker.Step<State>` and define a public
`State` with `@derive(std.Json)` in the handler namespace. The host runs one
operation, then calls `fetch_resume(move event, state, ctx)`. Return the next
step or `.Reply(move response)`. The [proxy](../../examples/proxy/src/main.blood)
shows the entire cache → Fetch → reply flow.

Choose the narrowest event type that covers the handler. Each row includes
the operations above it. The [builder](../worker_build/README.md) uses the
resume signature to select host calls.

| Resume parameter           | Additional steps    | Example                                                |
| -------------------------- | ------------------- | ------------------------------------------------------ |
| `worker.Event`             | `.Fetch`, `.Cache`  | [Proxy](../../examples/proxy/README.md)                   |
| `worker.ResourceEvent`     | `.Kv`, `.Stream`    | [KV](../../examples/kv/README.md)                         |
| `worker.R2Event`           | `.R2`               | [R2](../../examples/r2/README.md)                         |
| `worker.D1Event`           | `.D1`               | [D1](../../examples/d1/README.md)                         |
| `worker.SecretEvent`       | Secrets Store `get` | [Environment](../../examples/environment/README.md)       |
| `worker.QueueEvent`        | `.Queue`, `.Email`  | [Events](../../examples/events/README.md)                 |
| `worker.RateLimitEvent`    | `.RateLimit`        | [Telemetry](../../examples/telemetry/README.md)           |
| `worker.SendEmailEvent`    | `.SendEmail`        | [Send Email](../../examples/send-email/README.md)         |
| `worker.QueueMetricsEvent` | `.QueueMetrics`     | [Events](../../examples/events/README.md)                 |
| `worker.AiEvent`           | `.Ai`               | [AI and Vectorize](../../examples/ai-vectorize/README.md) |
| `worker.WorkflowEvent`     | `.Workflow`         | [Workflows](../../examples/workflows/README.md)           |

For [non-HTTP callbacks](EVENTS.md) return `.Done` or `.Fail` after the last
operation. The same module can serve Fetch and receive other events.

Only owned JSON data survives in state. Keep requests, streams, statements,
binding handles and borrows in the current turn. Reacquire handles from
`ctx.env()` on resume. A custom handler name replaces `fetch` in sibling
names. To migrate from `CacheStep` and `fetch_cache`, return `worker.Step<State>`
and replace `CacheTask` with `.Cache(operation, state)`. Handle `.Cache(result)`
in `fetch_resume` alongside other events. Use typed JSON state within the same
64 KiB limit; the old byte-state callback is no longer generated.

### SDK limits

| Boundary                          | Limit and consequence                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Fetch, Cache and storage combined | 16 operations per invocation. Reply on the limit error; another attempt fails.                                                        |
| Typed continuation state          | 64 KiB encoded per turn. Oversize state cannot resume (500). Also Workflow state, step input/result, workflow output and run payload. |
| Buffered bodies                   | 4 MiB each. Oversize incoming uploads return 413; oversize buffered replies on typed resume/body paths return 500.                    |
| Incoming buffer reservations      | 16 MiB shared per runtime instance; exhaustion returns 503.                                                                           |
| Typed HTTP metadata               | 128 KiB for the incoming head plus `cf` (431), each command and buffered response metadata.                                           |
| Storage                           | 4 MiB per buffered payload or encoded result. JSON escaping, arrays of BLOB bytes and metadata count.                                 |

Ordinary buffered uploads and `BodyPlan.Buffer` release their staging buffers
after synchronous handoff, on early exit, or when the host signals abort.
If a disconnect neither delivers an abort event nor settles a pending read,
the reservation can remain charged. The limit covers retained staging buffers.
Copies during growth, streams and Wasm use additional memory, and a retired
runtime can overlap its replacement after a trap.

To check disconnect recovery, build the basic example from
`workers/examples/basic` with `blood run worker_build -- app.fetch`, then run
`node --expose-gc tests/upload-reservation.mjs` from `workers/`.
The test uses the installed workerd on `127.0.0.1:23200` (override with
`UPLOAD_PORT`) for fixed-length and chunked TCP resets. Controlled readers
exercise late completions and cancellation failures. `--expose-gc` also
checks retained ArrayBuffer memory while aborted reads are still pending.

Platform quotas apply separately. For independent background work, declare
`needs { worker.ExecutionContext }` and use [`ctx.wait_until`](src/context.blood).
`ctx.pass_through_on_exception()` requires a fallback origin and an uncaught
exception. Only an untouched upload can be forwarded. A normal HTTP error
response does not trigger fallback.

Run `node tests/background-cache.mjs` from `workers/`
to test the generated adapter with a controlled scheduler and cache. The test
holds two requests' callbacks until both replies finish, checks the task and
payload limits, and verifies metadata across cache resumes and the bytes of
buffered and streamed hits.

## HTTP

`worker.Request` and `worker.Response` wrap [portable Web values](../../WEB.md)
in `.inner`. Worker constructors use server header rules. Local workerd
preserved separate `Set-Cookie` lines and manual gzip bytes. Worker JSON
retains exact `std.Json` bytes (`1.0`, full-width integers); portable
`Response.json` uses JavaScript number formatting (`1`). Use strings for
large IDs consumed by JavaScript `Number` clients.
Use `web_sys.RequestInit` and `web_sys.Headers.new()` with `worker.Request.new`.
Only incoming requests carry host `cf` metadata; outbound `cf` options are
unsupported. Use `worker.Response.new(.Text("hello"))?` for a 200 text
response. `response.is_ok()` reads Fetch's boolean `ok` property.
Use `req.inner.json<T>()` for typed input. For `req.inner.form_data()` or
`response.inner.form_data()` declare `needs { web_sys.FileClock }`. The
generated layer supplies the clock; Blood traits cannot declare effects.

Build a fresh request to a trusted HTTP(S) URL. The transport omits inherited
`Cookie` and `Authorization` even after `append`; `set` or fresh headers opt
into forwarding them. `.Follow` can send explicit `Cookie` headers across
origins; workerd strips `Authorization` on cross-origin redirects, and a
Service binding follows a redirect by dispatching the redirected URL to the
bound service. Use `.Manual` and validate each destination for sensitive
requests. `.Error` rejects redirect statuses even without `Location`. HTTP
4xx/5xx responses arrive as `.Fetched`; transport errors arrive as `.Failed`.
See [outbound Fetch options](../../OUTBOUND.md) for the per-target
classification, observed host inputs and migration guidance.

Request construction and cloning preserve `integrity` metadata. The Worker
adapter cannot verify response integrity. Global Fetch, Service and Assets
requests with any nonempty `integrity` return
`.Failed(.Invalid("Unsupported request integrity"))` before dispatch.
Omitted or empty metadata requests no integrity check.

The adapter does not forward `mode`, `credentials`, `referrer`,
`referrer_policy`, `priority` or `keepalive` as host Fetch options.
These fields describe the portable request. Do not rely on them for browser
CORS enforcement, cookie handling or scheduling. The header rules above
apply independently of `credentials`. Default cache adds no host option.
The adapter forwards `no-store` and `no-cache`; other modes return
`.Failed(.Invalid("Unsupported request cache mode"))`
before binding lookup, payload serialization or upload transfer.

Pass `req.inner.signal` to follow a client disconnect. Combine it with
`web_sys.AbortSignal.timeout(ms)` via `AbortSignal.any` for a deadline
(`needs { web_sys.AbortTimer }`). A local controller is snapshotted at
`.Fetch`. Read its reason before dispatch. Timeouts and linked disconnects
remain active through a streamed body; after headers they fail the stream.
Disconnect notification depends on the runtime and compatibility flags; see
the outbound Fetch test limits for local Wrangler.

### Cache

Use `worker.caches.default()` or `worker.caches.open(name)`. The
[Workers cache](https://developers.cloudflare.com/workers/runtime-apis/cache/)
is local to a data center. Use GET keys with explicit freshness and all
representation dimensions. Never put personalized data under a shared key.
A successful put does not guarantee a hit. `Set-Cookie` normally prevents
storage; avoid 206 responses and `Vary: *`. Preserve range and conditional
headers for host-generated 206/304 hits.

Blood reserves `match`: use `.Cache(cache.r#match(key), move state)` for
`Cache.match`. Strings, `web_sys.URL`, `web_sys.Request` and `worker.Request`
are accepted. Request keys copy only method, URL and headers, even after the
body was read. `worker.CacheKey` additionally permits explicit cache `cf` options.
Use `.Cache(cache.put(key, move response), move state)` to handle the result.
For a best-effort write followed by the same buffered reply, use `.Store`.
See [cache operations](src/cache.blood) for key handling and live hits.

## Streaming

Choose the input strategy **before** reading the request:

- Ordinary handlers receive a buffered body. To decide from the head, return
  [`BodyPlan<State>`](src/head.blood). `fetch_body(move event, state, env, ctx)`
  returns `BodyStep<State>`: `.Continue` on chunks, `.Reply` to finish or
  `.Async` to hand off to `fetch_resume`. Cancellation is best effort.
- For direct forwarding, define `fetch_stream(req: worker.Request) -> bool`
  as in [KV](../../examples/kv/src/main.blood), or build with `--stream` for
  all uploads. These selectors are mutually exclusive with `BodyPlan`.
  Transfer `req.stream()` into a `.Stream` body. Set `duplex: .Some(.Half)`
  for portable Fetch compatibility.
- Set `request.stream_response = true` after construction or use
  `stream_response: true` in `CacheQueryOptions` for a
  live result. Reply with it, transfer it into the next operation or open a
  reader immediately. Unclaimed downloads are cancelled.

When an untraced Worker returns an untouched upload or a live Fetch body
with `Content-Length` above 64 KiB, the adapter can read up to 256 KiB at a
time. It forwards short reads immediately. Each relay starts at 4 KiB;
larger reads share an extra 8 MiB per isolate. When that space is in use,
other relays can still read 4 KiB. This budget covers active reads only.
Linked Fetch signals, deadlines, explicit `with_length` declarations, tee
branches and transforms keep their existing readers.

For generated bodies and live transforms, define
`fetch_pull(mut state: Vec<u8>, input: [u8], done: bool, signal: web_sys.AbortSignal) -> Option<Vec<u8>>`.
Declare `web_sys` as a direct dependency when naming its types. Return
nonempty bytes from a producer or `.None` to close. A transform may return
`.Some([])` to skip output and flush on empty input with `done=true`.
Discard output on cancellation. Host input arrives in pieces of at most
64 KiB before decoding; UTF-8 characters can span chunks.

Apply a shared transform before `tee`. Set `source.with_length(n)` **after**
transformation when the output size is known. A mismatch can fail delivery
after headers. KV and R2 streaming writes require a known byte count.
After a disconnect, verify the stored value before assuming an upload
completed or the previous value survived. A length declaration alone
doesn't establish the outcome of an interrupted write. See the
[local KV and R2 diagnostic](../../tests/interrupted-put.md).
Pass `web_sys.ResponseInit` directly to `worker.Response.new` or `.json`.
The shared constructor checks status, status text and body restrictions.
Set the returned `response.manual_encoding` when bytes already carry
`Content-Encoding`, and `response.cf` for Workers metadata. These extensions
are specific to Workers and are no longer fields on a separate initializer.

For [independent readers](src/stream.blood), return `.Stream(operation, move state)`.
Open one source or pair, acquire a reader, read through `.End`, then release.
Finish or cancel every leaf before opening another tree. Each invocation
allows 65,536 reader operations, 31 splits per tree and 4 MiB per buffer
or chunk. At 4 MiB skew, advance or cancel the lagging peer. Pressure across
different transforms counts input bytes. A filter can exhaust that budget
within one pull and fail its branch; release the reader.

## Bindings

Use [generated extensions](../worker_build/README.md#generated-bindings) or
dynamic names. `env.DB()` and `env.d1("DB")` select the same declared D1
binding. Handles are lazy; distinguish a missing or wrong-kind binding
from an absent record. Use trusted names and authorize access in your app.

Reading data needs `worker.Environment`. Names are 1–256 UTF-8 bytes and
encoded values are limited to 64 KiB. Use `env.text` for public strings,
`env.json<T>` for objects or arrays and [`env.with_secret`](src/env.blood)
for credentials. The builder blocks public reads of declared secrets.
Workerd exposes undeclared secret strings just like public text.
Never fall back to `text` for secrets or put exposed values in
state, errors, logs or responses. [Platform traces](#observability)
can include URLs, keys, SQL text and bookmarks.

### Variables and secrets

Generated `env.vars().GREETING()` reads a string. `env.vars().CONFIG<Config>()`
decodes an object or array into a caller-selected `std.Json` type. A mismatched
shape yields `.InvalidJson`; using a string where an object is expected yields
`.WrongType`. Declare `needs { worker.Environment }` for synchronous reads.

`secrets.required` generates callbacks such as
`env.secrets().TOKEN<bool>() { secret => ... }`. The callback receives
`std.Redacted<str>`. Interpolation and JSON encoding redact the value.
Only expose it at the point of use. Redaction cannot prevent deliberate
extraction or guarantee erasure of every copy. Custom `worker.Environment`
layers must implement `read_secret`; `read` accepts only public kinds 0 and 1.

For [Secrets Store](https://developers.cloudflare.com/secrets-store/integrations/workers/),
return `env.STORED().get(move state)` and match `.Secret(.Value(value))`
or `.Secret(.Error(err))` on `worker.SecretEvent`. `value` is also redacted.
The host runs one fixed `get()` against the declared binding. This consumes one
operation and allows 64 KiB of UTF-8. Missing or wrong bindings, invalid names,
stale scope and limit failures are distinct. Native rejection, including a
missing value inside the store, yields `.Unavailable` without diagnostic text.
There is no store enumeration, mutation, or cancellation API. See the
[local redaction checks](../../examples/environment/README.md).

### Version metadata, rate limiting and analytics

Generated accessors cover Wrangler's `version_metadata`, `ratelimits` and
`analytics_engine_datasets` entries. These declarations are not inherited by
named environments; pass the same `--env` and `--config` when generating types
and building. Binding names that collide with `Env` methods or contain
punctuation need a stable alias in `bindings.aliases.jsonc`. Resource IDs,
limits, periods, scopes and dataset names stay out of generated source. The
[local telemetry example](../../examples/telemetry/README.md) documents local
runtime support and hosted-only behavior.

**Deployment version metadata.** `env.VERSION_METADATA().read()` returns
`worker.VersionMetadataValue { id, tag, timestamp }` and needs
`worker.Environment`. `tag` can be empty. This binding describes the deployed
Worker version; it is separate from the optional per-invocation
[`Context.version`](src/context.blood) value. Reads fail with
`VersionMetadataError` (`MissingBinding`, `WrongBinding`, `Invalid`,
`LimitExceeded`, `Unavailable`). Local Wrangler supplies a synthetic UUID,
empty tag and startup timestamp.

**Rate limiting.** `env.RATE_LIMITER().limit(worker.RateLimitOptions { key,
delta })` returns an operation for
`Step.RateLimit(operation, state)`, resumed through `worker.RateLimitEvent`.
Match `.RateLimit(.Allowed)`, `.RateLimit(.Denied)` or
`.RateLimit(.Error(err))`. `delta` is a positive `u32` weighted count
defaulting to 1; a call is allowed while the preceding count is below the
limit, even when its weight crosses it, and denied calls add nothing. Errors
are `RateLimitError` (`MissingBinding`, `WrongBinding`, `Invalid`,
`LimitExceeded`, `Scope`, `Unavailable`). Decisions are approximate and local
to a Cloudflare location; local Wrangler supports weighted deltas and accepts
`scope: "global"` without applying global counting.

**Analytics Engine.** `env.ANALYTICS().write(point)` with
`worker.AnalyticsDataPoint { blobs, doubles, indexes }` needs
`worker.Environment` and is non-blocking. It is separate from `std.Log`
diagnostic output and does not write logs. Blood validates the point before
calling the host: at most 20 blobs, 16,000 cumulative UTF-8 blob bytes, 20
finite `f64` doubles, 1 index of at most 96 UTF-8 bytes, and 250 successful
writes per invocation. Failures are `AnalyticsError` (`MissingBinding`,
`WrongBinding`, `Invalid`, `LimitExceeded`, `Scope`, `Unavailable`); raw
native text and data point contents are not included. Local Wrangler accepts
points through a simulator without local storage or query; hosted ingestion,
querying and retention need separate verification.

**Migration.** Custom `worker.Environment` layers that previously implemented
only `read` and `read_secret` must also implement `read_version_metadata`,
`read_hyperdrive` and `write_analytics` (see
[the service signatures](src/events.blood)). Layers without these bindings
can fail the corresponding operations with `.MissingBinding`.
Exhaustive matches on `worker.Operation` must handle `.RateLimit`; existing
resume event types are unchanged. Regenerate typed accessors with
`blood run worker_build -- types` in each affected app and rebuild the Worker.

### Queues and binary payloads

`env.JOBS().send(worker.QueueSend.bytes(bytes))` and
`send_batch` accept raw `Vec<u8>` binary bodies with the native `bytes`
content type, including empty bodies. `QueueSend.text` and `QueueSend.json`
are unchanged. The SDK validates binding names, 1..100 messages, delays up to
86,400 seconds, 128,000 bytes per message and 256,000 bytes per batch before
dispatch; binary limits use raw byte length. See
[queue delivery](../worker/EVENTS.md#queues) for `Message.is_binary`/`bytes`,
encoded limits and delivery decisions.

`env.JOBS().metrics()` returns `Step.QueueMetrics` resumed through
`worker.QueueMetricsEvent` (which includes every `SendEmailEvent` result):
`.Metrics(worker.QueueMetrics)` or `.Error(worker.QueueError)`.
`QueueMetrics` fields are `backlog_count`, `backlog_bytes` (raw bytes) and
`oldest_message_timestamp_ms` (UTC Unix milliseconds, `.None` when empty).
Metrics are realtime snapshots per call, not history; pinned workerd reports a
shard's metrics and local Wrangler keeps an in-memory queue per process.
Malformed runtime responses map to `.Invalid`; rejected host calls map to
`.Failed`; absent, wrong-family and stale handles get the same binding error
categories as sends. Hosted sharded metrics and freshness are not verified
locally. Runtime send-result metadata is not exposed so `QueueResult` and
existing acknowledgements stay unchanged.

**Migration:** exhaustive matches on `worker.Operation` must add
`.QueueMetrics(action)`. `worker.SendEmailEvent` and `worker.QueueEvent` are
unchanged; use `worker.QueueMetricsEvent` for metrics plus earlier results.
`worker.Message` gained `is_binary` and `bytes` fields with defaults, so
text/JSON fixtures and existing JSON bodies stay compatible. Regenerate
accessors with `blood run worker_build -- types` after adding queues. The
[events example](../../examples/events/README.md) shows typed binary and metrics
routes and the local/synthetic test split.

### Hyperdrive

Generated accessors cover Wrangler's `hyperdrive` entries.
`env.HYPERDRIVE()` returns a lazy, invocation-scoped `worker.Hyperdrive`
handle. `handle.with_connection_string<T>() { connection => ... }` needs
`worker.Environment`, reads the runtime binding's connection URL for this
turn, and passes it to the callback as `std.Redacted<str>`. It is synchronous:
there is no `Step`, continuation state or resume event. Keep the handle and
URL in the current turn only. The callback is responsible for constructing
its own database client and disposing it; the SDK does not open, authenticate,
pool, cache, query or close database connections, and it never calls the host
`connect()` method.

Interpolation, `std.Show`, `dbg` and `std.json.encode` render the wrapped URL
as `<REDACTED>`. Use `connection.expose()` only at the point where a client
library is constructed. Do not log, return, persist or store the exposed URL
in continuation state; redaction cannot prevent deliberate extraction.
Declared Hyperdrive names are blocked from generic `Env.text`, `Env.json` and
`Env.with_secret` reads, so a binding object cannot be serialized through the
public JSON helper. Each host call reads the binding target and
`connectionString` once. Errors are `HyperdriveError` (`MissingBinding`,
`WrongBinding`, `Invalid`, `LimitExceeded`, `Unavailable`). Native exception
text, connection values, credentials and URLs are omitted from diagnostics,
logs, errors and results.

The builder validates binding name, id, optional `localConnectionString`
(PostgreSQL or MySQL URL shape, including bracketed hosts, percent escapes
and no fragments) and optional boolean `remote`, and keeps IDs and connection
values out of generated source and compiled artifacts. Unknown field errors do
not echo field keys. Named environments must declare their own `hyperdrive`
entries. Names colliding with `worker.Env` methods, including `hyperdrive`,
need a stable alias in `bindings.aliases.jsonc`; `Vars` and `Secrets` may use
the name. The [Hyperdrive example](../../examples/hyperdrive/README.md) documents
ownership, local database access and hosted-only behavior.

**Migration:** custom `worker.Environment` layers need `read_hyperdrive`.
Layers without Hyperdrive bindings can fail it with `.MissingBinding`.
`worker.Operation` and resume event types are unchanged. Regenerate affected
accessors with `blood run worker_build -- types` and rebuild the Worker.

### Outbound Send Email

Construct a `worker.EmailMessage { from, to, subject, text }` and return
`.SendEmail(env.NOTIFY().send(move message), state)`. Match `.SendEmail(result)`
in `fetch_resume` with `worker.SendEmailEvent`. Only one outbound send attempt
is permitted per invocation, including retries after a rejection. See the
[offline example, limits and error mapping](../../examples/send-email/README.md).
Inbound `.Email` forwarding continues to use the incoming message.

**Migration:** exhaustive matches on `worker.Operation` must add
`.SendEmail(action)`. Existing resume event types are unchanged. If a generated
`Env` accessor already uses `send_email`, give it a stable alias in
`bindings.aliases.jsonc` and update its callers. `Vars` and `Secrets` can
still use that name. Regenerate affected accessors with
`blood run worker_build -- types` and rebuild with the same configuration.

### Workers AI and Vectorize

`ai` and `vectorize` declarations generate independent `worker.Ai` and
`worker.Vectorize` accessors. Both can be used in one Worker or separately and
share the closed step family resumed through `worker.AiEvent`:

```blood
let messages: Vec<worker.AiMessage> = [
    worker.AiMessage { role: "user", content: "Summarize the record." },
]
.Ai(env.AI().chat(move messages, worker.AiChatOptions { timeout_ms: 5000 }), state)
```

`Ai.chat` supports only `@cf/meta/llama-3.1-8b-instruct` with 1–16
system/user/assistant messages (1–4,096 bytes each, 8,192 total) and returns
`.Text` capped at 32,768 bytes. `Ai.embed` supports only
`@cf/baai/bge-base-en-v1.5` with 1–8 texts (2,048 bytes each, 4,096 total) and
return `.Embeddings` containing one finite 768-dimensional vector per text;
the pinned `{ shape?, data, pooling? }` output shape is validated. Raw
responses, streaming, WebSockets, batch jobs, tools and arbitrary models are
excluded.

`Vectorize.upsert` accepts 1–100 unique ids, 1–1,536 finite shared dimensions,
an optional namespace up to 64 bytes and flat metadata JSON up to 10,240 bytes.
`Vectorize.query` accepts 1–1,536 finite dimensions, `top_k` 1–100 (or 1–50
when requesting values or any metadata mode other than `.None`), a namespace
up to 64 bytes and a flat filter JSON of at most 4,096 bytes with the `$eq`,
`$ne`, `$lt`, `$lte`, `$gt`, `$gte`, `$in` and `$nin` operators.
`Vectorize.delete_by_ids` accepts 1–100 unique ids up to 64 bytes. Mutations
return `.Mutation({ mutation_id })` from a nonempty `mutationId`; queries return
`.Query({ matches, count })` with finite scores and metadata validated against
the same flat rules (including finite numbers; nonfinite values never become
`null`). Metadata input allows at most 32 flat unique fields with strings up to
1,024 bytes, finite numbers, booleans or arrays of up to 16 such strings;
duplicate keys in metadata and filters and duplicate filter operators are
rejected. Vectorize mutations are asynchronous and may take a short indexing
delay before becoming queryable; metadata filters require configured metadata
indexes.

Every call takes `timeout_ms` from 1 to 30,000 (default 10,000). The host
clears its timer on success, error and timeout; AI aborts its signal and
Vectorize ignores late settlements. Failures are `worker.AiError` categories
`MissingBinding`, `WrongBinding`, `Invalid`, `LimitExceeded`, `Scope`, `Timeout`
and `Unavailable`. Malformed host outputs are `Invalid` and oversized outputs
are `LimitExceeded`. Inputs, embeddings, metadata and native error text are
never logged or copied into results. `worker.AiEvent` includes every
`worker.QueueMetricsEvent` case. See the
[offline example and full limits](../../examples/ai-vectorize/README.md).

**Migration:** exhaustive matches on `worker.Operation` must add `.Ai(action)`
and resume handlers use `worker.AiEvent`. If a generated `Env` accessor already
uses `ai` or `vectorize`, give it a stable alias in `bindings.aliases.jsonc`;
`Vars` and `Secrets` accessors may still use those names. Regenerate affected
accessors with `blood run worker_build -- types` and rebuild with the same
configuration.
},

### Workflows

Exhaustive matches on `worker.Step` must handle `.Value`, `.Retry` and
`.Fatal`. Return these variants only from Workflow step callbacks.

A Wrangler `workflows` entry generates a typed `worker.Workflow` accessor such
as `env.ORDERS()` and a generated `WorkflowEntrypoint` class extending
`cloudflare:workers` for the declared `class_name`. The builder requires the
module callbacks described in the [builder guide](../worker_build/README.md#declared-workflows)
and supports one local Workflow entry per build.

Use `Workflow.create(options)` with
`WorkflowCreateOptions { id, params }` (`params` is JSON text), or
`Workflow.create_json<T>(value, id)` for typed parameters. Return
`Step.Workflow(env.ORDERS().create(options), state)` and resume on
`worker.WorkflowEvent`; `.Workflow(result)` contains `.Created(instance)`,
`.Instance(instance)`, `.Status(status)`, `.Cancelled`, `.Restarted` or
`.Error(workflowError)`. `Workflow.get(id)` checks existence and returns an
instance handle. `Workflow.instance(id)` builds a pure reference for a later
status, cancel or restart call without a lookup step. Instances expose
`status()`, `cancel()` and `restart()`; `restart(WorkflowRestartOptions { from })`
preserves cached results for steps before the named step (full `restart()`
re-executes all steps). Reacquire bindings from `ctx.env()` after every wait
and keep only instance IDs or JSON values in continuation state.

`WorkflowStatus` provides a typed `WorkflowState`, bounded `error_name` and
`error_message`, and `output_json`; decode typed output with `status.output<T>()`.
Errors are categorized as `Invalid`, `NotFound`, `AlreadyExists`, `Conflict`,
`LimitExceeded`, `MissingBinding`, `WrongBinding`, `Scope` or `Unavailable`.
Rejected SDK packets, host exceptions and malformed results are not echoed.

The SDK bounds workflow JSON text (state, step input, step result, workflow
output and run payload) at 64 KiB, names and IDs as listed in the
[example limits](../../examples/workflows/README.md#limits-and-serialization), and
retry/timeout/sleep values conservatively. `.Do` actions use the real platform
`step.do(name, config, callback)` with retries, backoff and timeout, and
`.Sleep` uses real `step.sleep`; step bodies run `workflow_step` and can continue asynchronous
bindings through `workflow_step_resume`. A fatal `Step.Fatal` becomes
`NonRetryableError`; `Step.Retry` throws an ordinary error so the platform
enforces the configured retry policy. Completed step results are persisted by
the Workflow engine and replayed without re-invoking completed step callbacks.
Local Wrangler implements step, retry, sleep, cancel, restart and history
persistence for inspection, but the engine is a simulation; see the
[local simulation limits and restart proofs](../../examples/workflows/README.md#verification-and-local-limits).

**Migration:** exhaustive matches on `worker.Operation` must add
`.Workflow(action)`. Existing resume event types are unchanged; use
`worker.WorkflowEvent` (which includes every `AiEvent` result and adds
`.Workflow`) for Workflow binding calls and asynchronous workflow step bodies.
A binding named `workflow`, or an alias mapped to `workflow`, is rejected; give
it a stable alias in `bindings.aliases.jsonc`. Regenerate affected accessors
with `blood run worker_build -- types` and rebuild with the same `--config` and
`--env`.

### Durable Object namespaces

The [counter example](../../examples/objects/README.md) calls a local object through
`env.COUNTERS()`. Name resolution, unique ID generation and parsing a saved ID
require `worker.DurableObjects`. The SDK accepts nonempty names up to 2,048
UTF-8 bytes. `id_from_string` checks 64 hexadecimal digits, then asks the
runtime to validate the ID against that namespace. Treat the ID as opaque.
Use `id.to_string()` to carry it across a wait. Reacquire the namespace on
resume and parse the saved string again.

`namespace_handle.get(id)` rejects IDs from another binding or invocation.
`stub.fetch(move request, move state)` uses the existing HTTP continuation
and returns `Fetched` or `Failed` on resume. Each call opens a fresh host
stub. Calls do not share a stub's ordering guarantees. Missing bindings
and bad IDs cannot fall back to global Fetch.

### Object storage and alarms

Only the object Fetch and alarm callbacks have `worker.ObjectStorage`.
Use `worker.ObjectStorage.sql(ctx, sql, params)` for SQLite and
`kv_get`, `kv_put`, `kv_delete` or `kv_list` for synchronous object KV.
They all use the current object's SQLite-backed storage. SQL parameters
can be null, integers, reals, text or bytes. KV also supports booleans.
Use safe JavaScript integers for exact numeric round trips. Name result
columns distinctly and use `row.text("name")` or another typed getter.

`worker.ObjectStorage.transaction` stages SQL and KV writes before
committing them together. The [example](../../examples/objects/STORAGE.md)
shows which operations participate, how rollback works, and when an alarm
can be retried. The SDK limits a batch to 1,000 operations and bounds
encoded requests and responses at 4 MiB each. Platform limits still apply.

### Service Binding RPC

The [client example](../../examples/rpc/README.md) calls a named Worker
entrypoint. `rpc_API_echo(env, arg, move state)` returns a `Step` and
resumes through `worker.RpcEvent`. The adapter accepts only declared
binding and method pairs. It checks input and result types at the host
boundary. A rejected call resumes as `.Error(.Remote)` without forwarding
the remote diagnostic or attempting global Fetch.

A `.Capability` result refers to a remote target held in the current
invocation. Keep that value only in continuation state. `cap.call(arg,
move state)` sends one string to the target, and `cap.dispose(move state)`
invalidates every copy of the handle. An expired or foreign handle resumes
with `.Error(.Expired)`. Cleanup disposes all remaining references when
the invocation ends. Disposal releases the local reference immediately;
the remote disposer may run later.

The RPC continuation reports non-RPC results as `.Other`. Use the HTTP
continuation for applications that need to inspect Fetch responses.

### Service and static asset fetches

`env.ORIGIN().fetch(move request, move state)` calls a configured service;
`env.ASSETS().fetch(move request, move state)` calls the asset handler.
Both return `Step<State>` and resume through `.Fetched` or `.Failed` on
an HTTP-capable event. Use `worker.Request.new` with a valid HTTP(S) URL and
the [outbound HTTP rules](#http), including redirect and credential handling.
The same limits, signal snapshot, streaming and operation budget apply.
An HTTP 404 is a response. Rejected calls report `.Network`; an unavailable,
stale or wrong-family binding reports `.Invalid`. A failed selection never
falls back to global Fetch.

Use `--typed` to verify accessors. `env.service(name)` and `env.assets(name)`
can select only declared names in their own family. The runtime checks for a
callable `fetch`; Wrangler supplies the configured receiver. Only HTTP is
supported; RPC and dynamic dispatch are outside this API. See the
[local example](../../examples/fetchers/README.md) and
[Dynamic Dispatch](#dynamic-dispatch).

### Dynamic Dispatch

`dispatch_namespaces` generates typed `worker.DispatchNamespace` accessors
such as `env.TENANTS()`. Select a target Worker by runtime name and forward
an HTTP request with the existing Fetch continuation:

```blood
let options = worker.DispatchOptions {
    limits: worker.DispatchLimits { cpu_ms: .Some(50), sub_requests: .Some(5) },
}
env.TENANTS().fetch(target, move request, options, state)
```

Match `.Fetched(response)` or `.Failed(error)` on an HTTP-capable resume event.
The dispatch operation uses `worker.BoundFetch` like Service, Assets and
Durable Object stubs; no new step exists. Reacquire the namespace from
`ctx.env()` on resume and treat the target name as untrusted input.

**supported target and options.** The dynamic target is 1–256 bytes using
lowercase letters, digits, `_` and `-`, starting with a letter, digit or `_`.
`DispatchOptions.props` is an optional `std.json.Value` object passed as the
target's `ctx.props`; its encoded JSON must be at most 16 KiB. Limits are
optional positive integers: `cpu_ms` 1–300,000 and `sub_requests` 1–10,000,000.
0 or larger values fail `.Invalid`/`.LimitExceeded` locally. Namespace names,
outbound Worker services and outbound parameter lists stay in Wrangler
configuration and generated source never contains them. Per-call `outbound`
options are not supported by this SDK. In pinned Wrangler 4.177.0 the schema
accepts an omitted `namespace` and local binding conversion defaults it to the
binding name, while `wrangler deploy` requires an explicit `namespace`; the
builder accepts omission without inventing a default, so set it explicitly.

**closed selector and errors.** Generated code exposes only declared dispatch
namespace binding names. An undeclared name, a binding from another family, a
missing binding or a stale invocation handle fails
`.Failed(.Invalid("Unavailable fetch binding"))` before lookup. Invalid target
or option values fail `.Failed(.Invalid("Invalid dispatch request"))` before
lookup, payload serialization or upload transfer; oversized props fail
`.Failed(.LimitExceeded)`. A missing target, a throwing `get`, a Promise or
thenable result, or a malformed stub fails
`.Failed(.Invalid("Unavailable dispatch target"))`.

The host resolves `namespace.get(target, args, options)` synchronously per the
Cloudflare contract; it never awaits the result or calls `then`, so a bad
thenable cannot hang or trigger remote work later. A rejected native Promise
returned by a bad `get` is observed to prevent an unhandled rejection, then
rejected as an unavailable target. A remote exception or thrown resource-limit
error during `stub.fetch` resumes as `.Failed(.Network("HTTP request failed"))`;
native diagnostics are not forwarded. Ordinary HTTP 4xx/5xx responses remain
`.Fetched(response)`. No failure falls back to global Fetch or another
namespace, and a pre-dispatch abort or stream cancellation does not resolve a
binding or fall back.

The request follows the shared [outbound HTTP rules](#http) and
[options matrix](../../OUTBOUND.md), including credential filtering,
redirects, signal snapshots, streaming and the 16-operation invocation budget.
Each dispatch consumes one operation; a failed lookup does not repeat side
effects, and concurrent invocations have separate handles, state and cleanup.
Non-dispatch Fetch commands omit the optional dispatch wire object entirely,
preserving the previous command shape and 128 KiB metadata boundary.
Pinned Wrangler 4.177.0 refuses local `dispatch_namespaces` development; use
the [controlled adapter test](../../examples/dispatch/README.md) for local
coverage and verify real Workers for Platforms dispatch on hosted resources.

**Migration:** an Env binding accessor named `dispatch_namespace` now requires
a stable alias in `bindings.aliases.jsonc`; regenerate affected accessors with
`blood run worker_build -- types`. `Vars` and `Secrets` accessors and aliases
named `dispatch_namespace` remain valid because the reservation applies only
to `worker.Env`. `worker.Operation` and existing resume event types are
unchanged.

### KV

Return `.Kv(env.STORE().get(key), move state)` and distinguish `.Found`,
`.Missing` and `.Error`. Single-value `.Json` reads validate UTF-8 and JSON;
bulk reads use native text. Single-key `.Bytes` reads, including those with
metadata, use a bounded stream. On byte streams the adapter reads into
owned buffers up to 4 MiB, then probes one byte for overflow. It cancels
oversized reads before handing data to Blood. The native `arrayBuffer`
option would allocate the entire value before the SDK could enforce its cap.
Use `stream_with_metadata` or `put_stream` for
large values. Bulk requests accept 1–100 keys and materialize the native map
before the encoded result limit is applied. Metadata is limited to 1,024
bytes after compaction and uses JavaScript numbers. Store exact decimals
and large IDs as strings. See [KV options and value types](src/kv.blood).

### R2

Return `.R2(env.FILES().get(key), move state)`. A failed read condition
returns metadata without a body. For `.Body`, use the returned range for
the slice and `object.size` for the whole object. Replay HTTP metadata with
`write_http_metadata` and set `ETag` separately from `http_etag`. The
[example](../../examples/r2/src/main.blood) verifies size with HEAD before
mapping ambiguous native code 0 to HTTP 416 at EOF. A concurrent write
can change size between calls. On untraced builds, an unmodified R2 body
with an active request signal and unchanged declared length pipes directly
into the exact-length response stream instead of a JS relay; request abort
and destination cancellation still cancel the R2 stream, and scope release
finishes when the native pipe settles. Traced builds keep the existing
adapter and tracing behavior.

Delete up to 1,000 keys or complete up to 10,000 unique part receipts in
one operation. Each list travels in the 4 MiB payload. Preserve opaque
part ETags, use equal-sized parts of at least 5 MiB except the last, and
abort abandoned uploads. See [R2 operations](src/r2.blood).

### D1

Use fixed SQL with bound values, for example
`db.prepare("SELECT name FROM demo_items WHERE id = ?1").bind([.Int(1)]).all()`.
Use `.batch()` for a transaction; separate steps and multiline `.exec()`
do not share that guarantee. For session continuity, carry the opaque
`response.session_token()` and use `db.with_session_token(token, fallback)`.
The adapter checks 100 parameters per statement, 100,000 SQL bytes and
2,000,000 bytes per string or BLOB. Page large results.

**A failed result can follow a committed write.** Local batches committed
even when an unsafe integer or oversized result prevented row delivery.
`ResultUnavailable` retains the safe metadata prefix and bookmark when
available. `OutcomeUnknown` and `MissingColumn` can also follow writes.
Reconcile before retrying. Use the [D1 error and row APIs](src/d1.blood)
to distinguish rollback, missing columns, NULL and type mismatches.
