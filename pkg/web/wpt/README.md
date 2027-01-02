# Selected URL and Fetch Web Platform Tests

From the Bloods repository root with Blood 0.0.30 and Node 24 on `PATH`:

```sh
node pkg/web/wpt/run.mjs
node pkg/web/wpt/run.mjs --negative-control
```

The runner stages only `pkg/web/web_sys/package.blood`, `pkg/web/web_sys/src` and
the [Blood probe](probe.blood.in) in a disposable workspace. It compares
portable Blood to Node's native JavaScript APIs offline. The corpus stays
outside the shipped package. No SDK, browser, test framework or dependency
install is needed. The browser suite separately tests Window and Worker.

The runner checks the license and corpus digests, requires one complete
probe result per runnable ID and enforces the per-surface coverage below.
The negative control first requires a clean run, then changes only the
expected `href` for `url-parse-0001`. Only a step-zero expectation mismatch
for that case succeeds. Missing output and unrelated failures are errors.

## Provenance and licensing

The [cases](cases.json) derive from
[web-platform-tests/wpt at 268d47fe0e5c674060fc32e088cf956d754715b0](https://github.com/web-platform-tests/wpt/tree/268d47fe0e5c674060fc32e088cf956d754715b0)
under its [BSD-3-Clause license](LICENSE.md).
[Provenance](provenance.json) records source URLs, SHA-256 digests, selection,
exclusions and expected differences. URL parse and setter data include all
non-comment rows. Fetch and URLSearchParams scripts contribute selected offline assertions represented as
operation sequences; no browser-only or network subtest is executed.

| Upstream source                                       | Cases | SHA-256 prefix |
| ----------------------------------------------------- | ----: | -------------- |
| `url/resources/urltestdata.json`                      |   987 | `3a3b289969b3` |
| `url/resources/setters_tests.json`                    |   284 | `662918385b19` |
| `url/urlsearchparams-constructor.any.js`              |     8 | `0bc48950e56b` |
| `url/urlsearchparams-append.any.js`                   |     3 | `b3fdef262375` |
| `url/urlsearchparams-delete.any.js`                   |     6 | `946cf6e91d89` |
| `url/urlsearchparams-get.any.js`                      |     1 | `0bfd999026f9` |
| `url/urlsearchparams-getall.any.js`                   |     1 | `f6501e719a9a` |
| `url/urlsearchparams-has.any.js`                      |     2 | `568dcc6cb4b4` |
| `url/urlsearchparams-set.any.js`                      |     2 | `41771dec1616` |
| `url/urlsearchparams-size.any.js`                     |     1 | `cc17292db2bc` |
| `url/urlsearchparams-sort.any.js`                     |     9 | `cdfc1ef89cfc` |
| `url/urlsearchparams-stringifier.any.js`              |    10 | `e74bc1ea5286` |
| `fetch/api/headers/headers-basic.any.js`              |     4 | `596cd5777107` |
| `fetch/api/headers/headers-combine.any.js`            |     4 | `8bc26fcc318d` |
| `fetch/api/headers/headers-casing.any.js`             |     1 | `f9034ff6ddc3` |
| `fetch/api/headers/headers-normalize.any.js`          |     2 | `8f914199d80e` |
| `fetch/api/headers/headers-errors.any.js`             |    10 | `4b4b9c8d9b72` |
| `fetch/api/headers/headers-record.any.js`             |     1 | `79dbf361fd95` |
| `fetch/api/headers/headers-no-cors.any.js`            |    15 | `4ca3dc516dc7` |
| `fetch/api/headers/header-values-normalize.any.js`    |    31 | `f980881b68c6` |
| `fetch/api/headers/headers-forbidden-override.any.js` |    10 | `1e007c7ab7ac` |
| `fetch/api/response/response-static-redirect.any.js`  |    11 | `0ba5cced747d` |
| `fetch/api/response/response-static-error.any.js`     |     2 | `d55c1c97d9db` |
| `fetch/api/response/response-static-json.any.js`      |    13 | `467229540cf6` |
| `fetch/api/response/response-init-contenttype.any.js` |     8 | `0812b00fb59a` |
| `fetch/api/response/response-consume-empty.any.js`    |     7 | `4f17b29d2060` |
| `fetch/api/response/response-clone.any.js`            |     4 | `43976959100b` |
| `fetch/api/request/request-init-contenttype.any.js`   |     8 | `c20ccf72681f` |
| `fetch/api/request/request-consume-empty.any.js`      |     7 | `96ef1b3d05ec` |
| `fetch/api/body/mime-type.any.js`                     |     8 | `7a619ace938b` |
| `fetch/api/body/cloned-any.js`                        |     1 | `17746b9f2b82` |

Nine additional differential cases have `source.kind = "differential"` and
record URL, URLSearchParams, Headers, Request and Body state transitions
without a separate upstream row.

## Case model and observations

Each case has a stable `id`, one surface, optional upstream `source`, and a
sequence of operations. Both implementations execute the same sequence and
emit one normalized observation per step: values, thrown error classes
(`TypeError`, `RangeError`, `SyntaxError`) or snapshots of observable state.
Mutations are followed by snapshots where state must persist or remain
unchanged after an error. Header errors, body consumption, clone failure,
invalid URLs/statuses and `bodyUsed`/`bodyNull` transitions are compared.

Blood errors are normalized to the JavaScript Web API error class each
operation corresponds to. Cases with an `expected` map check the recorded WPT
expectation (or the expectation derived from the pinned script assertion)
against both observations; object expectations are partial subsets so WPT
cases can check only the fields the upstream assertion checks.

A case with `skip` is a documented excluded value/model case and is counted as
skip. A case with `expectedDifference` still asserts the WPT expectation
against Blood. Only differing `get` and `has` reads matching the same
operations on unguarded `Headers` are counted as a known Node skip, and
if a future Node release matches Blood it becomes a pass. Any unexpected
Blood/JS difference, WPT expectation mismatch or failure in the negative
control fails the harness.

## Baseline results

With Blood 0.0.30 and Node v24.24.0, the pinned suite reports 1,470 selected
cases:

| Surface           |     Pass |  Fail |   Skip |
| ----------------- | -------: | ----: | -----: |
| `url`             |     1272 |     0 |      0 |
| `urlsearchparams` |       43 |     0 |      1 |
| `headers`         |       56 |     0 |     24 |
| `request`         |        9 |     0 |      1 |
| `response`        |       31 |     0 |      3 |
| `body`            |       28 |     0 |      2 |
| **Total**         | **1439** | **0** | **31** |

The negative control tampers one recorded expectation and confirms that the
harness rejects it with a failure. These counts are a selected suite, not a
claim of full WPT or browser conformance.

## Exclusions and expected failures

The full exclusions and expected-failure groups are recorded in
`provenance.json`. In summary:

- Events and streams (#101/#102) are separate. Browser Fetch networking/XHR,
  CORS, redirects, cache/service workers and document base URLs are excluded.
- JS Web IDL coercion (`null`, numbers, symbols, circular/getter errors),
  Proxy/Reflect record ordering, non-callable callbacks, `SameObject` property
  identity, live JS Headers iterator mutation and lone UTF-16 surrogates are
  excluded because Blood has typed values or scalar strings.
- Streams, `ReadableStream` bodies, tee/trickle cloning and live sources are
  excluded; buffered body reads and value cloning are included.
- FormData multipart uses a deterministic Blood boundary versus a random
  native JS boundary; FormData parsing, file metadata and `FileClock` are
  covered by native tests instead.
- WPT `request-consume-empty` uses an empty URL string. The harness uses
  `https://example.com/` so both runtimes execute the same body transition
  without a browser base URL.
- URL adjacent scripts (`url-statics`, `a-element`, `toascii`,
  `percent-encoding`, javascript-only rows and the IDNA supplement) are not
  part of this selected URL/Fetch set.

Nine explicit cases are skipped for the exclusions above
(`usp-coercion-skip`, `headers-errors-for-each-skip`,
`headers-record-proxy-skip`, `response-json-lone-surrogate-skip`,
`response-json-js-errors-skip`, `response-contenttype-formdata-skip`,
`request-contenttype-stream-skip`, `response-clone-stream-skip`,
`body-cloned-js-skip`).

22 cases record confirmed native JavaScript (Node 24.24.0/undici)
differences from WPT: 16 no-cors request-header guard cases (15 WPT cases and
one differential case) and 6 forbidden method-override request-header cases.
Node does not enforce those request-header guards; Blood matches the WPT
expectation. Both divergences are locked as small native regression cases in
[`pkg/web/web_sys/src/headers_tests.blood`](../web_sys/src/headers_tests.blood):

- `WPT no-cors guard rejects client hints and oversized accept appends`
- `WPT request guard drops forbidden method override values`
