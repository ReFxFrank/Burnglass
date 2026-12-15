#!/bin/sh
# Nightglass (formerly Burnglass, formerly Pulse) — launcher (POSIX).
# Forwards all args to server.js.
# Usage: ./nightglass.sh [--port N] [--summary] [--inspect-schema]
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
exec node "$DIR/server.js" "$@"
