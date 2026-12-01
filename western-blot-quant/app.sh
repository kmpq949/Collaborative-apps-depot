#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for BlotQuant (Western Blot Auto-Band & Densitometry Studio)
# Serves static browser app on Domino's required port 8888 with zero extra dependencies.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$APP_DIR/western-blot-quant" ]; then
  SERVE_DIR="$APP_DIR/western-blot-quant"
else
  SERVE_DIR="$APP_DIR"
fi

echo "Starting BlotQuant Western Blot Analyzer from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
