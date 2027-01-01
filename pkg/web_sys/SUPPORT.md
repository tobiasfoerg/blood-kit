# Coverage and roadmap

Only the operations in the **Host binding** column call JavaScript through
`WebHost`. A dash means no generated host binding. All rows describe subsets;
the tests cover selected examples and algorithms, not full WPT conformance.

| API | Host binding | Portable Blood coverage and limits |
| --- | --- | --- |
| URL | `HostURL.new`, `href`, `origin`, `search_params` | `URL` uses `std.url` plus IDNA checks, explicit bases, components and setters. No document base or object URL registry. |
| URLSearchParams | `HostURLSearchParams.get`, `append` on a live URL | Ordered pairs, duplicate keys, form encoding and sorting. `URL.params` owns the list. |
| Headers | `HostHeaders.new`, `get`, `append`, `set` | Header validation, guards, sorting, combining and separate Set-Cookie lines. Host constructor takes no initializer. |
| Encoding | `HostTextEncoder.new`, `encode` | UTF-8 encoding, streaming decoding for selected encodings, BOM and fatal handling, Base64 helpers. Blood strings cannot contain lone surrogates. |
| Fetch | — | Request and Response construction, header rules, cloning, buffered bodies and JSON. No network request, browser CORS enforcement or redirect processing. |
| Streams | — | Local byte readers, locks, tee and transfer descriptions. Live sources need an embedding. No general WritableStream or TransformStream. |
| Blob, File, FormData | — | Byte slices, file metadata, repeated fields and multipart parsing and writing. No HTML form constructor. |
| Abort | — | Controllers, dependent signals, listeners and deadlines. Host scheduling and disconnect handling belong to the embedding. |
| Cache | — | `cache_put_allowed` validates selected metadata. No storage or lookup. |
| DOM, events, storage, WebSocket | — | No document tree, general EventTarget, persistent storage or socket implementation. |

## Host contract

The checked-in [selection](idl/host.webidl) defines 12 operations. The
JavaScript bridge also supplies `web_length` and `web_read` for copying byte
results. It accepts up to 1 MiB per encoded argument or result and 1,024
simultaneous handles per invocation. Copies of a Blood handle alias the same
host object. A URL needs both URL and URLSearchParams grants to expose its list.

Missing grants or unavailable APIs return `HostError.Unavailable`. Expired or
wrong-type handles, conversion errors, limits, malformed transfers and other
host exceptions have separate error variants. A missing key returns `.None`.
There is no implicit fallback to portable values.

## Planned work

1. Expand synchronous URL, query, header and encoding members with pinned IDL
   and native comparisons in Window and Worker contexts.
2. Define asynchronous completion, cancellation and ownership across calls
   before exposing host Fetch, Request, Response and Streams.
3. Separate Window-only APIs from APIs available to dedicated and server
   Workers. Require runtime-specific tests before listing new bindings here.

These are goals, with no release dates or compatibility guarantees.
