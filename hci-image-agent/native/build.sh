#!/bin/sh
# Rebuild js/rl-wasm.js. Needs: pip install ziglang
set -e
cd "$(dirname "$0")"
python3 -m ziglang cc -target wasm32-freestanding -O3 -ffast-math -msimd128 -mbulk-memory -nostdlib -Wl,--no-entry -Wl,--export=__heap_base -Wl,--initial-memory=1048576 -Wl,--max-memory=2147483648 -o /tmp/rl.wasm rl.c
printf "/* Generated from native/rl.c by native/build.sh. Do not edit. */\n(function (root) { (root.HCI = root.HCI || {}).rlWasm = '%s'; })(typeof self !== 'undefined' ? self : globalThis);\n" "$(base64 -w0 /tmp/rl.wasm)" > ../js/rl-wasm.js
