#!/usr/bin/env bash
# Starts the built server for a rehearsal. Usage: scripts/rehearsal/serve.sh <envfile> <port> <dataDir> <logFile> [clip|live]
# The env file is passed to node with --env-file and never read here. Other speech keys are blanked on purpose:
# the ElevenLabs key comes from the env file, so fixed-line clips are fetched and cached on first use.
set -euo pipefail
ENVFILE=$1 PORT_=$2 DATA=$3 LOG=$4 FIXED=${5:-clip}
mkdir -p "$DATA"
cd "$(dirname "$0")/../.."
PORT=$PORT_ DATA_DIR=$DATA AGENT_FIXED_LINES=$FIXED AGENT_TRACE=1 SARVAM_API_KEY= \
  exec node --env-file="$ENVFILE" apps/server/dist/server.js >"$LOG" 2>&1
