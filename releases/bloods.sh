#!/bin/bash
# shellcheck disable=SC2016 # Literal jq variables in policy filters.
# Read Git history locally. Only stage writes proposals outside the scratch tree.
set -euo pipefail
export LC_ALL=C
unset CDPATH
registry=releases/components.json
baseline=a2f8071a95277f6ac1980466dde940b630911c05

fail() { printf 'release: %s\n' "$*" >&2; exit 1; }
policy() { local filter=$1; shift; jq -L releases "$@" "include \"policy\"; $filter"; }
utf8() { iconv -f UTF-8 -t UTF-8 "$1" >/dev/null || fail "invalid UTF-8: $1"; }

parse_registry() {
    # Parsing to an object would silently discard duplicate keys. Compare
    # stream lengths before and after that conversion, including empty values.
    local raw normalized
    utf8 "$1"
    jq -es 'if length==1 then true else error("expected one registry") end' "$1" >/dev/null
    raw=$({ cat "$1"; echo; } | jq --stream -sc length)
    normalized=$(jq -c . "$1" | jq --stream -sc length)
    [[ $raw == "$normalized" ]] || fail 'duplicate registry key'
    policy registry -ec < "$1"
}

read_at() {
    git ls-tree --name-only "$1" -- "$2" > "$tmp/present"
    if [[ -s $tmp/present ]]; then git show "$1:$2" | iconv -f UTF-8 -t UTF-8; fi
}

release_dir() {
    if [[ ( $1 == glass || $1 == updater ) && -f pkg/$1/$1/package.blood ]]; then
        echo "pkg/$1/releases"
    elif [[ $1 == updater ]]; then echo updater/releases
    else echo "releases/$1"; fi
}

validate() {
    local member name file version record
    jq -r 'to_entries[] | .key as $name | .value.paths[] | [.,$name] | @tsv' "$tmp/units" > "$tmp/members"
    while IFS=$'\t' read -r member name; do
        file=$member/package.blood
        [[ -f $file && ! -L $file ]] || fail "missing workspace member: $member"
        utf8 "$file"
        version=0.0.0
        record=$(release_dir "$name")/version.txt
        if [[ -e $record ]]; then
            utf8 "$record"
            version=$(jq -Rrs 'gsub("\\A\\s+|\\s+\\z";"")' "$record")
        fi
        policy 'manifest($v;$v)' -Rs --arg v "$version" < "$file" >/dev/null
    done < "$tmp/members"
}

classify() {
    # Git paths stay NUL-delimited up to the JSON boundary.
    utf8 "$tmp/paths"
    policy 'classify_paths($paths|split("\u0000")|map(select(length>0)); $live)' \
        -c --argjson live "${1:-false}" --rawfile paths "$tmp/paths" < "$tmp/units" > "$tmp/owners"
}

changed() {
    git diff --no-renames --name-only -z "$1" "$2" > "$tmp/paths"
    classify
}

history() {
    local start=$1 end=$2 sha
    git rev-list --first-parent "$start..$end" > "$tmp/commits"
    while read -r sha; do
        changed "$sha^1" "$sha"
        git show -s --format=%B "$sha" > "$tmp/message"
        utf8 "$tmp/message"
        policy '. + {sha:$sha[:12],level:($msg|severity),heading:($msg|split("\n")[0])} | select(.level>0)' \
            -c --arg sha "$sha" --rawfile msg "$tmp/message" < "$tmp/owners"
    done < "$tmp/commits" > "$tmp/$start"
    jq -r 'select(.review-.direct!=[]) | "Review shared/dependency change \(.sha): \((.review-.direct)|map(@sh)|join(", ")|"["+.+"]")"' "$tmp/$start" >&2
}

plan() {
    local name=$1 ref=$2 dest
    dest=$(release_dir "$name")
    local vfile=$dest/version.txt log=$dest/CHANGELOG.md
    local version inherits tag start=$baseline last new member dir=$tmp/plans/$1
    inherits=$(jq -r --arg n "$name" '.[$n].inherits // false' "$tmp/units")
    read_at "$ref" "$vfile" > "$tmp/version"
    version=$(jq -Rrs 'gsub("\\A\\s+|\\s+\\z";"")' "$tmp/version")
    read_at "$ref" "$log" > "$tmp/log"
    if [[ -z $version && ! -s $tmp/log ]]; then
        if [[ $inherits == false ]]; then version=0.0.0
        else
            read_at "$ref" "$registry" > "$tmp/reg"
            [[ ! -s $tmp/reg ]] || fail "$name: missing version"
            version=0.1.0
        fi
        printf '# %s\n' "$name" > "$tmp/log"
    else
        policy '($v|version) and $v!="0.0.0" and startswith("# \($n)\n\n## \($v)\n")' \
            -eRs --arg n "$name" --arg v "$version" < "$tmp/log" >/dev/null || fail "$name: version and changelog disagree"
    fi
    tag=$name-v$version
    git tag --list "$tag" > "$tmp/tag"
    if [[ $version == 0.0.0 || ( $inherits == true && $version == 0.1.0 ) ]]; then
        [[ ! -s $tmp/tag ]] || fail "$name: unexpected tag for inherited or unreleased version"
    elif [[ ! -s $tmp/tag ]]; then
        echo "$name: pending separate approval for $tag" >&2
        return 0
    else
        start=$(git rev-parse --verify "refs/tags/$tag^{commit}")
        git merge-base --is-ancestor "$start" "$ref"
        # A byte-identical relocation is not a version commit.
        last=$(git log -1 --first-parent --follow -M100% --diff-filter=AM --format=%H "$ref" -- "$vfile")
        [[ $last == "$start" ]] || fail "$tag does not point to the version commit"
    fi
    if [[ ! -f $tmp/$start ]]; then history "$start" "$ref"; fi
    jq -c --arg n "$name" 'select(.direct|index($n))' "$tmp/$start" > "$tmp/notes"
    [[ -s $tmp/notes ]] || return 0
    new=$(policy 'map(.level)|max as $level|$v|advance($level)' -rs --arg v "$version" < "$tmp/notes")
    git tag --list "$name-v$new" > "$tmp/tag"
    [[ ! -s $tmp/tag ]] || fail "$name: tag already exists"
    mkdir -p "$dir/$dest"
    printf '%s\n' "$new" > "$dir/$vfile"
    {
        printf '# %s\n\n## %s\n\n' "$name" "$new"
        jq -r '"- \(.heading) (\(.sha))"' "$tmp/notes"
        tail -n +2 "$tmp/log"
    } > "$dir/$log"
    jq -r --arg n "$name" '.[$n].paths[]' "$tmp/units" > "$tmp/paths-list"
    while read -r member; do
        mkdir -p "$dir/$member"
        read_at "$ref" "$member/package.blood" > "$tmp/manifest"
        policy 'manifest($old;$new)' -jRs --arg old "$version" --arg new "$new" \
            < "$tmp/manifest" > "$dir/$member/package.blood"
    done < "$tmp/paths-list"
}

plans() {
    local shallow original name
    shallow=$(git rev-parse --is-shallow-repository)
    [[ $shallow == false ]] || fail 'fetch full history and tags'
    original=$(git rev-parse --verify 'refs/tags/v0.1.0^{commit}')
    [[ $original == "$baseline" ]] || fail 'v0.1.0 does not point to the original shared release'
    git merge-base --is-ancestor "$baseline" "$1"
    mkdir "$tmp/plans"
    jq -r 'keys_unsorted[]' "$tmp/units" > "$tmp/names"
    while read -r name; do plan "$name" "$1"; done < "$tmp/names"
}

verify_update() {
    local file count=0 root=$tmp/plans/$1
    [[ -d $root ]] || fail 'no matching proposal'
    while IFS= read -r -d '' file; do
        [[ -f $root/$file ]] || fail "unexpected release path: $file"
        read_at HEAD "$file" > "$tmp/actual"
        cmp -s "$root/$file" "$tmp/actual" || fail "stale or unexpected release content: $file"
        ((count+=1))
    done < "$tmp/diff"
    jq -e --arg n "$1" --argjson count "$count" '(.[$n].paths|length)+2==$count' "$tmp/units" >/dev/null ||
        fail 'release PR must contain exactly one component proposal'
}

# The layout change may relocate the two records only as a byte-exact pair.
relocated_records() {
    local base=$1 name=$2 file old new before after
    local dest="pkg/$name/releases" src="releases/$name"
    [[ $(release_dir "$name") == "$dest" ]] || return 1
    if [[ $name == updater ]]; then src=updater/releases; fi
    for file in version.txt CHANGELOG.md; do
        old=$src/$file
        new=$dest/$file
        before=$(git ls-tree "$base" -- "$old" "$new") || return 1
        after=$(git ls-tree HEAD -- "$old" "$new") || return 1
        [[ $before == "100644 blob "*$'\t'"$old" && $before != *$'\n'* ]] || return 1
        [[ $after == "${before%"$old"}$new" ]] || return 1
    done
}

check() {
    local base=$1 file name proposal='' version
    [[ $base =~ ^[a-f0-9]{40}$ ]] || fail 'expected a full base commit'
    git merge-base --is-ancestor "$base" HEAD
    changed "$base" HEAD
    jq -r 'def names: "["+(map(@sh)|join(", "))+"]"; "Owners: \(.direct|names) Review: \(.review|names)"' "$tmp/owners"
    mv "$tmp/paths" "$tmp/diff"
    while IFS= read -r -d '' file; do
        case $file in
            version.txt|CHANGELOG.md|.release-please-manifest.json) fail 'legacy release metadata is frozen' ;;
            updater/releases/*|pkg/updater/releases/*)
                if ! relocated_records "$base" updater; then proposal=updater; fi ;;
            releases/glass/*|pkg/glass/releases/*)
                if ! relocated_records "$base" glass; then proposal=glass; fi ;;
            releases/*/*) proposal=${file#releases/}; proposal=${proposal%%/*} ;;
        esac
    done < "$tmp/diff"
    git ls-tree --name-only "$base" -- "$registry" > "$tmp/list"
    if [[ ! -s $tmp/list ]]; then
        read_at "$base" version.txt > "$tmp/ver"
        version=$(jq -Rrs 'gsub("\\A\\s+|\\s+\\z";"")' "$tmp/ver")
        [[ $version == 0.1.0 ]] || fail 'wrong inherited version'
        jq -e 'keys==["glass","updater"] and all(.[];.inherits)' "$tmp/units" >/dev/null
        for name in glass updater; do
            read_at HEAD "$(release_dir "$name")/version.txt" > "$tmp/ver"
            printf '0.1.0\n' | cmp -s - "$tmp/ver" || fail "unexpected bootstrap version: $name"
            read_at HEAD "$(release_dir "$name")/CHANGELOG.md" > "$tmp/log"
            printf '# %s\n\n## 0.1.0\n\nInherited from [the original v0.1.0 release](../../CHANGELOG.md).\n' "$name" |
                cmp -s - "$tmp/log" || fail "unexpected bootstrap log: $name"
        done
    elif [[ -n $proposal ]]; then
        plans "$base"
        verify_update "$proposal"
    else
        read_at "$base" "$registry" > "$tmp/old"
        parse_registry "$tmp/old" > "$tmp/previous"
        policy '. as $new | owners as $map | ($old[0]|owners|to_entries) as $entries |
            all($entries[]; $map[.key]==.value) and
            all(keys[]; ($new[.].inherits//false)==($old[0][.].inherits//false))' \
            -e --slurpfile old "$tmp/previous" < "$tmp/units" >/dev/null || fail 'ownership or inheritance changed'
    fi
}

main() {
    local command=${1-preview} name dir path
    tmp=$(mktemp -d "${TMPDIR:-/tmp}/bloods-plan.XXXXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    parse_registry "$registry" > "$tmp/units"
    validate
    for name in glass updater; do
        dir=$(release_dir "$name")
        for path in "releases/$name" "pkg/$name/releases" "$name/releases"; do
            [[ $dir == "$path" || ! -e $path ]] || fail "stale release directory: $path"
        done
    done
    git ls-files --cached --others --exclude-standard -z > "$tmp/paths"
    policy 'members as $active | all($paths|split("\u0000")[];
        (split("/")[:2]|join("/")) as $p |
        if $p=="pkg/updater" then ($active|has("pkg/updater/updater")) and .!="pkg/updater/package.blood"
        else ((retired + ["releases/updater"])|index($p)) == null end)' \
        -e --rawfile paths "$tmp/paths" < "$tmp/units" >/dev/null || fail "retired Updater package path"
    classify true
    if [[ $command == stage || $command == check ]]; then
        [[ $# == 2 ]] || fail 'use stage NEW_DIRECTORY or check BASE'
        git status --porcelain > "$tmp/status"
        [[ ! -s $tmp/status ]] || fail 'use a clean checkout with full history'
    fi
    case $command in
        check) check "$2"; return ;;
        preview|stage) plans HEAD ;;
        *) fail 'use preview, stage NEW_DIRECTORY or check BASE' ;;
    esac
    if [[ $command == stage ]]; then mkdir -- "$2"; fi
    while read -r name; do
        dir=$tmp/plans/$name
        [[ -d $dir ]] || continue
        printf '%s ' "$name"
        cat "$dir/$(release_dir "$name")/version.txt"
        if [[ $command == stage ]]; then cp -R -- "$dir" "$2/"
        else jq -Rrs 'split("\n## ")[1]' "$dir/$(release_dir "$name")/CHANGELOG.md"; fi
    done < "$tmp/names"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
