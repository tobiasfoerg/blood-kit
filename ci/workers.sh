#!/bin/bash
# Verify a committed revision with local services and the root's frozen JS tools.
set -euo pipefail
unset CDPATH BLOOD_DB BLOOD_PKG_ALLOW_LOCAL
export BLOOD_TOOLCHAIN_AUTO=0 WRANGLER_SEND_METRICS=false
root=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$root"
for file in workspace.blood workers/pkg/worker_build/src/bundle.blood; do
    test "$(awk '/^[[:space:]]*toolchain:/ {print $2}' "$file")" = '"0.0.30"'
done
test "$(blood --version | awk '{print $2}')" = 0.0.30
pnpm workers:test
node workers/tests/external.mjs local

# Exclude macOS packages on Linux. Only committed sources enter the temporary
# workspace. Reuse the root installation, without running a second install.
work=$(mktemp -d "${TMPDIR:-/tmp}/bloods-workers.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
git archive HEAD pkg/web_sys pkg/router workers package.json pnpm-workspace.yaml \
    pnpm-lock.yaml vite.config.ts | tar xf - -C "$work"
ln -s "$root/node_modules" "$work/node_modules"
for link in "$root"/workers/node_modules "$root"/workers/examples/*/node_modules; do
    [[ -d $link ]] || continue
    ln -s "$link" "$work/${link#"$root"/}"
done
cd "$work"
cat > workspace.blood <<'EOF'
Workspace {
    toolchain: "0.0.30"
    members: [
        "pkg/web_sys", "pkg/router",
        "workers/pkg/worker", "workers/pkg/worker_build", "workers/examples/*"
    ]
}
EOF
export BLOOD_OFFLINE=1
blood pkg lock
blood --frozen check
blood --frozen lint
blood --frozen test pkg/web_sys pkg/router --engine native --dev
blood --frozen test pkg/web_sys pkg/router --engine native --release

cd workers
node --test tests/compiler.mjs
for app in ai-vectorize d1 dispatch environment events fetchers hyperdrive kv objects r2 rpc rpc-server send-email sockets telemetry workflows; do
    (cd "examples/$app" && blood run worker_build -- types --check --strict)
done
../node_modules/.bin/vp run --filter './examples/*' build
for app in examples/*/; do
    test -s "${app}build/entrypoint.mjs"
    test -s "${app}build/worker.wasm"
done

node --test tests/benchmark-report.mjs
for suite in adapter-retirement web-host event-target-wrangler environment background-cache \
    dispatch fetchers outbound rpc rpc-contract objects sockets socket-wake events email \
    send-email queues queues-local ai-vectorize tail events-workerd telemetry telemetry-wrangler \
    hyperdrive hyperdrive-local workflows; do
    echo "Running $suite"
    timeout -v -k 10s 120s node --unhandled-rejections=strict "tests/$suite.mjs" </dev/null
done
git -C "$root" diff --exit-code HEAD -- package.lock pnpm-lock.yaml
