#!/usr/bin/env bash
# Run Pi with the bridge extension, a scripted model and a mock VS Code bridge. No API key needed.
# Usage: test/e2e/pi/run.sh [steps]   steps: comma list of context, codemode, codemode-list, text
# Logs: $HARNESS_DIR/model.log (what the model saw), $HARNESS_DIR/rpc.log (bridge calls).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export HARNESS_DIR="${HARNESS_DIR:-/tmp/pi-harness}"
mkdir -p "$HARNESS_DIR"
rm -f "$HARNESS_DIR/model.log" "$HARNESS_DIR/rpc.log"

PORT="${PORT:-47123}" node "$ROOT/test/e2e/pi/mock-bridge.mjs" >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 0.5

PI_VSCODE_BRIDGE_URL="http://127.0.0.1:${PORT:-47123}" PI_VSCODE_BRIDGE_TOKEN=t \
  HARNESS_SCRIPT="${1:-context,codemode,text}" \
  pi -p --no-session --extension "$ROOT/bridge/pi-vscode-bridge.js" \
  --extension "$ROOT/test/e2e/pi/scripted-model.ts" --provider harness --model scripted "hello"

echo "--- rpc.log"; cat "$HARNESS_DIR/rpc.log"
echo "--- model.log: $HARNESS_DIR/model.log"
