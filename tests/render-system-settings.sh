#!/bin/sh
set -eu
cargo build --locked --offline --example system_settings
mkdir -p target/renders
for scene in light dark display menu tinted auto; do
    size=740x624
    if [ "$scene" = menu ]; then size=720x625; fi
    target/debug/examples/system_settings --scene "$scene" --size "$size" --scale 2 --snap "target/renders/mock-$scene.png"
done
