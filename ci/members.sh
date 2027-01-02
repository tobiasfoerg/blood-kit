#!/bin/bash
# Compare the compiler's graph, the release registry and Git independently.
set -euo pipefail
export LC_ALL=C BLOOD_TOOLCHAIN_AUTO=0 BLOOD_OFFLINE=1
unset CDPATH
cd "${1:-$(dirname "$0")/..}"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/bloods-members.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT

[[ -z $(git rev-parse --show-prefix) ]]
blood --frozen pkg graph --json > "$tmp/graph"
git ls-files -z --cached -- package.blood '*/package.blood' > "$tmp/tracked"
jq -er -L releases --rawfile paths "$tmp/tracked" --slurpfile graph "$tmp/graph" \
    --arg root "$(pwd -P)" '
  include "policy";
  # Names are stable across moves. Only these fixtures differ from their
  # directory name or follow the Worker example naming convention.
  def package_name:
    (split("/")|last) as $leaf
    | if $leaf=="updater_consumer" then "consumer"
      elif (previous|startswith("workers/examples/")) then
        if $leaf=="basic" then "app"
        elif $leaf=="proxy" then "proxy"
        elif $leaf=="rpc-server" then "rpc_server"
        else ($leaf|gsub("-";"_"))+"_demo" end
      else $leaf end;
  registry | members | keys as $dirs
  | require(($dirs|length)==34; "expected 34 registered members")
  | ((if has("pkg/worker/worker") then "pkg/worker" else "workers" end) + "/bench/pilot/package.blood") as $pilot
  | require(($paths|split("\u0000")|map(select(length>0))|sort) ==
            (($dirs|map(.+"/package.blood"))+[$pilot]|sort); "unclassified or missing tracked manifest")
  | require(($graph|length)==1; "expected one workspace graph")
  | $graph[0]
  | require(.ok and .workspace and .toolchain=="0.0.30" and .root==$root; "wrong Blood workspace")
  | require((.members|map({dir,name})|sort_by(.dir)) ==
            ($dirs|map({dir:.,name:package_name})); "Blood paths or names differ from registry")
  | "ok 34 members, 35 tracked manifests (\($pilot) excluded)"
' releases/components.json
