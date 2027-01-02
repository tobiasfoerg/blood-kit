# Testing web_sys

Run these commands from `pkg/web/web_sys` with Blood 0.0.30, `wasm-ld`, Node 24
and a current Chrome or Chromium on the machine. On Linux, run as a regular
user with the browser sandbox enabled. Set `CHROME_BIN` if Chrome is outside
`PATH`. The driver uses a new profile and an ephemeral loopback port.

```sh
node tests/consumer.mjs
node scripts/native.mjs --test
node tests/compare.mjs
node tests/browser.mjs
```

The browser suite runs the default and opt-in examples in both realms.
Maintainer [drift checks](../../tools/webidl/README.md) run separately.
`consumer.mjs` needs a committed Git checkout. It starts with a fresh cache,
resolves the package from the local commit and checks each file before
running frozen native checks. The browser and comparison commands operate
on the working tree. They need no npm install, browser download, WebIDL
parser, SDK or external service. Set `BLOOD_OFFLINE=1` to prevent toolchain
downloads. Run native portable tests in both profiles as described in the
[package README](../README.md#verification).

## What runs where

`browser.mjs` compiles the [example](../examples/wasm/main.blood.in) and
[test cases](browser.blood.in) separately for `wasm32-unknown-unknown`.
Both instantiate the checked-in bridge and generated import layer. Each
realm runs two fresh examples and the same twelve Blood case groups. A failed
Blood `assert` traps Wasm. Unexpected `HostError` values fail the case.
The driver reports the case group and rejects failed or missing results.

| Coverage | Location |
| --- | --- |
| URL normalization and rejection, live query objects, missing vs empty fields, escaping and duplicates | Blood `urls` |
| Header case, whitespace, replacement, combining, missing vs empty, invalid names, values and ByteString conversion | Blood `headers` |
| UTF-8 bytes, empty input, BOM and supplementary characters | Blood `encoding` |
| Invalid UTF-8, short destination, single-use transfers, table exhaustion and typed limit errors | Blood `transfers` |
| Wrong-type and invalid IDs, live ID from another instance, stale IDs after return or throw | Blood `run` cases 4 and 5, with lifetimes arranged by the browser |
| Each grant denied separately, including the live parameters getter | Blood `run` cases 6–9, plus example failure and observed denied import |
| Listener identity, nested dispatch, noncancelable inner event, propagation, cancellation and listener failure | Blood `events` compared with the native `EventTarget` trace in both realms. The browser reports the exception to the realm during dispatch; the comparison records it after dispatch to match Blood's returned errors. |
| Writer lock, byte capacity, readiness after draining, close, transform failure and upstream cancellation | Blood `streams` compared with native streams in both realms at equivalent demand boundaries. Browser operations await promises; Blood pumps resume explicitly. |
| Import surface, actual native method calls, invalid memory ranges, unknown grants, unscoped imports, nested and asynchronous callbacks, cleanup | [JavaScript bridge checks](hosts/bindings.mjs) in each realm |
| Portable URL, URLSearchParams, Headers, TextEncoder, TextDecoder and Blob | 22 observations from the [native API oracle](oracle.mjs) in Node, Window and dedicated Worker, checked against portable Blood |

The browser cases exercise real host bindings. The 22 comparisons separately
exercise portable implementations, including APIs with no host binding.
The browser suite covers Chromium; other engines and server runtimes require
their own checks. Worker SDK tests own the local workerd integration.
