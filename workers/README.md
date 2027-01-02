# Workers SDK

Write Cloudflare Workers in Blood. The [SDK](pkg/worker/README.md) handles HTTP
requests, background events and bindings. The [builder](pkg/worker_build/README.md)
compiles the handler to WebAssembly and generates the JavaScript entrypoint
that connects it to the Workers runtime. The SDK, builder and examples are
workspace packages in Bloods; the portable `web_sys` and `router` packages live
in the root [`pkg/web/`](../pkg/web) directory.

For standalone builds, the wrapper script and external Git app constraints, see
[EXTERNAL.md](EXTERNAL.md). For migrating from the previous layout, see
[MIGRATION.md](MIGRATION.md).

## Run locally

Use [Blood **0.0.30**](https://github.com/anomalyco/blood/releases/tag/v0.0.30),
Clang, a Wasm linker (`wasm-ld`), pnpm **12.5.1** and Vite+ (`vp`) from the
Bloods root. Check the [compiler requirements](COMPATIBILITY.md#blood-0030)
before building. From the Bloods root:

```sh
pnpm install --frozen-lockfile
blood pkg fetch
```

From `workers/examples/basic`, start local Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18929 --inspector-port 18928
```

Open [the JSON endpoint](http://127.0.0.1:18929/json) or run
`curl http://127.0.0.1:18929/json` in another terminal. Wrangler builds the
[basic handler](examples/basic/src/main.blood) automatically. The examples
use local resources and need no Cloudflare credentials.

## Feature matrix

Supported means the SDK implements the listed operations. See [SDK limits](pkg/worker/README.md#sdk-limits),
the [compatibility policy](COMPATIBILITY.md) and the [roadmap](ROADMAP.md).

| Area                                                                     | Status       | Scope                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portable Blood                                                           | Supported    | [Fetch values, URLs, forms and encoding](WEB.md) and the [router](../pkg/web/router/README.md) are workspace packages in the root `pkg/web/` and run without Workers.                                                        |
| HTTP and Cache                                                           | Supported    | [Serve requests](examples/basic/README.md), [fetch and cache responses](examples/proxy/README.md) and resume [typed steps](pkg/worker/README.md#typed-steps).                                                           |
| [Fetch options](STANDARDS.md#outbound-requestinit-behavior)              | Partial      | See the [dispatch matrix](OUTBOUND.md) for all three targets, rejected options and credential handling.                                                                                                                |
| [Streams](pkg/worker/README.md#streaming)                                | Partial      | Bounded local writable and transform streams, plus invocation-scoped uploads and responses. See [pipe limits](STANDARDS.md#phase-3-replay).                                                                           |
| [Generated bindings](pkg/worker_build/README.md#generated-bindings)      | Supported    | [Variables, secrets and Secrets Store](examples/environment/README.md), [services and assets over HTTP](examples/fetchers/README.md) and [Queue producers](pkg/worker/ENV.md).                                         |
| Storage bindings                                                         | Supported    | [KV reads and writes](examples/kv/README.md), [R2 objects and multipart uploads](examples/r2/README.md) and [D1 statements, batches and sessions](examples/d1/README.md).                                               |
| [Telemetry bindings](examples/telemetry/README.md)                       | Supported    | Deployment metadata, approximate rate-limit decisions and bounded Analytics Engine writes; see [local support and hosted-only behavior](examples/telemetry/README.md).                                                  |
| [Send Email](examples/send-email/README.md)                              | Partial      | One plain-text message per invocation, with sender and recipient restrictions. Tested offline with simulated delivery.                                                                                                 |
| [Workers AI and Vectorize](examples/ai-vectorize/README.md)              | Partial      | Independent typed bindings for two bounded AI models and vector upsert/query/delete with timeouts and metadata limits. Tested offline with simulated bindings; no live inference or vector calls.                      |
| [Hyperdrive](examples/hyperdrive/README.md)                              | Partial      | Scoped, redacted connection configuration without a bundled database client; local PostgreSQL access and cleanup verified, hosted pooling/TLS/remote unverified.                                                     |
| [Worker events](pkg/worker/EVENTS.md)                                    | Supported    | [Queue producers/consumers (text, JSON or binary), metrics and Cron](examples/events/README.md), [inbound email and forwarding](examples/events/EMAIL.md), [Tail batches and workerd tests](examples/events/tail.md).    |
| [Streaming Tail](examples/events/tail.md#streaming)                      | Experimental | Receive selected metadata per frame.                                                                                                                                                                                  |
| [Observability](pkg/worker/README.md#observability)                      | Supported    | Log with `std.Log` and enable structured logs and Workers spans with `--tracing`.                                                                                                                                     |
| [Durable Objects](examples/objects/README.md)                            | Partial      | Typed namespaces, IDs, stub Fetch, one local class, [SQLite, transactions and alarms](examples/objects/STORAGE.md).                                                                                                    |
| [WebSockets](examples/sockets/README.md)                                 | Partial      | Server upgrades, text and binary messages, close, errors and Durable Object hibernation callbacks.                                                                                                                     |
| [Service Binding RPC](examples/rpc/README.md)                            | Partial      | Declared unary calls, scalar results and invocation-scoped remote targets.                                                                                                                                             |
| [Dynamic Dispatch](examples/dispatch/README.md)                          | Partial      | Generated namespace accessors, bounded target/props/limits and a closed selector. Local synthetic coverage; hosted dispatch requires verification.                                                                     |
| [Workflows](examples/workflows/README.md)                                | Partial      | Typed `Workflow` binding operations, generated `WorkflowEntrypoint` class, durable `step.do`/`step.sleep` with retries, cancellation and restart/replay. Local Wrangler simulation only.                              |
| [Other entrypoints](pkg/worker/EVENTS.md#other-entrypoints)              | Missing      | Inbound `connect` and pipeline transforms.                                                                                                                                                                            |

## Verify

From the Bloods root, run the workspace checks (see the [root check
sequence](../README.md#check-bloods)):

```sh
pnpm install --frozen-lockfile
blood pkg fetch
blood check --frozen
blood lint
blood test
```

The native tests cover the portable Web APIs and router. Build an example from
its directory with `blood run worker_build -- <namespace>.<handler>` and the
flags in its package `build` script; for example, from
`workers/examples/r2`:

```sh
blood run worker_build -- r2_demo.fetch --stream --tracing --typed
```

Generated adapters are not covered by `blood check` alone. Run SDK adapter tests
from `workers/` with `node tests/NAME.mjs`; see [event
verification](pkg/worker/EVENTS.md#verification) and the example guides for
binding and local runtime coverage. Hosted delivery, telemetry and dynamic
dispatch need separate verification.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/), for example
`fix(r2): preserve the range length`. Validate commit and squash titles from the
Bloods root with `printf '%s\n' "$title" | pnpm exec commitlint`.

## License

[MIT](LICENSE). Source and redistribution notices accompany the
[WHATWG labels](../pkg/web/web_sys/src/encoding_labels.blood),
[single-byte](../pkg/web/web_sys/src/encoding_single_byte_indices.blood) and
[multibyte indexes](../pkg/web/web_sys/src/encoding_multibyte_indices.blood),
[Unicode properties](../pkg/web/web_sys/src/url_idna_properties.blood) and
[adapted Web Platform Tests](../pkg/web/web_sys/src/encoding_wpt_tests.blood).
