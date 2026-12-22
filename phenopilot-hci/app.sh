#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for PhenoPilot HCI.
# - Default (no PHENOPILOT_ROOTS / PHENOPILOT_S3): serves pure client-side static app on 0.0.0.0:8888.
# - Optional bridge mode: set PHENOPILOT_ROOTS="/mnt/data/plates" or PHENOPILOT_S3="bucket/prefix"
#   in Domino Environment Variables to enable read-only server-side folder / S3 browsing.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8888}"

if [ -n "${PHENOPILOT_ROOTS:-}" ] || [ -n "${PHENOPILOT_S3:-}" ]; then
  ARGS=(--host 0.0.0.0 --port "$PORT")
  if [ -n "${PHENOPILOT_ROOTS:-}" ]; then
    IFS=':' read -ra ROOTS <<< "$PHENOPILOT_ROOTS"
    for r in "${ROOTS[@]}"; do
      [ -n "$r" ] && ARGS+=(--root "$r")
    done
  fi
  if [ -n "${PHENOPILOT_S3:-}" ]; then
    IFS=',' read -ra BUCKETS <<< "$PHENOPILOT_S3"
    for b in "${BUCKETS[@]}"; do
      [ -n "$b" ] && ARGS+=(--s3 "$b")
    done
  fi
  echo "Starting PhenoPilot HCI with companion bridge on 0.0.0.0:${PORT}"
  exec python3 "$APP_DIR/bridge.py" "${ARGS[@]}"
fi

echo "Starting PhenoPilot HCI static app on 0.0.0.0:${PORT}"
exec python3 -m http.server "$PORT" --bind 0.0.0.0 --directory "$APP_DIR"
