#!/usr/bin/env bash
# Generate the committed CC0 audio fixture corpus for the structural checks.
# Run from the repo root. Each fixture's purpose is documented in the
# adjacent README.md.

set -euo pipefail

cd "$(dirname "$0")"

node generate-fixtures.mjs
