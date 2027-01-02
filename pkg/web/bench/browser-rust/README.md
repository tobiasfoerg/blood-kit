# Browser bindings: direct JS, Blood and Rust

This optional comparison runs in one local headless Chrome page, first in
Window and then in its dedicated Worker. It uses the [two-way benchmark's
operations and timer](../../web_sys/bench/measure.mjs). The regular
`node pkg/web/web_sys/bench/browser.mjs` command and CI skip this crate and
wasm-bindgen. The Linux runner uses the Wasm linker bundled with rustc.

## Run from the repository root

Use the [browser prerequisites](../../web_sys/tests/README.md) (Blood
0.0.30, Wasm linker, Node 24, Chrome or Chromium) plus rustup, Rust 1.100.0
and its `wasm32-unknown-unknown` target. The local toolchain file selects
that toolchain inside this directory. The CLI must match the wasm-bindgen
crate exactly. For example, on macOS or Linux with rustup:

```sh
rustup toolchain install 1.100.0 --profile minimal --target wasm32-unknown-unknown
tools=$(mktemp -d)
cargo +1.100.0 install --locked --root "$tools" --version '=0.2.131' wasm-bindgen-cli --bin wasm-bindgen
export WASM_BINDGEN="$tools/bin/wasm-bindgen"
node pkg/web/bench/browser-rust/run.mjs
node pkg/web/bench/browser-rust/run.mjs --json > "$tools/results.json"
```

Skip setup if those versions are present. `WASM_BINDGEN` takes a path;
otherwise `wasm-bindgen` must be on `PATH`. Initial setup and dependency
fetches need network access. Once cached, set `CARGO_NET_OFFLINE=true` and
`BLOOD_OFFLINE=1` to repeat offline. Keep temporary directories outside
the checkout. The runner builds both artifacts there, serves only named
fixtures on loopback and removes its build directory on exit. Keep raw
reports outside Git. No browser extension, bundler or Worker SDK is needed.

Rust uses `cargo build --locked --release`, optimization level 3, LTO,
one codegen unit and `wasm-bindgen --target web`. See [Cargo.toml](Cargo.toml)
and [Cargo.lock](Cargo.lock) for the exact graph. The fixture uses the
repository's MIT license. [web-sys 0.3.108](https://crates.io/crates/web-sys/0.3.108),
js-sys 0.3.108 and [wasm-bindgen and its CLI 0.2.131](https://github.com/wasm-bindgen/wasm-bindgen)
are MIT OR Apache-2.0. The remaining locked crates allow MIT; unicode-ident
also requires Unicode-3.0. Review `cargo metadata --locked --format-version 1`
in this directory for license metadata. No third-party sources, generated
glue or binaries are vendored.

## What the numbers include

Each loop calls one function with a case ID and alternating variant 0/1.
A is direct JavaScript, B the original Blood Wasm export inside `host.run`,
and C the wasm-bindgen JS wrapper around the Rust Wasm export. Each creates
fresh API objects, checks complete strings or all five bytes, and returns
the same small token. The common loop verifies the sum after timing.

| Case | Work per call |
| --- | --- |
| Scope | Dispatch and token only; no Web API calls |
| URL | Construct URL, read origin and href |
| URLSearchParams | Construct URL, get live params, read tag, append a spaced value, read updated href |
| Headers | Construct, set, append, read with different casing |
| TextEncoder | Construct, encode ASCII plus one emoji, read bytes |

Before timing, each realm checks the Blood import sequence and compares
native constructors, methods, getters and arguments across all three paths.
It corrupts each observed string and the last encoded byte separately.
All 36 negative controls per realm must return failure. API wrappers are
restored before the pilot. Bridge-internal text conversion stays in the
measured cost but is excluded from the application call trace.

The pilot doubles a shared iteration count until every path takes at least
2 ms or reaches 524,288 iterations. Each case warms up in all six orders,
then runs every order twice. `performance.now()` surrounds synchronous loops
only. Startup, compilation, instantiation, tracing, reporting and Worker
messages are outside those intervals. JSON includes browser and tool versions,
artifact digests, preflight evidence, iteration counts, order, elapsed ms and
derived ns/op. Each row reports median ns/op and median within-round ratios
with their median absolute deviations (MAD). Blood/Rust above 1 means Blood
took longer. Invalid timing excludes the entire round; inspect `invalid`
before comparing. Correctness failures abort. There is no speed threshold.

These are end-to-end costs for small inputs. Blood creates a scoped handle
table per call, checks grants and copies results through length/read imports.
Rust uses wasm-bindgen references and glue to populate owned `String` and
`Vec<u8>` values. JS consumes native values directly. Error handling and
allocation differ; only successful operations are timed. Scope is never
subtracted. Timer granularity, JIT, GC, machine load and engine versions
limit comparisons across runs.
