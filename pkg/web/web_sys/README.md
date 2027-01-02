# web_sys

`web_sys` gives Blood programs typed access to Web APIs. Compiled to Wasm, a
`HostURL` wraps a real JavaScript `URL` in a browser or Worker. A portable
`URL` parses and edits a URL entirely in Blood, including in native programs.

The host surface is experimental and synchronous. It covers selected members
of four interfaces by default. A separate extension adds 65 calls across
ten interfaces. See [coverage and roadmap](SUPPORT.md) before choosing an API.

Run the commands below from `pkg/web/web_sys`. Use `node scripts/native.mjs` for
the [portable example](examples/native/src/main.blood).
`node tests/compare.mjs` checks its 22 observations against Node's built-ins.
`node tests/browser.mjs` runs Blood assertions in Chrome and checks those
same observations against the browser in a Window and a dedicated Worker.
`node tests/consumer.mjs` installs the current local Git commit in a temporary
app and checks it offline after resolving the dependency. The optional
[Deltick suite](bench/README.md) measures five portable operations.

## Try the host bindings

Use Blood 0.0.30, a Wasm linker (`BLOOD_WASM_LD` if needed) and Node 24.
From the package directory:

```sh
node scripts/build.mjs
node tests/browser.mjs
```

The [Wasm example](examples/wasm/main.blood.in) calls `WebHost` through the
generated import layer. Appending a pair changes the original host URL:

```blood
priv fn add_query() -> str needs { web_sys.WebHost } fails { web_sys.HostError } {
    let url = web_sys.HostURL.new("https://example.org/")?
    url.search_params()?.append("q", "a b")?
    url.href()?
}
```

Serve the package directory over HTTP and run this as a module from that directory to try
the compiled example in a browser:

```js
import { createHost } from "./host/index.mjs";

const host = createHost({
  memory: () => instance.exports.memory,
  capabilities: ["URL", "URLSearchParams", "Headers", "TextEncoder"],
});
const bytes = await (await fetch("./out/example.wasm")).arrayBuffer();
const { instance } = await WebAssembly.instantiate(bytes, { env: host.imports });
console.log(host.run(() => instance.exports.web_example())); // 1 on success
```

Give each instance its own bridge. Enter `host.run` for each synchronous call.
Handles expire when the callback exits, including on exceptions. Copy results
to Blood strings or bytes before returning. The bridge requires UTF-8
`TextEncoder` and `TextDecoder` for transport. The grant list defaults to empty.

## Opt in to additional bindings

Build the [extended example](examples/extended/main.blood.in) with
`node scripts/build.mjs out/extended.wasm examples/extended/main.blood.in`.
It adds `host/extended.blood.in` and provides `WebExtraImports` and
`WasmWebExtras` for `web_sys.WebHostExtras`. Its entry point is `web_extended`.
Use `createExtendedHost` from `host/extended.mjs` in place of `createHost`:

```js
const host = createExtendedHost({
  memory: () => instance.exports.memory,
  capabilities: ["URL", "URLSearchParams", "Headers", "TextEncoder"],
  extensions: ["URL", "URLSearchParams", "Headers", "TextEncoder",
    "TextDecoder", "Event", "AbortController", "AbortSignal", "Request", "Response"],
});
```

These are the grants exercised by the example. Grant only the interfaces your
application uses. Both lists default to empty. The default bridge never adds
`web_ext_*` imports. The extension requires separate review in each embedding.

`HostRequest.new(url)` uses the browser's URL resolution and default request
options. `HostResponse.new()` creates an empty response; `HostResponse.with_text(body)`
sets a text body. Neither constructor sends a request. To access `.headers()`,
grant `Headers` in both lists. `.signal()` needs the `AbortSignal` extension.
Use `clone_request()` or `clone_response()` for independent native objects;
copying a handle keeps the same object. See the [extended example](examples/extended/main.blood.in).

## Use the Blood package

Use a reviewed 40-character commit of Bloods in your app's `deps`, then
run `blood pkg lock` and commit the lockfile:

```blood
Dep {
    name: "web_sys"
    source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", rev: "<commit>", path: "pkg/web/web_sys" }
    caps: []
}
```

For a local workspace, include the package as a member alongside your app and add
`Dep { name: "web_sys", caps: [] }` to the app's `deps`. The portable package
needs only `package.blood` and `src/`. For example:

```blood
priv fn origin() -> str fails { std.Malformed } {
    let url = web_sys.URL.new("https://example.org/path")?
    url.origin()
}
```

For Wasm, also use `host/` from **the same revision**. The [build script](scripts/build.mjs)
shows how the application provides the FFI symbols and layer and checks the
compiled imports. No WebIDL parser, network download or generation step is
required by the package. See the [generated signatures](idl/README.md).

## Verification

Maintainers verify [WebIDL drift](../tools/webidl/README.md) from the
repository root. Install Chrome or Chromium before running
the [browser suite](tests/README.md); `CHROME_BIN` selects an explicit
executable. The runner serves local fixtures on loopback. Missing browsers,
failed assertions, stale bindings and missing Worker results must fail CI.
Server-side integration tests belong to the embedding SDK.
From the workspace root, run `blood test pkg/web/web_sys --engine native`
and repeat with `--release`.

## Source and licenses

Portable code originated in `pkg/web_sys` at Workers Blood revision
`5b845180aa603c6c25c6df4f0d20e7a52721e911`. Changes include renaming the
namespace, exposing neutral transfer functions and adding generated host
bindings, examples and tests. This package owns the portable
values, neutral transport helpers and Web API bindings. An embedding SDK owns
its invocation ABI, network policy and platform-specific services.

See [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md)
for the WHATWG, Unicode and Web Platform Tests material.
