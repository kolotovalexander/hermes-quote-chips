#!/bin/sh
# Validates the real package layout (plugin.yaml at the root + desktop/plugin.js), no staging.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
hermes plugins validate "$here" "$@"
