# Web API coverage and package boundaries

The `web_sys` package from Bloods owns portable values and algorithms.
`worker` carries the invocation, binding and server policy. `worker_build` adds
transport code to the disposable build and connects it to native host objects.
`router` depends on `web_sys`; neither package requires a Workers runtime.

The evidence below covers selected algorithms, with native tests in both build
profiles. It does not establish full Web Platform Tests (WPT) conformance.

| Standard and surface                                                                                                             | Implementation and evidence                                                                                                                                                                                                                                                              | Limits and host boundary                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Fetch: Request](https://fetch.spec.whatwg.org/#dom-request), [methods](https://fetch.spec.whatwg.org/#concept-method-normalize) | `web_sys.blood`, `request*_tests.blood`: method validation and normalization, URL credentials, modes, duplex, referrer, cloning and transfer. A new portable request always selects a Fetch guard; only nonempty init refills the list.                                                  | No document base URL, origin environment, navigation or browser CORS enforcement. Server construction allows credential edits. Outbound credential omission and redirect policy belong to the adapter.                                                                                                                                              |
| [Headers](https://fetch.spec.whatwg.org/#headers-class)                                                                          | `headers.blood`, header tests: ByteString checks, immutable and no-CORS guards, sorted combined entries, separate Set-Cookie lines.                                                                                                                                                      | `get_set_cookie()` is portable. `worker` supplies the [Workers-only getAll extension](https://developers.cloudflare.com/workers/runtime-apis/headers/). Guards, credential replacement markers and raw header lines support the server adapter.                                                                                                     |
| [Response](https://fetch.spec.whatwg.org/#response-class), [Body](https://fetch.spec.whatwg.org/#body-mixin)                     | `response`, `body`, `json_response` tests: null versus empty bytes, consumption on errors, status, reason phrase, immutable redirects, typed JSON, numbers and key order. `is_ok()` covers 200–299.                                                                                      | Constructor validation can be bypassed by direct field assignment. `try_clone()` reports body errors; structural `.clone()` cannot. `read_json()` avoids the static `Response.json` name. Workers preserve validated `std.Json` bytes, including large integers; portable JSON follows JS number formatting within Blood's parser and depth limits. |
| [Service Workers: Cache](https://w3c.github.io/ServiceWorker/#cache-interface)                                                   | `cache.blood` checks HTTP(S), GET, status 206 and Vary wildcard restrictions for put. `background-cache.mjs` verifies the generated adapter with a controlled cache, including a disturbed request key and `ignoreMethod`. Basic + proxy exercise local Wrangler storage and a real hit. | `worker` selects a [Cloudflare cache](https://developers.cloudflare.com/workers/runtime-apis/cache/). The host matches keys, enforces freshness and supports range/conditional hits. No browser CacheStorage enumeration, addAll, matchAll, ignoreSearch or ignoreVary. A hit is not guaranteed after put.                                          |
| [URL and URLSearchParams](https://url.spec.whatwg.org/#api)                                                                      | `url*.blood` builds on `std.url`, adding IDNA checks, setters and ordered query pairs. URL and query tests cover escapes, duplicate keys and UTF-16 sorting. Examples use `URL.pathname()` and `params.get()`; malformed escapes follow form decoding rather than a separate error path. | Absolute inputs need no base. No document base, object URL registry or JS object identity. The [IDNA supplement](README.md#standards-and-verification) is separate from the native suite.                                                                                                                                                           |
| [Streams](https://streams.spec.whatwg.org/#rs-class), [File API](https://w3c.github.io/FileAPI/)                                 | `byte_reader`, `stream`, `blob` tests cover local locks, disturbance, tee, BYOB, UTF-8 boundaries, blob slicing, file timestamps and endings. `upload-reservation.mjs` exercises interrupted reads in local workerd.                                                                     | Borrowed readers, owned stream transfers and byte vectors replace JS promises and transferable buffers. Live streams are scoped to one invocation. `BodyPlan`, `StreamOperation`, branch IDs, byte limits and `stream_response` are host flow control. Portable writable and transform pipes accept local sources only.                             |
| [FormData](https://xhr.spec.whatwg.org/#interface-formdata), [MIME](https://mimesniff.spec.whatwg.org/#parsing-a-mime-type)      | `form_data` and `body` tests cover repeated fields, filenames, MIME parameters, CRLF framing and form decoding. File timestamps use `FileClock`.                                                                                                                                         | No HTML form or submitter constructor. The encoder chooses a deterministic boundary checked against parts.                                                                                                                                                                                                                                          |
| [Encoding](https://encoding.spec.whatwg.org/#api), [Infra Base64](https://infra.spec.whatwg.org/#forgiving-base64)               | Decoder, encoder and Base64 tests cover labels, streaming, BOM, fatal errors, padding and Latin-1.                                                                                                                                                                                       | Blood strings contain Unicode scalars; arbitrary JS strings containing lone surrogates cannot be represented directly. No browser encoding stream constructors.                                                                                                                                                                                     |
| [DOM abort](https://dom.spec.whatwg.org/#aborting-ongoing-activities)                                                            | Abort, listener and timer tests cover dependent signals, reasons, deadlines and settlement. `fetchers.mjs` checks generated cancellation and timeout handling.                                                                                                                           | Invocation clocks and native disconnect propagation require the host. A local signal is snapshotted for dispatch. Portable EventTarget supports single-target dispatch without a DOM tree.                                                                                                                                                          |

## Phase 3 replay

From the SDK root with Blood 0.0.30 and Node 24.24.0:

```sh
pnpm install --frozen-lockfile
blood pkg fetch
blood check --frozen
node tools/bloods.mjs test
node --unhandled-rejections=strict pkg/web_sys/tests/event-target-wrangler.mjs
node --unhandled-rejections=strict pkg/web_sys/tests/fetchers.mjs
node --unhandled-rejections=strict pkg/web_sys/tests/outbound.mjs
```

The [portable event tests](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/event_tests.blood)
exercise identity, capture order, removal during dispatch, `once`, linked
signals and dispatch of a pending abort subscription. The Wrangler GET
probe compares two runs with Node's native `EventTarget`, including nested
dispatch, rejection of same-event recursion, propagation controls, default
prevention and reported listener errors. Blood reports listener failures
as values. Traps are unrecoverable. Dispatch is synchronous and single-target;
there is no DOM ancestry, browser default action or trusted event.

The [native stream tests](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/stream_writable_tests.blood)
check locks and release on close, abort, cancellation in both directions,
failed transforms and overflow. With a 64-byte sink stalled for 1,000
retries, queued bytes remain at 64 and extra heap allocation is capped at
64 bytes. Local pipes resume on demand after `Blocked` or `Pending`.
The Wrangler POST probe stalls a two-byte sink, checks failure and
cancellation, then transfers a live request through `pipe_through(state)`
and checks every byte and a single final flush at four sizes. Live transfers
remain invocation-bound. See [stream limits](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/STREAMS.md).

For the separate offline differential, run these commands from a fresh
checkout of [Bloods](https://github.com/tobiasfoerg/bloods):

```sh
git switch --detach e771ef73be1bd21f41006431857fc04dca7814f5
node wpt/run.mjs
node wpt/run.mjs --negative-control
```

The [licensed selection and per-surface results](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/wpt/README.md)
cover URL, URLSearchParams, Headers, Request, Response and Body values,
errors and transitions. Of 1,470 cases, 1,439 passed and none failed.
The 31 skips comprise nine exclusions and 22 Node differences for no-CORS
headers and method overrides. Blood follows WPT in those differences;
see the [focused regressions](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/web_sys/src/headers_tests.blood#L645).
The negative control must detect a changed `href` at step zero of
`url-parse-0001`. This selection excludes live networking, events and streams.

## Outbound RequestInit behavior

`web_sys.Request.new` constructs a value. `worker.Request.new` selects server
header rules. Global Fetch, Service and Assets use the same outbound adapter.
The host receives an HTTP(S) URL without embedded credentials. Cache keys
project URL, method and headers separately and never initiate Fetch. The cells
classify each field as forwarded, locally enforced, value-only or rejected for
each target; see [outbound Fetch options](OUTBOUND.md) for observed host
inputs, negative combinations and migration guidance.

| Field             | Portable construction                                                        | Global Fetch                                                  | Service                                                       | Assets                                                        |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| `method`          | Validate the token, reject forbidden methods and normalize standard methods. | Forwarded                                                     | Forwarded                                                     | Forwarded; host returns 405 except GET/HEAD.                  |
| `headers`         | Apply the request guard; explicit headers replace inherited ones.            | Forwarded after local filtering                               | Forwarded after local filtering                               | Forwarded after local filtering                               |
| `body`            | Reject GET/HEAD bodies. Inheriting transfers; `try_clone()` copies.          | Forwarded                                                     | Forwarded                                                     | Forwarded; only GET/HEAD are served.                          |
| `referrer`        | Parse or normalize the value.                                                | Value-only                                                    | Value-only                                                    | Value-only                                                    |
| `referrer_policy` | Store the selected policy.                                                   | Value-only                                                    | Value-only                                                    | Value-only                                                    |
| `mode`            | Check mode restrictions and select the header guard.                         | Value-only                                                    | Value-only                                                    | Value-only                                                    |
| `credentials`     | Store the selected value.                                                    | Value-only                                                    | Value-only                                                    | Value-only                                                    |
| `cache`           | Check `OnlyIfCached` against request mode.                                   | Default omitted; forward `no-store`/`no-cache`; reject others | Default omitted; forward `no-store`/`no-cache`; reject others | Default omitted; forward `no-store`/`no-cache`; reject others |
| `redirect`        | Store the selected behavior.                                                 | Forward follow/manual; locally enforce error                  | Forward follow/manual; locally enforce error                  | Forward follow/manual; locally enforce error                  |
| `integrity`       | Preserve metadata on construction and cloning.                               | Rejected when nonempty                                        | Rejected when nonempty                                        | Rejected when nonempty                                        |
| `keepalive`       | Reject a new stream body with keepalive.                                     | Value-only                                                    | Value-only                                                    | Value-only                                                    |
| `priority`        | Store a supplied hint; a fresh construction resets the inherited hint.       | Value-only                                                    | Value-only                                                    | Value-only                                                    |
| `duplex`          | Require an explicit setting for a new stream body.                           | Locally enforced                                              | Locally enforced                                              | Locally enforced                                              |
| `signal`          | Create a dependent signal.                                                   | Locally enforced                                              | Locally enforced                                              | Locally enforced                                              |

Local header filtering removes `host`, `content-length`, `connection`,
`transfer-encoding`, `upgrade` and `proxy-authorization`, and omits inherited
`Cookie` and `Authorization` unless explicitly replaced. Rejected `integrity`
and unsupported cache modes fail before binding lookup, payload serialization
or upload transfer. Error redirects reject 301, 302, 303, 307 and 308 even
without `Location`; `304` passes through. Default cache omits the option, and
`duplex` derives native `half` only for upload streams.

## Consumers and host extensions

- The router's patterns, captures, middleware, `ANY`, HEAD fallback and 405
  responses are application routing choices. Method registration uses Fetch
  normalization; dispatch preserves extension method case. Query constraints
  use URLSearchParams, including literal `?` after the delimiter. See
  [router tests](https://github.com/tobiasfoerg/bloods/blob/e771ef73be1bd21f41006431857fc04dca7814f5/pkg/router/src/router_tests.blood). Route syntax does not implement URLPattern.
- `worker.Request` and `worker.Response` wrap portable `.inner` values for
  Cloudflare metadata, manual encoding and invocation-scoped streams. The
  shared `Body` trait handles reads. Effectful form parsing and typed request
  JSON are available directly on `.inner`. Use `web_sys.RequestInit` and
  `web_sys.ResponseInit`. Set `stream_response` on the outbound Worker request
  and `manual_encoding` or `cf` on the returned Worker response. The old text
  factory becomes `worker.Response.new(.Text("hello"))?`. Fetch's boolean
  `Response.ok` is `is_ok()` on both response types.
- Use `cache.r#match(input)` because `match` is a Blood keyword. Strings,
  URLs and requests work directly. A private conversion reads only key
  metadata, so even a disturbed request works without transferring its body.
  Return `worker.Step.Cache` and handle `.Cache(result)` in `fetch_resume`.
  The generated adapter tests also exercise response initialization, including
  invalid status, invalid reason phrase and a forbidden body on a 204.
- `worker_build/transport.blood.in` is staged into `worker` and uses public
  transfer operations on `web_sys` values. `entrypoint.mjs` constructs host Request/Response
  objects, calls native APIs, transfers streams and resumes typed steps.
  `Step`, invocation budgets, service/assets selection, scheduling and
  `wait_until` are execution mechanisms. Dynamic Dispatch shares the outbound
  Fetch path through the declared `BoundFetch` family and generated closed
  namespace selector; target and option bounds live in `worker`. KV, D1, R2,
  Secrets Store, environment data and `cf` metadata are Cloudflare bindings.
  Their formats and limits belong in the SDK. No portable network engine is
  bundled.
- [Queue consumers](https://developers.cloudflare.com/queues/configuration/javascript-apis/),
  scheduled handlers, [Email Workers](https://developers.cloudflare.com/email-routing/email-workers/runtime-api/),
  Tail and test callbacks are runtime events. Email headers and raw content
  reuse immutable `web_sys.Headers` and `web_sys.ReadableStream`; delivery
  decisions and forwarding are host operations. Event verification is separate
  from the portable suite. No live mail or hosted delivery was exercised here.

Run `blood pkg fetch` and `node tools/bloods.mjs test` for both native profiles.
Run `vp run build` before the Node adapter tests
under `pkg/web_sys/tests`. Local Wrangler checks use the
[proxy instructions](../../examples/proxy/README.md). Browser interop across
engines, production cache behavior and the full upstream WPT corpus remain unverified.
