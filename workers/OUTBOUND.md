# Outbound Fetch options

This is the detailed matrix for `worker.Step.Fetch` (global Fetch),
`worker.Service.fetch` / `worker.Env.service(...).fetch` and
`worker.Assets.fetch` / `worker.Env.assets(...).fetch`. Global Fetch, Service
and Assets share one outbound adapter. Portable `web_sys.Request` construction
and its native tests remain independent of `worker`, `worker_build` and
Cloudflare; the checked-in adapter fixtures and tests below are SDK-only
verification.

Categories describe what Workers dispatch does with each field:

- **Forwarded** — passes the resulting value or a derived native `Request`
  option to the host for that target.
- **Locally enforced** — the adapter enforces the outcome before dispatch or
  through its host controller, independently of native option support.
- **Value-only** — portable construction stores and validates the field, but
  dispatch passes no host option for it and host behavior does not depend on it.
- **Rejected** — dispatch returns `.Failed(.Invalid(...))` before binding
  lookup, payload serialization or upload transfer.

## Field matrix

| Field             | Portable construction                                                 | Global Fetch                 | Service                      | Assets                       | Dispatch notes                                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------- | ---------------------------- | ---------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`          | Validate token, reject forbidden methods, normalize standard methods. | Forwarded                    | Forwarded                    | Forwarded                    | Assets only serves GET and HEAD; other methods receive the host's `405`.                                                                                                                              |
| `headers`         | Apply the request guard; explicit headers replace inherited ones.     | Forwarded                    | Forwarded                    | Forwarded                    | Local filter removes `host`, `content-length`, `connection`, `transfer-encoding`, `upgrade` and `proxy-authorization`. Inherited `Cookie` and `Authorization` are omitted unless explicitly replaced. |
| `body`            | Reject GET/HEAD bodies. Inheriting transfers; `try_clone()` copies.   | Forwarded                    | Forwarded                    | Forwarded                    | Sends buffered bytes or an invocation stream within ownership and 4 MiB buffer limits. Assets serves only GET/HEAD, so body-bearing POST/DELETE receives the host's `405` and no body is consumed.    |
| `referrer`        | Parse or normalize.                                                   | Value-only                   | Value-only                   | Value-only                   | No host option or `Referer` header is added.                                                                                                                                                          |
| `referrer_policy` | Store policy.                                                         | Value-only                   | Value-only                   | Value-only                   | No host option.                                                                                                                                                                                       |
| `mode`            | Check mode restrictions and select guard.                             | Value-only                   | Value-only                   | Value-only                   | No browser CORS enforcement. Command `mode` is upload transport, not Fetch mode.                                                                                                                      |
| `credentials`     | Store value.                                                          | Value-only                   | Value-only                   | Value-only                   | No cookie jar. Header filtering applies independently.                                                                                                                                                |
| `cache`           | Check `OnlyIfCached` against mode.                                    | Forwarded                    | Forwarded                    | Forwarded                    | Default omits the option. `no-store` and `no-cache` are forwarded; `reload`, `force-cache` and `only-if-cached` are **Rejected** before dispatch.                                                     |
| `redirect`        | Store behavior.                                                       | Forwarded / locally enforced | Forwarded / locally enforced | Forwarded / locally enforced | `follow` and `manual` are forwarded. `error` uses host `manual` and locally rejects 301, 302, 303, 307 and 308, including responses without `Location`.                                               |
| `integrity`       | Preserve metadata.                                                    | Rejected                     | Rejected                     | Rejected                     | Any nonempty value fails with `Unsupported request integrity` before binding lookup or upload. Empty or omitted performs no check. Host support is not verified.                                      |
| `keepalive`       | Reject a new stream body with keepalive.                              | Value-only                   | Value-only                   | Value-only                   | No host option or lifetime guarantee. Server construction preserves the field, including with a stream.                                                                                               |
| `priority`        | Store hint; fresh construction resets inherited hint.                 | Value-only                   | Value-only                   | Value-only                   | No host scheduling option.                                                                                                                                                                            |
| `duplex`          | Require an explicit setting for a new stream body.                    | Locally enforced             | Locally enforced             | Locally enforced             | The adapter derives native `duplex: "half"` only for an upload stream; otherwise it is omitted.                                                                                                       |
| `signal`          | Create a dependent signal.                                            | Locally enforced             | Locally enforced             | Locally enforced             | Pre-dispatch abort state returns Aborted or Timeout before lookup/upload. Supported timers and linked request disconnects drive a host controller and forward its signal.                             |

## Dynamic Dispatch

`worker.DispatchNamespace.fetch(target, request, options, state)` uses the
same outbound adapter and field matrix as Global Fetch, Service and Assets.
The declared namespace binding is selected by generated JavaScript; the
dynamic target and dispatch options are validated in Blood before the host
resolves `namespace.get(target, args, options)`. The supported options are a
JSON object `props` (at most 16 KiB encoded) and optional positive limits
`cpu_ms` (1–300,000) and `sub_requests` (1–10,000,000). Per-call `outbound`
parameters are unsupported.

Invalid targets, options and props fail `.Failed(.Invalid("Invalid dispatch
request"))` or `.Failed(.LimitExceeded)` before namespace lookup, payload
serialization or upload transfer. Undeclared, cross-family, missing or stale
namespace bindings fail `.Failed(.Invalid("Unavailable fetch binding"))`.
Missing targets, throwing `get` calls, Promise/thenable results and malformed
stubs fail `.Failed(.Invalid("Unavailable dispatch target"))`. `get` is
resolved synchronously and never awaited; bad thenables are rejected without
invoking `then`, and rejected native Promises are observed to avoid unhandled
rejections. A remote exception or thrown limit error becomes
`.Failed(.Network("HTTP request failed"))`; normal HTTP 4xx/5xx responses are
`.Fetched(response)`. No failure falls back to global Fetch or another
namespace, and raw host diagnostics are not exposed.

Dispatch commands carry one optional `dispatch` object on the existing
outbound wire. Non-dispatch Global Fetch, Service and Assets commands omit
that field entirely, preserving their legacy wire fields and 128 KiB command
boundary. Pre-dispatch abort and stream cancellation checks do not resolve a
namespace or fall back.

Dynamic Dispatch uses the existing `BoundFetch` continuation, not a new step
flag, and consumes the same operation budget, state, body, metadata and stream
limits. The [controlled adapter test](tests/dispatch.mjs) covers success,
props, limits, bounds, missing targets, remote exceptions, closed selectors,
concurrent invocation isolation, cancellation and no fallback. Pinned Wrangler
4.177.0 refuses local `dispatch_namespaces` development; successful Workers for
Platforms dispatch requires hosted verification.

## Observed host inputs

The SDK adapter test (`tests/outbound.mjs`) runs real local Wrangler workers
for global Fetch, a service binding and an assets binding against local HTTP
origins. The pinned local workerd reports `2026-12-17`; the test configuration
requests `2026-12-29`. This is SDK-only evidence; it does not add Cloudflare
dependencies to `web_sys`.

The [controlled adapter test](tests/fetchers.mjs) records the native
`Request` constructor inputs before host defaults apply. For each target it
checks the filtered headers, method, body, redirect, cache, signal and
absence of value-only options. It builds both buffered and streaming
handlers to check that only a live upload sets `duplex: "half"`. These
observations also cover Assets, whose static responses cannot echo inputs.

- **Redirects.** For global Fetch and Service, `follow` follows the redirect
  and marks the response as redirected; `manual` returns the 3xx response and
  `Location`; `error` returns `.Failed(.Network("HTTP request failed"))` for
  301, 302, 303, 307 and 308 even without `Location`. Status 304 is not a
  redirect rejection. A Service binding follows redirects by re-dispatching
  the redirected URL to the bound service, including cross-origin URLs, rather
  than making a public network request. Assets follows its HTML redirects
  (`/sub` to `/sub/`) with `follow`, returns the `307` with `manual`, and
  rejects that `307` with `error`.
- **Credential filtering.** Inherited `Cookie`, `Authorization` and
  `Proxy-Authorization` are removed before dispatch; explicit replacement
  headers are forwarded. The local filter removes host/framing/connection/
  upgrade/proxy-authorization headers before the Service target sees them.
  Global Fetch recomputes host and framing headers. On a followed cross-origin
  redirect, workerd strips explicit `Authorization` but keeps explicit
  `Cookie` and custom headers for both global Fetch and Service; same-origin
  redirects keep both credentials. Use `manual` and inspect every hop when
  that distinction matters.
- **Cache.** Default sends no host cache option. For `no-store` and `no-cache`,
  global Fetch reaches the origin with `Cache-Control: no-cache` and
  `Pragma: no-cache`; the Service receiver sees cache metadata in its `cf`
  object (`cacheTtl: -1`, `cacheLevel: "bypass"`, `cacheControl: "no-store"`
  for `no-store`; `cacheForceRevalidate: true` for `no-cache`). Assets accepts
  both modes and serves the same static response without an observed caching
  effect. Do not rely on request cache mode for cross-target caching; use the
  Cache API explicitly.
- **Headers.** Global Fetch accepts and normalizes ordinary headers; Service
  receives the filtered list; Assets serves matching files for GET/HEAD.
  Value-only fields add no `Referer`, `Cookie` or other host headers.
- **Deadlines and cancellation after headers.** A deadline that expires after
  the upstream response headers:
  - for a buffered request, returns `.Failed(.Timeout)` and cancels the
    upstream stream (observed by origin cancellation counts for global Fetch
    and Service);
  - for a streamed response, fails the response body after headers and cancels
    the upstream stream for global Fetch and Service. For Assets the
    controlled test stalls the body because a static file can finish before
    the deadline. Wrangler checks the complete 3 MiB file and client cancellation;
  - preserves the distinction between linked request aborts (`.Failed(.Aborted)`)
    and timers (`.Failed(.Timeout)`); pre-aborted signals fail before any
    upstream request.

  Local Wrangler's dev proxy did not propagate a client cancelling the
  received response body to the upstream worker stream in this test. The
  generated-adapter mock suite (`tests/fetchers.mjs`) covers linked incoming
  signal abort and timer cancellation after headers, including upstream abort
  observation. Client-disconnect cancellation after headers through hosted or
  direct-workerd sockets remains outside this local Wrangler check.

## Negative combinations

- Nonempty `integrity` (including whitespace) fails with
  `.Failed(.Invalid("Unsupported request integrity"))` across all targets
  before binding lookup, payload serialization or upload; `""` is accepted.
  Integrity rejection takes precedence over invalid cache rejection.
- `cache: reload`, `force-cache` or `only-if-cached` fails with
  `.Failed(.Invalid("Unsupported request cache mode"))` across all targets
  before binding lookup, payload serialization or upload. The generated
  adapter test observes zero payload bytes, zero uploads and no binding
  lookup; `OnlyIfCached` is still rejected on Worker dispatch even where
  server construction preserves it.
- `redirect: error` rejects every redirect status with or without `Location`;
  `304` passes through. Assets' `/sub` and `/sub/index.html` redirect `307`
  values are rejected in error mode.
- Assets returns the host's `405` for POST/DELETE and serves HEAD with an empty
  body. Constructing a GET/HEAD request with a body still fails
  `Request.new` locally.

## Migration guidance

- Rejected cache modes now fail before payload serialization and binding
  lookup. An unsupported mode returns
  `.Failed(.Invalid("Unsupported request cache mode"))` even when serializing
  the full request metadata would previously have exceeded the 128 KiB
  command limit and returned `.LimitExceeded`. Applications must
  not rely on the body being consumed, an upload stream being claimed, or a
  binding being resolved before this failure.
- Cross-target host behavior differs even though the SDK classification is
  shared. A Service binding `.Follow` stays within the bound service for
  redirected URLs; global Fetch follows over the network; Assets follows asset
  HTML redirects. Use `.Manual` when an upstream redirect must be inspected or
  must escape a Service binding.
- Explicit `.Follow` credentials can cross origins: the host strips
  `Authorization` cross-origin but forwards explicit `Cookie`. Do not rely on
  `.Follow` to withhold cookies across origins; use `.Manual` and per-hop
  validation. Inherited credentials remain omitted.
- Assets is a static GET/HEAD surface. Use Service or global Fetch for other
  methods or request bodies, and expect `405` from Assets otherwise. A streamed
  Assets body can complete before a short deadline even though a large or
  stalled stream fails after headers.
- `mode`, `credentials`, `referrer`, `referrer_policy`, `keepalive` and
  `priority` remain value-only. Do not migrate code to expect CORS, cookie-jar
  or scheduling behavior from them. `duplex` stays derived for upload streams,
  and nonempty `integrity` remains rejected until host verification is
  available.
