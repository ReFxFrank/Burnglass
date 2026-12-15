#!/bin/sh
# Burnglass was renamed Nightglass. This shim keeps old scripts, aliases,
# cron jobs and shortcuts working — it runs the same server as ./nightglass.sh.
exec "$(cd "$(dirname "$0")" && pwd)/nightglass.sh" "$@"
