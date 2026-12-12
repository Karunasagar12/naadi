#!/usr/bin/env bash
# One rehearsal-2 session (event-driven caller), with its slice of the server log summarised.
# Usage: scripts/rehearsal/session2.sh <scenario> <lang> <port> <ttsDir> <outDir> <serverLog> [tag]
set -euo pipefail
SC=$1 LANG_=$2 PORT_=$3 TTS=$4 OUT=$5 LOG=$6 TAG=${7:-}
HERE="$(cd "$(dirname "$0")" && pwd)"
L=$(wc -l < "$LOG")
node "$HERE/run2.mjs" "$SC" "$LANG_" --port "$PORT_" --tts "$TTS" --out "$OUT" ${TAG:+--tag "$TAG"} | cut -c1-700
NAME="$SC.$LANG_${TAG:+.$TAG}"
sleep 1
python3 "$HERE/summarize-trace.py" "$LOG" "$L" > "$OUT/$NAME.trace.txt" || true
