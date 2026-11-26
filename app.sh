#!/usr/bin/env bash
set -euo pipefail

# Root Domino Data Lab App launcher (serves elispot-analyzer by default,
# or override via APP_SUBDIR env var in Domino project settings).
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
SUBDIR="${APP_SUBDIR:-elispot-analyzer}"
SERVE_DIR="$REPO_DIR/$SUBDIR"

if [ ! -d "$SERVE_DIR" ]; then
  echo "Error: directory not found: $SERVE_DIR" >&2
  exit 1
fi

echo "Starting browser app from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
