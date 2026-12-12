#!/usr/bin/env bash
# One rehearsal session, with its slice of the server log summarised.
# Usage: scripts/rehearsal/session.sh <scenario> <lang> <port> <audioDir> <outDir> <serverLog> [tag]
set -euo pipefail
SC=$1 LANG_=$2 PORT_=$3 AUDIO=$4 OUT=$5 LOG=$6 TAG=${7:-}
HERE="$(cd "$(dirname "$0")" && pwd)"
L=$(wc -l < "$LOG")
node "$HERE/run.mjs" "$SC" "$LANG_" --port "$PORT_" --audio "$AUDIO" --out "$OUT" ${TAG:+--tag "$TAG"} | cut -c1-600
NAME="$SC.$LANG_${TAG:+.$TAG}"
sleep 1
tail -n +"$((L+1))" "$LOG" | grep -c AGENT_TRACE > /dev/null || true
python3 "$HERE/summarize-trace.py" "$LOG" "$L" > "$OUT/$NAME.trace.txt" || true
