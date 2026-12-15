#!/bin/bash
# Account meters survive a restart / update relaunch. The last GOOD reading
# (and an active 429 backoff) persist to <home>/meters-cache.json, so a new
# process shows the numbers at once and does NOT ask the shared usage endpoint
# again moments after the old process did (that is what earned the 429 that
# left the card blank for ~an hour after a one-click update).
#   - restart after a good fetch: buckets in the FIRST payload, with their real
#     age (fetchedAt/lastGoodAt), no request before fetchedAt + cadence, and
#     the restored reading is not replayed as a projection sample
#   - a 429 backoff is persisted and honored across a restart (capped at 1h),
#     then resumes; Recheck now forces a fetch and clears the saved backoff
#   - windows whose resetsAt passed are dropped (and trigger an immediate check)
#   - too old / corrupt / foreign files are ignored without a crash; rows named
#     __proto__ / constructor are refused (they used to get an OBJECT label,
#     which blanked the dashboard) — from the file and from the live API
#   - a restored window that rolls over AFTER the restore is marked stale
#     (under a saved backoff and under a rejected login): no alert, the status
#     line flags it, and a check that fails on the login drops it (with every
#     window gone the card is back to its no-bars / Connect state)
#   - meters off: the file is removed (route AND a start with meters off), is
#     never written, and a leftover is never loaded
#   - the fake token never appears in the cache file or the logs; mode 0600
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
MOCKP=4871
PORT=4873
CADENCE=10000 # PULSE_METERS_CACHE_MS: the normal meters cadence (METERS_OK_MS)
WIN=0
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WIN=1 ;; esac
# Windows: B has to fit a server stop + start + a few node/curl round trips
# between the saved fetch and the end of its polls, and process start there
# (node.exe, more so from a OneDrive folder) is slow enough to blow a 10 s
# window — the polls then legitimately trigger the due fetch and B fails for
# timing, not scheduling. A longer cadence keeps B proving the same thing
# (no request before fetchedAt + cadence, then exactly one) with headroom.
# 20 s, not more: E's "expired backoff does not block" case saves a reading
# 30 s old, which has to stay older than one cadence.
[ "$WIN" = 1 ] && CADENCE=20000
# E: the 429 backoff that follows a saved streak of 3 = base (5 x cadence,
# capped at 10m) x 2^3, capped at 1h — derived, so it tracks CADENCE.
BASE429=$((5 * CADENCE)); [ $BASE429 -gt 600000 ] && BASE429=600000
BACKOFF4=$((BASE429 * 8)); [ $BACKOFF4 -gt 3600000 ] && BACKOFF4=3600000
SRV=""; MOCK=""
cleanup() {
  [ -n "$SRV" ] && kill "$SRV" 2>/dev/null
  [ -n "$MOCK" ] && kill "$MOCK" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
CL=$TMP/claude; PH=$TMP/home
CACHE=$PH/meters-cache.json
mkdir -p "$CL/projects/demo" "$PH"
# Containment: BURNGLASS_HOME outranks PULSE_HOME in the server's envv(), so an
# inherited one would make every server below read, overwrite and (meters off)
# delete THAT home's meters-cache.json and rewrite its config.json — start()
# pins both to $PH. An inherited HISTORY_DIR / MODES_FILE would do the same for
# those two paths; unset, they default to inside $PH.
unset NIGHTGLASS_HOME NIGHTGLASS_HISTORY_DIR NIGHTGLASS_MODES_FILE BURNGLASS_HISTORY_DIR PULSE_HISTORY_DIR BURNGLASS_MODES_FILE PULSE_MODES_FILE
# Windows: the Claude desktop session-title store is read from %APPDATA% on
# every (unmemoized) summary — an empty dir keeps that off the real profile and
# out of B's timing.
[ "$WIN" = 1 ] && { mkdir -p "$TMP/noappdata"; export APPDATA=$TMP/noappdata; }
echo '{"accountMeters": true}' > "$PH/config.json"
# fake login (the mock validates this exact token; NEVER a real one)
echo '{"claudeAiOauth":{"accessToken":"sk-test-oauth-token","expiresAt":9999999999999}}' > "$CL/.credentials.json"

for p in $MOCKP $PORT; do
  if curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$p/"; then echo "port $p is busy — aborting"; exit 1; fi
done

node "$ROOT/test/mocks/mock-meters.js" $MOCKP >/dev/null 2>&1 &
MOCK=$!
sleep 0.4

FAIL=0
ok() { if [ "$1" = "1" ]; then echo "PASS  $2"; else echo "FAIL  $2"; FAIL=1; fi; }
# jv FILE EXPR — evaluate EXPR with s = FILE's parsed JSON (null if unreadable), now = Date.now()
jv() {
  node -e '
let s = null; try { s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch (_) {}
const now = Date.now(); let v;
try { v = eval(process.argv[2]); } catch (e) { v = "ERR:" + e.message; }
console.log(typeof v === "string" ? v : JSON.stringify(v));' "$1" "$2"
}
# wcache JS-OBJECT-EXPR — write the cache file by hand (now = Date.now())
wcache() { node -e 'const now = Date.now(); require("fs").writeFileSync(process.argv[1], JSON.stringify(eval("(" + process.argv[2] + ")")));' "$CACHE" "$1"; }
mode() { curl -s "http://127.0.0.1:$MOCKP/mode?$1" >/dev/null; }
count() { curl -s "http://127.0.0.1:$MOCKP/count" > "$TMP/cnt.json"; jv "$TMP/cnt.json" 's.hits'; }
summary() { curl -s "http://127.0.0.1:$PORT/api/summary" > "$1"; }
statusline() { curl -s "http://127.0.0.1:$PORT/api/statusline" >/dev/null; }
recheck() { curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$PORT/api/meters/recheck" > "$1"; }
sleep_until() { node -e 'setTimeout(() => {}, Math.max(0, +process.argv[1] - Date.now()))' "$1"; }
N=0
start() {
  N=$((N + 1))
  # The other agents' folders point at empty temp dirs too: unset, a standalone
  # run reads this machine's real Gemini / Continue / Cline / Roo logs on every
  # (unmemoized) summary — never written, but slow and not this suite's data.
  PULSE_HOME=$PH BURNGLASS_HOME=$PH CLAUDE_DIR=$CL CODEX_DIR=$TMP/nocodex \
  GEMINI_DIR=$TMP/noagent/gemini ANTIGRAVITY_DIR=$TMP/noagent/antigravity CONTINUE_DIR=$TMP/noagent/continue \
  CLINE_DIR=$TMP/noagent/cline ROO_DIR=$TMP/noagent/roo \
  PULSE_METERS_API=http://127.0.0.1:$MOCKP/usage PULSE_METERS_CACHE_MS=$CADENCE \
  PULSE_SUMMARY_MEMO_MS=0 PULSE_METER_PROJ_MIN_MS=1 \
  node "$ROOT/server.js" --port $PORT --no-update-check >"$TMP/srv-$N.log" 2>&1 &
  SRV=$!
  for _ in $(seq 1 60); do
    curl -sf -o /dev/null "http://127.0.0.1:$PORT/api/health" && return 0
    sleep 0.2
  done
  echo "server did not start:"; cat "$TMP/srv-$N.log"; exit 1
}
stop() { [ -n "$SRV" ] && { kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; }; SRV=""; }
has_cache() { [ -f "$CACHE" ] && echo 1 || echo 0; }
no_cache() { [ -f "$CACHE" ] && echo 0 || echo 1; }

# ---- A: a good fetch is persisted ---------------------------------------------------
mode "m=ok"
start
for _ in $(seq 1 30); do
  summary "$TMP/a.json"
  [ "$(jv "$TMP/a.json" 's && s.meters && s.meters.status')" = "ok" ] && break
  sleep 0.3
done
ok "$(jv "$TMP/a.json" 's.meters.status === "ok" && s.meters.buckets.length >= 5 ? 1 : 0')" "A: first run fetched live buckets"
ok "$(has_cache)" "A: the good reading was persisted to meters-cache.json"
cp "$CACHE" "$TMP/snap-a.json" 2>/dev/null
MODE=$(node -e 'try { console.log((require("fs").statSync(process.argv[1]).mode & 0o777).toString(8)); } catch (_) { console.log("none"); }' "$CACHE")
if [ "$WIN" = 1 ]; then
  # persistMetersCache deliberately skips chmod on win32: NTFS has no POSIX
  # modes (Node maps them to the read-only bit, so stat always says 666), and
  # the file's privacy there comes from the per-user profile ACL instead.
  echo "SKIP  A: cache file mode 0600 (Windows: no POSIX modes on NTFS, the server skips chmod; got $MODE)"
else
  ok "$([ "$MODE" = "600" ] && echo 1 || echo 0)" "A: cache file mode 0600 (got $MODE)"
fi
ok "$(jv "$CACHE" 'Object.keys(s).sort().join() === "buckets,fetchedAt,v" && s.v === 1 && typeof s.fetchedAt === "number" && s.buckets.every((b) => Object.keys(b).sort().join() === "key,label,pct,resetsAt") && s.buckets.some((b) => b.key === "five_hour") ? 1 : 0')" \
  "A: file = {v:1, fetchedAt, buckets[{key,label,pct,resetsAt}]} and no backoff while none is active"
C1=$(count)
FA=$(jv "$CACHE" 's.fetchedAt')

# ---- B: restart right away -> last good in the FIRST payload, no request before the cadence
stop; start
summary "$TMP/b1.json"
ok "$(jv "$TMP/b1.json" 's.meters.status === "ok" && s.meters.buckets.length >= 5 ? 1 : 0')" \
  "B: restart: last good buckets are in the very first payload ($(jv "$TMP/b1.json" 's.meters.status + " / " + s.meters.buckets.length'))"
ok "$(jv "$TMP/b1.json" "s.meters.fetchedAt === $FA && s.meters.lastGoodAt === $FA ? 1 : 0")" \
  "B: fetchedAt/lastGoodAt = the saved reading's real time (the UI shows its age)"
ok "$(jv "$TMP/b1.json" 'const b = (k) => s.meters.buckets.find((x) => x.key === k); b("tangelo").label === "Claude · tangelo" && b("model_scoped:fable").label === "Claude · weekly · Fable" && b("five_hour").label === "Claude · 5-hour session" && Math.abs(b("five_hour").pct - 0.9) < 1e-9 ? 1 : 0')" \
  "B: restored rows keep their labels and exact percentages"
ok "$(jv "$TMP/b1.json" 's.meters.buckets.every((b) => b.projLeftAtReset === null) ? 1 : 0')" "B: a restored reading projects nothing on its own"
for _ in 1 2 3 4 5; do summary "$TMP/b2.json"; statusline; sleep 0.25; done
T_B2=$(node -e 'console.log(Date.now())')
C2=$(count)
ok "$([ "$C2" = "$C1" ] && echo 1 || echo 0)" "B: no request to the usage endpoint before fetchedAt + cadence (hits $C1 -> $C2)"
ok "$([ "$T_B2" -lt $((FA + CADENCE)) ] && echo 1 || echo 0)" "B: (timing sanity: those polls ran inside the cadence window — done $((T_B2 - FA)) ms after the fetch, cadence $CADENCE)"
grep -q "account meters: restored" "$TMP/srv-$N.log"; ok "$([ $? -eq 0 ] && echo 1 || echo 0)" "B: the restore is logged"
sleep_until $((FA + CADENCE + 400))
summary "$TMP/b3.json"; sleep 0.7; summary "$TMP/b4.json"
C3=$(count)
ok "$([ "$C3" = "$((C1 + 1))" ] && echo 1 || echo 0)" "B: once the cadence is up the dashboard fetches again — exactly once (hits $C2 -> $C3)"
ok "$(jv "$TMP/b4.json" "s.meters.status === 'ok' && s.meters.fetchedAt > $FA ? 1 : 0")" "B: the fresh reading replaced the restored one"
ok "$(jv "$TMP/b4.json" 's.meters.buckets.every((b) => b.projLeftAtReset === null) ? 1 : 0')" \
  "B: the restored reading was NOT fed as a projection sample (one live sample -> no projection yet)"
cp "$CACHE" "$TMP/snap-b.json" 2>/dev/null

# ---- C: a 429 backoff is persisted and honored across a restart -------------------------
mode "m=429&retry=600"
recheck "$TMP/c0.json"
ok "$(jv "$TMP/c0.json" 's.meters.status === "rate-limited" && s.meters.buckets.length >= 5 ? 1 : 0')" "C: 429 -> rate-limited, last good buckets kept"
cp "$CACHE" "$TMP/snap-c.json" 2>/dev/null
ok "$(jv "$CACHE" 's.nextAttemptAt > now + 590e3 && s.nextAttemptAt <= now + 600e3 && s.streak === 1 && s.buckets.length >= 5 && typeof s.fetchedAt === "number" ? 1 : 0')" \
  "C: backoff persisted {nextAttemptAt ≈ +10m (Retry-After), streak 1} beside the last good buckets"
FA_C=$(jv "$CACHE" 's.fetchedAt')
C4=$(count)
stop; start
summary "$TMP/c1.json"
ok "$(jv "$TMP/c1.json" 's.meters.status === "rate-limited" && s.meters.buckets.length >= 5 ? 1 : 0')" \
  "C: restart during the backoff: status rate-limited with the last good buckets ($(jv "$TMP/c1.json" 's.meters.status'))"
ok "$(jv "$TMP/c1.json" '/HTTP 429/.test(s.meters.error) && /retrying in ~(9|10)m/.test(s.meters.error) ? 1 : 0')" \
  "C: the message is computed from the remaining wait ($(jv "$TMP/c1.json" '(s.meters.error || "").slice(0, 70)'))"
ok "$(jv "$TMP/c1.json" "s.meters.lastGoodAt === $FA_C ? 1 : 0")" "C: lastGoodAt carries the reading's real time"
for _ in 1 2 3 4 5 6; do summary "$TMP/c2.json"; statusline; sleep 0.3; done
C5=$(count)
ok "$([ "$C5" = "$C4" ] && echo 1 || echo 0)" "C: the endpoint is not hit before the saved nextAttemptAt (hits $C4 -> $C5)"
grep -q "still rate-limited" "$TMP/srv-$N.log"; ok "$([ $? -eq 0 ] && echo 1 || echo 0)" "C: the carried-over backoff is logged"

# ---- D: Recheck now forces a fetch and clears the saved backoff -----------------------------
mode "m=ok"
recheck "$TMP/d0.json"
C6=$(count)
ok "$([ "$C6" = "$((C5 + 1))" ] && echo 1 || echo 0)" "D: recheck forces an immediate fetch despite the saved backoff (hits $C5 -> $C6)"
ok "$(jv "$TMP/d0.json" 's.meters.status === "ok" ? 1 : 0')" "D: recheck -> status ok"
ok "$(jv "$CACHE" '!("nextAttemptAt" in s) && !("streak" in s) && s.buckets.length >= 5 ? 1 : 0')" "D: the good fetch left no backoff in the file"
# a forced fetch that FAILS (not a 429) must still clear a saved backoff
mode "m=429&retry=600"; recheck "$TMP/d1.json"
ok "$(jv "$CACHE" 's.nextAttemptAt > now ? 1 : 0')" "D: (a new 429 backoff is saved again)"
mode "m=500"; recheck "$TMP/d2.json"
ok "$(jv "$TMP/d2.json" 's.meters.status === "error" ? 1 : 0')" "D: forced fetch that fails -> status error"
ok "$(jv "$CACHE" '!("nextAttemptAt" in s) && s.buckets.length >= 5 ? 1 : 0')" "D: ...and the saved backoff is gone anyway (recheck cleared it)"
C7=$(count)
stop; start
summary "$TMP/d3.json"; sleep 0.5; summary "$TMP/d4.json"
ok "$(jv "$TMP/d3.json" 's.meters.status === "ok" && s.meters.buckets.length >= 5 ? 1 : 0')" "D: restart after the recheck: no resurrected backoff ($(jv "$TMP/d3.json" 's.meters.status'))"
ok "$([ "$(count)" = "$C7" ] && echo 1 || echo 0)" "D: ...and no request (the reading is younger than the cadence)"

# ---- E: a far-future backoff is capped at 1h; a short one is honored, then resumes -------------
stop
mode "m=ok"
wcache '{ v: 1, fetchedAt: now - 60e3, nextAttemptAt: now + 5 * 3600e3, streak: 3, buckets: [
  { key: "five_hour", label: "whatever", pct: 40, resetsAt: now + 2 * 3600e3 },
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 } ] }'
C8=$(count)
start
summary "$TMP/e1.json"
ok "$(jv "$TMP/e1.json" 's.meters.status === "rate-limited" && /retrying in ~60m/.test(s.meters.error) ? 1 : 0')" \
  "E: a saved backoff 5h out is capped at 1h ($(jv "$TMP/e1.json" '(s.meters.error || "").slice(0, 70)'))"
ok "$(jv "$TMP/e1.json" 'const b = (k) => s.meters.buckets.find((x) => x.key === k); b("five_hour").pct === 40 && b("five_hour").label === "Claude · 5-hour session" && b("seven_day").pct === 55 ? 1 : 0')" \
  "E: buckets come from the file (known keys take today's label)"
ok "$(jv "$TMP/e1.json" 'const fh = s.meters.buckets.find((x) => x.key === "five_hour"); s.currentBlock && s.currentBlock.official === true && s.currentBlock.end === fh.resetsAt ? 1 : 0')" \
  "E: the restored five_hour reset drives the official 5-hour block at once"
sleep 0.8; summary "$TMP/e2.json"
ok "$([ "$(count)" = "$C8" ] && echo 1 || echo 0)" "E: no request while the capped backoff runs"
stop
wcache '{ v: 1, fetchedAt: now - 60e3, nextAttemptAt: now + 5000, streak: 2, buckets: [
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 } ] }'
NA_E=$(jv "$CACHE" 's.nextAttemptAt')
start
summary "$TMP/e3.json"
ok "$(jv "$TMP/e3.json" 's.meters.status === "rate-limited" ? 1 : 0')" "E: a short saved backoff is honored ($(jv "$TMP/e3.json" 's.meters.status'))"
ok "$([ "$(count)" = "$C8" ] && echo 1 || echo 0)" "E: ...no request before it ends"
sleep_until $((NA_E + 300))
summary "$TMP/e4.json"; sleep 0.7; summary "$TMP/e5.json"
ok "$([ "$(count)" = "$((C8 + 1))" ] && echo 1 || echo 0)" "E: ...then the next poll fetches (hits $C8 -> $(count))"
ok "$(jv "$TMP/e5.json" 's.meters.status === "ok" && s.meters.buckets.length >= 5 ? 1 : 0')" "E: ...and the live reading takes over"
# a streak whose backoff ended minutes ago carries on: the next 429 doubles
# from it (base 5 x cadence = 50s; streak 3 -> 4 = 50s x 8 = 400s), not from 1
# (BACKOFF4: 400s at the 10 s cadence; 800s at Windows' 20 s)
stop
mode "m=429"
wcache '{ v: 1, fetchedAt: now - 30e3, nextAttemptAt: now - 10 * 60e3, streak: 3, buckets: [
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 } ] }'
C8B=$(count)
start
summary "$TMP/e6.json"; sleep 0.7; summary "$TMP/e7.json"
ok "$([ "$(count)" = "$((C8B + 1))" ] && echo 1 || echo 0)" "E: an expired saved backoff does not block the check"
ok "$(jv "$TMP/e7.json" 's.meters.status === "rate-limited" && s.meters.buckets.length === 1 ? 1 : 0')" "E: (that check got a 429)"
ok "$(jv "$CACHE" "s.streak === 4 && s.nextAttemptAt - now > $BACKOFF4 - 20e3 && s.nextAttemptAt - now <= $BACKOFF4 ? 1 : 0")" \
  "E: ...and the backoff doubled on from the saved streak (streak $(jv "$CACHE" 's.streak'), wait ~$(jv "$CACHE" 'Math.round((s.nextAttemptAt - now) / 1000)')s)"

# ---- F: a window that rolled since the save is dropped --------------------------------------
stop
mode "m=500"
wcache '{ v: 1, fetchedAt: now - 30e3, buckets: [
  { key: "five_hour", label: "Claude · 5-hour session", pct: 40, resetsAt: now - 60e3 },
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 },
  { key: "model_scoped:fable", label: "Claude · weekly · Fable", pct: 33, resetsAt: now + 3 * 86400e3 } ] }'
FA_F=$(jv "$CACHE" 's.fetchedAt')
C9=$(count)
start
summary "$TMP/f1.json"
ok "$(jv "$TMP/f1.json" 'const b = (k) => s.meters.buckets.find((x) => x.key === k); s.meters.status === "ok" && !b("five_hour") && b("seven_day").pct === 55 && b("model_scoped:fable").pct === 33 && b("model_scoped:fable").label === "Claude · weekly · Fable" ? 1 : 0')" \
  "F: the rolled 5-hour window is dropped, the open windows are shown ($(jv "$TMP/f1.json" 's.meters.buckets.map((b) => b.key).join(",")'))"
sleep 0.8; summary "$TMP/f2.json"
ok "$([ "$(count)" = "$((C9 + 1))" ] && echo 1 || echo 0)" "F: a rolled window makes the first check immediate (its new value is unknown)"
ok "$(jv "$TMP/f2.json" "s.meters.status === 'error' && s.meters.buckets.length === 2 && s.meters.lastGoodAt === $FA_F ? 1 : 0")" \
  "F: a failing check keeps the restored reading as last good ($(jv "$TMP/f2.json" 's.meters.status'))"

# ---- G: too old -> not restored ----------------------------------------------------------------
stop
mode "m=ok"
wcache '{ v: 1, fetchedAt: now - 13 * 3600e3, buckets: [
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 } ] }'
start
summary "$TMP/g1.json"
ok "$(jv "$TMP/g1.json" 's.meters.status === "loading" && s.meters.buckets.length === 0 ? 1 : 0')" "G: a 13h-old reading is not restored ($(jv "$TMP/g1.json" 's.meters.status'))"
stop
wcache '{ v: 1, fetchedAt: now + 3600e3, buckets: [
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 } ] }'
start
summary "$TMP/g2.json"
ok "$(jv "$TMP/g2.json" 's.meters.status === "loading" && s.meters.buckets.length === 0 ? 1 : 0')" "G: a reading stamped in the future is not restored"

# ---- H: corrupt / foreign files are ignored, no crash ---------------------------------------------
stop
printf '{not json' > "$CACHE"
start
summary "$TMP/h1.json"
ok "$(jv "$TMP/h1.json" 's.meters.status === "loading" ? 1 : 0')" "H: corrupt JSON ignored ($(jv "$TMP/h1.json" 's.meters.status'))"
grep -q "ignoring an unrecognised" "$TMP/srv-$N.log"; ok "$([ $? -eq 0 ] && echo 1 || echo 0)" "H: ...with a log line"
stop
wcache '{ v: 2, fetchedAt: now - 5e3, buckets: [ { key: "five_hour", label: "x", pct: 50, resetsAt: now + 3600e3 } ] }'
start
summary "$TMP/h2.json"
ok "$(jv "$TMP/h2.json" 's.meters.status === "loading" ? 1 : 0')" "H: an unknown file version is ignored"
stop
printf '[1,2,3]' > "$CACHE"
start
summary "$TMP/h3.json"
ok "$(jv "$TMP/h3.json" 's.meters.status === "loading" ? 1 : 0')" "H: a non-object file is ignored"
stop
wcache '{ v: 1, fetchedAt: now - 5e3, nextAttemptAt: "soon", streak: "lots", buckets: [
  { key: 5, pct: 1 }, { key: "five_hour", pct: "90" }, { key: "seven_day", pct: 44, resetsAt: "tomorrow" },
  { key: "seven_day_opus", label: "Claude · weekly · Opus", pct: 45, resetsAt: now + 3 * 86400e3 },
  { key: "bad\u001b[31m", label: "Claude · x", pct: 10 }, { key: "odd_one", label: "\u001b[2Jevil", pct: 250 }, null, [1],
  { key: "__proto__", label: "Claude · x", pct: 85, resetsAt: now + 3600e3 }, { key: "constructor", pct: 20 }, { key: "prototype", pct: 30 } ] }'
start
curl -sf -o /dev/null "http://127.0.0.1:$PORT/api/health"; ok "$([ $? -eq 0 ] && echo 1 || echo 0)" "H: server healthy after a hostile file"
summary "$TMP/h4.json"
ok "$(jv "$TMP/h4.json" 's.meters.status === "ok" && s.meters.buckets.map((b) => b.key).sort().join() === "odd_one,seven_day_opus" ? 1 : 0')" \
  "H: only well-formed rows restored ($(jv "$TMP/h4.json" 's.meters.buckets.map((b) => b.key).join(",")'))"
ok "$(jv "$TMP/h4.json" 'const o = s.meters.buckets.find((b) => b.key === "odd_one"); o.label === "Claude · odd one" && o.pct === 100 ? 1 : 0')" \
  "H: a control-char label is replaced and pct clamped to 0–100"
ok "$(jv "$TMP/h4.json" 's.meters.buckets.every((b) => typeof b.label === "string") && !s.alerts.some((a) => /__proto__|constructor|prototype/.test(a.key) || typeof a.label !== "string") ? 1 : 0')" \
  "H: __proto__ / constructor / prototype rows refused — every label a string, no alert for them ($(jv "$TMP/h4.json" 'JSON.stringify(s.alerts.map((a) => [a.key, typeof a.label]))'))"

# ---- I: meters off -> file removed, never written, never loaded ---------------------------------
ok "$(has_cache)" "I: (a cache file exists before turning the meters off)"
curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$PORT/api/meters/disable" > "$TMP/i0.json"
ok "$(jv "$TMP/i0.json" 's.meters && s.meters.enabled === false ? 1 : 0')" "I: meters disabled from the dashboard"
ok "$(no_cache)" "I: turning the meters off removed meters-cache.json"
summary "$TMP/i1.json"; statusline; sleep 0.8; summary "$TMP/i2.json"
ok "$(no_cache)" "I: nothing is written while the meters are off"
stop
wcache '{ v: 1, fetchedAt: now - 5e3, buckets: [
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 55, resetsAt: now + 3 * 86400e3 } ] }'
start
ok "$(no_cache)" "I: a start with the meters off removes a leftover cache file"
summary "$TMP/i3.json"
ok "$(jv "$TMP/i3.json" 's.meters && s.meters.enabled === false ? 1 : 0')" "I: payload says meters off"
# turn them on behind the server's back (config edit, no route): the leftover was not loaded
node -e 'const f = process.argv[1]; const j = JSON.parse(require("fs").readFileSync(f, "utf8")); j.accountMeters = true; require("fs").writeFileSync(f, JSON.stringify(j));' "$PH/config.json"
C10=$(count)
summary "$TMP/i4.json"
ok "$(jv "$TMP/i4.json" 's.meters.status === "loading" && s.meters.buckets.length === 0 ? 1 : 0')" "I: the removed leftover was never loaded ($(jv "$TMP/i4.json" 's.meters.status'))"
sleep 0.8
ok "$([ "$(count)" = "$((C10 + 1))" ] && echo 1 || echo 0)" "I: ...a fresh fetch happens instead"
stop

# ---- J: a restored window that rolls over after the restore goes stale (saved backoff) ------------
stop
mode "m=ok"
wcache '{ v: 1, fetchedAt: now - 60e3, nextAttemptAt: now + 600e3, streak: 1, buckets: [
  { key: "five_hour", label: "Claude · 5-hour session", pct: 97, resetsAt: now + 3500 },
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 50, resetsAt: now + 3 * 86400e3 } ] }'
FH_J=$(jv "$CACHE" 's.buckets[0].resetsAt')
C11=$(count)
start
summary "$TMP/j1.json"
ok "$(jv "$TMP/j1.json" 'const fh = s.meters.buckets.find((b) => b.key === "five_hour"); s.meters.status === "rate-limited" && fh.pct === 97 && fh.stale === false && s.alerts.some((a) => a.key === "claude:five_hour") ? 1 : 0')" \
  "J: before its reset the restored 5-hour window is current (97% alert)"
sleep_until $((FH_J + 1200))
summary "$TMP/j2.json"; curl -s "http://127.0.0.1:$PORT/api/statusline" > "$TMP/j2sl.json"
ok "$(jv "$TMP/j2.json" 'const b = (k) => s.meters.buckets.find((x) => x.key === k); b("five_hour").stale === true && b("seven_day").stale === false && s.meters.status === "rate-limited" ? 1 : 0')" \
  "J: after it rolled over (still inside the backoff) five_hour is stale:true, seven_day is not ($(jv "$TMP/j2.json" 'JSON.stringify(s.meters.buckets.map((b) => [b.key, b.stale]))'))"
ok "$(jv "$TMP/j2.json" '!s.alerts.some((a) => a.key === "claude:five_hour") ? 1 : 0')" "J: ...no alert for the rolled window ($(jv "$TMP/j2.json" 'JSON.stringify(s.alerts.map((a) => a.key))'))"
ok "$(jv "$TMP/j2sl.json" 's.meters.claudeFiveHourStale === true && s.meters.claudeWeekly === 50 && !(s.block && s.block.official) ? 1 : 0')" \
  "J: /api/statusline flags it (claudeFiveHourStale, the tray's base icon) and no official 5h block ($(jv "$TMP/j2sl.json" 'JSON.stringify(s.meters)'))"
ok "$([ "$(count)" = "$C11" ] && echo 1 || echo 0)" "J: (no request during the saved backoff)"

# ---- K: the same under a rejected login (restart with stale credentials) -----------------------------
stop
cp "$CL/.credentials.json" "$TMP/creds.good"
echo '{"claudeAiOauth":{"accessToken":"sk-test-EXPIRED-token","expiresAt":1000}}' > "$CL/.credentials.json"
wcache '{ v: 1, fetchedAt: now - 5 * 60e3, buckets: [
  { key: "five_hour", label: "Claude · 5-hour session", pct: 97, resetsAt: now + 4000 },
  { key: "seven_day", label: "Claude · weekly (all models)", pct: 50, resetsAt: now + 3 * 86400e3 } ] }'
FH_K=$(jv "$CACHE" 's.buckets[0].resetsAt')
start
summary "$TMP/k0.json"; sleep 0.8; summary "$TMP/k1.json"
ok "$(jv "$TMP/k1.json" 's.meters.status === "expired" && s.meters.buckets.length === 2 ? 1 : 0')" \
  "K: the first check is rejected (401 -> expired); the restored windows are still open ($(jv "$TMP/k1.json" 's.meters.status + " / " + s.meters.buckets.length'))"
sleep_until $((FH_K + 1200))
summary "$TMP/k2.json"; curl -s "http://127.0.0.1:$PORT/api/statusline" > "$TMP/k2sl.json"
ok "$(jv "$TMP/k2.json" 'const fh = s.meters.buckets.find((b) => b.key === "five_hour"); fh && fh.stale === true && !s.alerts.some((a) => a.key === "claude:five_hour") ? 1 : 0')" \
  "K: after the roll: five_hour stale, no alert ($(jv "$TMP/k2.json" 'JSON.stringify(s.alerts.map((a) => a.key))'))"
ok "$(jv "$TMP/k2sl.json" 's.meters.claudeFiveHourStale === true ? 1 : 0')" "K: ...and the status line / tray feed flags it"
recheck "$TMP/k3.json"
ok "$(jv "$TMP/k3.json" 's.meters.status === "expired" && s.meters.buckets.map((b) => b.key).join() === "seven_day" ? 1 : 0')" \
  "K: a check that fails on the login drops the rolled window, the open weekly one stays ($(jv "$TMP/k3.json" 's.meters.buckets.map((b) => b.key).join(",")'))"
stop
wcache '{ v: 1, fetchedAt: now - 5 * 60e3, buckets: [
  { key: "five_hour", label: "Claude · 5-hour session", pct: 97, resetsAt: now + 3000 } ] }'
FH_K2=$(jv "$CACHE" 's.buckets[0].resetsAt')
start
summary "$TMP/k4.json"; sleep 0.8
sleep_until $((FH_K2 + 1200))
recheck "$TMP/k5.json"; summary "$TMP/k6.json"
ok "$(jv "$TMP/k6.json" 's.meters.status === "expired" && s.meters.buckets.length === 0 && s.alerts.length === 0 ? 1 : 0')" \
  "K: every restored window rolled + the login rejected: no bars, no alert — the Connect card state rc.1 showed ($(jv "$TMP/k6.json" 's.meters.status + " / " + s.meters.buckets.length'))"
stop
cp "$TMP/creds.good" "$CL/.credentials.json"

# ---- L: prototype-named keys from the LIVE usage endpoint ---------------------------------------------
mode "m=proto"
rm -f "$CACHE"
start
recheck "$TMP/l1.json"; summary "$TMP/l2.json"
ok "$(jv "$TMP/l2.json" 's.meters.status === "ok" && s.meters.buckets.length >= 5 && !s.meters.buckets.some((b) => ["__proto__", "constructor", "prototype"].includes(b.key)) && s.meters.buckets.every((b) => typeof b.label === "string") ? 1 : 0')" \
  "L: a live response with __proto__ / constructor / prototype keys: those rows refused, every label a string ($(jv "$TMP/l2.json" 's.meters.buckets.map((b) => b.key).join(",")'))"
ok "$(jv "$TMP/l2.json" '!s.alerts.some((a) => typeof a.label !== "string") ? 1 : 0')" "L: ...and no alert carries a non-string label"
mode "m=ok"
stop

# ---- M: the 429 message counts down (rendered from nextAttemptAt on every build) ---------------
start
mode "m=429&retry=35"
recheck "$TMP/m1.json"
ok "$(jv "$TMP/m1.json" 's.meters.status === "rate-limited" && /retrying in ~1m\./.test(s.meters.error) ? 1 : 0')" \
  "M: a 35 s Retry-After reads \"retrying in ~1m\" ($(jv "$TMP/m1.json" '(s.meters.error || "").slice(0, 70)'))"
M_NEXT=$(jv "$CACHE" 's.nextAttemptAt')
sleep_until $((M_NEXT - 28000))
summary "$TMP/m2.json"
ok "$(jv "$TMP/m2.json" 's.meters.status === "rate-limited" && /retrying now\./.test(s.meters.error) ? 1 : 0')" \
  "M: ~28 s before the retry the same backoff reads \"retrying now\" — not the wait computed when the 429 arrived ($(jv "$TMP/m2.json" '(s.meters.error || "").slice(0, 70)'))"
mode "m=ok"
stop

# ---- secrets ------------------------------------------------------------------------------------
if grep -l "sk-test-oauth-token\|sk-test-EXPIRED-token" "$TMP"/srv-*.log "$TMP"/snap-*.json "$CACHE" 2>/dev/null | grep -q .; then LEAK=0; else LEAK=1; fi
ok "$LEAK" "the fake OAuth token never appears in a cache file or a server log"
ok "$(ls "$TMP"/snap-*.json 2>/dev/null | wc -l | awk '{print ($1 >= 3) ? 1 : 0}')" "(token check covered the saved snapshots)"
ok "$(ls "$PH" | grep -c '\.tmp$' | awk '{print ($1 == 0) ? 1 : 0}')" "no temp files left in the home"

echo "---- exit $FAIL"
exit $FAIL
