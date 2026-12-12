#!/bin/bash
# Anthropic API usage source (opt-in, Admin key) e2e, against
# test/mocks/mock-anthropic-admin.js — never the real api.anthropic.com.
#
#   A  off by default: no request at all; enable without a key = missing-key;
#      the routes need allowMutation.
#   B  the key: POST body only, never in the payload (any depth), the server
#      log, the store, an export or a URL; x-api-key + anthropic-version +
#      the analytics beta header; a User-Agent naming Burnglass; paging.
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

for v in $(compgen -e); do case $v in BURNGLASS_*) unset "$v" ;; esac; done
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
J "$TMP/m1.json" 'j.ua' | grep -q '^Burnglass/' && pass "B: User-Agent names Burnglass" || fail "B: UA $(J "$TMP/m1.json" 'j.ua')"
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
const ok = a.status==="stale" && /429/.test(a.error||"") && v && Math.abs(v.cost-41.135)<1e-6;
console.log((ok?"PASS":"FAIL")+"  I: 429 → stale, rows kept, error says 429 ("+a.status+": "+a.error+")"); process.exit(ok?0:1);' "$TMP/s5.json" || FAIL=1
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "I: no request during the 429 backoff" || fail "I: requests during the backoff"
curl -s "http://127.0.0.1:$MPORT/__mode?set=401" > /dev/null
post "$B/api/anthropic-api/enable" > "$TMP/r6.json"
curl -s "http://127.0.0.1:$MPORT/__reset" > /dev/null
summary "$TMP/s6.json"; summary "$TMP/s6.json"; summary "$TMP/s6.json"
[ "$(J "$TMP/s6.json" 'j.anthropicApi.status')" = "expired" ] && pass "I: 401 → expired" || fail "I: 401 status $(J "$TMP/s6.json" 'j.anthropicApi')"
[ "$(mstats | node -pe 'JSON.parse(require("fs").readFileSync(0)).total')" = "0" ] && pass "I: a rejected key is not retried" || fail "I: rejected key retried"
J "$TMP/s6.json" 'j.anthropicApi.error' | grep -q 'not retry' && pass "I: the error says it won't retry" || fail "I: error text $(J "$TMP/s6.json" 'j.anthropicApi.error')"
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
