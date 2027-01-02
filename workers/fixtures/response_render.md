# Native JSON response benchmarks

Use this fixture to separate JSON encoding, Worker validation and portable
rendering costs. Stage it alongside `web_sys` so it can exercise the same
internal document checks as the public constructors. From the repository root:

```sh
(
  set -eu
  stage=$(mktemp -d)
  mkdir -p "$stage/web_sys"
  cp -R "$(node tools/bloods.mjs path)/." "$stage/web_sys/"
  sed 's|members: .*|members: ["web_sys"]|' workspace.blood > "$stage/workspace.blood"
  cp pkg/web_sys/fixtures/response_render_bench.blood.in "$stage/web_sys/src/response_render_bench.blood"
  cd "$stage"
  blood bench web_sys/src/response_render_bench.blood --save "$stage/baseline.json"
)
```

For a quick smoke test append `--samples 2 --warmup-ms 1 --min-ms 1`.
Use the default sampling on a quiet machine for measurements. Keep the saved
JSON for comparisons and remove the temporary workspace when finished.

- `records` compares encoding, validation of already encoded bytes, and both
  response constructors. The identifiers cross the JavaScript safe integer
  limit, so portable output can differ from the Worker's exact bytes.
- `string` varies length and inserts a quote every 128 bytes in sparse cases.
- `keys` changes a single one-byte field name to an integer index.
- `tokens` passes pre-encoded arrays of `true` or `1.25` to document checks.

Throughput uses encoded input bytes. Constructors include serialization;
the benchmark samples the buffered body without copying it. These native
measurements exclude Wasm transport, Wrangler and HTTP.
