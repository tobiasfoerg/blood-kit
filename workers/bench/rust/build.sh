#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

builder=${WORKER_BUILD:-worker-build}
if [[ "$("$builder" --version)" != "0.10.0" ]]; then
  echo "Expected worker-build 0.10.0 on PATH or via WORKER_BUILD." >&2
  exit 1
fi

# worker-build would otherwise try to install the target with rustup.
if ! compgen -G "$(rustc --print target-libdir --target wasm32-unknown-unknown)/libstd-*.rlib" >/dev/null; then
  echo "The active Rust toolchain needs wasm32-unknown-unknown." >&2
  exit 1
fi

# Check the lock before worker-build runs Cargo metadata.
cargo metadata --locked --format-version 1 --filter-platform wasm32-unknown-unknown >/dev/null
exec "$builder" --release . -- --locked
