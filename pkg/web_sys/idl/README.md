# WebIDL inputs

`host.webidl` is a hand-selected projection of these WHATWG interface definitions:

| Interfaces | Pinned source | Selection |
| --- | --- | --- |
| URL, URLSearchParams | [URL Standard](https://github.com/whatwg/url/blob/a08ef586d5425254f5555838ab91ef80445b5843/url.bs) | Absolute URL constructor, getters only (including the read side of `href`), live search parameters, `get` and `append`. |
| Headers | [Fetch Standard](https://github.com/whatwg/fetch/blob/a6bf6049c21a475a4eb11e747021201174f1d683/fetch.bs) | Empty constructor, `get`, `append` and `set`. |
| TextEncoder | [Encoding Standard](https://github.com/whatwg/encoding/blob/12e5ae955f719d0cbb597547af9e1c68b28db923/encoding.bs) | Constructor and `encode` with explicit input. |

We omit extended attributes, exposure annotations, optional arguments and unused members. The host performs WebIDL conversions and validation. See [third-party notices](../THIRD_PARTY_NOTICES.md) for attribution and terms.

## Updating the selection

1. Review the upstream changes and license at a specific commit. Update the links and `host.webidl` together. Review exposure and permissions separately for each runtime.
2. Extend `scripts/generate.mjs` and the bridge when needed. The script accepts a small line-oriented subset of WebIDL. It does not interpret arbitrary specifications.
3. Run `node scripts/generate.mjs` and inspect `src/host_generated.blood`, `host/wasm.blood.in` and `host/generated.mjs`. Commit all outputs with the input. Run `node scripts/generate.mjs --check` to compare them byte for byte offline.
4. Exercise each new operation in the Wasm example, update the import assertions and support table, then run the native and host checks.

Only maintainers run the generator. Consumers use the committed Blood and JavaScript files.
