#!/bin/sh
# Run from the workspace root. Only offscreen Metal textures are saved.
set -eu
out=${1:-target/settings-mock}
mkdir -p "$out"
blood build settings_mock.main -o "$out/SettingsMock"
for scene in light dark compact menu display tinted; do
    "$out/SettingsMock" --render "$scene" "$out/$scene.png"
done
