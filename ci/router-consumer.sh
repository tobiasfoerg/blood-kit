#!/bin/bash
# Resolve both siblings from the same commit, then exercise the example offline.
set -euo pipefail
root=$(pwd -P)
rev=$(git rev-parse --verify HEAD)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/bloods-router.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
export BLOOD_PKG_CACHE="$tmp/cache" BLOOD_DB="$tmp/store"
export GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0
unset BLOOD_OFFLINE BLOOD_PKG_ALLOW_LOCAL
mkdir -p "$tmp/project/app/src"
git show "$rev:pkg/web/router/examples/greeting_tests.blood.in" > "$tmp/project/app/src/greeting_tests.blood"
cd "$tmp/project"
echo 'Workspace { toolchain: "0.0.30", members: ["app"] }' > workspace.blood
url=$(node -p 'JSON.stringify(require("node:url").pathToFileURL(process.argv[1]).href)' "$root")
cat > app/package.blood <<EOF
Package {
    name: "router_check"
    caps: []
    deps: [
        Dep { name: "router", source: .Git { url: $url, rev: "$rev", path: "pkg/web/router" }, caps: [] }
        Dep { name: "web_sys", source: .Git { url: $url, rev: "$rev", path: "pkg/web/web_sys" }, caps: [] }
    ]
}
EOF
BLOOD_PKG_ALLOW_LOCAL=1 blood pkg lock
export BLOOD_OFFLINE=1
blood --frozen check
blood --frozen test --engine native --dev
blood --frozen test --engine native --release
