#!/bin/bash
# Run every e2e suite. Needs Node >= 18 and curl; no real logins, no network
# beyond localhost mocks. Suites run sequentially (each owns a port).
set -u
DIR=$(cd "$(dirname "$0")" && pwd)
# Keep the other agents' real folders out of every suite: a suite that doesn't
# set one of these would otherwise read this machine's own Gemini CLI,
# Antigravity, Continue, Cline or Roo usage. Suites that test an agent set
# their own fixture folder, which overrides these.
NOAGENT="${TMPDIR:-/tmp}/nightglass-no-agents-$$"
export CODEX_DIR="${CODEX_DIR:-$NOAGENT/codex}"
export GEMINI_DIR="${GEMINI_DIR:-$NOAGENT/gemini}" ANTIGRAVITY_DIR="${ANTIGRAVITY_DIR:-$NOAGENT/antigravity}"
export CONTINUE_DIR="${CONTINUE_DIR:-$NOAGENT/continue}" CLINE_DIR="${CLINE_DIR:-$NOAGENT/cline}" ROO_DIR="${ROO_DIR:-$NOAGENT/roo}"
# envv() reads NIGHTGLASS_<X>, then BURNGLASS_<X>, before the PULSE_<X>
# spellings the suites pin with — so a developer's own NIGHTGLASS_HOME (as
# --help and the docs suggest) would silently replace a suite's PULSE_HOME and
# point its fixture servers at the real data folder. Drop every inherited one;
# only the suites' own test knobs (*_REQUIRE_DOTNET) are kept.
for v in $(compgen -e | grep -E '^(NIGHTGLASS|BURNGLASS)_'); do
  case "$v" in *_REQUIRE_DOTNET) ;; *) unset "$v" ;; esac
done
FAILED=0
for t in meters meters-observe meters-renew multi-account refresh-claude-limits-ultra pricing refresh-anthropic refresh-openai refresh-deepseek-glm-kimi currency codex-usage refresh-codex-logs discord discord-festive discord-presence effort-echo history statusline analytics model-families meters-polling alerts heatmap reach agents antigravity refresh-google budget comparison export projection tray meters-recheck meters-cache plan-value cache-savings speed-spend summary-cli startup meshy anthropic-api custom-sources reprice transcript-format phone-access agent-state migration web-notices packaging strip-heal; do
  echo "=== $t ==="
  if ! bash "$DIR/$t.test.sh"; then
    FAILED=1
    echo "*** $t FAILED"
  fi
done
[ $FAILED -eq 0 ] && echo "ALL SUITES PASSED" || echo "SOME SUITES FAILED"
exit $FAILED
