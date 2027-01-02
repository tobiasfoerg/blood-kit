#!/bin/sh
# Test committed packages, including the authority checks that local workspace
# members skip. Run from the repository root. Never run the installer.
set -eu
root=$(pwd -P)
rev=$(git rev-parse --verify HEAD)
case "${1:-local}" in
  local)
    url=$root
    # Blood permits transitive local Git URLs only in explicit test mode.
    export BLOOD_PKG_ALLOW_LOCAL=1
    ;;
  public)
    url=https://github.com/tobiasfoerg/bloods.git
    unset BLOOD_PKG_ALLOW_LOCAL
    ;;
  *) exit 2 ;;
esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/bloods-consumers.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
echo "Testing $url at $rev"

# Keep example code and package API at the same revision even on a dirty tree.
glass=pkg/glass
examples=apps
if git cat-file -e "$rev:pkg/glass/glass/package.blood" 2>/dev/null; then
  glass=pkg/glass/glass
  examples=pkg/glass/examples
fi
updater=updater
libs=updater/pkg
if git cat-file -e "$rev:pkg/updater/updater/package.blood" 2>/dev/null; then
  updater=pkg/updater
  libs=pkg/updater
fi
git archive "$rev" "$examples/glass-starter" "$updater/tests/updater_consumer" "$updater/apps/update-helper" \
  "$glass/README.md" "$libs/updater/README.md" >"$tmp/examples.tar"
tar -xf "$tmp/examples.tar" -C "$tmp"

# Both guides supply a Workspace. Only Glass also supplies the Package;
# the updater examples keep the grants from their committed manifests.
manifest() {
  awk -v kind="$2" -v url="$url" -v rev="$rev" -v app="$app" '
    $1 == kind && $2 == "{" { active = 1 }
    active && $0 == "```" { found = 1; exit }
    # The client now imports tls directly to select its provider.
    active && app == "updater_consumer" && /via: \["updater", "tls"\]/ { next }
    active {
      sub(/"REV"/, "\"" rev "\"")
      if (match($0, /https:\/\/github\.com\/tobiasfoerg\/bloods\.git/))
        $0 = substr($0, 1, RSTART-1) url substr($0, RSTART+RLENGTH)
      print
    }
    END { if (!found) exit 1 }
  ' "$tmp/$1/README.md"
}

# Match the imported revision, even when the working tree has been renamed.
check_helper_symbols() {
  if [ "$1" != update-helper ]; then
    if grep -Eq ' _(kit|bloods)_update_' symbols; then
      echo "Unexpected helper symbols in $1" >&2
      exit 1
    fi
    return
  fi
  case "$rev" in
    c9331ad7359e2c4af66751f96af93b0c48e57059|a2f8071a95277f6ac1980466dde940b630911c05)
      grep -q ' _kit_update_authorize$' symbols
      if grep -q ' _bloods_update_' symbols; then exit 1; fi
      ;;
    *)
      grep -q ' _bloods_update_authorize$' symbols
      if grep -q ' _kit_update_' symbols; then exit 1; fi
      ;;
  esac
}

# Keep separate roots: the helper must never supply missing authority or
# native symbols to the client, and Glass must work without the updater.
for app in glass-starter updater_consumer update-helper; do
  case "$app" in
    glass-starter) src=$examples/glass-starter; entry=glass_starter.main ;;
    updater_consumer) src=$updater/tests/updater_consumer; entry=consumer.main ;;
    update-helper) src=$updater/apps/update-helper; entry=update_helper.main ;;
  esac
  mkdir -p "$tmp/$app/app"
  (
    cd "$tmp/$app"
    # A Blood store belongs to one workspace, including when a parent sets BLOOD_DB.
    export BLOOD_DB="$tmp/$app-store"
    cp "$tmp/$src/"*.blood app/
    if [ "$app" = glass-starter ]; then
      manifest "$glass" Workspace >workspace.blood
      manifest "$glass" Package >app/package.blood
    else
      manifest "$libs/updater" Workspace >workspace.blood
      # Retain the example's direct permissions; change only the source.
      awk -v url="$url" -v rev="$rev" -v libs="$libs" '
        /Dep { name: "update(helper|r)"/ {
          name = $4
          gsub(/[",]/, "", name)
          sub(/allow_ffi:/, "source: .Git { url: \"" url "\", rev: \"" rev "\", path: \"" libs "/" name "\" }, allow_ffi:")
        }
        { print }
      ' "$tmp/$src/package.blood" >app/package.blood
    fi
    blood pkg lock
    if [ "$app" = glass-starter ]; then
      grep -Fq "path: \"$glass\"" package.lock
    else
      for package in updater macarchive macidentity macprocess; do
        grep -Fq "path: \"$libs/$package\"" package.lock
      done
      if [ "$app" = update-helper ]; then grep -Fq "path: \"$libs/updatehelper\"" package.lock; fi
    fi
    blood pkg fetch --offline
    blood --frozen check
    blood --frozen build "$entry" -o "$PWD/program"
    nm -gU program >symbols
    check_helper_symbols "$app"
    case "$app" in
      glass-starter)
        grep -q ' _glass_watcher_observe_imp$' symbols
        if grep -Eq ' _blood_macprocess_reaper$| _glass_mac_' symbols; then exit 1; fi
        ./program --smoke
        ;;
      updater_consumer)
        grep -q ' _blood_macprocess_reaper$' symbols
        if grep -q ' _glass_' symbols; then exit 1; fi
        mkdir -m 700 state
        ./program "$(pwd -P)/state"
        ;;
      update-helper)
        if grep -q ' _glass_' symbols; then exit 1; fi
        ;;
    esac
  )
done
