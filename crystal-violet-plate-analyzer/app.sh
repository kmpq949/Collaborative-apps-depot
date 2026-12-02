#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for CrystalPlate (6-Well & 12-Well Crystal Violet Plate Analyzer)
# Serves static browser app on Domino's required port 8888 with zero extra dependencies.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$APP_DIR/crystal-violet-plate-analyzer" ]; then
  SERVE_DIR="$APP_DIR/crystal-violet-plate-analyzer"
else
  SERVE_DIR="$APP_DIR"
fi

echo "Starting CrystalPlate Crystal Violet Plate Analyzer from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
