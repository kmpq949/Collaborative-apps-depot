#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for OncoLab Studio — Cell Cycle & Apoptosis Profiler
# Serves the zero-install pure-browser app on Domino's required port 8888.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$APP_DIR/oncolab-cell-cycle-profiler" ]; then
  SERVE_DIR="$APP_DIR/oncolab-cell-cycle-profiler"
else
  SERVE_DIR="$APP_DIR"
fi

echo "Starting OncoLab Studio — Cell Cycle & Apoptosis Profiler from: $SERVE_DIR on 0.0.0.0:8888"
exec python3 -m http.server 8888 --bind 0.0.0.0 --directory "$SERVE_DIR"
