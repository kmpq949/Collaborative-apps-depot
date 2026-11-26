#!/usr/bin/env bash
set -euo pipefail

# Root Domino Data Lab App launcher for Collaborative Apps Depot.
# - Default (APP_SUBDIR unset): serves the shared Lab Apps Hub (index.html) with all tools.
# - Optional single-tool mode: set APP_SUBDIR=<tool-folder> (e.g. APP_SUBDIR=elispot-analyzer)
#   in Domino Project Settings -> Environment Variables to launch one specific tool directly.
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -n "${APP_SUBDIR:-}" ]; then
  SERVE_DIR="$REPO_DIR/$APP_SUBDIR"
else
  SERVE_DIR="$REPO_DIR"
fi

if [ ! -d "$SERVE_DIR" ]; then
  echo "Error: directory not found: $SERVE_DIR" >&2
  exit 1
fi

echo "Starting Collaborative Apps Depot from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
