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
    url=https://github.com/tobiasfoerg/blood-kit.git
    unset BLOOD_PKG_ALLOW_LOCAL
    ;;
  *) exit 2 ;;
esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/kit-consumers.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
echo "Testing $url at $rev"

# Keep example code and package API at the same revision even on a dirty tree.
git archive "$rev" apps/glass-starter tests/updater_consumer apps/update-helper >"$tmp/examples.tar"
tar -xf "$tmp/examples.tar" -C "$tmp"

# Compile the manifest blocks readers copy. Stop if a guide loses its block.
manifest() {
  awk -v kind="$2" -v url="$url" -v rev="$rev" '
    $1 == kind && $2 == "{" { active = 1 }
    active && $0 == "```" { found = 1; exit }
    active {
      sub(/"REV"/, "\"" rev "\"")
      if (match($0, /https:\/\/github\.com\/tobiasfoerg\/blood-kit\.git/))
        $0 = substr($0, 1, RSTART-1) url substr($0, RSTART+RLENGTH)
      print
    }
    END { if (!found) exit 1 }
  ' "$root/pkg/$1/README.md"
}

# Keep separate roots: the helper must never supply missing authority or
# native symbols to the client, and Glass must work without the updater.
for app in glass-starter updater_consumer update-helper; do
  case "$app" in
    glass-starter) src=apps/glass-starter; entry=glass_starter.main ;;
    updater_consumer) src=tests/updater_consumer; entry=consumer.main ;;
    update-helper) src=apps/update-helper; entry=update_helper.main ;;
  esac
  mkdir -p "$tmp/$app/app"
  (
    cd "$tmp/$app"
    cp "$tmp/$src/"*.blood app/
    if [ "$app" = glass-starter ]; then
      manifest glass Workspace >workspace.blood
      manifest glass Package >app/package.blood
    else
      manifest updater Workspace >workspace.blood
      # Retain the example's direct permissions; change only the source.
      awk -v url="$url" -v rev="$rev" '
        /Dep { name: "update(helper|r)"/ {
          name = $4
          gsub(/[",]/, "", name)
          sub(/allow_ffi:/, "source: .Git { url: \"" url "\", rev: \"" rev "\", path: \"pkg/" name "\" }, allow_ffi:")
        }
        { print }
      ' "$tmp/$src/package.blood" >app/package.blood
    fi
    blood pkg lock
    blood pkg fetch --offline
    blood check
    blood build "$entry" -o "$PWD/program"
    nm -gU program >symbols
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
        grep -q ' _kit_update_authorize$' symbols
        if grep -q ' _glass_' symbols; then exit 1; fi
        exit 0
        ;;
    esac
    if grep -q ' _kit_update_' symbols; then
      echo "Unexpected helper symbols in $app" >&2
      exit 1
    fi
  )
done
