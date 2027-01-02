# Test the generated KV JSON scanner

The fixture stages the real KV adapter, its shared wire structs, and the Web
transport template in a disposable native workspace. From the repository root
with the workspace-pinned Blood toolchain installed:

```sh
(
  set -eu
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/kv-json-scan.XXXXXX")
  trap 'rm -rf "$scratch"' EXIT
  cp -R workers/pkg/worker pkg/web/web_sys pkg/web/router "$scratch/"
  echo 'Workspace { toolchain: "0.0.30", members: ["worker", "web_sys", "router"] }' > "$scratch/workspace.blood"
  sed '/^\/\/ @statements$/,$d' workers/pkg/worker_build/native.blood.in \
    > "$scratch/worker/src/kv_native_wire.blood"
  cp workers/pkg/worker_build/kv.blood.in "$scratch/worker/src/kv_native_adapter.blood"
  cp workers/pkg/worker_build/transport.blood.in "$scratch/worker/src/transport.blood"
  cp workers/fixtures/kv_json_scan_tests.blood.in \
    "$scratch/worker/src/kv_json_scan_tests.blood"
  cd "$scratch"
  blood test worker/src/kv_json_scan_tests.blood --engine native --offline
  blood test worker/src/kv_json_scan_tests.blood --engine native --offline --release
)
```

The fixture exercises JSON put planning, single reads, and both multi-read
result paths. It checks exact bytes and errors at string and key boundaries,
through transitions between dense and sparse escapes, and with multibyte
UTF-8, raw controls, DEL, truncated escapes, and malformed UTF-8. It supplies
host facts directly; run the local Wrangler KV example for binding coverage.
