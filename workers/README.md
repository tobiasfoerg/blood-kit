# workers-blood

Write Cloudflare Workers in Blood. The [SDK](worker/README.md) handles HTTP
requests, background events and bindings. The [builder](worker_build/README.md)
compiles the handler to WebAssembly and generates the JavaScript entrypoint
that connects it to the Workers runtime.

## Run locally

Use [Blood **0.0.30**](https://github.com/anomalyco/blood/releases/tag/v0.0.30),
Clang, a Wasm linker (`wasm-ld`), pnpm **10.34.7** and Vite+ (`vp`).
Check the [compiler requirements](COMPATIBILITY.md#blood-0030) before
building. From the repository root:

```sh
pnpm install --frozen-lockfile
blood pkg fetch
vp run basic#dev --port 18929 --inspector-port 18928
```

Open [the JSON endpoint](http://127.0.0.1:18929/json) or run
`curl http://127.0.0.1:18929/json` in another terminal. Wrangler builds the
[basic handler](examples/basic/src/main.blood) automatically. The examples
use local resources and need no Cloudflare credentials.

## Feature matrix

Supported means the SDK implements the listed operations. See [SDK limits](worker/README.md#sdk-limits),
the [compatibility policy](COMPATIBILITY.md) and the [roadmap](ROADMAP.md).

| Area                                                                    | Status       | Scope                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portable Blood                                                          | Supported    | [Fetch values, URLs, forms and encoding](pkg/web_sys/README.md) and the [router](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/router/README.md) run without Workers.       |
| HTTP and Cache                                                          | Supported    | [Serve requests](examples/basic/README.md), [fetch and cache responses](examples/proxy/README.md) and resume [typed steps](worker/README.md#typed-steps).                                                             |
| [Fetch options](pkg/web_sys/STANDARDS.md#outbound-requestinit-behavior) | Partial      | See the [dispatch matrix](pkg/web_sys/OUTBOUND.md) for all three targets, rejected options and credential handling.                                                                                                   |
| [Streams](worker/README.md#streaming)                                   | Partial      | Bounded local writable and transform streams, plus invocation-scoped uploads and responses. See [pipe limits](pkg/web_sys/STANDARDS.md#phase-3-replay).                                                               |
| [Generated bindings](worker_build/README.md#generated-bindings)         | Supported    | [Variables, secrets and Secrets Store](examples/environment/README.md), [services and assets over HTTP](examples/fetchers/README.md) and [Queue producers](worker/ENV.md).                                            |
| Storage bindings                                                        | Supported    | [KV reads and writes](examples/kv/README.md), [R2 objects and multipart uploads](examples/r2/README.md) and [D1 statements, batches and sessions](examples/d1/README.md).                                             |
| [Telemetry bindings](examples/telemetry/README.md)                      | Supported    | Deployment metadata, approximate rate-limit decisions and bounded Analytics Engine writes; see [local support and hosted-only behavior](examples/telemetry/README.md).                                                |
| [Send Email](examples/send-email/README.md)                             | Partial      | One plain-text message per invocation, with sender and recipient restrictions. Tested offline with simulated delivery.                                                                                                |
| [Workers AI and Vectorize](examples/ai-vectorize/README.md)             | Partial      | Independent typed bindings for two bounded AI models and vector upsert/query/delete with timeouts and metadata limits. Tested offline with simulated bindings; no live inference or vector calls.                     |
| [Hyperdrive](examples/hyperdrive/README.md)                             | Partial      | Scoped, redacted connection configuration without a bundled database client; local PostgreSQL access and cleanup verified, hosted pooling/TLS/remote unverified.                                                      |
| [Worker events](worker/EVENTS.md)                                       | Supported    | [Queue producers/consumers (text, JSON or binary), metrics and Cron](examples/events/README.md), [inbound email and forwarding](examples/events/EMAIL.md), [Tail batches and workerd tests](examples/events/tail.md). |
| [Streaming Tail](examples/events/tail.md#streaming)                     | Experimental | Receive selected metadata per frame.                                                                                                                                                                                  |
| [Observability](worker/README.md#observability)                         | Supported    | Log with `std.Log` and enable structured logs and Workers spans with `--tracing`.                                                                                                                                     |
| [Durable Objects](examples/objects/README.md)                           | Partial      | Typed namespaces, IDs, stub Fetch, one local class, [SQLite, transactions and alarms](examples/objects/STORAGE.md).                                                                                                   |
| [WebSockets](examples/sockets/README.md)                                | Partial      | Server upgrades, text and binary messages, close, errors and Durable Object hibernation callbacks.                                                                                                                    |
| [Service Binding RPC](examples/rpc/README.md)                           | Partial      | Declared unary calls, scalar results and invocation-scoped remote targets.                                                                                                                                            |
| [Dynamic Dispatch](examples/dispatch/README.md)                         | Partial      | Generated namespace accessors, bounded target/props/limits and a closed selector. Local synthetic coverage; hosted dispatch requires verification.                                                                    |
| [Workflows](examples/workflows/README.md)                               | Partial      | Typed `Workflow` binding operations, generated `WorkflowEntrypoint` class, durable `step.do`/`step.sleep` with retries, cancellation and restart/replay. Local Wrangler simulation only.                              |
| [Other entrypoints](worker/EVENTS.md#other-entrypoints)                 | Missing      | Inbound `connect` and pipeline transforms.                                                                                                                                                                            |

## Verify

```sh
blood pkg fetch
blood check --frozen
blood lint
node tools/bloods.mjs test
vp run build
```

The native tests cover the portable Web APIs and router. The build compiles
the examples. See [PR correctness checks](.github/CORRECTNESS.md) for binding
and adapter tests. Follow the [event checks](worker/EVENTS.md#verification)
and example guides for local runtime coverage. Hosted delivery, telemetry and
dynamic dispatch need separate verification.

Use the [Deltick benchmarks](bench/README.md) to compare Blood with
workers-rs, TypeScript or a Git revision in local Wrangler.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/), for example
`fix(r2): preserve the range length`. `pnpm install` sets up the Vite+
`commit-msg` hook to run commitlint. If you already use a custom hooks
directory, check `pnpm exec vp hooks status` and have your existing
`commit-msg` hook run `pnpm exec commitlint --edit "$1"`.

## License

[MIT](LICENSE). Source and redistribution notices accompany the
[WHATWG labels](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/encoding_labels.blood),
[single-byte](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/encoding_single_byte_indices.blood) and
[multibyte indexes](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/encoding_multibyte_indices.blood),
[Unicode properties](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/url_idna_properties.blood) and
[adapted Web Platform Tests](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/encoding_wpt_tests.blood).
