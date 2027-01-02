# Dynamic Dispatch

The [handler](src/main.blood) selects a tenant Worker at runtime through the
generated [`TENANTS`](src/ext/bindings.blood) dispatch namespace accessor. It
forwards a fresh GET request and returns a JSON summary of the target status
and body. This is separate from statically named [Service bindings](../fetchers/README.md).

## API

```blood
let options = worker.DispatchOptions {
    limits: worker.DispatchLimits { cpu_ms: .Some(50), sub_requests: .Some(5) },
}
env.TENANTS().fetch(target, move request, options, state)
```

- `dispatch_namespaces` generates `worker.DispatchNamespace` accessors and a
  closed selector for declared binding names. The namespace name and optional
  outbound Worker configuration stay in Wrangler and never appear in generated
  source. Named environments declare their own bindings. In pinned Wrangler
  4.177.0 `namespace` is optional in the schema and local conversion defaults
  it to the binding name, but `wrangler deploy` requires an explicit
  `namespace` (omitted dry-run values report `inherit`); set it explicitly.
  Empty `namespace`, `service`, `environment` or parameter names are rejected.
  The `dispatch_namespace` Env accessor name is reserved; `Vars` and `Secrets`
  names and aliases keep working.
- `target` is a dynamic Worker script name: 1–256 bytes of lowercase letters,
  digits, `_` and `-`, starting with a letter, digit or `_`.
- `DispatchOptions.props` is an optional `std.json.Value` object passed as the
  target Worker's `ctx.props`; its encoded JSON is limited to 16 KiB.
- `DispatchLimits.cpu_ms` is 1–300,000 when set and
  `DispatchLimits.sub_requests` is 1–10,000,000 when set. `None` omits a limit.
  Per-call `outbound` values are not supported.

The call returns `worker.Step<State>` through `worker.BoundFetch` and resumes
as `.Fetched` or `.Failed` on an HTTP-capable event. Reacquire the namespace
from `ctx.env()` on resume. The request follows the shared
[outbound rules](../../pkg/worker/README.md#http) and consumes one operation from
the 16-operation invocation budget.

## Results and isolation

| Outcome                                                            | Result                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Target HTTP response (including 4xx/5xx)                           | `.Fetched(response)`                                                                    |
| Invalid target, option value or non-object props                   | `.Failed(.Invalid("Invalid dispatch request"))`, before lookup, serialization or upload |
| Oversized props                                                    | `.Failed(.LimitExceeded)`, before lookup                                                |
| Undeclared, cross-family, missing or stale namespace               | `.Failed(.Invalid("Unavailable fetch binding"))`                                        |
| Missing target, throwing `get`, Promise/thenable or malformed stub | `.Failed(.Invalid("Unavailable dispatch target"))`                                      |
| Remote exception or thrown resource-limit error                    | `.Failed(.Network("HTTP request failed"))`, with no diagnostic text                     |
| Exhausted operation budget                                         | `.Failed(.LimitExceeded)`                                                               |

`namespace.get` is called synchronously and never awaited; Promise/thenable
results are rejected without invoking `then`, and rejected native Promises are
observed without an unhandled rejection. The selector exposes only declared
namespaces. A failure never falls back to global Fetch or another namespace.
Each invocation owns its namespace handle, stub, uploads, response streams and
continuation state; concurrent requests do not share them, and
pre-dispatch abort plus cancellation/error paths release reader locks.

## Routes

The example accepts `GET` except where noted and has no authentication.

| Route                  | Action                                               | Expected result                    |
| ---------------------- | ---------------------------------------------------- | ---------------------------------- |
| `/health`              | Local JSON health response                           | `200` JSON with `body: "ok"`       |
| `/dispatch/<target>`   | `env.TENANTS().fetch(target, ...)` with fixed limits | Target response summarized as JSON |
| `/undeclared`          | `worker.Env.dispatch_namespace(env, "OTHER")`        | `409 Unavailable fetch binding`    |
| `/dispatch/bad.target` | Invalid dynamic target                               | `400 Invalid dispatch request`     |

The example has no deploy or development script. No hosted dispatch, account
resource, secret or paid operation is used.

## Verify

Install the workspace from the Bloods root with `pnpm install --frozen-lockfile`.
Then build the example and run the controlled adapter test:

```sh
cd workers/examples/dispatch
blood run worker_build -- dispatch_demo.fetch --typed --strict
cd ../..
node --unhandled-rejections=strict tests/dispatch.mjs
```

`dispatch.mjs` loads the real generated Wasm and adapter with synthetic
in-memory dispatch namespaces. It covers successful dispatch with props and
limits, streaming and cancellation, missing targets, invalid parameters,
oversized props, remote exceptions, operation limits, concurrent invocation
isolation, closed selectors and proof that neither global Fetch nor another
namespace is called. The fixture and native manifest/packet tests also check
config validation, generated accessors, target bounds and no secret-like
configuration values in generated source.

## Local and hosted coverage

Pinned Wrangler 4.177.0 rejects `dispatch_namespaces` bindings for local
development and reports that `remote: true` is required to access a hosted
resource. Local Wrangler cannot establish successful dynamic dispatch or
missing-target runtime behavior without a Workers for Platforms account.
Accordingly:

- **Covered locally:** generated accessors and closed selector, request and
  response handling, option/props bounds, operation limits, errors, cleanup
  and no-fallback behavior through the generated Wasm adapter.
- **Not covered locally:** real Workers for Platforms namespace resolution,
  hosted target execution, per-invocation `cpuMs`/`subRequests` enforcement
  and hosted `dynamic_dispatch_tunnel_exceptions` behavior. Verify these on a
  hosted Workers for Platforms account with a target Worker in the configured
  namespace before relying on them in production. Do not enable `remote: true`
  or deploy merely to run tests.

See the [Workers for Platforms dynamic dispatch documentation](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/dynamic-dispatch/)
and [custom limits](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/custom-limits/).
