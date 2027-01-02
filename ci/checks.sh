#!/bin/bash
# Run from a fresh repository root. No signing or distribution operations.
set -euo pipefail
export LC_ALL=C
unset CDPATH

report() {
    printf '%s\n' "$1"
    if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
        printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
    fi
}

# Each command runs synchronously. Guard compound checks explicitly: Bash
# suspends errexit inside a function used as a conditional.
suite() {
    local label=$1 start elapsed result=passed code=0
    shift
    start=$(jq -n now)
    printf '::group::%s\n' "$label"
    "$@" || code=$?
    printf '::endgroup::\n'
    elapsed=$(jq -n --argjson start "$start" 'now - $start')
    if ((code)); then result="failed (exit $code)"; fi
    report "$(printf '| %s | %.2f | %s |' "$label" "$elapsed" "$result")"
    return "$code"
}

reject() { printf 'verification failed: %s\n' "$1" >&2; return 1; }

clean() {
    local prefix head status
    [[ $sha =~ ^[0-9a-f]{40}$ ]] || { reject 'expected a full SHA'; return 1; }
    prefix=$(git rev-parse --show-prefix) || return
    [[ -z $prefix ]] || { reject 'run from the checkout root'; return 1; }
    head=$(git rev-parse --verify HEAD) || return
    [[ $head == "$sha" ]] || { reject 'wrong checkout SHA'; return 1; }
    status=$(git status --porcelain --ignored -uall --ignore-submodules=none) || return
    [[ -z $status ]] || reject 'use a fresh checkout with no staged, unstaged, untracked or ignored files'
}

release_base() {
    local branch remote record found=no path
    [[ $component =~ ^[a-z][a-z0-9_-]*$ ]] || { reject 'invalid component'; return 1; }
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { reject 'invalid version'; return 1; }
    branch=$(git rev-parse --abbrev-ref HEAD) || return
    [[ $branch == HEAD ]] || { reject 'detach the candidate'; return 1; }
    remote=$(git remote get-url origin) || return
    case ${remote%.git} in
        https://github.com/tobiasfoerg/bloods|git@github.com:tobiasfoerg/bloods) ;;
        *) reject 'use a fresh clone from the Bloods repository'; return 1 ;;
    esac
    git rev-list --first-parent refs/remotes/origin/main > "$out/history" || return
    grep -Fxq "$sha" "$out/history" || { reject 'candidate must be on the first-parent history of origin/main'; return 1; }
    base=$(git rev-parse --verify HEAD^1) || return
    git ls-tree --name-only "$base" -- releases/components.json > "$out/registry" || return
    [[ -s $out/registry ]] || { reject 'the initial split cannot be released'; return 1; }
    record="releases/$component/version.txt"
    if [[ $component == updater || $component == glass ]]; then
        if [[ -f pkg/$component/$component/package.blood ]]; then
            record="pkg/$component/releases/version.txt"
        elif [[ $component == updater ]]; then record=updater/releases/version.txt; fi
        # Moving the inherited record adds a path without recording a version.
        git ls-tree --name-only "$base" -- "$record" > "$out/previous" || return
        [[ -s $out/previous ]] || { reject 'a layout change cannot be released'; return 1; }
    fi
    git diff --no-renames --name-only -z "$base" "$sha" > "$out/changes" || return
    while IFS= read -r -d '' path; do
        if [[ $path == "$record" ]]; then found=yes; fi
    done < "$out/changes"
    if [[ $found != yes || ! -f $record || -L $record ]] ||
        ! printf '%s\n' "$version" | cmp -s - "$record"; then
        reject 'candidate must record the requested component version'
    fi
}

checkout() {
    clean || return
    case $event in
        release) release_base || return ;;
        push|pull_request) ;;
        schedule) return 0 ;;
        *) reject 'unknown event'; return 1 ;;
    esac
    [[ $base =~ ^[0-9a-f]{40}$ && $base != 0000000000000000000000000000000000000000 ]] || reject 'invalid base'
}

# Only narrow the second native pass. Anything unknown means full coverage.
examples_only() (
    [[ $event == pull_request ]] || return 1
    git diff --no-renames --name-status -z "$base" HEAD > "$out/diff" || return 1
    [[ -s $out/diff ]] || return 1
    while IFS= read -r -d '' kind; do
        [[ $kind == M ]] || return 1
        IFS= read -r -d '' path || return 1
        case $path in
            apps/glass-showcase/main.blood|apps/glass-showcase/interaction_tests.blood|\
            apps/glass-starter/desktop.blood|apps/glass-starter/main.blood|\
            apps/glass-starter/smoke.blood|pkg/glass/README.md) ;;
            *) return 1 ;;
        esac
    done < "$out/diff"
    [[ -z $kind ]] || return 1
    shopt -s dotglob nullglob
    local dirs=(apps/*/ updater/apps/*/)
    [[ ${#dirs[@]} == 4 && ${dirs[0]} == apps/glass-showcase/ &&
       ${dirs[1]} == apps/glass-starter/ && ${dirs[2]} == apps/settings-mock/ &&
       ${dirs[3]} == updater/apps/update-helper/ ]]
)

versions() (
    shopt -s dotglob nullglob
    local dir active
    for dir in apps pkg tests updater/{apps,pkg,tests} workers/{pkg,examples}; do
        [[ -d $dir && -r $dir && -x $dir ]] || { reject "missing or unreadable $dir"; return 1; }
    done
    for dir in . apps/*/ pkg/*/ tests/*/ updater/{apps,pkg,tests}/*/ workers/{pkg,examples}/*/; do
        active=$(cd "$dir" && blood --version) || return
        [[ $active == 'blood 0.0.30 '* ]] || { reject "wrong Blood version in $dir"; return 1; }
    done
)

verify() {
    local coverage='all apps' revision=$event
    local targets=(apps/ tests/ updater/apps/ updater/tests/ workers/examples/) native=(--engine native --release --slowest 5)
    report $'## Bloods verification\n\n| Suite | Seconds | Result |\n|---|---:|---|'
    suite Checkout checkout
    suite 'CI policy' bash ci/test_checks.sh
    suite 'Planner tests' bash releases/test_bloods.sh
    if [[ $event != schedule ]]; then
        suite 'Ownership and proposal diff' bash releases/bloods.sh check "$base"
    fi
    suite 'History and tag checks' bash releases/bloods.sh preview
    if examples_only; then
        targets=(apps/glass-showcase/ apps/glass-starter/ tests/ updater/apps/ updater/tests/ workers/examples/)
        coverage=examples
    fi
    if [[ $event == release ]]; then revision="$component-v$version"; fi
    report "| $revision · $coverage | — | \`$sha\` |"
    suite 'Blood 0.0.30 in root and members' versions
    suite Dependencies blood pkg fetch
    suite 'Unchanged checkout after fetch' clean
    suite 'Frozen lock' blood --frozen pkg lock
    suite 'Type check' blood --frozen check
    suite Lint blood --frozen lint
    suite 'Entire workspace' blood --frozen test --slowest 5
    suite 'Native packages' blood --frozen test pkg/ updater/pkg/ workers/pkg/ "${native[@]}"
    suite 'Native apps and fixtures' blood --frozen test "${targets[@]}" "${native[@]}"
    if [[ $event != pull_request ]]; then
        suite 'Glass seeds 0–99' blood --frozen test pkg/glass/ --seeds 0:100 "${native[@]}"
    fi
    suite 'Helper build' blood --frozen build update_helper.main -o "$out/BloodUpdater"
    suite 'Mock build' blood --frozen build settings_mock.main -o "$out/SettingsMock"
    suite 'Starter smoke' blood --frozen run glass_starter.main -- --smoke
    suite 'Showcase smoke' blood --frozen run glass_showcase.main -- --smoke
    mkdir -m 700 "$out/state"
    suite 'Unsigned updater' blood --frozen run consumer.main -- "$out/state"
    suite 'Git consumers, grants and helper isolation' sh ci/git-consumers.sh
    suite 'Lock integrity' git diff --exit-code HEAD -- package.lock
    suite 'Final source and SHA' clean
}

main() {
    export BLOOD_TOOLCHAIN_AUTO=0
    unset BLOOD_PKG_ALLOW_LOCAL
    out=$(mktemp -d "${TMPDIR:-/tmp}/bloods-checks.XXXXXXXX")
    trap 'rm -rf -- "$out"' EXIT
    out=$(cd "$out" && pwd -P)
    if [[ $# == 1 && $1 == ci ]]; then
        event=${GITHUB_EVENT_NAME:-}
        [[ $event != release ]] || reject 'use the release command with a component and version'
        sha=${GITHUB_SHA:-}
        base=${BASE:-}
    elif [[ $# == 4 && $1 == release ]]; then
        event=release component=$2 version=$3 sha=$4 base=
        case "$out/" in "$(pwd -P)/"*) reject 'use a temp directory outside the checkout' ;; esac
        unset BLOOD_DB BLOOD_OBJ_CACHE BLOOD_STD_STORE BLOOD_TOOLCHAIN BLOOD_DAEMON
        export BLOOD_CACHE_DIR="$out/cache" BLOOD_PKG_CACHE="$out/cache/v1/pkgs" BLOOD_NO_VERDICT_CACHE=1
    else
        reject 'use ci or release COMPONENT VERSION FULL_SHA'
    fi
    verify
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
