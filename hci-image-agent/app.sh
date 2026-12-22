#!/usr/bin/env bash
set -euo pipefail

# Domino Data Lab App launcher for HCI Image Agent (port 8888).
# Set HCI_ROOTS (colon-separated folders) and HCI_S3 (comma-separated bucket/prefix)
# in Domino Environment Variables to let the app read them. Everyone who can open the
# Domino app can then read those folders, so list only what they may see.
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
[ -d "$APP_DIR/hci-image-agent" ] && APP_DIR="$APP_DIR/hci-image-agent"

args=(--shared --port 8888)
IFS=':' read -ra roots <<< "${HCI_ROOTS:-}"
for r in "${roots[@]}"; do [ -n "$r" ] && args+=(--root "$r"); done
IFS=',' read -ra buckets <<< "${HCI_S3:-}"
for b in "${buckets[@]}"; do [ -n "$b" ] && args+=(--s3 "$b"); done

exec python3 "$APP_DIR/bridge.py" "${args[@]}"
