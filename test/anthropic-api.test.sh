#!/bin/bash
# Anthropic API usage source (opt-in, Admin key) e2e, against
# test/mocks/mock-anthropic-admin.js — never the real api.anthropic.com.
#
#   A  off by default: no request at all; enable without a key = missing-key;
#      the routes need allowMutation.
#   B  the key: POST body only, never in the payload (any depth), the server
#      log, the store, an export or a URL; x-api-key + anthropic-version +
#      the analytics beta header; a User-Agent naming Nightglass; paging.
#   C  billed rows (cents → USD, verbatim), estimate rows after
#      data_refreshed_at (list price via priceFor: batch half price, the
#      200k-1M context window → Haiku 5.5's long tier), est badge, labels.
#   D  NO DOUBLE COUNTING: claude_code product rows, unattributed rows,
#      estimate rows of keys used by Claude Code / keyless / not yet billed
#      are left out and reported in anthropicApi.excluded.
#   E  the API source stays out of the 5-hour block, sessions, effort and
#      project breakdowns, the heatmap and the plan value.
#   F  By-source, daily, the CSV export column, --summary.
#   G  billed replaces the estimate of an hour once data_refreshed_at passes it.
#   H  a corrupt store is ignored and rebuilt.
#   I  401 latch (no retry until the key changes), 429 backoff keeping the rows.
#   J  only the port owner fetches: an in-process --summary makes no request.
#   K  disable deletes the store; the source leaves the live figures.
#   L  the archive seals an API day only once billed covers ALL of it.
#   M  refused while the live home IS ~/.pulse.
# Owns ports 5161 (mock) + 5162–5164 (servers); fails fast if one is busy.
# Windows (Git Bash): HOME, USERPROFILE, APPDATA, LOCALAPPDATA and TEMP live
# in the temp dir; servers start only once os.homedir() is that fake home.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
MPORT=5161; PORT=5162; PORT2=5163; PORT3=5164
MOCK=""; SRV=""
cleanup() { [ -n "$SRV" ] && kill $SRV 2>/dev/null; [ -n "$MOCK" ] && kill "$MOCK" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

for v in $(compgen -e); do case $v in BURNGLASS_*|NIGHTGLASS_*) unset "$v" ;; esac; done
unset PULSE_HISTORY_DIR PULSE_MODES_FILE CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_CLI_HOME CONTINUE_GLOBAL_DIR

IS_WIN=0
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
nativepath() { if [ "$IS_WIN" = 1 ]; then cygpath -w "$1" 2>/dev/null; else printf '%s' "$1"; fi; }
export HOME="$TMP/home"
mkdir -p "$HOME" "$TMP/appdata" "$TMP/localappdata" "$TMP/temp"
if [ "$IS_WIN" = 1 ]; then
  export USERPROFILE="$(nativepath "$HOME")" APPDATA="$(nativepath "$TMP/appdata")"
  export LOCALAPPDATA="$(nativepath "$TMP/localappdata")" TEMP="$(nativepath "$TMP/temp")"
fi
if ! node -e '
const p = require("path"), h = require("os").homedir(), w = process.argv[1];
const n = (x) => p.resolve(x).toLowerCase();
if (!h || !w || n(h) !== n(w)) { console.error("os.homedir() = " + JSON.stringify(h) + ", fake home = " + JSON.stringify(w)); process.exit(1); }' "$(nativepath "$HOME")"; then
  echo "FAIL  os.homedir() is not the suite's fake home — refusing to run"; exit 1
fi

KEY='sk-ant-admin01-fake-DO-NOT-LOG-0123'
CL=$TMP/claude; PH=$TMP/burnglass
mkdir -p "$CL/projects/demo" "$PH" "$TMP/none"
export PULSE_HOME=$PH CLAUDE_DIR=$CL CODEX_DIR=$TMP/none/codex GEMINI_DIR=$TMP/none/gemini \
  ANTIGRAVITY_DIR=$TMP/none/antigravity CONTINUE_DIR=$TMP/none/continue CLINE_DIR=$TMP/none/cline \
  ROO_DIR=$TMP/none/roo PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_NO_UPDATE_CHECK=1 \
  PULSE_SUMMARY_MEMO_MS=0 PULSE_ANTHROPIC_ADMIN_API=http://127.0.0.1:$MPORT PULSE_ANTHROPIC_ADMIN_PACE_MS=0

port_free() { node -e 'const s = require("net").createServer(); s.once("error", () => process.exit(1));
  s.listen(+process.argv[1], "127.0.0.1", () => s.close(() => process.exit(0)));' "$1"; }
for p in $MPORT $PORT $PORT2 $PORT3; do
  if ! port_free $p; then echo "FAIL  port $p is busy"; exit 1; fi
done

FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# One Claude Code entry 5 minutes ago (a session, a project, an effort, the 5h block).
node -e '
const fs = require("fs");
fs.writeFileSync(process.argv[1] + "/projects/demo/s.jsonl", JSON.stringify({
  type: "assistant", timestamp: new Date(Date.now() - 5 * 60000).toISOString(), sessionId: "sess-1", requestId: "r1", cwd: "/work/demo",
  message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 20000 } } }) + "\n");
' "$CL"
echo '{"planCost": 100}' > "$PH/config.json"

node "$ROOT/test/mocks/mock-anthropic-admin.js" $MPORT > "$TMP/mock.log" 2>&1 &
MOCK=$!
start_server() { # port logfile
  node "$ROOT/server.js" --port "$1" --no-open > "$2" 2>&1 &
  SRV="$SRV $!"
  for _ in $(seq 1 100); do curl -s -o /dev/null "http://127.0.0.1:$1/api/health" && return 0; sleep 0.1; done
  return 1
}
for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$MPORT/__stats" && break; sleep 0.1; done
start_server $PORT "$TMP/server.log" || { echo "FAIL  server did not start"; cat "$TMP/server.log"; exit 1; }

B="http://127.0.0.1:$PORT"
summary() { curl -s "$B/api/summary" > "$1"; }
post() { curl -s -X POST -H 'X-Pulse: 1' -H 'Content-Type: application/json' "$@"; }
mstats() { curl -s "http://127.0.0.1:$MPORT/__stats"; }
J() { node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); const v=($2); process.stdout.write(typeof v==='string'?v:JSON.stringify(v));" "$1"; }

# ---- A: off by default --------------------------------------------------------
summary "$TMP/s0.json"; summary "$TMP/s0.json"
[ "$(J "$TMP/s0.json" 'j.anthropicApi.enabled+"/"+j.anthropicApi.status+"/"+j.anthropicApi.hasKey')" = "false/disabled/false" ] \
  && pass "A: off by default (disabled, no key)" || fail "A: default state: $(J "$TMP/s0.json" 'j.anthropicApi')"
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "A: no request while off" || fail "A: requests while off"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$B/api/anthropic-api/enable")
[ "$code" = "403" ] && pass "A: enable without X-Pulse is refused (403)" || fail "A: enable without X-Pulse answered $code"
post "$B/api/anthropic-api/enable" > "$TMP/r1.json"
[ "$(J "$TMP/r1.json" 'j.ok+"/"+j.anthropicApi.status')" = "true/missing-key" ] && pass "A: enabled without a key = missing-key" \
  || fail "A: enable without key: $(cat "$TMP/r1.json")"
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "A: no request without a key" || fail "A: requests without a key"
# A key in a query string is ignored (and never stored).
post "$B/api/anthropic-api/key?key=$KEY" -d '{}' > "$TMP/rq.json"
grep -q "$KEY" "$PH/config.json" && fail "A: a key in the query string was stored" || pass "A: a key in the query string is not taken"

# ---- B + C + D: set the key (phase 1: data_refreshed_at = 20 h ago) ----------------
summary "$TMP/base.json"   # baseline WITHOUT any API row (enabled, no key)
post "$B/api/anthropic-api/key" -d "{\"key\":\"$KEY\"}" > "$TMP/r2.json"
[ "$(J "$TMP/r2.json" 'j.ok+"/"+j.anthropicApi.status+"/"+(j.warning||null)')" = "true/ok/null" ] && pass "B: key accepted, first read ok" \
  || fail "B: key route: $(cat "$TMP/r2.json")"
mstats > "$TMP/m1.json"
[ "$(J "$TMP/m1.json" 'j.keyInUrl+"/"+j.badAuth+"/"+j.missingBeta+"/"+j.missingVersion+"/"+j.pageViolations')" = "0/0/0/0/0" ] \
  && pass "B: key only in x-api-key, beta + version headers sent, paging kept its params" || fail "B: mock saw $(cat "$TMP/m1.json")"
J "$TMP/m1.json" 'j.ua' | grep -q '^Nightglass/' && pass "B: User-Agent names Nightglass" || fail "B: UA $(J "$TMP/m1.json" 'j.ua')"
# config.json existed (umask default) before the key arrived: tightened to 0600.
if [ "$IS_WIN" = 1 ]; then echo "SKIP  B: config.json mode (NTFS has no POSIX modes)"
else
  MODE=$(node -p '(require("fs").statSync(process.argv[1]).mode & 0o777).toString(8)' "$PH/config.json")
  [ "$MODE" = "600" ] && pass "B: an existing config.json is made user-only once it holds the key (0600)" || fail "B: config.json mode $MODE"
fi
[ "$(J "$TMP/m1.json" 'j.groups.usage+"|"+j.groups.cost')" = "api_key_id,model,product|api_key_id,cost_type,model,product" ] \
  && pass "B: analytics grouped by product × model × api_key_id (+ cost_type)" || fail "B: groups $(J "$TMP/m1.json" 'j.groups')"
J "$TMP/m1.json" 'j.groups.messages' | grep -q 'context_window' && pass "B: hourly report grouped incl. context_window" || fail "B: report groups $(J "$TMP/m1.json" 'j.groups')"
[ "$(J "$TMP/m1.json" 'j.usage > 3 && j.cost > 3 && j.report >= 2')" = "true" ] && pass "B: every series paged (usage $(J "$TMP/m1.json" 'j.usage'), cost $(J "$TMP/m1.json" 'j.cost'), report $(J "$TMP/m1.json" 'j.report'))" \
  || fail "B: request counts $(cat "$TMP/m1.json")"
J "$TMP/m1.json" 'j.ranges.filter(r=>r.startsWith("usage:")).length' > "$TMP/n"; [ "$(cat "$TMP/n")" -ge 3 ] && pass "B: the 90-day backfill is split into <= 31-day requests" || fail "B: ranges $(J "$TMP/m1.json" 'j.ranges')"

summary "$TMP/s1.json"
T0=$(J "$TMP/m1.json" 'String(j.T0)'); MA=$(J "$TMP/m1.json" 'String(j.A)'); MC=$(J "$TMP/m1.json" 'String(j.C)')
node -e '
const fs = require("fs");
const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8")), b = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const T0 = +process.argv[3], C = +process.argv[4], key = process.argv[5];
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, x) => typeof a === "number" && Math.abs(a - x) < 1e-6;
const H = 3600000;
const api = s.anthropicApi, src = "anthropic-api";
const l30 = s.periods.find((p) => p.key === "last30"), b30 = b.periods.find((p) => p.key === "last30");
// billed: 12.345 + 0.02 (sonnet A) + 0.50 (code execution) + 3 (mixed key, messages_api) = 15.865
// estimates: C sonnet 1M out $10 + B sonnet 1M+1M $12 + B haiku long 1M in $0.50 + B batch 1M out $5 = 27.5
ok(near(s.totals.bySource[src] && s.totals.bySource[src].cost, 43.365), "C: all-time Anthropic API = 15.865 billed + 27.5 estimated (got " + JSON.stringify(s.totals.bySource[src]) + ")");
ok(near(l30.bySource[src].cost, 43.365) && l30.bySource[src].messages === 18, "C: last30 by-source 43.365, 18 requests (billed only; estimates count none) — got " + JSON.stringify(l30.bySource[src]));
ok(near(l30.cost - b30.cost, 43.365), "C: the period total grows by exactly the API spend");
ok(l30.byModel["code-execution"] && near(l30.byModel["code-execution"].cost, 0.5), "C: a model-less code-execution row counts under its own label");
ok(s.estimatedSources.includes(src), "C: the source is badged est while estimates are in");
ok(s.sourceMeta[src] && s.sourceMeta[src].label === "Anthropic API", "C: label Anthropic API via sourceMeta");
ok(s.allSources.includes(src), "C: listed in allSources");
ok(api.billedThrough === T0 - 20 * H, "C: billed through data_refreshed_at (20 h ago)");
ok(api.estimatedFrom === C, "C: estimates start at the first hour after it");
ok(api.status === "ok" && api.hasKey === true && api.keyLooksAdmin === true && api.enabled === true, "C: status ok, hasKey, keyLooksAdmin");
const ex = api.excluded;
ok(near(ex.billed.claudeCode.cost, 54) && ex.billed.claudeCode.requests === 8, "D: billed claude_code rows left out ($54, 8 requests) — got " + JSON.stringify(ex.billed.claudeCode));
ok(near(ex.billed.unattributed.cost, 1), "D: billed rows without a product (with a model) left out ($1)");
ok(near(ex.estimate.claudeCodeKey.cost, 20), "D: estimate rows of keys Claude Code used are withheld ($20) — got " + JSON.stringify(ex.estimate));
ok(near(ex.estimate.noKey.cost, 10) && near(ex.estimate.unknownKey.cost, 10), "D: keyless and never-billed keys withheld ($10 + $10)");
ok(ex.includeClaudeCode === false, "D: the escape hatch is off by default");
// E: nothing of it in the subscription-side figures
ok(JSON.stringify(s.currentBlock) === JSON.stringify(b.currentBlock) || (s.currentBlock && b.currentBlock && s.currentBlock.cost === b.currentBlock.cost && s.currentBlock.messages === b.currentBlock.messages),
  "E: 5-hour block unchanged");
ok(s.recentSessions.length === b.recentSessions.length && !s.recentSessions.some((r) => r.sessionId === "(unknown)"), "E: no (unknown) session from API rows");
ok(s.totals.sessions === b.totals.sessions, "E: totals.sessions unchanged");
ok(JSON.stringify(l30.effortSpend) === JSON.stringify(b30.effortSpend) && JSON.stringify(l30.byProject) === JSON.stringify(b30.byProject), "E: effort + project breakdowns unchanged");
ok(near(l30.liveCost, b30.liveCost), "E: liveCost (the breakdowns base) unchanged");
ok(JSON.stringify(l30.cacheSavings) === JSON.stringify(b30.cacheSavings) && JSON.stringify(l30.speedSpend) === JSON.stringify(b30.speedSpend), "E: cache economics + fast-mode spend unchanged");
ok(s.heatmap.maxCost === b.heatmap.maxCost, "E: heatmap unchanged");
ok(near(s.planValue.spend30, b.planValue.spend30) && near(s.planValue.apiExcluded30, 43.365), "E: plan value leaves the API out (apiExcluded30 43.365)");
ok(s.activeProvider === b.activeProvider, "E: activeProvider unchanged");
// B: the key never ships
ok(!JSON.stringify(s).includes(key) && !JSON.stringify(s).includes("DO-NOT-LOG"), "B: the key is nowhere in the payload");
process.exit(fail);
' "$TMP/s1.json" "$TMP/base.json" "$T0" "$MC" "$KEY" || FAIL=1

# ---- F: CSV export + JSON export ------------------------------------------------
curl -s "$B/api/export?format=csv&data=daily&period=last30" > "$TMP/daily.csv"
node -e '
const t = require("fs").readFileSync(process.argv[1], "utf8").replace(/^﻿/, "").trim().split(/\r?\n/);
const head = t[0].split(","); const i = head.indexOf("cost_anthropic-api");
if (i < 0) { console.log("FAIL  F: no cost_anthropic-api column (" + t[0] + ")"); process.exit(1); }
const sum = t.slice(1).reduce((a, l) => a + (+l.split(",")[i] || 0), 0);
console.log((Math.abs(sum - 43.365) < 0.01 ? "PASS" : "FAIL") + "  F: daily CSV column cost_anthropic-api sums to " + sum.toFixed(4));
process.exit(Math.abs(sum - 43.365) < 0.01 ? 0 : 1);' "$TMP/daily.csv" || FAIL=1
curl -s "$B/api/export?format=json" > "$TMP/export.json"
grep -q "DO-NOT-LOG" "$TMP/export.json" && fail "B: key in the JSON export" || pass "B: key not in the JSON export"
curl -s "$B/api/export?format=csv&data=sessions" | grep -q '(unknown)' && fail "E: sessions CSV has an (unknown) row" || pass "E: sessions CSV has no API row"

# ---- G: billed replaces the estimate once data_refreshed_at passes the hour ------
curl -s "http://127.0.0.1:$MPORT/__refreshed?hoursAgo=5" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/r3.json"
summary "$TMP/s2.json"
node -e '
const fs = require("fs");
const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8")), st = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const T0 = +process.argv[3], C = +process.argv[4]; const H = 3600000;
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, x) => typeof a === "number" && Math.abs(a - x) < 1e-6;
const l30 = s.periods.find((p) => p.key === "last30");
// C: the $10 estimate becomes the billed $7.77 → 15.865 + 7.77 + 17.5
ok(near(l30.bySource["anthropic-api"].cost, 41.135) && l30.bySource["anthropic-api"].messages === 22, "G: hour C billed ($7.77, 4 requests) replaced its $10 estimate — got " + JSON.stringify(l30.bySource["anthropic-api"]));
ok(st.billed.some((r) => r.h === C) && !st.est.some((r) => r.h === C), "G: the store holds C as billed only, never both");
ok(st.est.every((r) => r.h >= T0 - 5 * H) && st.billedThrough === T0 - 5 * H, "G: estimates only after the new cutoff");
ok(s.anthropicApi.estimatedFrom === T0 - 3 * H, "G: estimatedFrom moved to the next estimated hour");
process.exit(fail);
' "$TMP/s2.json" "$PH/anthropic-api.json" "$T0" "$MC" || FAIL=1

# ---- B: the key in no file but config.json ------------------------------------------
grep -q "DO-NOT-LOG" "$PH/anthropic-api.json" && fail "B: key in the store" || pass "B: key not in the store"
grep -q "DO-NOT-LOG" "$TMP/server.log" && fail "B: key in the server log" || pass "B: key not in the server log"
grep -q "DO-NOT-LOG" "$TMP/mock.log" && fail "B: key in the mock log" || true

# ---- H: a corrupt store is ignored, then rebuilt -------------------------------------
printf '{garbage' > "$PH/anthropic-api.json"
code=$(curl -s -o "$TMP/s3.json" -w '%{http_code}' "$B/api/summary")
[ "$code" = "200" ] && [ "$(J "$TMP/s3.json" 'String(!!(j.periods.find(p=>p.key==="last30").bySource["anthropic-api"]))')" = "false" ] \
  && pass "H: a corrupt store is ignored (no API rows, still 200)" || fail "H: corrupt store: code $code"
grep -q 'ignoring an unreadable' "$TMP/server.log" && pass "H: the unreadable store is logged" || fail "H: no log line for the corrupt store"
post "$B/api/anthropic-api/enable" > /dev/null
summary "$TMP/s4.json"
node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const v=s.periods.find(p=>p.key==="last30").bySource["anthropic-api"];
const ok = v && Math.abs(v.cost - 41.135) < 1e-6; console.log((ok?"PASS":"FAIL")+"  H: the next read rebuilds it (got "+JSON.stringify(v)+")"); process.exit(ok?0:1);' "$TMP/s4.json" || FAIL=1

# ---- I: 429 keeps the rows and backs off; 401 latches ------------------------------
curl -s "http://127.0.0.1:$MPORT/__mode?set=429" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/r5.json"
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
summary "$TMP/s5.json"; summary "$TMP/s5.json"
node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const a=s.anthropicApi; const v=s.periods.find(p=>p.key==="last30").bySource["anthropic-api"];
const ok = a.status==="stale" && /429/.test(a.error||"") && /retrying (in ~\d+m|now)\.$/.test(a.error||"") && v && Math.abs(v.cost-41.135)<1e-6;
console.log((ok?"PASS":"FAIL")+"  I: 429 → stale, rows kept, error says 429 ("+a.status+": "+a.error+")"); process.exit(ok?0:1);' "$TMP/s5.json" || FAIL=1
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "I: no request during the 429 backoff" || fail "I: requests during the backoff"
curl -s "http://127.0.0.1:$MPORT/__mode?set=401" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/r6.json"
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
summary "$TMP/s6.json"; summary "$TMP/s6.json"; summary "$TMP/s6.json"
[ "$(J "$TMP/s6.json" 'j.anthropicApi.status')" = "expired" ] && pass "I: 401 → expired" || fail "I: 401 status $(J "$TMP/s6.json" 'j.anthropicApi')"
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "I: a rejected key is not retried" || fail "I: rejected key retried"
J "$TMP/s6.json" 'j.anthropicApi.error' | grep -q 'retry it on its own until you change the key (or turn the source off and on)' && pass "I: the error says it won't retry on its own" || fail "I: error text $(J "$TMP/s6.json" 'j.anthropicApi.error')"
curl -s "http://127.0.0.1:$MPORT/__mode?set=ok" > /dev/null
post "$B/api/anthropic-api/key" -d '{"key":"sk-ant-api03-not-an-admin-key"}' > "$TMP/r7.json"
J "$TMP/r7.json" 'j.warning||""' | grep -q 'Admin API key' && pass "I: a non-admin key gets a warning" || fail "I: no warning for a non-admin key: $(cat "$TMP/r7.json")"
[ "$(J "$TMP/r7.json" 'j.anthropicApi.status')" = "expired" ] && pass "I: a changed key is tried once (and rejected by the mock)" || fail "I: changed key status $(J "$TMP/r7.json" 'j.anthropicApi.status')"
[ -f "$PH/anthropic-api.json" ] && fail "I: a new key keeps the old organization's rows" || pass "I: a new key drops the old rows"
post "$B/api/anthropic-api/key" -d "{\"key\":\"$KEY\"}" > /dev/null
summary "$TMP/s7.json"
[ "$(J "$TMP/s7.json" 'j.anthropicApi.status')" = "ok" ] && pass "I: the right key reads again" || fail "I: back to ok: $(J "$TMP/s7.json" 'j.anthropicApi')"
grep -q "DO-NOT-LOG\|not-an-admin-key" "$TMP/server.log" && fail "B: a key reached the server log" || pass "B: still no key in the server log"

# ---- J: an in-process --summary reads the store but never fetches ------------------
post "$B/api/shutdown" > /dev/null
for _ in $(seq 1 50); do curl -s -o /dev/null "$B/api/health" || break; sleep 0.1; done
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
NO_COLOR=1 node "$ROOT/server.js" --summary > "$TMP/summary.txt" 2>"$TMP/summary.err"
grep -q 'Anthropic API' "$TMP/summary.txt" && pass "F: --summary names the Anthropic API share" || { fail "F: --summary: $(cat "$TMP/summary.txt")"; }
grep -q 'api *\$41\.1[34]' "$TMP/summary.txt" && pass "F: --summary prints the API's 30 days" || fail "F: --summary api row: $(grep api "$TMP/summary.txt")"
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "J: --summary (in-process) made no request" || fail "J: --summary called the API"

# ---- K: disable deletes the store ---------------------------------------------------
start_server $PORT2 "$TMP/server2.log" || { echo "FAIL  server 2 did not start"; exit 1; }
B="http://127.0.0.1:$PORT2"
post "$B/api/anthropic-api/disable" > "$TMP/r8.json"
[ "$(J "$TMP/r8.json" 'j.ok+"/"+j.anthropicApi.enabled+"/"+j.anthropicApi.status')" = "true/false/disabled" ] && pass "K: disabled" || fail "K: disable: $(cat "$TMP/r8.json")"
[ -f "$PH/anthropic-api.json" ] && fail "K: store still there after disable" || pass "K: disable deleted the store"
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
summary "$TMP/s8.json"
# Days already sealed into history stay (like every source); only those remain.
node -e '
const fs = require("fs"), path = require("path");
const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8")), dir = process.argv[2];
let arch = 0;
const days = new Set(s.periods.find((p) => p.key === "last30").daily.map((d) => d.date));
try { for (const f of fs.readdirSync(dir)) { const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  for (const ds of Object.keys(j)) if (days.has(ds)) for (const r of j[ds].rows) if (r.source === "anthropic-api") arch += r.cost; } } catch (_) {}
const v = s.periods.find((p) => p.key === "last30").bySource["anthropic-api"];
const live = v ? v.cost : 0;
const ok = Math.abs(live - arch) < 1e-6 && !s.estimatedSources.includes("anthropic-api") && live < 41.135;
console.log((ok ? "PASS" : "FAIL") + "  K: only archived, fully billed days remain after disable (" + live + " = archive " + arch + "), no estimate");
process.exit(ok ? 0 : 1);' "$TMP/s8.json" "$(nativepath "$PH/history")" || FAIL=1
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "K: no request after disable" || fail "K: requests after disable"
grep -q "DO-NOT-LOG" "$TMP/server2.log" && fail "B: key in server 2's log" || pass "B: key not in server 2's log"

# ---- N: review fixes against the live server (server 2) ----------------------------
total() { mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total'; }
cfgset() { node -e 'const fs=require("fs"),f=process.argv[1]; const c=JSON.parse(fs.readFileSync(f,"utf8")); (new Function("c", process.argv[2]))(c); fs.writeFileSync(f, JSON.stringify(c, null, 2));' "$PH/config.json" "$1"; }
apicost() { J "$1" 'String((j.periods.find(p=>p.key==="last30").bySource["anthropic-api"]||{cost:0}).cost.toFixed(3))'; }
# N1: the key can be removed while the source is off — with no request.
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
post "$B/api/anthropic-api/key" -d '{"key":""}' > "$TMP/n1.json"
[ "$(J "$TMP/n1.json" 'j.ok+"/"+j.anthropicApi.hasKey+"/"+j.anthropicApi.enabled')" = "true/false/false" ] && pass "N1: key removed while off" || fail "N1: remove while off: $(cat "$TMP/n1.json")"
grep -q "DO-NOT-LOG" "$PH/config.json" && fail "N1: the key is still in config.json" || pass "N1: ...and gone from config.json"
post "$B/api/anthropic-api/key" -d "{\"key\":\"$KEY\"}" > /dev/null
[ "$(total)" = "0" ] && pass "N1: removing / adding a key while off sends nothing" || fail "N1: requests while off"
post "$B/api/anthropic-api/enable" > "$TMP/n1b.json"
[ "$(J "$TMP/n1b.json" 'j.anthropicApi.status')" = "ok" ] && pass "N1: on again, reads" || fail "N1: enable: $(cat "$TMP/n1b.json")"
summary "$TMP/n2a.json"
[ "$(apicost "$TMP/n2a.json")" = "41.135" ] && pass "N2: baseline 41.135" || fail "N2: baseline $(apicost "$TMP/n2a.json")"
# N2: the escape hatch counts every class (billed claude_code 54 + unattributed 1 + withheld estimates 40).
cfgset 'c.anthropicApiIncludeClaudeCode = true'
summary "$TMP/n2b.json"
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const a = s.anthropicApi, ex = a.excluded;
const v = s.periods.find((p) => p.key === "last30").bySource["anthropic-api"];
const zero = (o) => Object.keys(o).every((k) => o[k].cost === 0);
const ok = v && Math.abs(v.cost - 136.135) < 1e-6 && a.includeClaudeCode === true && ex.includeClaudeCode === true && zero(ex.billed) && zero(ex.estimate);
console.log((ok ? "PASS" : "FAIL") + "  N2: anthropicApiIncludeClaudeCode counts Claude Code, unattributed and withheld rows (136.135; got " + (v && v.cost) + ", excluded " + JSON.stringify(ex) + ")");
process.exit(ok ? 0 : 1);' "$TMP/n2b.json" || FAIL=1
cfgset 'delete c.anthropicApiIncludeClaudeCode'
summary "$TMP/n2c.json"
[ "$(apicost "$TMP/n2c.json")" = "41.135" ] && pass "N2: ...and off again, back to 41.135" || fail "N2: after the flag $(apicost "$TMP/n2c.json")"
# N3: anthropicApiExcludeKeys leaves another agent's key out (billed 20.135 + estimates 17.5).
cfgset 'c.anthropicApiExcludeKeys = ["apikey_app"]'
summary "$TMP/n3.json"
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const ex = s.anthropicApi.excluded;
const v = s.periods.find((p) => p.key === "last30").bySource["anthropic-api"];
const near = (a, x) => Math.abs(a - x) < 1e-6;
const ok = v && near(v.cost, 3.5) && near(ex.billed.excludedKeys.cost, 20.135) && near(ex.estimate.excludedKeys.cost, 17.5) && ex.excludedKeyCount === 1;
console.log((ok ? "PASS" : "FAIL") + "  N3: anthropicApiExcludeKeys leaves that key out and reports it (3.5 left; got " + (v && v.cost) + ", " + JSON.stringify(ex.billed.excludedKeys) + " / " + JSON.stringify(ex.estimate.excludedKeys) + ")");
process.exit(ok ? 0 : 1);' "$TMP/n3.json" || FAIL=1
cfgset 'delete c.anthropicApiExcludeKeys'
# N4: a 403 from the hourly report, with a key the billed read accepted, pauses only the estimates.
curl -s "http://127.0.0.1:$MPORT/__mode?set=report403" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/n4.json"
summary "$TMP/n4b.json"
node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).anthropicApi, s = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).anthropicApi;
const st = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const ok = r.status === "ok" && /403/.test(r.estimateError || "") && s.status === "ok" && st.billed.length > 0 && st.billedThrough === +process.argv[4];
console.log((ok ? "PASS" : "FAIL") + "  N4: hourly-report 403 after a billed read: billed kept on disk, status ok, only estimates paused (" + r.status + " / " + r.estimateError + ")");
process.exit(ok ? 0 : 1);' "$TMP/n4.json" "$TMP/n4b.json" "$PH/anthropic-api.json" "$(( $(J "$TMP/m1.json" 'String(j.T0)') - 5 * 3600000 ))" || FAIL=1
# N5: has_more without a cursor is a failure, never a truncated "complete" read.
curl -s "http://127.0.0.1:$MPORT/__mode?set=nocursor" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/n5.json"
summary "$TMP/n5b.json"
node -e '
const fs = require("fs"); const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).anthropicApi; const s = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const st = JSON.parse(fs.readFileSync(process.argv[3], "utf8")); const C = +process.argv[4];
const v = s.periods.find((p) => p.key === "last30").bySource["anthropic-api"];
const ok = r.status === "stale" && /incomplete pagination/.test(r.error || "") && st.billed.some((x) => x.h === C) && v && Math.abs(v.cost - 41.135) < 1e-6;
console.log((ok ? "PASS" : "FAIL") + "  N5: more pages without a cursor fails the read and keeps the stored rows (" + r.status + ": " + r.error + ")");
process.exit(ok ? 0 : 1);' "$TMP/n5.json" "$TMP/n5b.json" "$PH/anthropic-api.json" "$MC" || FAIL=1
# N6: analytics answering 400 says no billed data will come.
curl -s "http://127.0.0.1:$MPORT/__mode?set=a400" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/n6.json"
[ "$(J "$TMP/n6.json" 'String(j.anthropicApi.billedUnavailable === true && /HIPAA/.test(j.anthropicApi.error))')" = "true" ] \
  && pass "N6: a 400 from the analytics API → billedUnavailable" || fail "N6: $(J "$TMP/n6.json" 'j.anthropicApi')"
# N7: a data_refreshed_at ahead of this clock never marks unread hours billed.
curl -s "http://127.0.0.1:$MPORT/__mode?set=ok" > /dev/null
curl -s "http://127.0.0.1:$MPORT/__refreshed?hoursAgo=-30" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/n7.json"
node -e '
const st = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const H = 3600000; const lim = Math.floor(Date.now() / H) * H;
const ok = st.billedThrough != null && st.billedThrough <= lim;
console.log((ok ? "PASS" : "FAIL") + "  N7: billedThrough clamped to the current hour (" + new Date(st.billedThrough).toISOString() + ")");
process.exit(ok ? 0 : 1);' "$PH/anthropic-api.json" || FAIL=1
curl -s "http://127.0.0.1:$MPORT/__refreshed?hoursAgo=5" > /dev/null
post "$B/api/anthropic-api/disable" > /dev/null
# N8: turning it off mid-series stops the pages at once (no more requests with the key).
curl -s "http://127.0.0.1:$MPORT/__mode?set=endless&delay=150" > /dev/null
curl -s -o /dev/null --max-time 20 -X POST -H 'X-Pulse: 1' "$B/api/anthropic-api/enable" &
BGC=$!
sleep 1.2
post "$B/api/anthropic-api/disable" > /dev/null
sleep 0.6; N8A=$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).usage')
sleep 1.5; N8B=$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).usage')
wait $BGC 2>/dev/null
[ "$N8A" = "$N8B" ] && [ "$N8A" -lt 40 ] && pass "N8: off mid-series: no further page requested ($N8A pages, then none)" || fail "N8: pages went on after off ($N8A → $N8B)"
# N9: a series past the page ceiling keeps the chunks read before it, and asks smaller spans next time.
curl -s "http://127.0.0.1:$MPORT/__mode?set=endlessRecent" > /dev/null
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/n9.json"
mstats > "$TMP/m9.json"
node -e '
const fs = require("fs"); const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).anthropicApi;
const st = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); const m = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const starts = [...new Set(m.ranges.filter((x) => x.startsWith("usage:")).map((x) => Date.parse(x.slice(6).split("..")[0])))].sort((a, b) => a - b);
const ok = /too many pages/.test(r.error || "") && starts.length === 3 && st.billedFrom === starts[0] && st.billedThrough === starts[2];
console.log((ok ? "PASS" : "FAIL") + "  N9: past the page ceiling, the chunks read before it are kept (billed " + new Date(st.billedFrom).toISOString() + " → " + new Date(st.billedThrough).toISOString() + "; " + r.error + ")");
process.exit(ok ? 0 : 1);' "$TMP/n9.json" "$PH/anthropic-api.json" "$TMP/m9.json" || FAIL=1
curl -s "http://127.0.0.1:$MPORT/__mode?set=ok" > /dev/null
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/n9b.json"
mstats > "$TMP/m9b.json"
summary "$TMP/n9c.json"
node -e '
const fs = require("fs"); const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); const s = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const spans = m.ranges.filter((x) => x.startsWith("usage:")).map((x) => { const [a, b] = x.slice(6).split(".."); return Date.parse(b) - Date.parse(a); });
const v = s.periods.find((p) => p.key === "last30").bySource["anthropic-api"];
const ok = spans.length > 0 && Math.max(...spans) <= 15 * 24 * 3600000 && s.anthropicApi.status === "ok" && v && Math.abs(v.cost - 41.135) < 1e-6;
console.log((ok ? "PASS" : "FAIL") + "  N9: the next read resumes from the kept cutoff in half-size requests and completes (max span " + (Math.max(...spans) / 86400000) + " d, " + (v && v.cost) + ")");
process.exit(ok ? 0 : 1);' "$TMP/m9b.json" "$TMP/n9c.json" || FAIL=1
# N10: no export yet (data_refreshed_at null) moves nothing — the next read still backfills.
post "$B/api/anthropic-api/disable" > /dev/null
curl -s "http://127.0.0.1:$MPORT/__refreshed?hoursAgo=null" > /dev/null
post "$B/api/anthropic-api/enable" > /dev/null
[ "$(J "$PH/anthropic-api.json" 'String(j.billedFrom === null && j.billedThrough === null && j.revisedAt === 0)')" = "true" ] \
  && pass "N10: data_refreshed_at null leaves billedFrom unset (the backfill runs again)" || fail "N10: store $(J "$PH/anthropic-api.json" '[j.billedFrom,j.billedThrough,j.revisedAt]')"
curl -s "http://127.0.0.1:$MPORT/__refreshed?hoursAgo=5" > /dev/null
post "$B/api/shutdown" > /dev/null
for _ in $(seq 1 50); do curl -s -o /dev/null "$B/api/health" || break; sleep 0.1; done

# ---- O: config.json locked against reads AND writes (a `node -r` preload) -----------
LOCKJS=$TMP/lock.js; LOCKON=$TMP/lock.on
cat > "$LOCKJS" <<'EOF'
// While the marker file exists, config.json can be neither read nor written.
const fs = require('fs'), path = require('path');
const marker = process.env.AAPI_TEST_LOCK;
const locked = (p) => typeof p === 'string' && path.basename(p) === 'config.json' && !!marker && fs.existsSync(marker);
for (const k of ['readFileSync', 'writeFileSync']) {
  const orig = fs[k];
  fs[k] = function (p, ...rest) {
    if (locked(p)) throw Object.assign(new Error('EBUSY: resource busy or locked, open ' + JSON.stringify(p)), { code: 'EBUSY' });
    return orig.call(this, p, ...rest);
  };
}
EOF
LOCKJSN=$LOCKJS; LOCKONN=$LOCKON
[ "$IS_WIN" = 1 ] && { LOCKJSN=$(cygpath -m "$LOCKJS"); LOCKONN=$(cygpath -m "$LOCKON"); }
export NODE_OPTIONS="--require=$LOCKJSN" AAPI_TEST_LOCK="$LOCKONN"
start_server $PORT "$TMP/server4.log" || { echo "FAIL  lock server did not start"; exit 1; }
unset NODE_OPTIONS
B="http://127.0.0.1:$PORT"
post "$B/api/anthropic-api/enable" > /dev/null
: > "$LOCKON"
code=$(curl -s -o "$TMP/o1.json" -w '%{http_code}' -X POST -H 'X-Pulse: 1' "$B/api/anthropic-api/disable")
rm -f "$LOCKON"
[ "$code" = "500" ] && J "$TMP/o1.json" 'j.error' | grep -q 'EBUSY.*still on in the file' && pass "O: off while config.json is locked answers 500 and says why" || fail "O: locked disable answered $code: $(cat "$TMP/o1.json")"
[ "$(J "$PH/config.json" 'String(j.anthropicApi)')" = "true" ] && pass "O: ...config.json indeed still says on" || fail "O: config $(cat "$PH/config.json")"
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
summary "$TMP/o2.json"; summary "$TMP/o2.json"
[ "$(J "$TMP/o2.json" 'j.anthropicApi.enabled+"/"+j.anthropicApi.status+"/"+String(!j.periods.find(p=>p.key==="last30").bySource["anthropic-api"] || j.periods.find(p=>p.key==="last30").bySource["anthropic-api"].cost < 41)')" = "false/error/true" ] \
  && pass "O: ...but the source is off for this session (no live rows), with the reason" || fail "O: after a locked off: $(J "$TMP/o2.json" 'j.anthropicApi')"
[ "$(total)" = "0" ] && pass "O: ...and no request goes out" || fail "O: requests after a locked off"
post "$B/api/anthropic-api/enable" > "$TMP/o3.json"
[ "$(J "$TMP/o3.json" 'j.anthropicApi.enabled+"/"+j.anthropicApi.status')" = "true/ok" ] && pass "O: on again clears the session off" || fail "O: re-enable $(cat "$TMP/o3.json")"
: > "$LOCKON"
code=$(curl -s -o "$TMP/o4.json" -w '%{http_code}' -X POST -H 'X-Pulse: 1' -H 'Content-Type: application/json' "$B/api/anthropic-api/key" -d '{"key":""}')
rm -f "$LOCKON"
[ "$code" = "500" ] && J "$TMP/o4.json" 'j.error' | grep -q 'NOT removed' && pass "O: removing the key while config.json is locked answers 500: NOT removed" || fail "O: locked removal answered $code: $(cat "$TMP/o4.json")"
grep -q "DO-NOT-LOG" "$PH/config.json" && pass "O: ...the key is indeed still in the file" || fail "O: key vanished"
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
summary "$TMP/o5.json"; summary "$TMP/o5.json"
[ "$(J "$TMP/o5.json" 'j.anthropicApi.status')" = "error" ] && [ "$(total)" = "0" ] && pass "O: ...and that key is not used again this session" || fail "O: after a locked removal: $(J "$TMP/o5.json" 'j.anthropicApi') / $(total) requests"
grep -q "DO-NOT-LOG" "$TMP/server4.log" && fail "B: key in the lock server's log" || pass "B: key not in the lock server's log"
post "$B/api/shutdown" > /dev/null
for _ in $(seq 1 50); do curl -s -o /dev/null "$B/api/health" || break; sleep 0.1; done

# ---- L: sealing — only fully billed local days reach the archive (in-process) -------
mkdir -p "$TMP/seal/home" "$TMP/seal/hist"
node -e '
const fs = require("fs"), path = require("path");
const [root, home, hist] = process.argv.slice(1);
process.env.PULSE_HOME = home; process.env.PULSE_HISTORY_DIR = hist;
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ anthropicApi: true }));
const H = 3600000;
const d0 = new Date(); d0.setHours(0, 0, 0, 0);
const day = (n) => { const d = new Date(d0); d.setDate(d.getDate() - n); return d.getTime(); };
const local = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
// billed through 06:00 of yesterday: day-3 and day-2 complete, yesterday half
const through = day(1) + 6 * H;
const row = (h, c) => ({ h, p: "messages_api", m: "claude-sonnet-5-5", nm: 0, k: "apikey_app", i: 1, o: 1, cr: 0, w5: 0, w1: 0, ws: 0, rq: 2, c });
fs.writeFileSync(path.join(home, "anthropic-api.json"), JSON.stringify({ v: 1, billedFrom: day(3), billedThrough: through, dataRefreshedAt: through,
  revisedAt: Date.now(), estFrom: through, estTo: Date.now(),
  billed: [row(day(3) + 10 * H, 1), row(day(2) + 10 * H, 2), row(day(1) + 2 * H, 4)],
  est: [{ h: day(1) + 8 * H, m: "claude-sonnet-5-5", k: "apikey_app", t: "standard", s: "standard", g: "", x: 0, i: 0, o: 1000000, cr: 0, w5: 0, w1: 0, ws: 0 }] }));
const S = require(path.join(root, "server.js"));
const { entries } = S.parseAll();
S.sealHistory(entries);
const cells = {};
for (const f of fs.readdirSync(hist)) {
  const j = JSON.parse(fs.readFileSync(path.join(hist, f), "utf8"));
  for (const ds of Object.keys(j)) for (const r of j[ds].rows) if (r.source === "anthropic-api") cells[ds] = r;
}
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
ok(cells[local(day(3))] && cells[local(day(3))].cost === 1 && cells[local(day(3))].messages === 2, "L: a fully billed day is sealed with its requests");
ok(cells[local(day(2))] && cells[local(day(2))].cost === 2, "L: the next fully billed day too");
ok(!cells[local(day(1))], "L: a half-billed day (with an estimate) is not sealed");
ok(!Object.values(cells).some((r) => r.est), "L: no estimate mark ever reaches the archive");
const est = entries.filter((e) => e.source === "anthropic-api" && e.estimate);
ok(est.length === 1 && Math.abs(est[0].cost - 10) < 1e-9, "L: the estimate entry is priced at list (Sonnet 5.5 1M out = $10)");
process.exit(fail);
' "$ROOT" "$(nativepath "$TMP/seal/home")" "$(nativepath "$TMP/seal/hist")" || FAIL=1

# ---- P: the archive yields to the store per DAY (in-process, three runs) ------------
# run 1 seals day-3 with anthropicApiIncludeClaudeCode on (a claude_code row
# included); run 2, with the flag back off and the sonnet figure revised DOWN
# (fewer requests than the archive), must count only the store's day-3 figure
# — not the archived Claude Code cell, not the archived bigger sonnet cell —
# while an archived day the store does not cover still counts; its seal then
# retires the archived Claude Code row.
mkdir -p "$TMP/arch/home" "$TMP/arch/hist"
cat > "$TMP/arch.js" <<'EOF'
const fs = require("fs"), path = require("path");
const [root, home, hist, run] = process.argv.slice(2);
process.env.PULSE_HOME = home; process.env.PULSE_HISTORY_DIR = hist;
const H = 3600000;
const d0 = new Date(); d0.setHours(0, 0, 0, 0);
const day = (n) => { const d = new Date(d0); d.setDate(d.getDate() - n); return d.getTime(); };
const local = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const row = (h, p, m, k, rq, c) => ({ h, p, m, nm: 0, k, i: 1, o: 1, cr: 0, w5: 0, w1: 0, ws: 0, rq, c });
const through = day(1);
const store = (sonnet) => ({ v: 1, billedFrom: day(5), billedThrough: through, dataRefreshedAt: through, revisedAt: Date.now(), estFrom: through, estTo: through,
  billed: [sonnet, row(day(3) + 11 * H, "claude_code", "claude-opus-5-5", "apikey_cc", 3, 5)], est: [] });
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const archive = () => { const out = {}; for (const f of fs.readdirSync(hist)) { const j = JSON.parse(fs.readFileSync(path.join(hist, f), "utf8"));
  for (const ds of Object.keys(j)) for (const r of j[ds].rows) if (r.source === "anthropic-api") (out[ds] || (out[ds] = {}))[r.model] = r; } return out; };
if (run === "1") {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ anthropicApi: true, anthropicApiIncludeClaudeCode: true }));
  fs.writeFileSync(path.join(home, "anthropic-api.json"), JSON.stringify(store(row(day(3) + 10 * H, "messages_api", "claude-sonnet-5-5", "apikey_app", 2, 1))));
  const S = require(path.join(root, "server.js"));
  S.sealHistory(S.parseAll().entries);
  const a = archive()[local(day(3))] || {};
  // An archived day the store never covered (before billedFrom): it must keep counting.
  const f = path.join(hist, local(day(20)).slice(0, 7) + ".json");
  const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  j[local(day(20))] = { rows: [{ source: "anthropic-api", model: "claude-sonnet-5-5", cost: 7, tokens: 2, messages: 1 }], sessions: 0 };
  fs.writeFileSync(f, JSON.stringify(j));
  ok(a["claude-opus-5-5"] && a["claude-opus-5-5"].cost === 5 && a["claude-sonnet-5-5"].cost === 1, "P: run 1 sealed day-3 with the Claude Code cell (flag on)");
} else {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ anthropicApi: true }));
  fs.writeFileSync(path.join(home, "anthropic-api.json"), JSON.stringify(store(row(day(3) + 10 * H, "messages_api", "claude-sonnet-5-5", "apikey_app", 1, 0.5))));
  const S = require(path.join(root, "server.js"));
  const cov = S.anthropicApiCoverage(Date.now());
  ok(cov && cov.first === local(day(5)) && cov.last === local(day(2)), "P: coverage = the fully billed local days (" + JSON.stringify(cov) + ")");
  const s = S.buildSummary(null);
  const l30 = s.periods.find((p) => p.key === "last30");
  const v = l30.bySource["anthropic-api"];
  ok(v && Math.abs(v.cost - 7.5) < 1e-9, "P: flag off + revised store: only the store's day-3 figure ($0.5) + the uncovered archived day ($7) count — got " + (v && v.cost));
  ok(Math.abs(s.totals.bySource["anthropic-api"].cost - 7.5) < 1e-9, "P: all-time agrees (" + s.totals.bySource["anthropic-api"].cost + ")");
  const d3 = l30.daily.find((d) => d.date === local(day(3)));
  ok(d3 && Math.abs((d3.bySource["anthropic-api"] || 0) - 0.5) < 1e-9, "P: day-3's API figure is the store's ($0.5), not the archive's");
  const a = archive();
  ok(!(a[local(day(3))] || {})["claude-opus-5-5"] && (a[local(day(3))] || {})["claude-sonnet-5-5"].cost === 0.5, "P: the re-seal retired the archived Claude Code cell and took the revised figure");
  ok(a[local(day(20))] && a[local(day(20))]["claude-sonnet-5-5"].cost === 7, "P: an archived day outside the store's coverage is kept");
}
process.exit(fail);
EOF
node "$TMP/arch.js" "$ROOT" "$(nativepath "$TMP/arch/home")" "$(nativepath "$TMP/arch/hist")" 1 || FAIL=1
node "$TMP/arch.js" "$ROOT" "$(nativepath "$TMP/arch/home")" "$(nativepath "$TMP/arch/hist")" 2 || FAIL=1

# ---- Q: unit checks (in-process) ------------------------------------------------------
mkdir -p "$TMP/unit/home" "$TMP/unit/hist"
node -e '
const fs = require("fs"), path = require("path");
const [root, home, hist] = process.argv.slice(1);
process.env.PULSE_HOME = home; process.env.PULSE_HISTORY_DIR = hist;
// A key, so the payload block is built — never sent: an in-process load is not the port owner, and the API points at a dead port.
process.env.PULSE_ANTHROPIC_ADMIN_API = "http://127.0.0.1:9";
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ anthropicApi: true, anthropicAdminKey: "sk-ant-admin01-UNIT-DO-NOT-LOG", anthropicApiExcludeKeys: ["apikey_cline"] }));
const H = 3600000, now = Date.now();
const d0 = new Date(); d0.setHours(0, 0, 0, 0);
const day = (n) => { const d = new Date(d0); d.setDate(d.getDate() - n); return d.getTime(); };
const row = (h, p, m, k, c) => ({ h, p, m, nm: 0, k, i: 1, o: 1, cr: 0, w5: 0, w1: 0, ws: 0, rq: 1, c });
const through = day(1) + 6 * H;
fs.writeFileSync(path.join(home, "anthropic-api.json"), JSON.stringify({ v: 1, billedFrom: day(9), billedThrough: through, dataRefreshedAt: through,
  revisedAt: now, estFrom: through + 10 * H, estTo: through + 12 * H, billed: [
    row(day(3) + H, "cc_security_autopatch", "claude-opus-5-5", "apikey_sec", 2),
    row(day(3) + 2 * H, "cc_something_new", "claude-opus-5-5", "apikey_x", 3),
    row(day(3) + 3 * H, "claude_code_web", "claude-opus-5-5", "apikey_cc", 4)], est: [] }));
const S = require(path.join(root, "server.js"));
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, x) => Math.abs(a - x) < 1e-9;
const base = { m: "claude-sonnet-5-5", k: "apikey_app", s: "standard", g: "", x: 0, i: 0, o: 1000000, cr: 0, w5: 0, w1: 0, ws: 1000 };
const std = S.aapiEstimateCost({ ...base, t: "standard" }, now), pri = S.aapiEstimateCost({ ...base, t: "priority" }, now);
const ws = S.aapiEstimateCost({ ...base, t: "standard", o: 0 }, now);
ok(ws > 0 && near(pri, ws) && std > pri, "Q: a Priority Tier estimate has no token cost, web search stays at the standard rate (" + pri + " vs " + std + ")");
ok(S.aapiCentsToUsd("9".repeat(400)) === 0 && S.aapiCentsToUsd("123.5") === 1.235, "Q: aapiCentsToUsd never returns Infinity");
ok(S.validAapiStore({ v: 1, billedThrough: now + 30 * H }).billedThrough === null, "Q: a stored billedThrough in the future is dropped");
const s = S.buildSummary(null), a = s.anthropicApi;
const l30 = s.periods.find((p) => p.key === "last30");
ok(l30.bySource["anthropic-api"] && near(l30.bySource["anthropic-api"].cost, 2), "Q: cc_security_autopatch (Claude Security, in no local log) is counted ($2)");
ok(near(a.excluded.billed.unattributed.cost, 3) && near(a.excluded.billed.claudeCode.cost, 4), "Q: an unknown cc_* is unattributed, claude_code* stays Claude Code — " + JSON.stringify(a.excluded.billed));
ok(a.gap && a.gap.from === through && a.gap.to === through + 10 * H, "Q: hours neither billed nor estimated are reported as gap (" + JSON.stringify(a.gap) + ")");
// compaction: rows older than 7 days merge across keys (an excluded key keeps its id); still too big → oldest days go, keptFrom set
const old = day(20) + 5 * H;
const big = { v: 1, billedFrom: day(30), billedThrough: through, billed: [], est: [] };
for (let i = 0; i < 50; i++) big.billed.push(row(old, "messages_api", "claude-sonnet-5-5", "apikey_" + i, 1));
big.billed.push(row(old, "messages_api", "claude-sonnet-5-5", "apikey_cline", 1));
big.billed.push(row(day(2), "messages_api", "claude-sonnet-5-5", "apikey_recent", 1));
const st1 = JSON.parse(JSON.stringify(big));
const j1 = S.compactAapiStore(st1, Buffer.byteLength(JSON.stringify(big)) - 1, now);
const merged = st1.billed.filter((r) => r.h === old && r.k === null);
ok(merged.length === 1 && merged[0].rq === 50 && near(merged[0].c, 50) && st1.billed.some((r) => r.k === "apikey_cline") && st1.billed.some((r) => r.k === "apikey_recent")
  && Buffer.byteLength(j1) < Buffer.byteLength(JSON.stringify(big)), "Q: an oversized store merges old rows across keys (an excluded key and recent rows keep theirs)");
const st2 = JSON.parse(JSON.stringify(big));
const cap2 = Buffer.byteLength(j1) - 1;
const j2 = S.compactAapiStore(st2, cap2, now);
ok(Buffer.byteLength(j2) <= cap2 && st2.keptFrom > old && st2.billed.every((r) => r.h >= st2.keptFrom), "Q: still too big → the oldest days go and keptFrom says where the rows start");
const rec = S.mergeDayRecord({ rows: [{ source: "anthropic-api", model: "x", cost: 5, tokens: 1, messages: 9 }, { source: "claude-code", model: "y", cost: 1, tokens: 1, messages: 1 }] },
  { rows: [{ source: "anthropic-api", model: "z", cost: 1, tokens: 1, messages: 1 }], sessions: 0 }, new Set(), true);
ok(rec.rows.length === 2 && !rec.rows.some((r) => r.model === "x"), "Q: mergeDayRecord on a covered day replaces the archived API rows");
process.exit(fail);
' "$ROOT" "$(nativepath "$TMP/unit/home")" "$(nativepath "$TMP/unit/hist")" || FAIL=1

# ---- M: refused while the live home IS ~/.pulse ---------------------------------------
mkdir -p "$HOME/.pulse"
echo '{"anthropicApi": true}' > "$HOME/.pulse/config.json"
PULSE_HOME="$(nativepath "$HOME/.pulse")" node "$ROOT/server.js" --port $PORT3 --no-open > "$TMP/server3.log" 2>&1 &
SRV="$SRV $!"
for _ in $(seq 1 100); do curl -s -o /dev/null "http://127.0.0.1:$PORT3/api/health" && break; sleep 0.1; done
code=$(curl -s -o "$TMP/r9.json" -w '%{http_code}' -X POST -H 'X-Pulse: 1' -H 'Content-Type: application/json' \
  "http://127.0.0.1:$PORT3/api/anthropic-api/key" -d "{\"key\":\"$KEY\"}")
[ "$code" = "409" ] && pass "M: the key route answers 409 on the legacy home" || fail "M: legacy home answered $code"
grep -q "DO-NOT-LOG" "$HOME/.pulse/config.json" && fail "M: the key was stored in ~/.pulse" || pass "M: no key stored in ~/.pulse"
curl -s "http://127.0.0.1:$PORT3/api/summary" > "$TMP/s9.json"
[ "$(J "$TMP/s9.json" 'j.anthropicApi.supported+"/"+j.anthropicApi.status')" = "false/unavailable" ] && pass "M: payload says unavailable, with a reason" \
  || fail "M: payload $(J "$TMP/s9.json" 'j.anthropicApi')"

[ $FAIL -eq 0 ] && echo "anthropic-api: all passed" || echo "anthropic-api: FAILURES"
exit $FAIL
