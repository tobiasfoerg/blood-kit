#!/bin/bash
# Use the real compiler on an isolated Git fixture. Never change the checkout.
set -euo pipefail
export LC_ALL=C BLOOD_TOOLCHAIN_AUTO=0 BLOOD_OFFLINE=1
root=$(cd "$(dirname "$0")/.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/bloods-member-tests.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
git archive HEAD | tar xf - -C "$work"
cd "$work"
git init -q
git add -f -- workspace.blood releases/components.json '*/package.blood'
check() { bash "$root/ci/members.sh" "$work"; }
rejects() {
    if check >log 2>&1 || ! grep -Fq "$1" log; then
        cat log >&2
        echo "expected rejection: $1" >&2
        exit 1
    fi
}
mkdir -p node_modules/example
touch node_modules/example/package.blood
check
mkdir -p other/bench/pilot
touch other/bench/pilot/package.blood
git add other/bench/pilot/package.blood
rejects 'unclassified or missing'
git rm -qf other/bench/pilot/package.blood
file=$(jq -r '.components.glass.paths[] | select(endswith("/glass-starter"))' releases/components.json)
sed 's/name: "glass-starter"/name: "different"/' "$file/package.blood" > renamed
mv renamed "$file/package.blood"
rejects 'paths or names differ'
git restore -- "$file/package.blood"
sed 's/glass-starter/unknown/' releases/components.json > registry
mv registry releases/components.json
rejects 'unclassified or missing'
echo 'ok excluded dependencies, unexpected pilot, renamed member and registry drift'
