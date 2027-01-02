#!/bin/bash
# Keep the macOS packages and their native dependencies out of this workspace.
set -euo pipefail
tmp=$(mktemp -d "${TMPDIR:-/tmp}/bloods-portable.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
unset BLOOD_DB BLOOD_PKG_ALLOW_LOCAL
if [[ -n ${CHROME_BIN:-} && ! -x $CHROME_BIN ]]; then
    echo "CHROME_BIN must point to an executable Chrome browser" >&2
    exit 1
fi
export BLOOD_TOOLCHAIN_AUTO=0
node pkg/web/tools/webidl/generate.mjs --check
node pkg/web/tools/webidl/fixtures.mjs
mkdir -p "$tmp/pkg/web"
echo 'Workspace { toolchain: "0.0.30", members: ["pkg/web/*"] }' > "$tmp/workspace.blood"
cp -R pkg/web/web_sys pkg/web/router "$tmp/pkg/web/"
(
    cd "$tmp"
    blood pkg lock
    blood --frozen check
    blood --frozen lint
    blood --frozen test --engine native --dev
    blood --frozen test --engine native --release
    cd pkg/web/web_sys
    node scripts/native.mjs --test
    node tests/compare.mjs
    node tests/browser.mjs
)
node pkg/web/web_sys/tests/consumer.mjs
bash ci/router-consumer.sh
node pkg/web/wpt/run.mjs
node pkg/web/wpt/run.mjs --negative-control
