# Portable Web APIs in Blood

`web_sys` and `router` are workspace packages under the root `pkg/web/` directory
of Bloods. `worker` and the examples depend on them as workspace siblings, and
the [Worker builder](pkg/worker_build/README.md) stages them from `pkg/web/` with
`worker`, the consumer and a generated entry. Builds use no cross-revision Git
pin or package cache. See [MIGRATION.md](MIGRATION.md) for migrating a
previous Git-pinned layout.

Run `node tests/web-host.mjs` from `workers/` for the local Wrangler
correctness checks. The first Worker exercises the generated router and host
adapter. The second runs the Bloods Wasm example twice per request, observes
workerd API calls, denies each grant separately and injects a wrong URL. Keep
`fixtures/web_example.blood.in` identical to the root package's
[Wasm example](../pkg/web/web_sys/examples/wasm/main.blood.in).

`web_sys` contains the shared Fetch values. `worker` adds Cloudflare `cf` and
the handler derives. Both packages use the same
header lists and body readers. A Worker handler can read `req.inner.method`,
`req.inner.url`, `req.inner.headers.get("content-type")?` and `req.bytes()?`
from a borrowed request. Use a `try` block or handle failures inside the
handler. The Fetch derive accepts `(req)` or `(req, env, ctx)`. See the
[Worker SDK](pkg/worker/README.md).

## Coverage

| Surface                                                   | Blood API and behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Request](https://fetch.spec.whatwg.org/#request-class)   | `Request.new(input, init)` accepts an absolute URL or request. `RequestInit` uses options for overrides, including method, headers, mode, credentials, cache, redirect, integrity, referrer, policy, keepalive, priority, duplex and signal. A replacement body uses `BodyInit`; inheriting a non-null body consumes the original. `try_clone()` instead produces an independent copy.                                                                                                          |
| [Response](https://fetch.spec.whatwg.org/#response-class) | `new`, typed `json`, `redirect` and `error`. `ResponseInit` has `status`, `status_text` and `headers`. `is_ok()` covers 200–299; use `new` with a 4xx/5xx status for HTTP errors. `error()` constructs a network error response.                                                                                                                                                                                                                                                                |
| [Headers](https://fetch.spec.whatwg.org/#headers-class)   | `Headers.new()` or an ordered sequence of pairs; `append`, `set`, `delete`, `get`, `has`, `get_set_cookie`, `keys`, `values`, `entries`, `for_each`. Iteration sorts names and combines repeated values except `Set-Cookie`. Incoming requests, redirects and network errors have immutable lists. A clone preserves the guard. Server responses allow `Set-Cookie`; the [Workers](https://developers.cloudflare.com/workers/runtime-apis/headers/) `get_all` extension accepts only that name. |
| [Body](https://fetch.spec.whatwg.org/#body-mixin)         | `bytes`, `array_buffer` (both `Vec<u8>`), `text`, `blob`, `form_data`, `read_json` (JSON value) and `Request.json<T>()` (typed). `body_used()` and `try_clone()` track consumption, including failed decoding. `.Empty` can be read repeatedly; `.Bytes([])` is single-use. Blood reserves `.clone()` for structural copies and `Response.json` for the constructor.                                                                                                                            |
| Body inputs                                               | `.Empty`, `.Text`, `.Bytes`, `.Blob`, `.File`, `.FormData`, `.URLSearchParams`, `.Stream`. Binary data stays binary. Text defaults to `text/plain;charset=UTF-8`, JSON to `application/json`; explicit content types win. The HTTP adapter suppresses the payload on HEAD.                                                                                                                                                                                                                      |
| Related values                                            | [Blob/File](https://w3c.github.io/FileAPI/) support bytes, text, size and slicing. [FormData](https://xhr.spec.whatwg.org/#interface-formdata) supports ordered repeated text and file fields, multipart encoding and parsing, and URL-encoded input. [URLSearchParams](https://url.spec.whatwg.org/#urlsearchparams) supports query parsing, mutation, stable UTF-16 sorting and form serialization.                                                                                           |

## URLs

[`URL`](https://url.spec.whatwg.org/#url-class) wraps `std.url.Url` for parsing,
relative resolution and normalization. `URL.new` fails with `std.Malformed`;
`URL.parse` returns an option and `URL.can_parse` returns a boolean. All three
take an optional base URL string. Internationalized host handling adds UTS #46
joiner and bidirectional checks to the pinned Blood `std.url` parser.

```blood
let url = web_sys.URL.new("../search?q=one+two", .Some("https://example.org/a/"))?
url.params.append("tag", "a")
url.params.append("tag", "b")
url.params.set("q", "hello world")
// url.search() == "?q=hello+world&tag=a&tag=b"
url.set_search("?page=2")
let page = url.search_params().get("page") // .Some("2")
url.set_pathname("/results")
let request = web_sys.Request.new(url)?
```

`href()` and `to_string()` return the canonical URL. Read components with
`origin()`, `protocol()`, `username()`, `password()`, `host()`, `hostname()`,
`port()`, `pathname()`, `search()` and `hash()`. `host()` includes a
non-default port. `search()` and `hash()` include their delimiters for
nonempty values. Both `Request.new` and `worker.Request.new` accept a URL directly.

`set_href(value)?` parses an absolute URL, replacing every component and the
parameter list together; a failed parse leaves the old URL intact. The other
component setters are infallible and may ignore or partially accept invalid
input, so check the resulting components when validating untrusted input.

`url.params` is the live `URLSearchParams` list. `append`, `set`, `delete` and
`sort` immediately affect `search()` and `href()`. `set_search` and `set_href`
replace the list, so subsequent reads see the new pairs.

**Migration:** `search_params()` returns a borrowed read view. Use `url.params`
for edits, or `url.search_params().to_owned()` for an independent copy. Blood's
borrow rules prevent retaining a view across a mutation; read it again
afterward. Cloning the URL also copies its list. Standalone
`URLSearchParams.new()` values work as before.

## Text encoding and decoding

[`TextEncoder`](https://encoding.spec.whatwg.org/#interface-textencoder)
returns owned UTF-8 bytes with `encode()`. Use `encode_into()` for a
caller-owned buffer; it writes only complete scalars and leaves the rest of
the buffer untouched.

```blood
let encoder = web_sys.TextEncoder.new()
let buffer: [u8; 5] = [0; 5]
let progress = encoder.encode_into("A🌍!", mut buffer)
// progress.read == 3 UTF-16 code units; progress.written == 5 bytes
```

`read` follows the Web API's UTF-16 convention. Blood strings use byte
offsets, so continue encoding at `progress.written` in the input string.

[`TextDecoder`](https://encoding.spec.whatwg.org/#interface-textdecoder)
accepts WHATWG labels including UTF-8, UTF-16LE/BE and Windows-1252
(`latin1` and `ascii`). Pass `true` for intermediate chunks, then call
`decode()` to finish. The decoder owns any pending bytes.

```blood
let decoder = web_sys.TextDecoder.new()?
let text = decoder.decode([65, 0xe2], true)?
text.push(decoder.decode([0x82, 0xac], true)?)
text.push(decoder.decode()?)
// text == "A€"
```

By default the decoder removes one leading BOM and replaces malformed
sequences with U+FFFD. Passing `web_sys.TextDecoderOptions { fatal: true,
ignore_bom: true }` after the label preserves the BOM and fails with
`TextDecoderError.InvalidData` on malformed input, including a truncated
scalar at flush. Flushing or failing resets the decoder, including BOM
handling, for the next message. Unknown and replacement labels fail with
`UnsupportedEncoding`. Decoder state is local to the Blood value; copying it
gives an independent decoding position.

## Base64 binary strings

HTML's [`btoa` and `atob`](https://html.spec.whatwg.org/multipage/webappapis.html#atob)
map each byte to a character in U+0000–U+00FF. `btoa` rejects larger code
points. `atob` accepts missing padding, ASCII whitespace and nonzero discarded
bits per [Infra](https://infra.spec.whatwg.org/#forgiving-base64-decode).
Invalid characters, lengths or padding fail with
`Base64Error.InvalidCharacter`.

```blood
assert web_sys.btoa("é")? == "6Q=="
assert web_sys.atob("6Q")? == "é"
assert web_sys.atob("w6k=")? == "\u{C3}\u{A9}"
```

For Base64 of UTF-8 bytes use `std.enc.base64_str` with the standard alphabet
directly. `btoa("é")` encodes one byte (E9), while UTF-8 uses two bytes (C3 A9).

## Reading buffered bytes

`blob.stream()` and `file.stream()` each create an independent
`ReadableByteStream` that borrows the owner's bytes. `req.body()` and
`res.body()` borrow the existing body directly. Both support synchronous
[byte stream readers](https://streams.spec.whatwg.org/#readable-streams)
when the bytes are already in memory.

```blood
let blob = web_sys.Blob.new([65, 66, 67])
let stream = blob.stream()
let reader = stream.get_reader()?
defer reader.release_lock()
assert reader.read() == .Some([65, 66, 67])
assert reader.read().is_none()
```

The default reader yields owned chunks of up to 64 KiB. A UTF-8 scalar can
span chunks, so use `TextDecoder` in streaming mode. To reuse storage, acquire
a bring-your-own-buffer reader:

```blood
let reader = req.body().get_byob_reader()?
defer reader.release_lock()
let buffer: [u8; 4096] = [0; 4096]
loop {
    let n = reader.read(mut buffer)?
    if n == 0 { break }
    // Process buffer[0..n] before reusing it.
}
```

Acquiring a reader locks the body without changing `body_used()`; releasing
preserves unread bytes for the next reader. Whole-body reads keep their
internal lock, even on decoding failure, and transferring a body locks the
original. For two readers over the same buffered body, call `tee()` for two
independently readable branches.

Null bodies reject byte reader acquisition with `UnsupportedStream`. Live host
sources return `LiveBody`; use the streaming paths below.

## Constructing Fetch values

- **JSON numbers:** portable `web_sys.Response.json` follows
  `JSON.stringify`. An `i64` of `9007199254740993` becomes `9007199254740992`
  and `1.0` becomes `1`. Both JSON constructors reject invalid UTF-8 or a
  writer that emits anything other than one JSON document. The Worker wrapper
  `worker.Response.json` sends validated `std.Json` bytes directly, preserving
  64-bit integers, `1.0`, object order, whitespace and escapes; clients that
  parse all numbers as binary64 can still lose precision. See
  [Worker JSON handling](pkg/worker/README.md#http).
- For [HeadersInit](https://fetch.spec.whatwg.org/#headers-class), use
  `Headers.new([("X-Tag", "one"), ("X-Tag", "two")])` for repeated names or
  `Headers.from_record(fields)` for a `Map<str, str>`. Record keys are appended
  in map order, so case variants combine. `Headers.new(h.raw_entries())?`
  makes an editable copy preserving stored field lines; `h.clone()` keeps the
  guard. Portable `Response.new` and `Response.json` filter `Set-Cookie` and
  `Set-Cookie2`; the Worker wrappers use `Response.new_server` and
  `Response.json_server` for mutable server headers.
- `Request.new(input, init)` starts a fresh request with an empty destination.
  Browser-style requests apply Fetch mode and header guards even when the input
  came from a Worker. `worker.Request.new` uses `Request.new_server` to allow `Cookie` edits and ignore
  browser mode restrictions. Worker outbound policy omits inherited credentials:
  replace a credential with `set` or supply fresh headers to opt in; appending
  keeps it inherited. Rejected construction leaves the original body untouched.
  `try_clone()` preserves incoming metadata and guards, including immutable
  headers on cached responses. An explicit opaque referrer becomes `about:client`.
- `URLSearchParams.new(query)` parses form escapes and strips one leading `?`.
  `from_entries` and `from_record` take literal strings; record enumeration
  follows JavaScript property order, with numeric keys first.
- `Blob.new(bytes)` and `File.new(bytes, name)` take owned byte vectors.
  `Blob.from_parts(parts)` and `File.from_parts(parts, name)` also accept
  `.Blob` and `.File` parts; [Blob parts](https://w3c.github.io/FileAPI/#process-blob-parts)
  contribute only their bytes. File constructors use `FileClock.now_ms()` for
  omitted timestamps; pass `.Some(0)` for the Unix epoch. FormData methods,
  Blob conversions and Request/Response `form_data()` need `FileClock`,
  whereas `append_text`, `set_text`, `append_file` and `set_file` are
  clock-free. `form.get_view(name)` borrows without copying bytes; `get` and
  `for_each` provide owned values.
- `text()` always decodes UTF-8. `blob()` extracts the
  [MIME type](https://fetch.spec.whatwg.org/#concept-header-extract-mime-type)
  from Content-Type, including quoted parameters and charset inheritance.
  Multipart readers accept a preamble and epilogue and use RFC boundary syntax;
  this HTML serializer keeps backslashes literally. Use CRLF multipart framing
  for interoperability.

## Forwarding buffered messages

When forwarding to an upstream URL, choose the method, redirect policy and
headers explicitly. Reusing incoming request headers can forward credentials.
Keep `Set-Cookie` lines separate: `entries()` and `get_set_cookie()` preserve
them, including commas in `Expires` dates.

Check `body.is_null()` before reading. A null body and an empty upload both
yield zero bytes, but only the upload becomes used. Use `.Empty` for null and
`.Bytes(req.bytes()?)` for a buffered body when forwarding that distinction.
Use `try_clone()` before consuming a separate branch for inspection or
caching. A text read can strip a UTF-8 BOM and replace malformed bytes.

`Response.try_clone()` retains URL, redirect history, type, status and header
guard; `Response.new` builds a fresh response from `ResponseInit` with no
upstream URL or redirect history.

## Cancellation

Use a linear [AbortController](https://dom.spec.whatwg.org/#interface-abortcontroller)
for each independent source of cancellation. For example, inside a fallible
scope with an incoming `web_sys.Request` named `req`:

```blood
let scope = web_sys.AbortScope.new()
defer scope.close()
let local = scope.controller()
defer local.close()
let signal = web_sys.AbortSignal.any([req.signal.clone(), local.signal.clone()])
signal.throw_if_aborted()?
local.abort("no longer needed")
```

`aborted()` checks the current state. `reason()` returns `.None` until
cancellation; `throw_if_aborted()` then fails with `AbortError { reason }`.
Reasons are strings; omitting the reason gives `"AbortError"` and an empty
string is preserved. Later aborts have no effect. `AbortSignal.abort(reason)`
creates a settled signal without a controller.

[`AbortSignal.any`](https://dom.spec.whatwg.org/#dom-abortsignal-any)
chooses the first already-aborted input in list order; otherwise the first
controller to abort wins, even if several abort before the first read. Nested
combinations leave siblings alone. `any([])` never aborts; use
`.Some(AbortSignal.any([]))` in `RequestInit.signal` to replace an inherited
signal with an independent inactive one.

Use `AbortScope.new()` and `scope.controller()` when a signal can outlive its
controller. Keep the scope on its creating thread and close it after all
linked requests. `AbortController.new()` and `for_invocation()` use the
`AbortTimer` service to register the source for Worker cleanup. All preserve
the first reason after controller close. For an owned snapshot beyond scope or
invocation cleanup, call `AbortSignal.any([signal.clone()])` after abort and
before cleanup.

`signal.subscribe()?` registers a one-shot event; read it with `take()` and
close the subscription. `scope.listen` accepts a named callback and
`scope.abort` dispatches synchronously; call `scope.dispatch()` after host
events. Callbacks cannot cross a Wasm return. `AbortSignal.timeout(ms)` uses
the host timer, and `timed_out()` distinguishes a timer from a user reason of
`"TimeoutError"`. Aborting a signal alone does not interrupt standalone
buffered reads.

## Streaming

When constructing a browser-style `Request` with a new `.Stream` body, set
`duplex: .Some(.Half)` and leave keepalive off. Both new and inherited stream
bodies require `.Cors` or `.SameOrigin` mode, including a local text stream
materialized into bytes and later cloned or transferred. An ordinary byte body
remains eligible for `.NoCors` after transfer. Workers ignore these browser
options. See [Worker streaming](pkg/worker/README.md#streaming) for request
body decisions, streaming handlers, transforms, pull callbacks, host limits
and cancellation.

`Response.new(.Stream(req.stream()?))?` transfers the incoming source and marks
the original body used. Whole-body readers on a live source fail with
`BodyError.LiveBody` without consuming it. Null and buffered bodies retain
their normal readers; `stream()` on those bodies fails with
`UnsupportedStream`. `text_stream()` on a null body returns a closed stream;
buffered text readers yield UTF-8 strings, consume one initial BOM and replace
malformed input. `try_clone()` and `source.tee()` produce independent branches.
Set `with_length(n)` after the final transform or `text_stream()` call, since
either operation clears an earlier declaration. `native_source(invocation)`
only identifies unmodified sources eligible for direct handoff.

## Runtime limits

- `web_sys` constructs values; the Worker adapter handles outbound I/O and
  cache operations. The portable package has no browser environment, window,
  navigation or CORS engine. Incoming method, URL, headers, body, redirect and
  `cf` come from the host; browser-only properties use defaults. Blood fields
  are ordinary values, so direct assignment can bypass constructor checks;
  use constructors and header methods for validation.
- FormData uses a deterministic boundary checked against the parts, requires
  CRLF multipart framing and has no DOM form constructor. These are
  server-side value APIs rather than a full DOM form model.

## Standards and verification

See the [standards and package coverage matrix](STANDARDS.md) for sources,
verification scope, host-only behavior and limitations.

The package targets WHATWG Fetch, Streams, DOM abort, Encoding, URL/IDNA, File
API and Infra Base64, plus ECMAScript JSON serialization. Tests are fixture
comparisons, not a full browser WPT run. They cover the 228 Encoding labels,
WHATWG encoding indices and decoder vectors, WPT-derived decoder and JSON
cases, multipart byte replay, header/MIME rules, abort and stream lifecycle,
file metadata and byte readers. Fatal streaming decoder errors reset BOM
handling as in WPT, even where an installed runtime differs. Portable
`web_sys` types and these native tests remain independent of `worker`,
`worker_build` and Cloudflare. The [outbound Fetch options matrix](OUTBOUND.md)
and adapter fixtures/tests (`tests/outbound.mjs`, `tests/fetchers.mjs`) are
SDK-only verification.

Run the workspace checks from the Bloods root with Blood 0.0.30 (see the
[root check sequence](../README.md#check-bloods)):

```sh
blood pkg fetch
blood check --frozen
blood lint
blood test
```

The isolated portable package checks are in `bash ci/portable.sh`; they run
both native profiles, Node comparisons and the Chrome Wasm check.

After `pnpm install --frozen-lockfile` at the Bloods root, the real local
Wrangler outbound suite builds temporary fixtures and exercises global Fetch,
Service and Assets on ports 26340-26345 with local origins only. From
`workers/`, run:

```sh
node --unhandled-rejections=strict tests/outbound.mjs
```

The [controlled dispatch test](tests/dispatch.mjs) builds a disposable Worker
and runs the generated adapter with synthetic dispatch namespaces, covering
successful dispatch, props and limits, invalid targets/options, missing
targets, remote exceptions, operation limits, cancellation, concurrent
invocation isolation and no fallback to global Fetch or another namespace. It
does not contact hosted Workers for Platforms.

The [KV JSON adapter tests](fixtures/kv_json_scan.md) run separately in a
temporary workspace with the generated adapter templates.

### Test invocation metadata

Fetch, body and resume turns use the same frame reader. Run the reader and the
generated invocation scope with the real `Context.props` and `Context.version`
accessors in a disposable copy. From the Bloods root:

```sh
scratch=$(mktemp -d "${TMPDIR:-/tmp}/invocation.XXXXXX")
cp -R pkg/web/web_sys pkg/web/router "$scratch/"
cp -R workers/pkg/worker "$scratch/worker"
printf 'Workspace { toolchain: "0.0.30", members: ["web_sys", "router", "worker"] }\n' \
  > "$scratch/workspace.blood"
{
  printf 'namespace worker\n\n'
  sed -n '/^pub fn with_invocation</,/^}$/p' workers/pkg/worker_build/src/bundle.blood
  sed -n '/^priv struct Metadata {$/,/^}$/p; /^priv fn read_metadata(/,/^}$/p' \
    workers/pkg/worker_build/entry.blood.in
} > "$scratch/worker/src/invocation.blood"
cp workers/fixtures/invocation_metadata_tests.blood.in \
  "$scratch/worker/src/invocation_metadata_tests.blood"
(
  set -e
  cd "$scratch"
  blood test worker/src/invocation_metadata_tests.blood --engine native
  blood test worker/src/invocation_metadata_tests.blood --engine native --release
)
```

### Reproduce the IDNA differential

The checked-in `fixtures/idna_tests.blood.in` compares the WPT `IdnaTestV2`
JSON in a disposable copy without adding filesystem capabilities. From the
Bloods root:

```sh
scratch=$(mktemp -d "${TMPDIR:-/tmp}/web-idna.XXXXXX")
cp -R pkg/web/web_sys "$scratch/web_sys"
curl -fsSL https://raw.githubusercontent.com/web-platform-tests/wpt/268d47fe0e5c674060fc32e088cf956d754715b0/url/resources/IdnaTestV2.json -o "$scratch/idna.json"
base64 < "$scratch/idna.json" | awk 'NR==FNR{data=data $0;next} {sub(/FIXTURE_BASE64/,data);print}' - workers/fixtures/idna_tests.blood.in > "$scratch/web_sys/src/raw_idna_tests.blood"
cd "$scratch/web_sys"
blood test src --engine native
blood test src --engine native --release
cd - >/dev/null
rm -rf "$scratch"
```

The unmodified WPT JSON uses the same empty-input exclusion as the upstream
harness. Blood's JSON reader replaces unpaired surrogates as Web IDL USVString
conversion requires, and the fixture asserts all 2,675 nonempty cases. The
fixture SHA-256 is
`84de621e5239676e59e5a3e68ef3e2b1acde9da5480a633d2ef446ef03238b76`.

### Test the generated D1 first-column decoder

The fixture runs the real `native_d1` adapter in a disposable native workspace.
Like the IDNA differential it is staged only for the test. The regular
`web_sys` package has no Worker dependency. From the Bloods root:

```sh
scratch=$(mktemp -d "${TMPDIR:-/tmp}/d1-first-column.XXXXXX")
cp -R pkg/web/web_sys pkg/web/router "$scratch/"
cp -R workers/pkg/worker "$scratch/worker"
printf 'Workspace { toolchain: "0.0.30", members: ["web_sys", "router", "worker"] }\n' \
  > "$scratch/workspace.blood"
{
  head -n 1 workers/pkg/worker_build/d1.blood.in
  printf '\n@derive(std.Json)\n'
  sed -n '/^priv struct NativeFacts {$/,/^}$/p' workers/pkg/worker_build/native.blood.in
  tail -n +2 workers/pkg/worker_build/d1.blood.in
} > "$scratch/worker/src/d1_adapter.blood"
cp workers/fixtures/d1_first_column_tests.blood.in \
  "$scratch/worker/src/d1_first_column_tests.blood"
(
  cd "$scratch"
  BLOOD_JOBS=1 blood test worker/src/d1_first_column_tests.blood --engine native
  BLOOD_JOBS=1 blood test worker/src/d1_first_column_tests.blood --engine native --release
)
```

The fixture supplies completed and failed host outcomes directly so it can
exercise malformed JSON and the exact response-size boundary. Run the local
D1 example for coverage of the actual Wrangler binding.

For Worker logging and span collection, see [Worker observability](pkg/worker/README.md#observability).
