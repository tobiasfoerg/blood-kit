# Test D1 positional results

These fixtures feed host replies to the generated D1 adapter, covering raw
rows, named headers, invalid results, recovery, and the 4 MiB response limit.
From the repository root, stage them in a temporary workspace:

```sh
scratch=$(mktemp -d "${TMPDIR:-/tmp}/d1-positional.XXXXXX")
cp -R worker "$scratch/worker"
cp package.lock "$scratch/"
sed 's/members: .*/members: ["worker"]/' workspace.blood \
  > "$scratch/workspace.blood"
{
  head -n 1 worker_build/d1.blood.in
  printf '\n@derive(std.Json)\n'
  sed -n '/^priv struct NativeFacts {$/,/^}$/p' worker_build/native.blood.in
  tail -n +2 worker_build/d1.blood.in
} > "$scratch/worker/src/d1_adapter.blood"
cp pkg/web_sys/fixtures/d1_positional_tests.blood.in \
  "$scratch/worker/src/d1_positional_tests.blood"
(
  set -e
  cd "$scratch"
  blood test worker/src/d1_positional_tests.blood --engine native
  blood test worker/src/d1_positional_tests.blood --engine native --release
)
```

Run the [local D1 example](../../../examples/d1/) for actual binding coverage.
