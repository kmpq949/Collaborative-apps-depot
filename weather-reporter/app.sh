#!/usr/bin/env bash
# Domino Data Lab standalone App launcher for weather-reporter.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8888}"

echo "Starting Weather Reporter on http://0.0.0.0:${PORT} (directory: ${SCRIPT_DIR})"
exec python3 -m http.server "${PORT}" --bind 0.0.0.0 --directory "${SCRIPT_DIR}"
