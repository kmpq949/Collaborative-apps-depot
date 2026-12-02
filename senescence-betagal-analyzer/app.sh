#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for SeneQuant (96-Well & 384-Well SA-β-gal Single-Cell Analyzer)
# Serves static browser app on Domino's required port 8888 with zero extra dependencies.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$APP_DIR/senescence-betagal-analyzer" ]; then
  SERVE_DIR="$APP_DIR/senescence-betagal-analyzer"
else
  SERVE_DIR="$APP_DIR"
fi

echo "Starting SeneQuant SA-beta-Gal Single-Cell Plate Analyzer from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
