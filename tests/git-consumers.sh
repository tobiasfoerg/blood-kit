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
    cp "$root/$src/"*.blood app/
    if [ "$app" = glass-starter ]; then
      cat >workspace.blood <<'EOF'
Workspace { toolchain: "0.0.24", members: ["app"] }
EOF
      cat >app/package.blood <<EOF
Package {
    name: "glass-starter"
    entry: "$entry"
    deps: [
        Dep {
            name: "glass"
            source: .Git { url: "$url", rev: "$rev", path: "pkg/glass" }
            allow_ffi: true
            allow_callbacks: [
                "glass_guard_appearance_imp", "glass_guard_color_imp", "glass_guard_flags_imp",
                "glass_guard_drawing_imp", "glass_drawing_block_imp",
                "glass_guard_remove_imp", "glass_guard_watch_start_imp",
                "glass_watcher_observe_imp", "glass_watcher_signal_imp"
            ]
        }
        Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }
        Dep { name: "ui.app", source: .Blood, allow_ffi: true }
    ]
}
EOF
    else
      cat >workspace.blood <<'EOF'
Workspace {
    toolchain: "0.0.24"
    members: ["app"]
    grants: [
        Grant { via: ["updater", "macidentity"], allow_ffi: true }
        Grant { via: ["updater", "macarchive"], allow_ffi: true }
        Grant { via: ["updater", "macprocess"], allow_ffi: true, allow_callbacks: ["blood_macprocess_reaper"] }
        Grant { via: ["updater", "tls"], caps: [.Fs] }
        Grant { via: ["updater", "tls.io"], caps: [.Fs, .Net] }
    ]
}
EOF
      # Retain the example's direct permissions; change only the source.
      awk -v url="$url" -v rev="$rev" '
        /Dep { name: "update(helper|r)"/ {
          name = $4
          gsub(/[",]/, "", name)
          sub(/allow_ffi:/, "source: .Git { url: \"" url "\", rev: \"" rev "\", path: \"pkg/" name "\" }, allow_ffi:")
        }
        { print }
      ' "$root/$src/package.blood" >app/package.blood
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
