# Test D1 named result rows

The fixture exercises the generated adapter with host results, including
malformed rows and duplicate names. From the repository root, stage the
adapter and all available D1 fixtures in a temporary workspace:

```sh
scratch=$(mktemp -d "${TMPDIR:-/tmp}/d1-rows.XXXXXX")
cp -R workers/pkg/worker pkg/web/web_sys pkg/web/router "$scratch/"
echo 'Workspace { toolchain: "0.0.30", members: ["worker", "web_sys", "router"] }' > "$scratch/workspace.blood"
{
  head -n 1 workers/pkg/worker_build/d1.blood.in
  printf '\n@derive(std.Json)\n'
  sed -n '/^priv struct NativeFacts {$/,/^}$/p' workers/pkg/worker_build/native.blood.in
  tail -n +2 workers/pkg/worker_build/d1.blood.in
} > "$scratch/worker/src/d1_adapter.blood"
for f in workers/fixtures/d1_*_tests.blood.in; do
  name=${f##*/}
  cp "$f" "$scratch/worker/src/${name%.in}"
done
(
  set -e
  cd "$scratch"
  blood test worker/src/d1_*_tests.blood --engine native
  blood test worker/src/d1_*_tests.blood --engine native --release
)
```

Run the [local D1 example](../examples/d1/) for actual binding coverage.
