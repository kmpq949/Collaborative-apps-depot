#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for PathwayForge (BioRender Figure Agent).
# Serves the static browser app on Domino's required port 8888 with zero extra dependencies.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$APP_DIR/biorender-figure-agent" ]; then
  SERVE_DIR="$APP_DIR/biorender-figure-agent"
else
  SERVE_DIR="$APP_DIR"
fi

echo "Starting PathwayForge BioRender Figure Agent from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
