# worker_build

Run the builder from the **example directory**. Its working directory selects
the consumer package and Wrangler config. For example, from
`workers/examples/r2`:

```sh
blood run worker_build -- types --check
blood run worker_build -- r2_demo.fetch --stream --tracing --typed
```

Each example's package `build` script runs the matching command.
`--stream` selects live uploads; `--tracing` enables the
[structured std.Log subscriber](../worker/README.md#observability). `--typed` verifies the
generated accessors before compiling.

For standalone and external use, including the wrapper script and Git app
constraints, see [EXTERNAL.md](../../EXTERNAL.md).

[`src/bundle.blood`](src/bundle.blood) discovers handler hooks and stages a
temporary Blood workspace containing `web_sys` and `router` from the root
`pkg/web/` directories, `worker` from `workers/pkg/worker`, the consumer and a
generated entry, together with the `.blood.in` adapters. It copies no lockfile
and uses no package cache. It checks Wasm imports and fills in the host calls
in [`entrypoint.mjs`](entrypoint.mjs).
Wrangler loads `build/entrypoint.mjs` alongside `build/worker.wasm`.
Use Blood 0.0.30 for both the builder and its compiler subprocesses.
`BLOOD_BIN` can select an absolute compiler path. A version mismatch stops
the command before generation or staging. See the [upgrade notes](../../COMPATIBILITY.md#blood-0030).
Set `BLOOD_WASM_LD` to the linker path if `wasm-ld` isn't on `PATH`.

## Binding boundary

The application still returns, for example, `.Kv(env.STORE().get(key), move state)`
and receives `worker.ResourceEvent` in `fetch_resume`. The builder stages
[KV](kv.blood.in), [R2](r2.blood.in) and [D1](d1.blood.in) according to the
selected manifest and resume type. These files compile into Wasm.

The private [Storage service and RuntimeStorage layer](ports.blood.in) plan
one operation and interpret its outcome. Synchronous imports register fixed
native calls for the invocation. For example, Blood registers prepare and
bind in statement order and submits a batch once. The host starts the calls
after Wasm returns, awaits the native promise, and resumes on a fresh stack.
It retains native objects and live streams; only owned bytes and scalar
identifiers cross turns. KV bytes travel separately from metadata. SQL BLOB
arguments use numeric arrays on the wire and typed arrays in the native call.

The builder checks linked import names and the new port signatures. A new
method needs a declared receiver and fixed arguments in the
[method table](src/bindings.blood). Keep validation, defaults, error mapping
and decisions about retry safety in Blood. Native diagnostic text is private
to result decoding and must never be logged or included in a resume event.

## Generated bindings

`queues.producers` generates [scoped Queue accessors](../worker/ENV.md).
`queues.consumers` only subscribes the Worker. Queue binary bodies and
`Queue.metrics()` use the existing producer selector and step family 253;
handlers opt in to metrics with `worker.QueueMetricsEvent`, which includes all
earlier results. For `app.fetch`, the builder also checks for `fetch_queue`,
`fetch_scheduled`, `fetch_email`, `fetch_tail` (or `fetch_trace`),
`fetch_tail_stream` and `fetch_test` in the same namespace. Each exact sibling
adds a module export. An events-only Worker can omit `fetch` and still use
`app.fetch` as the callback prefix. See [event lifetimes and results](../worker/EVENTS.md).

`blood run worker_build -- types` writes `src/ext/bindings.blood` in the
app's namespace. Commit this file with the app. It defines a local
`Bindings` trait for `worker.Env` and borrowed `Vars` and `Secrets` views
when declared. Storage accessors such as `env.DB()` are pure. Reading
`env.vars().API_URL()` needs `worker.Environment` and can fail with
`worker.EnvError`. See [runtime binding semantics](../worker/README.md#bindings).

`types` infers the namespace from `src/main.blood` or accepts an explicit
name (`types d1_demo`). `types --check` compares every byte without
regenerating. Use matching `--config` and `--env` options for generation,
checks, the Worker build and Wrangler:

```sh
blood run worker_build -- types d1_demo --config wrangler.jsonc --env staging
blood run worker_build -- types d1_demo --config wrangler.jsonc --env staging --check --strict
blood run worker_build -- d1_demo.fetch --tracing --typed --config wrangler.jsonc --env staging
```

The local parser looks for `wrangler.jsonc` then `wrangler.json`. It
supports comments and trailing commas, excludes TOML and never loads
dotenv, secret files or dashboard resources. Host selectors and accessors
share one target. Without `--env` it uses the root. Named environments
do **not** inherit root KV, R2, D1, variable or secret declarations. The target,
effective compatibility date and flags contribute to drift detection.
Resource IDs and variable values stay out of generated source.

[`services`](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/)
entries generate `worker.Service` accessors. Named environments declare their
own services. [`assets.binding`](https://developers.cloudflare.com/workers/static-assets/binding/)
generates a `worker.Assets` accessor. Wrangler inherits the root `assets`
object unless the environment replaces it. Directory-only assets have no
accessor. Set `run_worker_first` when matching files should reach your handler.
The generated selector pairs each name with its family and exposes only
`fetch(request)` through the existing HTTP continuation.

[`dispatch_namespaces`](../../examples/dispatch/README.md) generates
`worker.DispatchNamespace` accessors and a closed `get` selector for each
declared binding name. Named environments do not inherit these declarations.
The parser validates the pinned Wrangler shape (`binding`, optional `namespace`,
`outbound` with `service`/`environment`/`parameters`, optional `remote`) and
rejects empty `namespace`, `service`, `environment` or parameter names when
supplied. It keeps namespace names and outbound configuration out of generated
Blood and JavaScript. The `dispatch_namespace` Env accessor name is reserved
like `send_email`; `Vars` and `Secrets` names and aliases keep working.

In pinned Wrangler 4.177.0, `namespace` is optional in the configuration
schema and validator, and local binding conversion defaults it to the binding
name (`getRemoteId(namespace) ?? binding`). `wrangler deploy` instead requires
an explicit `namespace` and rejects omitted values (dry-run reports `inherit`),
and the docs mark it required. The builder accepts an omitted `namespace` for
typed generation to match the schema and emits no default into source; set it
explicitly for deployment.

Dynamic target validation and options live in `worker`; only declared
namespaces are selectable, and failed dispatch never falls back to global
Fetch or another namespace. Non-dispatch Fetch commands omit the optional
dispatch wire object, preserving prior command fields and the 128 KiB
metadata boundary. Pinned Wrangler 4.177.0 rejects local dispatch namespace
development, so the example documents synthetic local tests and hosted-only
verification.

[`send_email`](../../examples/send-email/README.md) generates `worker.SendEmail`
accessors. Declare the bindings separately for each named environment. The
adapter for `worker.SendEmailEvent` includes the selected address restrictions
in its generated JavaScript. Treat build artifacts as sensitive. Rebuild after
editing an address, even when the generated Blood accessor is unchanged.

[`ai` and `vectorize`](../../examples/ai-vectorize/README.md) generate independent
`worker.Ai` and `worker.Vectorize` accessors and selectors. Validate `ai`
objects with a binding name and optional boolean `staging`/`remote`, and
`vectorize` arrays with a binding name, a 1–64 byte `index_name` and optional
boolean `remote`. Index names and flags stay out of generated source. Named
environments declare their own bindings; `Env` accessors named `ai` and
`vectorize` require stable aliases (`Vars` and `Secrets` may use those names).
A resume handler using `worker.AiEvent` enables step
family 254 through the closed `run`, `upsert`, `query` and `delete`
subcommands. `worker.AiEvent` includes the `QueueMetricsEvent` cases, so selecting
it also compiles the Send Email continuation support.

`workflows` generates typed `worker.Workflow` accessors and one generated
`WorkflowEntrypoint` export for the declared local `class_name`. Named
environments must declare their own `workflows`; `script_name`, unsupported
fields and more than one local Workflow entry are rejected. The workflow name
and limits stay out of generated Blood source; the class name contributes to
the drift stamp. Use matching `--config` and `--env` for `types` and the build.
See [declared workflows](#declared-workflows).

`version_metadata`, `ratelimits` and `analytics_engine_datasets` generate
`worker.VersionMetadata`, `worker.RateLimit` and `worker.AnalyticsEngine`
accessors, subject to the same aliases, collision checks and named-environment
isolation. Their declarations are validated locally (binding names, positive
integer `namespace_id`, `simple.limit`, `period` 10 or 60, optional
`scope: "global"`, dataset names and optional boolean `remote`) while
configuration values such as limits, periods, scopes, namespace IDs and
dataset names are omitted from generated source. See the
[local telemetry example](../../examples/telemetry/README.md).

`hyperdrive` generates `worker.Hyperdrive` accessors with the same aliases,
collision checks and named-environment isolation. Entries require a binding
name and id, optionally a validated PostgreSQL/MySQL `localConnectionString`
and boolean `remote`; IDs and connection values are omitted from generated
source, selectors and compiled artifacts, and diagnostics never echo them or
unknown field keys. URL validation uses
`std.text.eq_ignore_ascii_case` for schemes and rejects multiple `@`
separators, malformed bracketed hosts, bad percent escapes and fragments.
The selector reads each declared name once and accepts only objects with a
callable `connect`; the synchronous environment read reads `connectionString`
once, uses a zeroed host buffer and adds no native binding method, port or
resume family. Declared Hyperdrive names are guarded from generic environment
reads (kind other than 4). The name `hyperdrive` is reserved only for `Env`
methods, not for `Vars` or `Secrets`. See the
[Hyperdrive example](../../examples/hyperdrive/README.md).

`durable_objects.bindings` generates `worker.DurableObjectNamespace`
accessors. Declare the local class and its migration in Wrangler as in the
[counter example](../../examples/objects/README.md). Select one class per build.
For a handler named `fetch`, provide `fetch_resume`, a JSON-serializable
`ObjectState`, `fetch_object_init(id)` and
`fetch_object(req, env, ctx, id, mut state)`. The builder exports the
configured class. The runtime supplies its ID independently of request
headers. The class handles buffered HTTP requests and replies synchronously.

The initializer runs lazily on the first buffered request. Only the class
instance retains its state, as at most 64 KiB of owned JSON. The handler
reads the previous snapshot after body buffering and replaces it on a
successful turn, including ordinary HTTP error replies. A trap or invalid
reply discards the pending update. Eviction releases the snapshot without
a final callback. For [persistent state and alarms](../../examples/objects/STORAGE.md),
use a SQLite-backed class. The optional `fetch_object_alarm(env, ctx, id, mut state)`
hook returns `true` to acknowledge or `false` to request retry. Its presence
enables the alarm service and the generated class's `alarm()` method.

### Declared workflows

A local `workflows` entry with `binding`, `name`, `class_name` and optional
`limits.steps` (1–25,000) exports a `WorkflowEntrypoint` subclass under
the declared name in the JavaScript entrypoint and generates a typed
`env.<BINDING>()` accessor returning `worker.Workflow`. The class's `run` method
drives Blood through these required callbacks in the same namespace:

```blood
pub fn workflow_run(event: worker.WorkflowRunEvent, env: worker.Env, ctx: worker.Context)
    -> worker.WorkflowAction<State>

pub fn workflow_resume(result: worker.WorkflowStepOutcome, state: State, env: worker.Env, ctx: worker.Context)
    -> worker.WorkflowAction<State>

pub fn workflow_step(input: worker.WorkflowStepInput, env: worker.Env, ctx: worker.Context)
    -> worker.Step<State>
```

Add `pub fn workflow_step_resume(move event: worker.WorkflowEvent, state: State, ctx: worker.Context) -> worker.Step<State>`
when a step body needs asynchronous binding operations; it must use
`worker.WorkflowEvent`. `workflow_step` runs synchronously or returns a pending
`Step` operation that resumes through `workflow_step_resume`. `WorkflowAction.Do`
calls the platform's real `step.do(name, config, callback)` with the configured
`retries` (limit up to 10,000, millisecond delay, backoff), `timeout_ms` and
`sensitive`, `WorkflowAction.Sleep` calls real `step.sleep`, `.Complete` returns
validated JSON output and `.Fail` throws `NonRetryableError`. Step bodies return
`Step.Value(json)` (64 KiB), `Step.Retry(message)` for platform-managed retries,
or `Step.Fatal(message)` for immediate failure. The generated class keeps only
owned state between platform calls and releases each Wasm invocation scope even
when a step or run fails. See the [Workflow example](../../examples/workflows/README.md).

The builder rejects missing `workflow_run`, `workflow_resume` or `workflow_step`
callbacks when a local Workflow is declared. A Worker can declare a Workflow
without a Fetch handler; `workflow_run` is discovered by `blood map` alongside
Fetch and event siblings. Regenerate accessors with `blood run worker_build --
types` after changing `workflows` or aliases. `worker.Operation` has a new
`.Workflow(action)` arm, and `worker.WorkflowEvent` includes every
`AiEvent` result plus `.Workflow`.

### Typed host Web APIs

Declare `needs { web_sys.WebHost }` on a Fetch handler and build with
`blood run worker_build -- app.fetch --web-host`. This enables access to
the runtime's URL, URLSearchParams, Headers and TextEncoder through typed
Wasm imports. See the [consumer](../../fixtures/web_host.blood.in)
and [local Wrangler test](../../tests/web-host.mjs).

The builder copies the pre-generated host modules into `build/web_sys/`
and supplies the upstream `WasmWeb` layer in the generated entry. Handles
expire when the synchronous Wasm call returns. Copy values into owned state
before returning a `Step`. Ordinary builds omit the imports and host module
references. The SDK keeps Fetch dispatch and Cloudflare binding policy in
its own adapter. The staged `web_sys` package is unchanged.

### Declared Service Binding RPC

Place `rpc.json` beside the Wrangler config. Use the original service
binding name on the client and `$self` on the server. For example:

```json
[{ "binding": "API", "method": "echo", "input": "str", "output": "str" }]
```

Set the client service binding's `entrypoint` to `BloodRpc`. Regenerate
both apps with `blood run worker_build -- types` and build with `--typed`.
This example generates `rpc_API_echo(env, arg, move state)` and requires
`fetch_rpc_echo(arg: str) -> Option<str>` on the server. Returning `None`
rejects the remote call. Server callbacks are synchronous.

Each method takes one `str`, `i32` or `bool` and returns one such value.
A string method may instead declare `output: "capability"`. Its factory
returns an initial string. For a method called `open`, implement
`fetch_rpc_open_call(saved: str, arg: str) -> Option<str>` for subsequent
calls. The client owns a [scoped reference](../worker/README.md#service-binding-rpc)
to that target. Encoded scalar inputs and outputs are limited to 64 KiB.

### WebSocket upgrades

Define `fetch_upgrade` and `fetch_socket` together to enable the
[WebSocket adapter](../../examples/sockets/README.md). Requests with
`Upgrade: websocket` go directly to the upgrade hook. Apply authentication
and routing there too; the regular Fetch handler does not run first.
The hook returns `worker.Upgrade.Pair(attachment)` to accept,
`Forward(stub)` to pass the original handshake to a local object, or
`Reject(status)` to refuse. Inside the object the hook receives its
serialized ID and cannot forward again.

The synchronous socket callback gets a message or terminal event, the
object ID (empty for ordinary sockets), and a mutable UTF-8 attachment
of up to 4 KiB. It can send one text or binary reply, close, fail or
return `None`. Close and error callbacks are terminal; their output is
ignored. Durable Objects restore the connection attachment on each event.
No Wasm memory or invocation handles persist between calls.

Messages are limited to 64 KiB in each direction. Send buffering is
bounded at 1 MiB, charging 16 bytes per message in addition to the payload.
On hosts without `bufferedAmount` that budget applies to the connection's
lifetime. Exceeding the inbound or buffering limit closes with 1009.
Adapter or handler failure closes with 1011.

### Binding aliases

For punctuation, keywords or collisions, map the original name to a
stable method in `bindings.aliases.jsonc` beside the Wrangler config,
for example `{"my-cache":"CACHE"}`. This leaves the runtime name unchanged.
Use unique names and a single alias file. Object and array variables generate
generic `std.Json` reads. Numbers, booleans, null and unsupported binding
families produce warnings; `--strict` treats them as errors.

Use Wrangler's `secrets.required` array for traditional secret **names**.
These generate redacted callback accessors. `secrets_store_secrets` generates
scoped `worker.SecretStoreSecret` handles; store IDs, secret names inside
stores and values are omitted from generated source. The builder reads a
local Wrangler JSON(C) manifest even without `--typed` to guard declared
secrets against plain reads and restrict dynamic handles. A plain HTTP
build without a config still works. Use matching build and runtime configs:
the host cannot infer whether an unlisted string is sensitive.

### Bootstrap and migration

If the app already calls missing accessors, `blood run` can fail before the
generator starts. `worker_build` is a checkout-only CLI package: in Blood 0.0.30
it cannot be a fetched Git application dependency. Build a standalone tool
from the matching Bloods checkout, then use it from the affected application
directory. See [EXTERNAL.md](../../EXTERNAL.md) for the wrapper and external
layout.

```sh
# From the Bloods root:
mkdir -p "$HOME/.local/bin"
blood build worker_build -o "$HOME/.local/bin/worker_build"
# From the affected app:
"$HOME/.local/bin/worker_build" types
"$HOME/.local/bin/worker_build" types --check
```

`types` creates `src/ext/` and moves a recognized legacy `src/bindings.blood`
there before refreshing it. `--check` and `--typed` reject the old location.
If both files exist, inspect them and remove the redundant generated copy
before rerunning. The generator refuses to move or overwrite unrecognized
files. Keep custom extensions in separately named source files.
