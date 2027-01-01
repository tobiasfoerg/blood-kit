# Coverage and roadmap

Only the operations in the **Host binding** column call JavaScript through
`WebHost` or the explicit `WebHostExtras` extension. A dash means no generated host binding. All rows describe subsets;
the tests cover selected examples and algorithms, not full WPT conformance.

| API | Host binding | Portable Blood coverage and limits |
| --- | --- | --- |
| URL | `HostURL.new`, `href`, `origin`, `search_params`; extras: base constructor, components and `to_json` | `URL` uses `std.url` plus IDNA checks, explicit bases, components and setters. No document base or object URL registry. |
| URLSearchParams | `HostURLSearchParams.get`, `append` on a live URL; extras: size, delete, has, get_all, set and sort | Ordered pairs, duplicate keys, form encoding and sorting. `URL.params` owns the list. |
| Headers | `HostHeaders.new`, `get`, `append`, `set`; extras: has, delete and get_set_cookie | Header validation, guards, sorting, combining and separate Set-Cookie lines. Host constructor takes no initializer. |
| Encoding | `HostTextEncoder.new`, `encode`; extras: encoding, empty encode, TextDecoder constructors and properties | UTF-8 encoding, streaming decoding for selected encodings, BOM and fatal handling, Base64 helpers. Blood strings cannot contain lone surrogates. |
| Fetch | Extras: `HostRequest` from a URL string, `HostResponse` empty or from text, metadata, live headers, request signal, `body_used` and cloning | Request and Response construction, header rules, cloning, buffered bodies and JSON. No network request, browser CORS enforcement or redirect processing. |
| Streams | — | Local byte readers, locks, tee, [bounded writable and transform queues](STREAMS.md), resumable pipes and transfer descriptions. Live sources need an embedding. |
| Blob, File, FormData | — | Byte slices, file metadata, repeated fields and multipart parsing and writing. No HTML form constructor. |
| Abort | Extras: controller, signal, abort and aborted | Controllers, dependent signals, listeners and deadlines. Host scheduling and disconnect handling belong to the embedding. |
| Events | Extras: Event construction, flags, type and prevent_default | [Single-target dispatch](#portable-events), capture and regular listeners, cancellation, abort signals and listener errors. |
| Cache | — | `cache_put_allowed` validates selected metadata. No storage or lookup. |
| DOM, storage, WebSocket | — | No document tree, persistent storage or socket implementation. |

## Portable events

`EventTarget<C>` dispatches synchronously with caller-owned state `C`.
Keep the `EventListener` value to remove or deduplicate it. Wrapping the same
function again creates a new identity. A duplicate type, listener and capture
flag keeps the original options. Each pass sees listeners present at its start
and skips removed or aborted registrations. A `once` listener is removed
before its callback runs. Nested dispatch requires a different `Event`;
reusing an active one fails with `AlreadyDispatching`.

Capture listeners run before regular listeners at the same target.
`stop_propagation()` lets the current pass finish; `stop_immediate_propagation()`
also stops the current pass. Both flags reset after dispatch. Only a
cancelable event outside a passive listener honors `prevent_default()`.
Cancellation persists across dispatches and makes `DispatchResult.accepted`
false. Returning `.Some(message)` reports a listener failure in `errors` and
allows dispatch to continue. Blood traps are unrecoverable.

Keep linked signals in their owning scope. An aborted registration becomes
ineligible immediately and is reclaimed on a later listener edit or dispatch.
`subscription.dispatch_event(mut target)` takes a pending notification once
and dispatches a noncancelable `abort` to `EventTarget<AbortEvent>`. Close
the subscription as usual. See the [examples in the native tests](src/event_tests.blood).

There is no DOM ancestry, bubbling between targets, shadow tree, trusted
event, browser default action or automatic scheduling of callbacks.

## Host contract

The [generated API](idl/README.md) defines 12 default and 65 opt-in calls.
The [corpus matrix](../../tools/webidl/coverage.md) explains omitted members.
The
JavaScript bridge also supplies `web_length` and `web_read` for copying byte
results. It accepts up to 1 MiB per encoded argument or result and 1,024
simultaneous handles per invocation. Copies of a Blood handle alias the same
host object. A URL needs both URL and URLSearchParams grants to expose its list.

Missing grants or unavailable APIs return `HostError.Unavailable`. Expired or
wrong-type handles, conversion errors, limits, malformed transfers and other
host exceptions have separate error variants. A missing key returns `.None`.
There is no implicit fallback to portable values.

## Planned work

The [pinned WPT supplement](../../wpt/README.md) compares URL, query,
header, request, response and buffered body operations with Node. The
portable Fetch API constructs values. Each embedding documents its own
dispatch options, network policy and invocation lifetimes.

1. Review setters, RequestInit and ResponseInit dictionaries, additional
   union branches, typed byte buffers and
   overload dispatch with native comparisons in Window and Worker contexts.
2. Define asynchronous completion, cancellation and ownership across calls
   before exposing network dispatch, asynchronous body reads and host streams.
3. Separate Window-only APIs from APIs available to dedicated and server
   Workers. Require runtime-specific tests before listing new bindings here.

These are goals, with no release dates or compatibility guarantees.
