# Maintaining web_sys bindings

Only maintainers need the root development dependencies. With the locked
packages cached, run these from the Bloods root:

```sh
pnpm install --offline --frozen-lockfile
node pkg/web/tools/webidl/generate.mjs --check
node pkg/web/tools/webidl/fixtures.mjs
```

The generator reads every IDL file returned by `@webref/idl` locally. It
parses with `webidl2`, validates the combined declarations, resolves the
model and runs [the call policy](policy.mjs). Validation permits the legacy
`no-nointerfaceobject` diagnostic counted in [provenance](provenance.json).
Other diagnostics stop generation. A selection must resolve to one member
with a reviewed source, exposure, argument count and conversion. The
generator derives Blood signatures, service and layer methods, Wasm imports,
JavaScript dispatch tables and [API documentation](../../web_sys/idl/README.md)
from those members. See [coverage](coverage.md) for what remains unbound.

The Fetch constructors accept only the reviewed `USVString` branch of
`RequestInfo` and `BodyInit`. The policy verifies that branch after typedef
expansion. It omits `RequestInit` and `ResponseInit` so the browser applies
its own defaults. The five bound Fetch enum getters map the pinned values
to existing Blood enums and reject unknown strings. Review these mappings
when refreshing WebRef. Host values stay local to the synchronous invocation.

`node pkg/web/tools/webidl/generate.mjs --model` prints the normalized JSON to stdout.
Use it locally to inspect effective members, overloads and support decisions.
The repository tracks the SHA-256 of compact JSON without a trailing newline.
Keep the full model local: it includes third-party declarations. Neither it
nor the development packages are needed for a Git consumer or Wasm build.

## Reviewing an update

1. Use the repository update wrapper to change exact root pins and lockfile.
   Review package integrity, licenses and changed spec extracts. WebRef
   curates extracted IDL; a package snapshot does not identify spec commits.
2. `node pkg/web/tools/webidl/generate.mjs --diff` compares the installed snapshot to
   the last generated outputs without writing. It reports versions, source
   additions, changes and removals, declaration counts and output paths.
   A difference exits successfully; a parse or selection error fails.
3. Review new calls individually. Check argument omissions, extended
   attributes, exposure, ownership, permissions and native behavior.
   Add notices before using another standard. Keep opt-in externs separate:
   Blood 0.0.30 checks even unreachable externs against `ffi.symbols`.
4. Run `node pkg/web/tools/webidl/generate.mjs` to write the outputs. Inspect the
   diff, run both checks above, then the portable suite including Chrome
   Window, dedicated Worker and a frozen Git consumer. Commit the reviewed
   outputs with the pins. `--check` fails on missing or stale files.

## Sources and terms

The root lock pins npm tarball integrity. The per-source hashes and URLs
identify the WebRef extracts. The [WebRef package](https://github.com/w3c/webref/tree/main/packages/idl)
declares MIT and omits the license file in 3.88.3; see the
[repository license](https://github.com/w3c/webref/blob/568745fe46521404b371b69c4849141ed5baf648/LICENSE).
The `webidl2` 24.5.0 manifest declares W3C while the
[distributed LICENSE](https://github.com/w3c/webidl2.js/blob/c988e14d17613a519de43e0029c3f2151f6ebb9a/LICENSE)
says MIT, copyright 2014 Robin Berjon. Neither dependency is redistributed.

Each extracted specification retains its own terms. The committed bindings
and selected signatures adapt WHATWG URL, Fetch, Encoding and DOM under the
[package notices](../../web_sys/THIRD_PARTY_NOTICES.md). The corpus
inventory records counts and source metadata. It omits raw upstream IDL.
