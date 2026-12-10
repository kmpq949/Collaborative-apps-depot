#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for MembraneColoc Studio
# Serves static zero-install browser app on Domino's required port 8888.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$APP_DIR/membrane-coloc-studio" ]; then
  SERVE_DIR="$APP_DIR/membrane-coloc-studio"
else
  SERVE_DIR="$APP_DIR"
fi

echo "Starting MembraneColoc Studio from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
