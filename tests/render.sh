#!/bin/sh
# Run from the repository root. Images are evidence of fallback rendering only.
set -eu
cargo build --offline --locked --examples
out=target/renders
mkdir -p "$out"
for theme in light dark; do
    for size in 540x300 920x540; do
        target/debug/examples/starter --theme "$theme" --size "$size" --scale 1 --snap "$out/starter-$size-$theme.png"
    done
done
for scene in email empty; do
    target/debug/examples/starter --theme light --size 540x300 --scale 1 --script "tests/$scene.json" --at 0.8 --snap "$out/starter-$scene.png"
done
for app in gallery settings; do
    bin=target/debug/examples/$app
    case "$app" in
        gallery) sizes="820x470 1160x660" ;;
        settings) sizes="400x370 680x430" ;;
    esac
    for size in $sizes; do
        for scene in light dark; do
            "$bin" --size "$size" --scene "$scene" --scale 1 --snap "$out/$app-$size-$scene.png"
        done
    done
    "$bin" --scene light --scale 1 --script tests/tab.json --at 0.6 --snap "$out/$app-focus.png"
done
target/debug/examples/gallery --scene dark --scale 1 --script tests/search.json --at 1 --snap "$out/search.png"
target/debug/examples/gallery --scene settings --scale 1 --snap "$out/preferences.png"
target/debug/examples/gallery --scale 1 --script tests/navigation.json --at 1.6 --snap "$out/navigation.png"
for scene in appearance tinted; do
    target/debug/examples/settings --scene "$scene" --scale 1 --snap "$out/$scene.png"
done
