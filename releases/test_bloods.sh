#!/bin/bash
# shellcheck disable=SC2016,SC2329 # jq variables and indirect Git doubles.
# Offline planner tests. No Git writes, network, or tag creation.
set -euo pipefail
source releases/bloods.sh
work=$(mktemp -d "${TMPDIR:-/tmp}/bloods-planner.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR="$work"
tmp="$work/real registry"
mkdir "$tmp"
parse_registry "$registry" > "$tmp/units"
validate
policy '. as $units | all(retired[];
    . as $pkg | ($units | classify([$pkg+"/old"])) == {direct:["updater"],review:["updater"]})' \
    -e < "$tmp/units" >/dev/null
policy 'classify(["pkg/macarchive/a", "updater/pkg/macidentity/b", "updater/pkg/macprocess/c"])
    == {direct:["updater"],review:["updater"]}' -e < "$tmp/units" >/dev/null
policy 'classify(["pkg/web_sys/host/index.mjs"]) == {direct:["web_sys"], review:["router","web_sys","workers"]} and
        classify(["pkg/router/src/router.blood"]) == {direct:["router"], review:["router","workers"]} and
        classify(["pkg/glass/macos.blood"]) == {direct:["glass"], review:["glass"]} and
        classify(["apps/glass-starter/main.blood"]) == {direct:["glass"], review:["glass"]} and
        classify(["updater/pkg/updater/client.blood"]) == {direct:["updater"], review:["updater"]} and
        classify(["updater/releases/CHANGELOG.md"]) == {direct:[], review:["updater"]} and
        classify(["workers/pkg/worker/src/main.blood", "workers/pkg/worker_build/src/main.blood",
                  "workers/examples/basic/src/main.blood", "workers/README.md",
                  "workers/fixtures/events.blood.in", "workers/tests/workflows.mjs",
                  "workers/bench/README.md", "workers/bench/pilot/package.blood", "workers/package.json"]) ==
          {direct:["workers"], review:["workers"]}' \
    -e < "$tmp/units" >/dev/null
while IFS=$'\t' read -r member owner; do
    printf '%s/module with spaces\nand tabs\t.blood\0' "$member" > "$tmp/paths"
    classify
    jq -e --arg owner "$owner" '.direct==[$owner]' "$tmp/owners" >/dev/null
done < "$tmp/members"
echo 'ok every registered member, manifests and NUL-delimited paths'

# Run negatives with errexit active. Calling a function in `if` would mask
# failures inside it. Also assert the specific rejection when it matters.
denied() {
    local reason=$1 code
    shift
    set +e
    (set -e; "$@") > "$work/negative" 2>&1
    code=$?
    set -e
    if [[ $code == 0 ]] || ! grep -Fq -- "$reason" "$work/negative"; then
        cat "$work/negative" >&2
        fail "expected rejection: $reason ($*)"
    fi
}

for data in '{"baseline":"v0.1.0","components":{},"components":{}}' \
    '{"baseline":"v0.1.0","components":{"one":{},"one":{}}}' \
    '{"baseline":"v0.1.0","components":{"one":{"paths":[],"p\u0061ths":["pkg/a"],"depends":[]}}}'; do
    printf '%s' "$data" > "$tmp/input"
    denied 'duplicate registry key' parse_registry "$tmp/input"
done
for data in '' '{}' 'null' '[]' '{"baseline":"v1","components":{}}' '{} {}'; do
    printf '%s' "$data" > "$tmp/input"
    denied 'error' parse_registry "$tmp/input"
done
for units in '{}' '[]' null '{"one":null}' '{"one":{}}' \
    '{"one":{"paths":[],"depends":[]}}' '{"one":{"paths":"pkg/a","depends":[]}}' \
    '{"one":{"paths":["pkg/a"]}}' '{"one":{"paths":["pkg/a"],"depends":""}}' \
    '{"one":{"paths":["pkg/a"],"depends":{}}}' '{"one":{"paths":[null],"depends":[]}}' \
    '{"one":{"paths":["pkg/a"],"depends":[[]]}}' '{"one":{"paths":["pkg/a"],"depends":["absent"]}}' \
    '{"one":{"paths":["pkg/a"],"depends":[],"inherits":1}}' '{"one":{"paths":["pkg/.."],"depends":[]}}' \
    '{"one":{"paths":["pkg/a"],"depends":[],"extra":false}}' \
    '{"one":{"paths":["pkg/a"],"depends":[]},"two":{"paths":["pkg/a"],"depends":[]}}' \
    '{"one":{"paths":["pkg/a"],"depends":["one"]}}' \
    '{"workers":{"paths":["workers/README.md"],"depends":[]}}' \
    '{"workers":{"paths":["workers/pkg/.."],"depends":[]}}' \
    '{"workers":{"paths":["workers/bench/pilot"],"depends":[]}}' \
    '{"workers":{"paths":["pkg/worker/bench/pilot"],"depends":[]}}' \
    '{"workers":{"paths":["pkg/worker/worker","workers/pkg/worker_build"],"depends":[]}}' \
    '{"glass":{"paths":["pkg/updater/updater"],"depends":[]}}' \
    '{"router":{"paths":["pkg/web/web_sys"],"depends":[]}}' \
    '{"updater":{"paths":["pkg/updater"],"depends":[]}}' \
    '{"workers":{"paths":["workers/pkg/worker"],"depends":["workers"]}}' \
    '{"one":{"paths":["workers/pkg/worker"],"depends":[]}}' \
    '{"workers":{"paths":["pkg/a"],"depends":[]}}'; do
    printf '{"baseline":"v0.1.0","components":%s}' "$units" > "$tmp/input"
    denied 'error' parse_registry "$tmp/input"
done
policy 'classify(["pkg/core/a"]) == {direct:["core"],review:["core","leaf","middle"]}' -e <<'JSON' >/dev/null
{"core":{"paths":["pkg/core"],"depends":[]},"middle":{"paths":["pkg/middle"],"depends":["core"]},
 "leaf":{"paths":["pkg/leaf"],"depends":["middle"]},"other":{"paths":["pkg/other"],"depends":[]}}
JSON
for file in pkg/forgotten/code updater/pkg/unknown/file updater/other/file apps/unclaimed/main tests/new/file \
    releases/glass/other workers/pkg/forgotten/code workers/examples/forgotten/code; do
    printf '%s\0' "$file" > "$tmp/paths"
    denied 'error' classify
done
printf 'pkg/glass/\377\0' > "$tmp/paths"
denied 'invalid UTF-8' classify
for file in workspace.blood package.lock .github/workflows/checks.yml ci/checks.sh \
    ci/test_checks.sh tools/webidl/README.md releases/components.json; do
    printf '%s\0' "$file" > "$tmp/paths"
    classify
    jq -e --slurpfile u "$tmp/units" '.direct==[] and .review==($u[0]|keys)' "$tmp/owners" >/dev/null
done
echo 'ok duplicate keys, invalid entries, cycles, ownership and transitive review'

# The live checkout must use the active paths. Historical diffs (including
# deletes in the move itself) must continue to resolve to the original owner.
cat > "$tmp/families" <<'JSON'
{"baseline":"v0.1.0","components":{
 "glass":{"inherits":true,"paths":["pkg/glass/glass","pkg/glass/examples/glass-starter","pkg/glass/tests/glass_subscription"],"depends":[]},
 "updater":{"inherits":true,"paths":["pkg/updater/updater","pkg/updater/apps/update-helper","pkg/updater/tests/updater_consumer"],"depends":[]},
 "web_sys":{"paths":["pkg/web/web_sys"],"depends":[]},
 "router":{"paths":["pkg/web/router"],"depends":["web_sys"]},
 "workers":{"paths":["pkg/worker/worker","pkg/worker/worker_build","pkg/worker/examples/basic"],"depends":["router","web_sys"]}}}
JSON
parse_registry "$tmp/families" > "$tmp/future"
for change in '.router.depends=[]' '.workers.depends=["router"]' '.workers.depends=["web_sys"]' \
    '.glass.depends=["updater"]' '.updater.depends=["glass"]'; do
    jq ".components |= ($change)" "$tmp/families" > "$tmp/input"
    denied 'error' parse_registry "$tmp/input"
done
policy 'classify(["pkg/updater/client.blood","updater/pkg/updater/a","pkg/updater/updater/b"]).direct==["updater"] and
    classify(["pkg/glass/glass/a","apps/glass-starter/a","tests/glass_subscription/b"]).direct==["glass"] and
    classify(["pkg/worker/bench/pilot/package.blood","workers/pkg/worker/a","pkg/worker/examples/basic/a"]).direct==["workers"] and
    classify(["pkg/web/router/a","pkg/router/b"])=={direct:["router"],review:["router","workers"]} and
    classify(["pkg/web/web_sys/a","pkg/web_sys/b"])=={direct:["web_sys"],review:["router","web_sys","workers"]} and
    classify(["pkg/web/wpt/run.mjs"])=={direct:[],review:["router","web_sys","workers"]} and
    classify(["pkg/glass/releases/version.txt","pkg/updater/releases/CHANGELOG.md"])=={direct:[],review:["glass","updater"]}' \
    -e < "$tmp/future" >/dev/null
policy 'classify_paths(["pkg/CHANGELOG.md"]; true)=={direct:[],review:["glass","updater"]} and
    classify_paths(["pkg/worker/bench/pilot/package.blood"]; true).direct==["workers"]' \
    -e < "$tmp/future" >/dev/null
for file in pkg/updater/package.blood pkg/glass/package.blood pkg/worker/examples/unowned/a \
    pkg/worker/package.blood pkg/worker/tests/fixture/package.blood pkg/web/wpt/package.blood \
    pkg/worker/bench/package.blood pkg/web/tools/package.blood workers/bench/pilot/package.blood \
    pkg/web/other/package.blood pkg/glass/releases/extra updater/pkg/updater/a workers/pkg/worker/a; do
    denied 'error' policy 'classify_paths([$p]; true)' \
        --arg p "$file" < "$tmp/future"
done
echo 'ok family paths, historical aliases and review-only records'

policy '(["fix: x","perf(scope): x","feat: x","feat!: x","chore: x\n\nBREAKING CHANGE: x",
    "fix: x\nBREAKING-CHANGE: y","chore(release): example-v0.1.1","bad\nBREAKING CHANGE: x"] |
    map(severity))==[1,1,2,3,3,3,0,0] and ("1.2.3"|advance(3))=="2.0.0" and
    ("0.0.0"|advance(1))=="0.1.0" and ("0.9.9"|advance(3))=="0.10.0" and
    ("1.2.99999999999999999999"|advance(1))=="1.2.100000000000000000000"' -ne >/dev/null
printf 'Package {\n    name: "example"\n    version: "0.2.0"\n}\n' > "$tmp/manifest"
policy 'manifest("0.2.0";"0.2.1")|contains("\"0.2.1\"")' -eRs < "$tmp/manifest" >/dev/null
denied 'expected package version' policy 'manifest("0.1.0";"0.2.0")' -Rs < "$tmp/manifest"
echo '    Dep { version: "0.2.0" }' >> "$tmp/manifest"
denied 'ambiguous' policy 'manifest("0.2.0";"0.2.1")' -Rs < "$tmp/manifest"
echo 'ok conventional commits, version carry and ambiguous manifest rejection'

# Use isolated data for both components. The history double supplies a
# single first-parent change and version tags without requiring a repository.
fixture=$work/fixture
mkdir -p "$fixture/releases"
cp releases/policy.jq "$fixture/releases/"
cd "$fixture"
cat > "$registry" <<'JSON'
{"baseline":"v0.1.0","components":{
 "glass":{"inherits":true,"paths":["pkg/glass"],"depends":[]},
 "updater":{"inherits":true,"paths":["updater/pkg/updater","updater/apps/update-helper"],"depends":[]}}}
JSON
for n in glass updater; do
    dest=$(release_dir "$n")
    mkdir -p "$dest"
    printf '0.1.0\n' > "$dest/version.txt"
    printf '# %s\n\n## 0.1.0\n\nInherited from [the original v0.1.0 release](../../CHANGELOG.md).\n' "$n" > "$dest/CHANGELOG.md"
done
for p in pkg/glass updater/pkg/updater updater/apps/update-helper; do
    mkdir -p "$p"
    printf 'Package {\n    name: "sample"\n}\n' > "$p/package.blood"
done
echo 0.1.0 > version.txt
paths='pkg/glass/a\0updater/apps/update-helper/b\0'
message='feat!: new API'
git() {
    case $1 in
        ls-files) printf '%b' "$paths" ;;
        diff)
            if [[ $6 == HEAD ]]; then printf '%b' "$paths"
            else printf '%b' "${git_paths-$paths}"; fi ;;
        status) printf '%s' "${mock_dirty-}" ;;
        rev-parse)
            case $2 in
                --is-shallow-repository) echo "${mock_shallow-false}" ;;
                --verify)
                    if [[ $3 == 'refs/tags/v0.1.0^{commit}' ]]; then echo "${original_sha-$baseline}"
                    else echo "${tag_commit-version-commit}"; fi ;;
                *) return 42 ;;
            esac ;;
        merge-base) [[ ${ancestor-yes} == yes ]] ;;
        ls-tree)
            if [[ $2 != --name-only ]]; then
                if [[ ${move_records-no} == yes ]]; then
                    if [[ $2 == HEAD ]]; then printf '100644 blob %s\t%s\n' "${record_hash-abc}" "$5"
                    else printf '100644 blob abc\t%s\n' "$4"; fi
                fi
                return 0
            fi
            if [[ ${bootstrap-no} == yes && $5 == "$registry" ]]; then return 0; fi
            echo "$5" ;;
        tag) [[ $2 == --list ]] || return 42
            if [[ $3 == "${existing-}" ]]; then echo "$3"; fi ;;
        log) echo version-commit ;;
        rev-list) [[ $2 == --first-parent ]] || return 42; echo 1234567890abcdef ;;
        show)
            if [[ $2 == -s ]]; then echo "$message"
            elif [[ $2 == HEAD:releases/glass/version.txt && -n ${wrong_version-} ]]; then echo 0.2.0
            elif [[ $2 == HEAD:* && -n ${proposed-} ]]; then cat "$proposed/${2#*:}"
            elif [[ $2 == *:"$registry" && -n ${previous-} ]]; then cat "$previous"
            else cat "${2#*:}"; fi ;;
        *) return 42 ;;
    esac
}
run_case() (set -e; main "$@")
stage="$work/- staged [files]"
run_case stage "$stage"
for n in glass updater; do
    dest=$(release_dir "$n")
    grep -Fxq '0.2.0' "$stage/$n/$dest/version.txt"
    grep -Fxq -- '- feat!: new API (1234567890ab)' "$stage/$n/$dest/CHANGELOG.md"
done
grep -Fxq '    version: "0.2.0"' "$stage/glass/pkg/glass/package.blood"
grep -Fxq '    version: "0.2.0"' "$stage/updater/updater/pkg/updater/package.blood"
grep -Fxq '    version: "0.2.0"' "$stage/updater/updater/apps/update-helper/package.blood"
denied 'exists' run_case stage "$stage"
mock_dirty=yes denied 'clean checkout' run_case stage "$work/dirty"
mock_dirty=yes denied 'clean checkout' run_case check "$baseline"
[[ ! -e $work/dirty ]]
mock_shallow=true denied 'full history' run_case preview
original_sha=wrong denied 'original shared' run_case preview
existing=glass-v0.1.0 denied 'unexpected tag' run_case preview
existing=glass-v0.2.0 denied 'tag already exists' run_case preview
echo 'ok mixed proposal, clean source, new destination and history gates'

git_paths=$paths
paths='releases/updater/version.txt\0updater/releases/version.txt\0releases/updater/CHANGELOG.md\0updater/releases/CHANGELOG.md\0'
(
    # The current checkout contains only the destinations; the diff includes deletions.
    move_records=yes
    for family in glass updater; do
        mkdir -p "pkg/$family/$family"
        touch "pkg/$family/$family/package.blood"
        relocated_records "$baseline" "$family"
        if record_hash=changed relocated_records "$baseline" "$family"; then fail 'modified release record accepted'; fi
        rm "pkg/$family/$family/package.blood"
    done
)
paths='updater/releases/version.txt\0updater/releases/CHANGELOG.md\0updater/pkg/updater/package.blood\0updater/apps/update-helper/package.blood\0'
proposed=$stage/updater
run_case check "$baseline"
paths='pkg/updater/file\0' denied 'retired Updater' run_case preview
paths='releases/glass/version.txt\0releases/glass/CHANGELOG.md\0pkg/glass/package.blood\0'
proposed=$stage/glass
run_case check "$baseline"
paths="${paths}updater/releases/version.txt\\0" denied 'unexpected release path' run_case check "$baseline"
paths='releases/glass/version.txt\0' denied 'exactly one' run_case check "$baseline"
echo extra >> "$proposed/releases/glass/version.txt"
denied 'stale' run_case check "$baseline"
unset proposed
bootstrap=yes
run_case check "$baseline"
for file in CHANGELOG.md version.txt .release-please-manifest.json; do
    paths="$file\\0" denied 'frozen' run_case check "$baseline"
done
wrong_version=yes denied 'unexpected bootstrap' run_case check "$baseline"
unset bootstrap
paths=$git_paths
unset git_paths
jq '.components.glass.paths=["pkg/other"]' "$registry" > "$work/old"
previous=$work/old denied 'ownership' run_case check "$baseline"
jq '.components.glass.inherits=false' "$registry" > "$work/old"
previous=$work/old denied 'inheritance' run_case check "$baseline"
echo 'ok exact proposal, stale content, bootstrap, ownership and inheritance'

echo 0.1.1 > releases/glass/version.txt
printf '# glass\n\n## 0.1.1\n' > releases/glass/CHANGELOG.md
printf 'Package {\n    name: "sample"\n    version: "0.1.1"\n}\n' > pkg/glass/package.blood
message='fix: change'
run_case preview > "$work/pending" 2> "$work/warning"
grep -q 'pending separate approval' "$work/warning"
grep -Fxq 'updater 0.1.1' "$work/pending"
if grep -q '^glass ' "$work/pending"; then fail 'pending proposal escaped'; fi
existing=glass-v0.1.1
tag_commit=wrong denied 'version commit' run_case preview
run_case preview > "$work/approved"
grep -Fxq 'glass 0.1.2' "$work/approved"
paths='package.lock\0'
run_case preview > "$work/shared" 2> "$work/review"
[[ ! -s $work/shared ]]
grep -Fq "Review shared/dependency change 1234567890ab: ['glass', 'updater']" "$work/review"
echo 'ok pending component isolation, exact version commit and shared-only review'

# Workers starts independently without inherited records. Existing components
# stay untouched, direct Workers paths own the whole tree, and shared CI still
# requests every component.
wf=$work/workers-fixture
mkdir -p "$wf/releases"
cp "$work/fixture/releases/policy.jq" "$wf/releases/"
cd "$wf"
cat > "$registry" <<'JSON'
{"baseline":"v0.1.0","components":{
 "router":{"paths":["pkg/router"],"depends":["web_sys"]},
 "web_sys":{"paths":["pkg/web_sys"],"depends":[]},
 "glass":{"inherits":true,"paths":["pkg/glass"],"depends":[]},
 "updater":{"inherits":true,"paths":["updater/pkg/updater"],"depends":[]},
 "workers":{"paths":["workers/pkg/worker","workers/examples/basic"],"depends":["web_sys","router"]}}}
JSON
for n in glass updater; do
    dest=$(release_dir "$n")
    mkdir -p "$dest"
    printf '0.1.0\n' > "$dest/version.txt"
    printf '# %s\n\n## 0.1.0\n\nInherited from [the original v0.1.0 release](../../CHANGELOG.md).\n' "$n" > "$dest/CHANGELOG.md"
done
for p in pkg/router pkg/web_sys pkg/glass updater/pkg/updater workers/pkg/worker workers/examples/basic; do
    mkdir -p "$p"
    printf 'Package {\n    name: "sample"\n}\n' > "$p/package.blood"
done
echo 0.1.0 > version.txt
tracked='workers/pkg/worker/package.blood\0workers/examples/basic/package.blood\0'
history_paths='workers/pkg/worker/main.blood\0workers/examples/basic/main.blood\0workers/README.md\0workers/tests/smoke.mjs\0'
diff_paths=$history_paths
message='feat(workers): add Workers SDK and example'
git() {
    case $1 in
        ls-files) printf '%b' "$tracked" ;;
        diff)
            if [[ $6 == HEAD ]]; then printf '%b' "$diff_paths"
            else printf '%b' "$history_paths"; fi ;;
        status) printf '%s' "${mock_dirty-}" ;;
        rev-parse)
            case $2 in
                --is-shallow-repository) echo "${mock_shallow-false}" ;;
                --verify)
                    if [[ $3 == 'refs/tags/v0.1.0^{commit}' ]]; then echo "${original_sha-$baseline}"
                    else echo "${tag_commit-version-commit}"; fi ;;
                *) return 42 ;;
            esac ;;
        merge-base) [[ ${ancestor-yes} == yes ]] ;;
        ls-tree)
            [[ $2 == --name-only ]] || return 0
            if [[ ( $3 == HEAD && -n ${proposed-} ) || $5 == "$registry" || -e $5 ]]; then echo "$5"; fi ;;
        tag) [[ $2 == --list ]] || return 42
            if [[ $3 == "${existing-}" ]]; then echo "$3"; fi ;;
        log) echo version-commit ;;
        rev-list) [[ $2 == --first-parent ]] || return 42; echo 1234567890abcdef ;;
        show)
            if [[ $2 == -s ]]; then echo "$message"
            elif [[ $2 == HEAD:* && -n ${proposed-} ]]; then cat "$proposed/${2#*:}"
            else cat "${2#*:}"; fi ;;
        *) return 42 ;;
    esac
}
run_case preview > "$work/workers-preview" 2> "$work/workers-warning"
grep -Fxq 'workers 0.1.0' "$work/workers-preview"
[[ $(wc -l < "$work/workers-preview") == 1 && ! -s "$work/workers-warning" ]]
wstage="$work/- workers stage"
run_case stage "$wstage"
grep -Fxq '0.1.0' "$wstage/workers/releases/workers/version.txt"
grep -Fxq -- '- feat(workers): add Workers SDK and example (1234567890ab)' \
    "$wstage/workers/releases/workers/CHANGELOG.md"
grep -Fxq '    version: "0.1.0"' "$wstage/workers/workers/pkg/worker/package.blood"
grep -Fxq '    version: "0.1.0"' "$wstage/workers/workers/examples/basic/package.blood"
[[ ! -e releases/workers/version.txt && ! -e releases/workers/CHANGELOG.md ]]
diff_paths='releases/workers/version.txt\0releases/workers/CHANGELOG.md\0workers/pkg/worker/package.blood\0workers/examples/basic/package.blood\0'
proposed=$wstage/workers
run_case check "$baseline"
unset proposed
history_paths='workers/pkg/worker/main.blood\0ci/checks.sh\0'
diff_paths=$history_paths
message='fix(workers): update shared CI'
run_case preview > "$work/workers-shared" 2> "$work/workers-review"
grep -Fxq 'workers 0.1.0' "$work/workers-shared"
grep -Fq "Review shared/dependency change 1234567890ab: ['glass', 'router', 'updater', 'web_sys']" \
    "$work/workers-review"
history_paths='pkg/web_sys/src/body.blood\0'
diff_paths=$history_paths
message='fix(web_sys): correct export'
run_case preview > "$work/web-preview" 2> "$work/web-review"
grep -Fxq 'web_sys 0.1.0' "$work/web-preview"
[[ $(wc -l < "$work/web-preview") == 1 ]]
grep -Fq "Review shared/dependency change 1234567890ab: ['router', 'workers']" "$work/web-review"
history_paths='pkg/router/src/router.blood\0'
diff_paths=$history_paths
message='feat(router): expose route helper'
run_case preview > "$work/router-preview" 2> "$work/router-review"
grep -Fxq 'router 0.1.0' "$work/router-preview"
[[ $(wc -l < "$work/router-preview") == 1 ]]
grep -Fq "Review shared/dependency change 1234567890ab: ['workers']" "$work/router-review"
echo 'ok Workers initial release, full-tree ownership, transitive review and shared CI'
