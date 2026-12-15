#!/bin/sh
# Pulse was renamed Burnglass in v2.0.0, and Burnglass was renamed Nightglass.
# This shim keeps old scripts and shortcuts working — it runs the same server
# as ./nightglass.sh.
exec "$(cd "$(dirname "$0")" && pwd)/nightglass.sh" "$@"
