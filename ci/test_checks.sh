#!/bin/bash
# shellcheck disable=SC2016,SC2329 # Literal workflow expressions and indirect suite doubles.
# Offline. Intercept every child suite; never run a workflow or access a remote.
set -euo pipefail
source ci/checks.sh
root=$PWD
work=$(mktemp -d "${TMPDIR:-/tmp}/bloods-policy.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export TMPDIR="$work"
unset GITHUB_STEP_SUMMARY
sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
base=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
out="$work/temp with spaces"
mkdir "$out"
bad() { echo "unexpected success: $*" >&2; exit 1; }
rejects() { if "$@" >/dev/null 2>&1; then bad "$@"; fi; }

workflow=.github/workflows/checks.yml
for text in 'name: Bloods checks' $'push:\n    branches: [main]' \
    $'pull_request:\n    branches: [main, phase3/events, phase3/streams, phase3/wpt]' $'schedule:\n    - cron:' \
    $'jobs:\n  bloods:' $'permissions:\n  contents: read' 'ref: ${{ github.sha }}' \
    'fetch-depth: 0' 'persist-credentials: false' 'github.event.pull_request.base.sha || github.event.before' \
    'run: bash ci/checks.sh ci' 'if: failure()' 'GITHUB_STEP_SUMMARY' 'shasum -a 256 -c -'; do
    [[ $(<"$workflow") == *"$text"* ]]
done
grep -Eq 'actions/checkout@[a-f0-9]{40}[[:space:]]' "$workflow"
rejects grep -E 'pull_request_target|secrets\.|: write|continue-on-error|paths(-ignore)?:|tags:|workflow_run' "$workflow"
predicate="github.event_name == 'pull_request' && github.event.pull_request.number > 0 && github.run_attempt == '1'"
group=$(awk '/^concurrency:/{p=1; next} p && !NF{exit} p{$1=$1;printf "%s ",$0}' "$workflow")
[[ $group == 'group: >- ${{ github.workflow }}-${{ '"$predicate"" && format('pr-{0}', github.event.pull_request.number) || format('run-{0}-{1}', github.run_id, github.run_attempt) }}"' cancel-in-progress: ${{ '"$predicate"' }} ' ]]
echo 'ok workflow, read-only permissions and rerun grouping'

event=pull_request
git() {
    [[ $* == "diff --no-renames --name-status -z $base HEAD" ]] || return 42
    printf '%b' "$diff"
}
guide='M\0pkg/glass/README.md\0'
examples=apps
if [[ -d pkg/glass/examples ]]; then examples=pkg/glass/examples; fi
for path in "$examples"/glass-showcase/{main,interaction_tests}.blood "$examples"/glass-starter/{main,desktop,smoke}.blood pkg/glass/README.md; do
    diff="${guide}M\\0$path\\0"
    examples_only
done
for diff in '' 'M\0' "${guide%\\0}" 'D\0pkg/glass/README.md\0' 'A\0pkg/glass/README.md\0' \
    'R100\0old\0new\0' "${guide}M" "${guide}M\\0\\xff\\0"; do
    rejects examples_only
done
for path in package.lock workspace.blood pkg/glass/macos.blood updater/pkg/updater/client.blood updater/pkg/macarchive/package.blood \
    apps/glass-starter/package.blood apps/settings-mock/main.blood updater/apps/update-helper/main.blood \
    ci/git-consumers.sh tests/glass_subscription/fixture_mac.m releases/components.json \
    workers/pkg/worker/package.blood workers/examples/basic/package.blood \
    .github/workflows/checks.yml ci/checks.sh $'pkg/glass/README.md\nother'; do
    diff="${guide}M\\0$path\\0"
    rejects examples_only
done
diff=$guide
(
    cd "$work"
    mkdir -p apps/{glass-starter,glass-showcase,settings-mock} updater/apps/update-helper
    examples_only
    mkdir updater/apps/new
    rejects examples_only
    mkdir -p pkg/glass/examples/{glass-starter,glass-showcase,settings-mock} pkg/updater/apps/update-helper
    rejects examples_only
    rm -r apps updater
    diff='M\0pkg/glass/examples/glass-starter/main.blood\0'
    examples_only
    diff='M\0apps/glass-starter/main.blood\0'
    rejects examples_only
)
(git() { return 1; }; rejects examples_only)
echo 'ok allowlist, malformed paths, unknown apps and failed diff'

git() {
    case $1 in
        rev-parse)
            case $2 in
                --show-prefix) echo "${mock_prefix-}" ;;
                --abbrev-ref) echo "${mock_branch-HEAD}" ;;
                --verify) if [[ $3 == HEAD ]]; then echo "${mock_head-$sha}"; else echo "$base"; fi ;;
                *) return 42 ;;
            esac ;;
        status) echo "${dirty-}" ;;
        remote) echo "${origin-https://github.com/tobiasfoerg/bloods.git}" ;;
        rev-list) [[ $* == 'rev-list --first-parent refs/remotes/origin/main' ]] || return 42
            echo "${history-$sha}" ;;
        ls-tree)
            if [[ $5 == */releases/version.txt ]]; then printf '%s' "${previous_record-$5}"
            else printf '%s' "${registry-releases/components.json}"; fi ;;
        diff) printf '%s\0' "${record_path-updater/releases/version.txt}" ;;
        *) return 42 ;;
    esac
}
clean
for dirty in ' M file' 'M  file' '?? new' '!! target/old'; do rejects clean; done
unset dirty
mock_head=$base rejects clean
mock_prefix=dir/ rejects clean
sha=abc rejects clean
event=push
for invalid in '' main 0000000000000000000000000000000000000000; do base=$invalid rejects checkout; done
(
    cd "$work"
    mkdir -p updater/releases
    printf '0.2.0\n' > updater/releases/version.txt
    component=updater version=0.2.0 event=release
    checkout
    mock_branch=main rejects checkout
    origin=fork rejects checkout
    history=$base rejects checkout
    registry='' rejects checkout
    previous_record='' rejects checkout
    record_path=releases/glass/version.txt rejects checkout
    version=0.2.1 rejects checkout
    component=../escape rejects checkout
    printf '0.2.0\n\n' > updater/releases/version.txt
    rejects checkout
    for component in glass updater; do
        mkdir -p "pkg/$component/$component" "pkg/$component/releases"
        touch "pkg/$component/$component/package.blood"
        record_path="pkg/$component/releases/version.txt"
        printf '0.2.0\n' > "$record_path"
        checkout
        previous_record='' rejects checkout
    done
)
(
    verify() {
        [[ $event == release && $component == updater && $version == 0.2.0 && -z $base ]]
        [[ $BLOOD_CACHE_DIR == "$out/cache" && $BLOOD_PKG_CACHE == "$out/cache/v1/pkgs" ]]
        [[ $BLOOD_NO_VERDICT_CACHE == 1 && -z ${BLOOD_DB+x}${BLOOD_PKG_ALLOW_LOCAL+x} ]]
    }
    GITHUB_EVENT_NAME=pull_request BLOOD_DB=old BLOOD_PKG_ALLOW_LOCAL=1 main release updater 0.2.0 "$sha"
)
echo 'ok clean SHA, detached release, first parent, version and cache isolation'

simulate() (
    set -e
    event=$1
    out="$work/run $1 ${2:-pass}"
    mkdir -p "$out"
    export GITHUB_STEP_SUMMARY="$out/summary"
    clean() { echo clean >> "$out/calls"; }
    release_base() { base=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; }
    component=updater version=0.2.0
    stub() {
        echo "$*" >> "$out/calls"
        if [[ -n $failure && " $* " == *" $failure "* ]]; then return 37; fi
        if [[ $* == 'blood --version' ]]; then echo 'blood 0.0.30 (test)'; fi
    }
    failure=${2-}
    bash() { stub bash "$@"; }
    sh() { stub sh "$@"; }
    blood() { stub blood "$@"; }
    git() {
        if [[ $3 == --name-status ]]; then printf '%b' "$guide"; else stub git "$@"; fi
    }
    verify
)
for tier in pull_request push schedule release; do
    simulate "$tier" > "$work/log"
    calls="$work/run $tier pass/calls"
    [[ $(grep -cx clean "$calls") == 3 ]]
    for cmd in 'bash ci/test_checks.sh' 'bash releases/test_bloods.sh' 'bash releases/bloods.sh preview' \
        'blood pkg fetch' 'blood --frozen pkg lock' 'blood --frozen check' 'blood --frozen lint' \
        'blood --frozen test --slowest 5' 'bash ci/members.sh' 'bash ci/test_members.sh' \
        'sh ci/git-consumers.sh' 'git diff --exit-code HEAD -- package.lock'; do
        grep -Fxq "$cmd" "$calls"
    done
    if [[ $tier == schedule ]]; then rejects grep 'bloods.sh check' "$calls"
    else grep -Fxq "bash releases/bloods.sh check $base" "$calls"; fi
    # Compare both commands to the full inventory, including multiplicity.
    jq -r '.components[].paths[] + "/"' releases/components.json | sort > "$work/expected"
    grep '^blood --frozen test .* --engine native --release --slowest 5$' "$calls" |
        grep -v -- '--seeds' | awk '{for (i=4; i<=NF && $i!="--engine"; i++) print $i}' | sort > "$work/actual"
    if [[ $tier == pull_request ]]; then
        grep -v '/settings-mock/$' "$work/expected" > "$work/narrow"
        cmp "$work/narrow" "$work/actual"
        rejects grep -F -- '--seeds' "$calls"
    else
        cmp "$work/expected" "$work/actual"
        grep -Fq -- '--seeds 0:100' "$calls"
    fi
    [[ $(grep -c '^blood --frozen build ' "$calls") == 2 && $(grep -c '^blood --frozen run ' "$calls") == 3 ]]
done
for token in releases/bloods.sh lock lint ci/members.sh --seeds ci/git-consumers.sh package.lock; do
    set +e
    simulate push "$token" > "$work/log"
    code=$?
    set -e
    [[ $code == 37 ]]
    grep -Eq '\| [0-9]+\.[0-9]{2} \| failed \(exit 37\) \|$' <<< "$(tail -1 "$work/run push $token/summary")"
    [[ $(tail -1 "$work/run push $token/calls") == *"$token"* ]]
done
[[ $PWD == "$root" ]]
echo 'ok four verification tiers and seven timed fail-fast exits'
