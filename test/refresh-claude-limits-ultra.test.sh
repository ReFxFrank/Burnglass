#!/bin/bash
# v2.5.0 refresh — Claude limits + the Ultra plan.
#   A  A verified Ultra account (the renamed Max 20x) has NO 5-hour window: the
#      endpoint's five_hour is null/absent. meters.noFiveHour, currentBlock.noLimit,
#      /api/statusline block.noLimit + meters.claudeNoFiveHour, no "5h" segment in
#      --statusline, a "no 5-hour limit" row in --summary. Usage credits
#      (`extra_usage`) are spend, not a window: no row, no alert, never cached.
#   B  Status-line readings: weekly alone is "fresh" on such an account (the
#      endpoint cadence stretches), but not on a Pro/Max account (it still needs
#      its 5-hour row); observed.freshKeys names the fresh windows.
#   C  limits[]: kind session / weekly_all only stand in for a MISSING top-level
#      window; other kinds render as their own row (hidden at 0% with no reset);
#      scope names lose bidi/control characters. A five_hour at 0% with no reset
#      is still a window.
#   D  The noFiveHour verdict survives a restart via meters-cache.json — strictly
#      a boolean; a rolled five_hour row never implies it; an old extra_usage row
#      is refused on restore.
#   E  Status-line readings tagged {sid, api}: a NEW reading (api moved) replaces
#      the value even when lower (a limit refill), a redraw never moves it, a
#      first-seen session or an untagged POST can only raise it, a fetch newer
#      than the reading wins, a new reading newer than the fetch wins. The status
#      line sends a 16-hex sha256 tag, never the session id.
#   F  --statusline: the gateway spend_limit segment (USD / % / >100 / expired /
#      hostile period) and no "5h" for a no-limit block (formatStatusline).
#   G  Plan value: Claude fast mode (paid from usage credits) is shown apart —
#      fastCredits30 / months[].fastCredits — and Codex Fast is not part of it.
#   H  --mode-hook: $CLAUDE_EFFORT over $CLAUDE_CODE_EFFORT_LEVEL, a named
#      non-level (auto) records nothing, a settings file with modelSettings
#      disables the top-level effortLevel fallback, old "auto" sidecar lines heal;
#      the `ultracode: true` settings key flags ULTRA from a session's START
#      (managed > local > project > user, managed-settings.d, disableWorkflows,
#      CLAUDE_CODE_DISABLE_WORKFLOWS, no-xhigh models), and later snapshots don't
#      end it — only a transcript toggle does.
#   I  The tray script: the weekly % drives the icon when there is no 5-hour
#      value (run under PowerShell when available, else SKIP) + source checks.
#   J  The strip: MeterScale.TaskbarUsage (cut from strip/Program.cs, compiled
#      with the .NET SDK, else SKIP) never prints a weekly % in the 5-hour slot.
# Owns ports 5111-5115 and fails fast if one is busy. Fixture homes only:
# pinned PULSE_HOME + every agent dir, mock endpoints on 127.0.0.1, no real
# credentials, nothing sent to port 4747.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
MOCKP=5111; P1=5112; P2=5113; P3=5114; CAPP=5115
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT
FAIL=0
ok() { if [ "$1" = 1 ]; then echo "PASS  $2"; else echo "FAIL  $2"; FAIL=1; fi; }
skip() { echo "SKIP  $*"; }

case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WIN=1 ;; *) WIN=0 ;; esac
native() { if [ "$WIN" = 1 ]; then cygpath -w "$1"; else printf '%s\n' "$1"; fi; }

# ---- containment: a fake profile, no inherited overrides --------------------------
# Node reads USERPROFILE (not HOME) on Windows; inherited BURNGLASS_* would win
# over the PULSE_* spellings below (envv), and Claude Code's own Bash tool
# exports CLAUDE_EFFORT, which the hook reads.
FH=$TMP/profile
mkdir -p "$FH/AppData/Roaming" "$FH/AppData/Local"
export HOME="$FH"
if [ "$WIN" = 1 ]; then
  USERPROFILE=$(cygpath -w "$FH"); APPDATA=$(cygpath -w "$FH/AppData/Roaming"); LOCALAPPDATA=$(cygpath -w "$FH/AppData/Local")
  export USERPROFILE APPDATA LOCALAPPDATA
fi
for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p; s/^\(PULSE_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
unset CLAUDE_EFFORT CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_DISABLE_WORKFLOWS CLAUDE_CONFIG_DIR CODEX_HOME \
  GEMINI_CLI_HOME CONTINUE_GLOBAL_DIR NO_COLOR PORT 2>/dev/null
HD=$(node -p "require('os').homedir()")
if [ "$(node -p "require('path').resolve(process.argv[1])" "$HD")" != "$(node -p "require('path').resolve(process.argv[1])" "$(native "$FH")")" ]; then
  echo "FAIL  the fake profile does not hold (os.homedir() = $HD) - refusing to run"; exit 1
fi
for p in $MOCKP $P1 $P2 $P3 $CAPP; do
  if curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$p/"; then echo "FAIL  port $p is busy"; exit 1; fi
done

# ---- fixtures ------------------------------------------------------------------------
CL=$TMP/claude; CX=$TMP/codex; PH=$TMP/home; NONE=$TMP/none
mkdir -p "$CL/projects/demo" "$CX/sessions/2026/12/11" "$PH" "$NONE"
echo '{"claudeAiOauth":{"accessToken":"sk-test-oauth-token","expiresAt":9999999999999}}' > "$CL/.credentials.json"
echo '{"accountMeters": true, "planCost": 200, "planLabel": "Ultra"}' > "$PH/config.json"
node - "$CL" "$CX" <<'JS'
const fs = require('fs');
const [CL, CX] = process.argv.slice(2);
const now = Date.now();
const mid = new Date(); mid.setHours(0, 0, 0, 0);
// Inside today AND inside the current 5 hours (clamped to midnight, never future).
const ts = (min) => new Date(Math.max(now - min * 60e3, mid.getTime())).toISOString();
const E = (t, id, model, usage) => ({ type: 'assistant', timestamp: t, sessionId: 's1', requestId: 'r' + id, cwd: '/p',
  message: { id: 'm' + id, model, usage } });
fs.writeFileSync(CL + '/projects/demo/s1.jsonl', [
  E(ts(50), 1, 'claude-opus-5', { input_tokens: 1000, output_tokens: 1000 }),
  // Claude fast mode: a subscription pays this from usage credits.
  E(ts(40), 2, 'claude-opus-5', { input_tokens: 0, output_tokens: 100000, speed: 'fast' }),
].map(JSON.stringify).join('\n') + '\n');
// A Codex Fast (priority) turn: it counts against the ChatGPT plan, not usage credits.
const t = now - 30 * 60e3, iso = (ms) => new Date(Math.max(ms, mid.getTime())).toISOString();
const u = { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100000, total_tokens: 101000 };
fs.writeFileSync(CX + '/sessions/2026/12/11/rollout-fast.jsonl', [
  { timestamp: iso(t - 60e3), type: 'session_meta', payload: { session_id: 'cx-fast', cwd: '/p' } },
  { timestamp: iso(t - 10e3), type: 'event_msg', payload: { type: 'thread_settings_applied',
    thread_settings: { model: 'gpt-6-sol', model_provider_id: 'openai', service_tier: 'priority' } } },
  { timestamp: iso(t), type: 'turn_context', payload: { turn_id: 'cx-t0', model: 'gpt-6-sol' } },
  { timestamp: iso(t + 30e3), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: u, total_token_usage: u } } },
].map(JSON.stringify).join('\n') + '\n');
JS

# Mock Anthropic usage endpoint (localhost only). Modes:
#   ultra      verified Ultra: five_hour null, weekly 40 + Fable 10, usage credits at 92%
#   ok         Pro/Max: five_hour 12, weekly 61, usage credits, limits[] session 99 /
#              weekly_all 98 (must NOT replace the top-level readings), monthly_test 5
#              (an unknown kind → its own row), idle_test 0 (hidden), a malformed kind,
#              a Fable row whose name carries a bidi override
#   limitsonly no top-level windows: limits[] session 23 + weekly_all 47 stand in
#   zero5h     five_hour 0% with no reset (an idle Pro window) + weekly 5
#   500        server error
cat > "$TMP/mock.js" <<'JS'
const http = require('http');
const PORT = +process.argv[2];
let mode = 'ultra', hits = 0;
const H = 3600e3, D = 86400e3;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const credits = { is_enabled: true, monthly_limit: 5000, used_credits: 4600, utilization: 92, currency: 'USD' };
function body() {
  if (mode === 'ultra') return { five_hour: null, seven_day: { utilization: 40, resets_at: iso(3 * D) }, extra_usage: credits,
    limits: [{ kind: 'weekly_scoped', group: 'weekly', percent: 10, resets_at: iso(3 * D), scope: { model: { display_name: 'Fable' } } }] };
  if (mode === 'ok') return { five_hour: { utilization: 12, resets_at: iso(2 * H) }, seven_day: { utilization: 61, resets_at: iso(3 * D) },
    extra_usage: credits, limits: [
      { kind: 'session', group: 'session', percent: 99, resets_at: iso(2 * H), severity: 'critical', is_active: true },
      { kind: 'weekly_all', group: 'weekly', percent: 98, resets_at: iso(3 * D), severity: 'critical', is_active: false },
      { kind: 'monthly_test', group: 'monthly', percent: 5, resets_at: iso(20 * D), severity: 'normal', is_active: false },
      { kind: 'idle_test', group: 'x', percent: 0, resets_at: null },
      { kind: 'Bad Kind!', group: 'x', percent: 50, resets_at: null },
      { kind: 'weekly_scoped', group: 'weekly', percent: 10, resets_at: iso(3 * D), scope: { model: { display_name: 'Fa\u202eble' } } },
    ] };
  if (mode === 'limitsonly') return { five_hour: null, limits: [
    { kind: 'session', group: 'session', percent: 23, resets_at: iso(2 * H) },
    { kind: 'weekly_all', group: 'weekly', percent: 47, resets_at: iso(3 * D) }] };
  if (mode === 'zero5h') return { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 5, resets_at: iso(3 * D) } };
  return null;
}
http.createServer((q, s) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/count') { s.writeHead(200, { 'Content-Type': 'application/json' }); return s.end(JSON.stringify({ hits })); }
  if (u.pathname === '/mode') { mode = u.searchParams.get('m') || 'ultra'; s.writeHead(200); return s.end(mode); }
  if (u.pathname === '/usage') {
    hits++;
    if ((q.headers.authorization || '') !== 'Bearer sk-test-oauth-token') { s.writeHead(401); return s.end('{}'); }
    const b = body();
    if (!b) { s.writeHead(500); return s.end('{}'); }
    s.writeHead(200, { 'Content-Type': 'application/json' });
    return s.end(JSON.stringify(b));
  }
  s.writeHead(404); s.end();
}).listen(PORT, '127.0.0.1');
JS
node "$TMP/mock.js" $MOCKP >/dev/null 2>&1 & PIDS+=($!)
for _ in $(seq 1 30); do curl -s -o /dev/null "http://127.0.0.1:$MOCKP/count" && break; sleep 0.1; done
mode() { curl -s "http://127.0.0.1:$MOCKP/mode?m=$1" >/dev/null; }
hits() { curl -s "http://127.0.0.1:$MOCKP/count" | node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(0,"utf8")).hits))'; }

AGENTS=(CLAUDE_DIR="$CL" CODEX_DIR="$CX" GEMINI_DIR="$NONE/gemini" ANTIGRAVITY_DIR="$NONE/ag" CONTINUE_DIR="$NONE/continue"
  CLINE_DIR="$NONE/cline" ROO_DIR="$NONE/roo")
COMMON=(PULSE_METERS_API="http://127.0.0.1:$MOCKP/usage" PULSE_CODEX_USAGE_API="http://127.0.0.1:$MOCKP/no-codex"
  PULSE_SUMMARY_MEMO_MS=0 PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_LIVE_STATE_MEMO_MS=0
  PULSE_STARTUP_STUB="$TMP/startup.json" PULSE_MODES_FILE="$TMP/server-modes.jsonl")
start_srv() { # start_srv <port> <home> [VAR=value...]
  local port=$1 home=$2; shift 2
  # exec in a subshell: $! is node itself (an `env` in between would leave
  # node.exe running after `kill` on Windows — $! would be the MSYS env).
  ( export PULSE_HOME="$home" "${AGENTS[@]}" "${COMMON[@]}" "$@"
    exec node "$ROOT/server.js" --port "$port" --no-update-check >>"$TMP/srv-$port.log" 2>&1 ) &
  SRVPID=$!; PIDS+=($SRVPID)
  for _ in $(seq 1 80); do curl -s -o /dev/null "http://127.0.0.1:$port/api/health" && return 0; sleep 0.1; done
  echo "FAIL  server on $port did not start"; cat "$TMP/srv-$port.log"; exit 1
}
stop_srv() { # stop_srv <pid> <port>: and wait until the port answers no more
  kill "$1" 2>/dev/null; wait "$1" 2>/dev/null
  for _ in $(seq 1 30); do curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$2/api/health" || return 0; sleep 0.2; done
}
sum() { curl -s "http://127.0.0.1:$1/api/summary" > "$TMP/$2.json"; }
sl() { curl -s "http://127.0.0.1:$1/api/statusline" > "$TMP/$2.json"; }
# jv <name> <expr>: s = the JSON file, m = s.meters, B(key) = that bucket, P(key) = that period
jv() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const m=s.meters||{}; const B=(k)=>(m.buckets||[]).find(b=>b.key===k); const P=(k)=>(s.periods||[]).find(p=>p.key===k); let v; try{v=eval(process.argv[2])}catch(e){v="ERR:"+e.message} process.stdout.write(typeof v==="string"?v:JSON.stringify(v))' "$TMP/$1.json" "$2"; }
waitfor() { # waitfor <port> <name> <expr>: poll the summary until expr is true (5 s)
  for _ in $(seq 1 50); do sum "$1" "$2"; [ "$(jv "$2" "$3")" = true ] && return 0; sleep 0.1; done; return 1
}
statusline() { # statusline <port> <stdin json>: the real --statusline against that server's port
  echo "$2" | env PULSE_HOME="$TMP/sl-home" "${AGENTS[@]}" PORT="$1" NO_COLOR=1 node "$ROOT/server.js" --statusline
}
mkdir -p "$TMP/sl-home"

# =====================================================================================
echo "--- A: a verified Ultra account (no 5-hour window)"
start_srv $P1 "$PH" PULSE_METERS_CACHE_MS=1500
S1=$SRVPID
sum $P1 a0
waitfor $P1 a 'm.status==="ok" && m.lastGoodAt>0' || true
ok "$([ "$(jv a 'm.noFiveHour')" = true ] && echo 1)" "A: meters.noFiveHour (got $(jv a 'm.noFiveHour'))"
ok "$([ "$(jv a '!B("five_hour") && B("seven_day").pct===40 && B("model_scoped:fable").pct===10')" = true ] && echo 1)" \
  "A: weekly 40 + Fable 10, no 5-hour row ($(jv a 'm.buckets.map(b=>b.key).join()'))"
ok "$([ "$(jv a '!m.buckets.some(b=>b.key.includes("extra")||b.label.toLowerCase().includes("extra usage")) && !(s.alerts||[]).some(a=>String(a.key).includes("extra_usage"))')" = true ] && echo 1)" \
  "A: usage credits (extra_usage at 92%) make no meter row and no limit alert"
ok "$([ "$(jv a 's.currentBlock && s.currentBlock.official===false && s.currentBlock.noLimit===true')" = true ] && echo 1)" \
  "A: the 5-hour block is local only and flagged noLimit ($(jv a 'JSON.stringify(s.currentBlock && {o:s.currentBlock.official,n:s.currentBlock.noLimit})'))"
sl $P1 asl
ok "$([ "$(jv asl 's.block && s.block.noLimit===true && s.meters.claudeNoFiveHour===true && s.meters.claudeWeekly===40 && !("claudeFiveHour" in s.meters)')" = true ] && echo 1)" \
  "A: /api/statusline: block.noLimit, meters.claudeNoFiveHour, weekly 40, no claudeFiveHour ($(jv asl 'JSON.stringify({b:s.block,m:s.meters})'))"
OUT=$(statusline $P1 '{"model":{"display_name":"Opus 5.5"}}')
ok "$(echo "$OUT" | grep -q 'today' && ! echo "$OUT" | grep -q '5h ' && echo "$OUT" | grep -q 'wk 40%' && echo 1)" "A: --statusline drops the 5h segment ($OUT)"
SUMOUT=$(env PULSE_HOME="$PH" "${AGENTS[@]}" PORT=$P1 NO_COLOR=1 node "$ROOT/server.js" --summary 2>/dev/null)
ok "$(echo "$SUMOUT" | grep -q 'no 5-hour limit on this account' && echo 1)" "A: --summary says there is no 5-hour limit"
CACHE=$PH/meters-cache.json
ok "$(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(c.noFiveHour===true && !c.buckets.some(b=>b.key==="extra_usage") ? "1" : "0")' "$CACHE" 2>/dev/null)" \
  "A: meters-cache.json carries noFiveHour, never an extra_usage row"

# =====================================================================================
echo "--- G: plan value vs Claude fast mode (usage credits)"
ok "$([ "$(jv a 'P("last30").speedSpend.fastAnthropic.cost>0 && Math.abs(s.planValue.fastCredits30-P("last30").speedSpend.fastAnthropic.cost)<1e-9')" = true ] && echo 1)" \
  "G: planValue.fastCredits30 = last30 speedSpend.fastAnthropic ($(jv a 's.planValue.fastCredits30'))"
ok "$([ "$(jv a 'P("last30").speedSpend.fast.cost > P("last30").speedSpend.fastAnthropic.cost + 1e-9 && P("last30").speedSpend.fastAnthropic.messages===1')" = true ] && echo 1)" \
  "G: Codex Fast is in speedSpend.fast but not in the Claude usage-credit part ($(jv a 'JSON.stringify(P("last30").speedSpend)'))"
ok "$([ "$(jv a 'Math.abs(s.planValue.spend30-P("last30").cost)<1e-9')" = true ] && echo 1)" "G: spend30 still equals the last30 cost (shown apart, not subtracted)"
CURM=$(node -e 'const d=new Date(); process.stdout.write(d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0"))')
ok "$([ "$(jv a "(s.planValue.months.find(x=>x.key===\"$CURM\")||{}).fastCredits>0 && s.planValue.months.every(x=>typeof x.fastCredits===\"number\")")" = true ] && echo 1)" \
  "G: months[].fastCredits (current month > 0)"
ok "$(echo "$SUMOUT" | grep -q 'Claude fast mode, billed to usage credits' && echo 1)" "G: --summary's plan row names the fast-mode part"

# =====================================================================================
echo "--- B: status-line freshness = every window the account has"
statusline $P1 '{"rate_limits":{"seven_day":{"used_percentage":41,"resets_at":'$(( $(date +%s) + 3 * 86400 ))'}}}' >/dev/null
sleep 0.2; sum $P1 b0
ok "$([ "$(jv b0 'm.observed.fresh===true && m.observed.freshKeys.join()==="seven_day"')" = true ] && echo 1)" \
  "B: Ultra + a weekly reading alone = fresh, freshKeys [seven_day] ($(jv b0 'JSON.stringify(m.observed)'))"
H0=$(hits); sleep 2.2; sum $P1 b1; sleep 0.4; sum $P1 b2
ok "$([ "$(hits)" = "$H0" ] && echo 1)" "B: Ultra: no endpoint request past the 1.5 s cadence while the weekly reading is fresh ($H0 -> $(hits))"
mode ok
curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$P1/api/meters/recheck" > "$TMP/b3r.json"
statusline $P1 '{"rate_limits":{"seven_day":{"used_percentage":62,"resets_at":'$(( $(date +%s) + 3 * 86400 ))'}}}' >/dev/null
sleep 0.2; sum $P1 b3
ok "$([ "$(jv b3 'm.noFiveHour===false && m.observed.fresh===false')" = true ] && echo 1)" \
  "B: Pro/Max (a five_hour bucket) + a weekly reading alone = not fresh ($(jv b3 'JSON.stringify({n:m.noFiveHour,o:m.observed})'))"
H1=$(hits); sleep 2.2; sum $P1 b4; sleep 0.4; sum $P1 b5
ok "$([ "$(hits)" -gt "$H1" ] && echo 1)" "B: ...so the endpoint keeps its normal cadence ($H1 -> $(hits))"
sl $P1 bsl
ok "$([ "$(jv bsl '!s.block || s.block.noLimit===false')" = true ] && [ "$(jv bsl '!s.meters.claudeNoFiveHour')" = true ] && echo 1)" \
  "B: Pro/Max: the block and the tray feed lose the no-limit flags"
OUT=$(statusline $P1 '{"model":{"display_name":"Opus"}}')
ok "$(echo "$OUT" | grep -q '5h \$' && echo 1)" "B: Pro/Max: --statusline shows its 5h segment again ($OUT)"

# =====================================================================================
echo "--- C: limits[] kinds"
sum $P1 c
ok "$([ "$(jv c 'B("five_hour").pct===12 && B("seven_day").pct!==98 && m.buckets.filter(b=>b.key==="five_hour"||b.key==="seven_day").length===2')" = true ] && echo 1)" \
  "C: session 99 / weekly_all 98 do not replace or duplicate the top-level windows ($(jv c 'JSON.stringify([B("five_hour").pct,B("seven_day").pct])'))"
ok "$([ "$(jv c 'B("limit:monthly_test") && B("limit:monthly_test").pct===5 && B("limit:monthly_test").label==="Claude · monthly test"')" = true ] && echo 1)" \
  "C: an unknown kind renders as its own row ($(jv c 'JSON.stringify(B("limit:monthly_test"))'))"
ok "$([ "$(jv c '!m.buckets.some(b=>(b.key+b.label).toLowerCase().includes("idle")||(b.key+b.label).toLowerCase().includes("bad"))')" = true ] && echo 1)" \
  "C: a 0% row with no reset and a malformed kind stay hidden"
ok "$([ "$(jv c 'B("model_scoped:fable") && B("model_scoped:fable").label==="Claude · weekly · Fable"')" = true ] && echo 1)" \
  "C: bidi characters are stripped from scope names ($(jv c 'JSON.stringify(m.buckets.map(b=>b.key))'))"
ok "$([ "$(jv c 'm.buckets[0].key==="five_hour" && m.buckets[1].key==="seven_day" && !m.buckets.some(b=>b.key==="extra_usage")')" = true ] && echo 1)" \
  "C: order 5h, weekly, then the rest; usage credits refused in this shape too"
mode limitsonly
curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$P1/api/meters/recheck" > "$TMP/c2.json"
ok "$([ "$(jv c2 'B("five_hour").pct===23 && B("five_hour").label==="Claude · 5-hour session" && B("seven_day").pct===47 && m.buckets[0].key==="five_hour" && m.buckets[1].key==="seven_day" && m.noFiveHour===false')" = true ] && echo 1)" \
  "C: with no top-level windows, session / weekly_all stand in ($(jv c2 'JSON.stringify(m.buckets.map(b=>[b.key,b.pct]))'))"
mode zero5h
curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$P1/api/meters/recheck" > "$TMP/c3.json"
ok "$([ "$(jv c3 'B("five_hour") && B("five_hour").pct===0 && m.noFiveHour===false')" = true ] && echo 1)" \
  "C: a five_hour at 0% with no reset is a window (idle Pro), not 'no limit'"
stop_srv $S1 $P1

# =====================================================================================
echo "--- D: the verdict across a restart"
mode ultra
H2=$TMP/home2; mkdir -p "$H2"; cp "$PH/config.json" "$H2/"
start_srv $P2 "$H2" PULSE_METERS_CACHE_MS=600000
waitfor $P2 d0 'm.status==="ok" && m.noFiveHour===true' || true
ok "$([ "$(jv d0 'm.noFiveHour')" = true ] && echo 1)" "D: (fetched: noFiveHour)"
stop_srv $SRVPID $P2
mode 500
start_srv $P2 "$H2" PULSE_METERS_CACHE_MS=600000
sum $P2 d1
ok "$([ "$(jv d1 'm.noFiveHour===true && m.status==="ok" && !B("five_hour")')" = true ] && echo 1)" \
  "D: restart: restored from meters-cache.json, still no 5-hour limit ($(jv d1 'JSON.stringify({n:m.noFiveHour,s:m.status})'))"
stop_srv $SRVPID $P2
NOW=$(node -p 'Date.now()')
# A rolled five_hour row (dropped on restore) + a non-boolean verdict: no "no limit".
printf '{"v":1,"fetchedAt":%s,"buckets":[{"key":"five_hour","label":"x","pct":80,"resetsAt":%s},{"key":"seven_day","label":"x","pct":30,"resetsAt":%s},{"key":"extra_usage","label":"Claude · extra usage","pct":92,"resetsAt":null}],"noFiveHour":"true"}' \
  $((NOW - 60000)) $((NOW - 1000)) $((NOW + 86400000)) > "$H2/meters-cache.json"
start_srv $P2 "$H2" PULSE_METERS_CACHE_MS=600000
sum $P2 d2
ok "$([ "$(jv d2 'm.noFiveHour===false && !B("five_hour") && B("seven_day") && !B("extra_usage")')" = true ] && echo 1)" \
  "D: a rolled five_hour never implies 'no limit', a string verdict is ignored, an old extra_usage row is refused ($(jv d2 'JSON.stringify({n:m.noFiveHour,k:m.buckets.map(b=>b.key)})'))"
stop_srv $SRVPID $P2

# =====================================================================================
echo "--- E: new readings vs redraws (status-line tags)"
mode ok
H3=$TMP/home3; mkdir -p "$H3"; echo '{"accountMeters": true}' > "$H3/config.json"
start_srv $P3 "$H3" PULSE_METERS_CACHE_MS=600000 PULSE_METER_OBS_FRESH_MS=1500
waitfor $P3 e0 'm.status==="ok" && B("five_hour") && B("five_hour").pct===12' || true
R5=$(jv e0 'Math.round(B("five_hour").resetsAt/1000)')
obs() { # obs <sid|-> <api> <pct>
  local tag=''
  [ "$1" != - ] && tag=",\"sid\":\"$1\",\"api\":$2"
  curl -s -X POST -H 'X-Pulse: 1' -H 'Content-Type: application/json' \
    -d "{\"five_hour\":{\"used_percentage\":$3,\"resets_at\":$R5}$tag}" "http://127.0.0.1:$P3/api/meters/observe" >/dev/null
}
fh() { sum $P3 "$1"; jv "$1" 'B("five_hour").pct'; }
S1ID=aaaaaaaaaaaaaaaa; S2ID=bbbbbbbbbbbbbbbb; S3ID=cccccccccccccccc
obs $S2ID 7 50; obs $S1ID 100 50; obs $S1ID 200 50
obs $S1ID 300 3
ok "$([ "$(fh e1)" = 3 ] && [ "$(jv e1 'B("five_hour").source')" = statusline ] && echo 1)" "E1: a new reading (api moved) replaces 50 with 3 at once — a limit refill (got $(jv e1 'B("five_hour").pct'))"
for _ in 1 2 3 4 5 6; do obs $S2ID 7 50; sleep 0.5; done
ok "$([ "$(fh e2)" = 3 ] && echo 1)" "E2: another session redrawing its old 50 (api unchanged) never moves it (got $(jv e2 'B("five_hour").pct'))"
obs - 0 2
ok "$([ "$(fh e2b)" = 3 ] && echo 1)" "E2: an untagged (older) status line cannot lower a new reading"
obs $S1ID 400 55; obs $S3ID 9 30
for _ in 1 2 3 4 5 6 7; do obs $S3ID 9 30; sleep 0.5; done
ok "$([ "$(fh e3)" = 55 ] && echo 1)" "E3: a first-seen session's lower 30, redrawn past the freshness window, never replaces 55 (got $(jv e3 'B("five_hour").pct'))"
curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$P3/api/meters/recheck" >/dev/null
obs $S3ID 9 30
ok "$([ "$(fh e4)" = 12 ] && [ "$(jv e4 'B("five_hour").source||null')" = null ] && echo 1)" "E4: a fetch newer than the reading wins over later redraws (got $(jv e4 'JSON.stringify(B("five_hour"))'))"
obs $S1ID 500 8
ok "$([ "$(fh e5)" = 8 ] && echo 1)" "E5: a new reading newer than the fetch wins, lower or not (got $(jv e5 'B("five_hour").pct'))"
stop_srv $SRVPID $P3
# The status line's POST body: a 16-hex sha256 tag + the api counter, never the id.
cat > "$TMP/cap.js" <<'JS'
const http = require('http'), fs = require('fs');
http.createServer((q, s) => {
  let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => {
    if (q.method === 'POST') fs.writeFileSync(process.argv[3], b);
    s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(q.method === 'POST' ? '{"ok":true}' : '{}');
  });
}).listen(+process.argv[2], '127.0.0.1');
JS
node "$TMP/cap.js" $CAPP "$TMP/posted.json" & PIDS+=($!)
for _ in $(seq 1 30); do curl -s -o /dev/null "http://127.0.0.1:$CAPP/" && break; sleep 0.1; done
SID='sess-RAW-ID-1234'
statusline $CAPP '{"session_id":"'$SID'","cost":{"total_api_duration_ms":4321},"rate_limits":{"five_hour":{"used_percentage":10,"resets_at":'$(( $(date +%s) + 3600 ))'}}}' >/dev/null
EXP=$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0,16))' "$SID")
ok "$(node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(b.sid===process.argv[2] && b.api===4321 && !JSON.stringify(b).includes("RAW") ? "1" : "0")' "$TMP/posted.json" "$EXP" 2>/dev/null)" \
  "E6: --statusline posts sid = sha256(session_id)[:16] + api, never the raw id ($(cat "$TMP/posted.json" 2>/dev/null))"

# =====================================================================================
echo "--- F: formatStatusline (spend_limit, no-limit block)"
FUT=$(( $(date +%s) + 86400 )); PAST=$(( $(date +%s) - 60 ))
fmt() { env PULSE_HOME="$TMP/sl-home" "${AGENTS[@]}" NO_COLOR=1 node -e '
const s = require(process.argv[1]);
process.stdout.write(s.formatStatusline(JSON.parse(process.argv[2]), JSON.parse(process.argv[3])));' "$ROOT/server.js" "$1" "${2:-null}"; }
O=$(fmt '{"rate_limits":{"spend_limit":{"used_percentage":62.8,"resets_at":'$FUT',"used_usd":314.12,"limit_usd":500,"period":"monthly"}}}')
ok "$(echo "$O" | grep -q 'spend \$314/\$500 month' && echo 1)" "F: gateway spend limit with dollars ($O)"
O=$(fmt '{"rate_limits":{"spend_limit":{"used_percentage":62.8,"resets_at":'$FUT'}}}')
ok "$(echo "$O" | grep -q 'spend 63%' && echo 1)" "F: ...without the dollar fields: the % ($O)"
O=$(fmt '{"rate_limits":{"spend_limit":{"used_percentage":112,"resets_at":'$FUT'}}}')
ok "$(echo "$O" | grep -q 'spend 112%' && echo 1)" "F: ...over the limit stays above 100 ($O)"
O=$(fmt '{"rate_limits":{"spend_limit":{"used_percentage":50,"resets_at":'$PAST'}}}')
ok "$(echo "$O" | grep -q 'spend' && echo 0 || echo 1)" "F: ...an expired period prints nothing ($O)"
O=$(fmt '{"rate_limits":{"spend_limit":{"used_percentage":10,"resets_at":'$FUT',"used_usd":1,"limit_usd":5,"period":"constructor"}}}')
ok "$(echo "$O" | grep -q 'spend \$1.00/\$5.00' && ! echo "$O" | grep -qi 'function\|constructor\|month' && echo 1)" "F: ...an unknown period is never printed ($O)"
O=$(fmt '{"rate_limits":{"spend_limit":{"used_percentage":10,"resets_at":'$FUT',"used_usd":1,"limit_usd":5,"period":"\u001b[31mevil"}}}')
ok "$(printf '%s' "$O" | grep -q $'\x1b' && echo 0 || echo 1)" "F: ...nor escape sequences from stdin"
NOWMS=$(node -p 'Date.now()')
O=$(fmt '{}' '{"today":{"cost":1},"block":{"cost":2,"endsAt":'$((NOWMS + 3600000))',"official":false,"noLimit":true}}')
ok "$(echo "$O" | grep -q '5h' && echo 0 || echo 1)" "F: a no-limit block prints no 5h ($O)"
O=$(fmt '{}' '{"today":{"cost":1},"block":{"cost":2,"endsAt":'$((NOWMS + 3600000))',"official":false}}')
ok "$(echo "$O" | grep -q '5h \$2.00' && echo 1)" "F: a normal block still does ($O)"

# =====================================================================================
echo "--- H: --mode-hook effort + ultracode"
HC=$TMP/hookclaude; PROJ=$TMP/proj; MAN=$TMP/managed/managed-settings.json
mkdir -p "$HC" "$PROJ/.claude" "$TMP/managed"
HENV=(PULSE_HOME="$TMP/hookhome" CLAUDE_DIR="$HC" PULSE_MODES_FILE="$TMP/modes.jsonl" PULSE_CLAUDE_MANAGED_SETTINGS="$MAN")
hook() { # hook <stdin json> [VAR=value...]
  local input=$1; shift
  echo "$input" | env "${HENV[@]}" "$@" node "$ROOT/server.js" --mode-hook
}
lastline() { tail -n 1 "$TMP/modes.jsonl" 2>/dev/null; }
nlines() { if [ -f "$TMP/modes.jsonl" ]; then wc -l < "$TMP/modes.jsonl" | tr -d ' '; else echo 0; fi; }
N0=$(nlines); hook '{"session_id":"h1","hook_event_name":"UserPromptSubmit"}' CLAUDE_CODE_EFFORT_LEVEL=auto
ok "$([ "$(nlines)" = "$N0" ] && echo 1)" "H: CLAUDE_CODE_EFFORT_LEVEL=auto records nothing (no 'auto' chip)"
hook '{"session_id":"h2","hook_event_name":"UserPromptSubmit"}' CLAUDE_EFFORT=high CLAUDE_CODE_EFFORT_LEVEL=max
ok "$(lastline | grep -q '"sessionId":"h2".*"effort":"high"' && echo 1)" "H: the resolved \$CLAUDE_EFFORT wins over the raw request ($(lastline))"
echo '{"effortLevel":"xhigh","modelSettings":{"claude-opus-5-5":{"effortLevel":"high"}}}' > "$HC/settings.json"
N0=$(nlines); hook '{"session_id":"h3","hook_event_name":"UserPromptSubmit"}'
ok "$([ "$(nlines)" = "$N0" ] && echo 1)" "H: with modelSettings (2.1.251+) the stale top-level effortLevel is not recorded"
echo '{"effortLevel":"xhigh"}' > "$HC/settings.json"
hook '{"session_id":"h4","hook_event_name":"UserPromptSubmit"}'
ok "$(lastline | grep -q '"sessionId":"h4".*"effort":"xhigh"' && echo 1)" "H: an older CLI's top-level effortLevel is still the fallback"
# ultracode from settings, at a session's START only
echo '{"ultracode":true}' > "$HC/settings.json"
hook '{"session_id":"u1","hook_event_name":"SessionStart","source":"startup","model":"claude-opus-5-5"}'
ok "$(lastline | grep -q '"sessionId":"u1".*"ultracode":true.*"ultracodeSetting":true' && echo 1)" "H: ultracode:true in settings flags a new session ULTRA ($(lastline))"
N0=$(nlines); hook '{"session_id":"u2","hook_event_name":"SessionStart","source":"compact","model":"claude-opus-5-5"}'
hook '{"session_id":"u3","hook_event_name":"SessionStart","source":"resume","model":"claude-opus-5-5"}'
ok "$([ "$(nlines)" = "$N0" ] && echo 1)" "H: compact / resume never re-flag (an /effort ultracode off stays off)"
N0=$(nlines); hook '{"session_id":"u4","hook_event_name":"SessionStart","source":"startup","model":"claude-sonnet-4-6[1m]"}'
ok "$([ "$(nlines)" = "$N0" ] && echo 1)" "H: a model without xhigh (Sonnet 4.6) never gets ultracode"
N0=$(nlines); hook '{"session_id":"u5","hook_event_name":"SessionStart","source":"startup","model":"claude-opus-5-5"}' CLAUDE_CODE_DISABLE_WORKFLOWS=1
ok "$([ "$(nlines)" = "$N0" ] && echo 1)" "H: CLAUDE_CODE_DISABLE_WORKFLOWS=1 means no ultracode"
UC=$(env "${HENV[@]}" node - "$ROOT/server.js" "$PROJ" "$HC" "$MAN" <<'JS'
const fs = require('fs'), path = require('path');
const [srv, proj, hc, man] = process.argv.slice(2);
const s = require(srv);
const w = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); };
const rm = (f) => { try { fs.unlinkSync(f); } catch (_) {} };
const out = [];
const t = (name, want, model) => out.push((s.readConfiguredUltracode(proj, model || 'claude-opus-5-5') === want ? 'PASS' : 'FAIL') + '  H: ' + name);
w(hc + '/settings.json', { ultracode: true });
t('user ultracode:true -> on', true);
t('Opus 4.7 has xhigh -> on', true, 'claude-opus-4-7');
t('Haiku 4.5 (dated) has no xhigh -> off', false, 'claude-haiku-4-5-20251001');
t('a partner-cloud Opus 4.1 id -> off', false, 'us.anthropic.claude-opus-4-1-20250805-v1:0');
w(proj + '/.claude/settings.local.json', { ultracode: false });
t('project-local false beats user true', false);
rm(proj + '/.claude/settings.local.json');
w(proj + '/.claude/settings.json', { disableWorkflows: true });
t('disableWorkflows true -> off', false);
rm(proj + '/.claude/settings.json');
w(man, { ultracode: false });
t('managed false beats user true', false);
w(man, { ultracode: true });
w(path.join(path.dirname(man), 'managed-settings.d', '10-off.json'), { ultracode: false });
t('a managed-settings.d drop-in overrides managed-settings.json', false);
rm(path.join(path.dirname(man), 'managed-settings.d', '10-off.json'));
w(hc + '/settings.json', {});
t('managed true alone -> on', true);
rm(man);
t('nothing set -> off', false);
// The sidecar join: a settings-started ULTRA survives later snapshots; a transcript toggle ends it.
const t0 = 1000, t1 = 2000, t2 = 3000;
const side = { sx: [{ ts: t0, effort: 'high', ultracode: true, setting: true }, { ts: t1, effort: 'max', ultracode: false, setting: false }],
  sy: [{ ts: t0, effort: 'high', ultracode: true, setting: false }, { ts: t1, effort: 'max', ultracode: false, setting: false }] };
const ent = (sid, ts) => ({ sessionId: sid, ts });
let E = [ent('sx', 2500), ent('sy', 2500)];
s.annotateModes(E, s.mergeModes(side, []), new Set());
out.push((E[0].ultracode === true ? 'PASS' : 'FAIL') + '  H: a later snapshot does not end a settings-started ULTRA');
out.push((E[1].ultracode === false ? 'PASS' : 'FAIL') + '  H: ...while a keyword ULTRA keeps its old snapshot semantics');
E = [ent('sx', 3500)];
s.annotateModes(E, s.mergeModes(side, [{ sessionId: 'sx', ts: t2, ultracode: false, toggle: true }]), new Set());
out.push((E[0].ultracode === false ? 'PASS' : 'FAIL') + '  H: a transcript /effort ultracode off ends it');
// Old "auto" sidecar lines heal on read.
fs.writeFileSync(process.env.PULSE_MODES_FILE, JSON.stringify({ ts: 5, sessionId: 'old', effort: 'auto' }) + '\n'
  + JSON.stringify({ ts: 6, sessionId: 'old2', effort: 'xhigh', ultracode: true, ultracodeSetting: true }) + '\n');
const m = s.readModes();
out.push((m.old && m.old[0].effort === null ? 'PASS' : 'FAIL') + '  H: an old "auto" sidecar line reads as no level');
out.push((m.old2 && m.old2[0].setting === true && m.old2[0].effort === 'xhigh' ? 'PASS' : 'FAIL') + '  H: ultracodeSetting is read back');
console.log(out.join('\n'));
JS
)
echo "$UC"
echo "$UC" | grep -q '^FAIL' && FAIL=1
[ -n "$UC" ] || { echo "FAIL  H: the readConfiguredUltracode harness printed nothing"; FAIL=1; }

# =====================================================================================
echo "--- I: tray script"
env PULSE_HOME="$TMP/sl-home" "${AGENTS[@]}" node -e 'require("fs").writeFileSync(process.argv[2], require(process.argv[1]).trayScript(4747))' \
  "$ROOT/server.js" "$TMP/tray.ps1"
ok "$(grep -q 'elseif ($m.claudeWeekly -ne $null) { $p = \[double\]$m.claudeWeekly }' "$TMP/tray.ps1" && echo 1)" "I: Get-BgState falls back to the weekly %"
ok "$(grep -q "claudeNoFiveHour -and \$m.claudeFiveHour -eq \$null) { \$t = \$t + ' (no 5h limit)' }" "$TMP/tray.ps1" && echo 1)" "I: the tooltip says 'no 5h limit' only on the server's verdict"
ok "$(node -e 'const b=require("fs").readFileSync(process.argv[1]); let bad=0; for (let i=3;i<b.length;i++) if (b[i]>127) bad++; process.stdout.write(bad===0 ? "1" : "0")' "$TMP/tray.ps1")" "I: tray.ps1 stays ASCII (after the BOM)"
PS=${PWSH:-$(command -v pwsh || true)}
if [ -z "$PS" ] && [ "$WIN" = 1 ] && [ -x /c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe ]; then PS=/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe; fi
if [ -n "$PS" ]; then
  # The REAL Get-BgState, cut out of the generated script, then the cases.
  node - "$TMP/tray.ps1" "$TMP/bg.ps1" <<'JS'
const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
const a = src.findIndex((l) => l.startsWith('function Get-BgState('));
let b = a; while (b < src.length && src[b] !== '}') b++;
fs.writeFileSync(process.argv[3], src.slice(a, b + 1).join('\r\n') + '\r\n');
JS
  cat >> "$TMP/bg.ps1" <<'PS1'
$lv = [pscustomobject]@{ warn = 80; crit = 95 }
function T($m) { return (Get-BgState ([pscustomobject]@{ meters = $m; trayLevels = $lv })) }
"w99=" + (T ([pscustomobject]@{ claudeWeekly = 99 }))
"w85=" + (T ([pscustomobject]@{ claudeWeekly = 85 }))
"w10=" + (T ([pscustomobject]@{ claudeWeekly = 10 }))
"empty=" + (T ([pscustomobject]@{ x = 1 }))
"null=" + (T $null)
"fivewins=" + (T ([pscustomobject]@{ claudeFiveHour = 10; claudeWeekly = 99 }))
"stale=" + (T ([pscustomobject]@{ claudeFiveHour = 97; claudeFiveHourStale = $true; claudeWeekly = 10 }))
"json=" + (Get-BgState ('{"meters":{"claudeWeekly":96,"claudeNoFiveHour":true},"trayLevels":{"warn":80,"crit":95}}' | ConvertFrom-Json))
PS1
  RES=$("$PS" -NoProfile -ExecutionPolicy Bypass -File "$(native "$TMP/bg.ps1")" 2>&1 | tr -d '\r')
  WANT=$'w99=crit\nw85=warn\nw10=good\nempty=base\nnull=base\nfivewins=good\nstale=base\njson=crit'
  ok "$([ "$RES" = "$WANT" ] && echo 1)" "I: Get-BgState under $(basename "$PS"): weekly 99/85/10 -> crit/warn/good, none -> base, 5h wins, stale 5h -> base ($(echo $RES))"
else
  skip "I: Get-BgState run (no PowerShell; set PWSH=/path/to/pwsh)"
fi

# =====================================================================================
echo "--- J: strip taskbar cell (MeterScale.TaskbarUsage)"
DOTNET=${DOTNET:-$(command -v dotnet || true)}
if [ -z "$DOTNET" ]; then
  skip "J: strip harness (no .NET SDK; set DOTNET=/path/to/dotnet)"
else
  HX=$TMP/stripharness; mkdir -p "$HX"
  if node - "$ROOT/strip/Program.cs" "$HX" <<'JS'
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(process.argv[2], 'utf8');
function cut(name) {
  const m = new RegExp('^(?:static |sealed )?class ' + name + '\\b', 'm').exec(src);
  if (!m) throw new Error('no class ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { i = src.indexOf('\n', i); continue; }
    if (c === '/' && n === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (c === '$' && (n === '"' || n === '@')) throw new Error('interpolated string in ' + name);
    if (c === '@' && n === '"') { i += 2; while (!(src[i] === '"' && src[i + 1] !== '"')) i += src[i] === '"' ? 2 : 1; continue; }
    if (c === '"') { i++; while (src[i] !== '"') i += src[i] === '\\' ? 2 : 1; continue; }
    if (c === "'") { i++; while (src[i] !== "'") i += src[i] === '\\' ? 2 : 1; continue; }
    if (c === '{') depth++;
    if (c === '}' && --depth === 0) return src.slice(m.index, i + 1);
  }
  throw new Error('unbalanced ' + name);
}
const code = ['MeterScale', 'DisplayCurrency', 'SummaryTransform'].map(cut).join('\n\n');
// Containment: none of these classes may reach the user profile or the disk.
if (/GetFolderPath|SpecialFolder|File\.|Directory\.|GetEnvironmentVariable/.test(code)) throw new Error('the cut classes touch the file system or the profile');
fs.writeFileSync(path.join(process.argv[3], 'Extracted.cs'),
  'using System.Globalization;\nusing System.Text.Json;\nusing System.Text.Json.Nodes;\n\nnamespace BurnglassStrip;\n\n' + code + '\n');
JS
  then
    cat > "$HX/harness.csproj" <<'XML'
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net9.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <LangVersion>latest</LangVersion>
    <UseAppHost>false</UseAppHost>
    <AssemblyName>tbharness</AssemblyName>
  </PropertyGroup>
</Project>
XML
    cat > "$HX/Harness.cs" <<'CS'
using System.Text.Json;
namespace BurnglassStrip;
// `summary <file>`: SummaryTransform.ToUi, then per provider "<id>=<top>|<bottom>|<topTone>|<bottomTone>".
// `lines <file>`: TaskbarUsage of a bare lines array.
static class TbHarness
{
    static int Main(string[] args)
    {
        if (args.Length >= 2 && args[0] == "summary")
        {
            using var doc = JsonDocument.Parse(SummaryTransform.ToUi(File.ReadAllText(args[1])));
            var th = MeterScale.Sanitize(doc.RootElement.TryGetProperty("thresholds", out var t) ? t : default);
            foreach (var p in doc.RootElement.GetProperty("providers").EnumerateArray())
            {
                var r = MeterScale.TaskbarUsage(p.GetProperty("lines"), th);
                Console.WriteLine(p.GetProperty("providerId").GetString() + "=" + r.Top + "|" + r.Bottom + "|" + r.TopTone + "|" + r.BottomTone);
            }
            return 0;
        }
        if (args.Length >= 2 && args[0] == "lines")
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(args[1]));
            var r = MeterScale.TaskbarUsage(doc.RootElement, MeterScale.Sanitize(default));
            Console.WriteLine(r.Top + "|" + r.Bottom + "|" + r.TopTone + "|" + r.BottomTone);
            return 0;
        }
        return 2;
    }
}
CS
    BENV=() BFLAGS=()
    if [ "$WIN" = 1 ]; then
      mkdir -p "$TMP/build.tmp" "$TMP/dotnet-home"
      BENV=("TMP=$(native "$TMP/build.tmp")" "TEMP=$(native "$TMP/build.tmp")" "DOTNET_CLI_HOME=$(native "$TMP/dotnet-home")")
      BFLAGS=(-nodeReuse:false -p:UseSharedCompilation=false)
    fi
    if env DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 ${BENV[@]+"${BENV[@]}"} "$DOTNET" build "$(native "$HX/harness.csproj")" -c Release \
        -o "$(native "$HX/out")" ${BFLAGS[@]+"${BFLAGS[@]}"} > "$HX/build.log" 2>&1; then
      node - "$TMP" <<'JS'
const fs = require('fs');
const T = process.argv[2], now = Date.now(), D = 86400e3;
const b = (key, label, pct, extra) => Object.assign({ key, label, pct, resetsAt: now + 3 * D }, extra || {});
const sum = (buckets, codex) => ({ meters: { enabled: true, status: 'ok', buckets }, codexMeters: codex ? { buckets: codex } : undefined,
  periods: [], alertThresholds: [80, 95] });
fs.writeFileSync(T + '/s-ultra.json', JSON.stringify(sum([b('seven_day', 'Claude · weekly (all models)', 40), b('model_scoped:fable', 'Claude · weekly · Fable', 10)])));
fs.writeFileSync(T + '/s-pro.json', JSON.stringify(sum([b('five_hour', 'Claude · 5-hour session', 12), b('seven_day', 'Claude · weekly (all models)', 85)])));
fs.writeFileSync(T + '/s-stale.json', JSON.stringify(sum([b('five_hour', 'Claude · 5-hour session', 97, { stale: true }), b('seven_day', 'Claude · weekly (all models)', 96)])));
fs.writeFileSync(T + '/s-codex.json', JSON.stringify(sum([], [b('codex_primary', 'Codex · weekly', 81)])));
fs.writeFileSync(T + '/s-codex2.json', JSON.stringify(sum([], [b('codex_primary', 'Codex · 5h', 30), b('codex_secondary', 'Codex · weekly', 50)])));
fs.writeFileSync(T + '/l-none.json', JSON.stringify([{ type: 'text', label: 'Today', value: '$1.00' }]));
JS
      tb() { env ${BENV[@]+"${BENV[@]}"} "$DOTNET" "$(native "$HX/out/tbharness.dll")" "$1" "$(native "$TMP/$2")" 2>&1 | tr -d '\r'; }
      ok "$([ "$(tb summary s-ultra.json)" = 'claude=40%|wk|0|0' ] && echo 1)" "J: no 5-hour window: the weekly % over a 'wk' tag, Fable not shown as 'weekly' ($(tb summary s-ultra.json))"
      ok "$([ "$(tb summary s-pro.json)" = 'claude=12%|85%|0|1' ] && echo 1)" "J: 5-hour + weekly unchanged, tones from the % ($(tb summary s-pro.json))"
      ok "$([ "$(tb summary s-stale.json)" = 'claude=96%|wk|2|0' ] && echo 1)" "J: a stale 5-hour row (dropped) leaves the weekly % tagged, crit tone kept ($(tb summary s-stale.json))"
      ok "$([ "$(tb summary s-codex.json)" = 'codex=81%|wk|1|0' ] && echo 1)" "J: a Codex snapshot with only its weekly window is tagged too ($(tb summary s-codex.json))"
      ok "$([ "$(tb summary s-codex2.json)" = 'codex=30%|50%|0|0' ] && echo 1)" "J: Codex 5h + weekly unchanged ($(tb summary s-codex2.json))"
      ok "$([ "$(tb lines l-none.json)" = '||0|0' ] && echo 1)" "J: no progress line -> no usage ($(tb lines l-none.json))"
    else
      grep -E "error" "$HX/build.log" | sort -u | head -20
      ok 0 "J: the strip harness compiles"
    fi
  else
    ok 0 "J: MeterScale / DisplayCurrency / SummaryTransform cut from strip/Program.cs"
  fi
fi
grep -q 'MeterScale.TaskbarUsage' "$ROOT/strip/StripForm.cs" && ok 1 "J: StripForm.SetData builds its cells through MeterScale.TaskbarUsage" \
  || ok 0 "J: StripForm.SetData builds its cells through MeterScale.TaskbarUsage"

# =====================================================================================
ok "$(grep -q 'sk-test-oauth-token' "$TMP"/srv-*.log && echo 0 || echo 1)" "the fake token never reaches a server log"
[ $FAIL = 0 ] && echo "refresh-claude-limits-ultra: all passed" || echo "refresh-claude-limits-ultra: FAILURES"
exit $FAIL
