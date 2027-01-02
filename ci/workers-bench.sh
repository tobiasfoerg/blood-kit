#!/usr/bin/env bash
# Read-only PR correctness job. Never upload this self-comparison.
set -euo pipefail
cd "$(dirname "$0")/../workers"
unset DELTICK_DIR
node --test tests/benchmark-deltick.mjs
node tests/deltick-smoke.mjs
