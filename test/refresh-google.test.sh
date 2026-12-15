#!/bin/bash
# v2.5.0 Google refresh (prices verified 2026-12-11):
#   - Google rows take dated `history` steps keyed on the ENTRY's own date
#     (priceForGoogle(model, ts) -> priceStep): Gemini 4 Carbon/Argon $2/$10
#     intro through 2026-11-30 then $4/$20 (cached $0.20); 3.6/3.8 Flash
#     $0.75/$3.75 through 2026-12-31 then $1.50/$7.50 (cached $0.15);
#     gemini-2.5-pro at its own price through 2026-11-30, then routed and
#     billed as 3.8 Flash; 3.7 Flash keeps its last known price;
#   - new rows: gemini-4-neon, gemini-3.5-flash-lite, the free Gemma 4 sizes,
#     gemini-3.1-pro-preview-customtools (shares 3.1 Pro's row);
#   - Gemini 3.1 Pro's long-context tier (prompt STRICTLY over 200K -> $4/$18,
#     cached $0.40 on every category), in the cost AND the cache savings;
#   - GEMINI_CLI_HOME is Gemini CLI's HOME (data in <it>/.gemini), the macOS
#     Seatbelt root <home>/.cache/.gemini/tmp is read (once, deduped), and
#     GEMINI_DIR pins one folder (turns the Seatbelt root off);
#   - Antigravity follows ANTIGRAVITY_DIR > GEMINI_DIR > ~/.gemini, never
#     GEMINI_CLI_HOME; its `-xhigh` suffix becomes the effort; a forked
#     conversation's copied steps count once (response id, else content key)
#     while two distinct id-less calls still count twice.
# Owns ports 5141 + 5142 and fails fast if one is busy.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
W=$(mktemp -d)
PORT1=5141; PORT2=5142
SRV=""
cleanup() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; rm -rf "$W"; }
trap cleanup EXIT
for p in $PORT1 $PORT2; do
  if curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$p/"; then echo "FAIL  port $p is busy"; echo "---- exit 1"; exit 1; fi
done

# ---- containment ----------------------------------------------------------
# An inherited BURNGLASS_* outranks every PULSE_* spelling (envv), and
# run-all.sh exports GEMINI_DIR / ANTIGRAVITY_DIR: this suite sets each
# discovery variable itself, per run.
for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
unset GEMINI_DIR GEMINI_CLI_HOME ANTIGRAVITY_DIR CLAUDE_CONFIG_DIR CODEX_HOME CONTINUE_GLOBAL_DIR
FAKEHOME=$W/home
mkdir -p "$FAKEHOME" "$W/ph1" "$W/ph2" "$W/claude/projects" "$W/none"
export HOME="$FAKEHOME"
# Windows: os.homedir() reads USERPROFILE and ignores HOME, and the Antigravity
# default (~/.gemini/antigravity) is derived from it — keep it in the temp dir.
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    mkdir -p "$FAKEHOME/AppData/Roaming" "$FAKEHOME/AppData/Local"
    export USERPROFILE="$(cygpath -w "$FAKEHOME")" APPDATA="$(cygpath -w "$FAKEHOME/AppData/Roaming")" \
           LOCALAPPDATA="$(cygpath -w "$FAKEHOME/AppData/Local")" ;;
esac
if ! node -e '
const p = require("path"), h = require("os").homedir(), w = process.argv[1];
const n = (x) => { const r = p.resolve(x); return process.platform === "win32" ? r.toLowerCase() : r; };
if (!h || n(h) !== n(w)) { console.error("os.homedir() = " + JSON.stringify(h) + ", fake home = " + JSON.stringify(w)); process.exit(1); }' "$FAKEHOME"; then
  echo "FAIL  the fake home is not in effect — refusing to start a server"; echo "---- exit 1"; exit 1
fi
export CLAUDE_DIR=$W/claude CODEX_DIR=$W/none CONTINUE_DIR=$W/none CLINE_DIR=$W/none ROO_DIR=$W/none \
       PULSE_STARTUP_STUB=$W/startup.json PULSE_SUMMARY_MEMO_MS=0 PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1

FAIL=0

# ---- A: prices, in process (both sides of every dated step, incl. 2027) ----
PULSE_HOME=$W/ph1 node -e '
const S = require(process.argv[1] + "/server.js");
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  A: " + m); if (!c) fail = 1; };
const M = 1e6;
// Entry-local noon: `until` is an inclusive LOCAL date, so the boundary must
// not depend on the machine time zone.
const L = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
const e = (model, ts, input, output, cached) => ({ provider: "google", model, ts, inputTokens: input,
  outputTokens: output, cacheRead: cached, cacheWrite5m: 0, cacheWrite1h: 0, webSearches: 0, speed: "standard" });
const cost = (model, ts, i, o, c) => S.costForEntry(e(model, ts, i, o, c));
const near = (a, b) => Math.abs(a - b) < 1e-9;
const check = (model, ts, i, o, c, want, why) => {
  const got = cost(model, ts, i, o, c);
  ok(near(got, want), model + " " + (ts == null ? "(no ts)" : new Date(ts).toISOString().slice(0, 10)) + " = " + want + ": " + why + " (got " + got + ")");
};
// 1M uncached + 1M output + 1M cached unless noted.
for (const m of ["gemini-4-carbon", "gemini-4-argon"]) {
  check(m, L(2026, 11, 30), M, M, M, 12.1, "intro 2/10 + inferred 0.10 cached, through 2026-11-30");
  check(m, L(2026, 12, 1), M, M, M, 24.2, "standard 4/20 + 0.20 cached from 2026-12-01");
}
check("gemini-4-carbon", null, M, M, M, 24.2, "no timestamp = the current row");
for (const m of ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.8-flash-preview-12-2026"]) {
  check(m, L(2026, 12, 31), M, M, M, 4.575, "0.75/3.75 + 0.075 cached through 2026-12-31");
  check(m, L(2027, 1, 1), M, M, M, 9.15, "1.50/7.50 + 0.15 cached from 2027-01-01");
}
check("gemini-3.7-flash", L(2026, 12, 31), M, M, M, 4.575, "last known price (no regular price published)");
check("gemini-3.7-flash", L(2027, 1, 1), M, M, M, 4.575, "still the last known price after 2026-12-31");
check("gemini-2.5-pro", L(2026, 11, 30), M, M, M, 11.375, "own 1.25/10, cached at the old 10% (0.125) through 2026-11-30");
check("gemini-2.5-pro", L(2026, 12, 1), M, M, M, 4.575, "routed: 3.8 Flash December rates from 2026-12-01");
check("gemini-2.5-pro", L(2027, 1, 1), M, M, M, 9.15, "routed: 3.8 Flash regular rates from 2027-01-01");
check("gemini-2.5-pro-preview-06-05", L(2026, 12, 1), M, M, M, 4.575, "a dated snapshot follows the same steps");
check("gemini-4-neon", L(2026, 12, 5), M, M, M, 18.15, "3/15 + 0.15 cached");
check("gemini-4-neon", L(2026, 11, 18), M, M, M, 18.15, "no intro price at GA");
check("gemini-3.5-flash-lite", L(2026, 12, 5), M, M, M, 2.83, "0.30/2.50 + 0.03 cached");
check("gemini-2.5-flash", L(2026, 12, 5), M, M, M, 2.83, "routed to 3.5 Flash-Lite at the same rates");
check("gemma-4-31b-it", L(2026, 12, 5), M, M, M, 0, "free on the Gemini API");
check("gemma-4-26b-a4b-it", L(2026, 12, 5), M, M, M, 0, "free on the Gemini API");
check("gemini-4-hydrogen", L(2026, 12, 5), M, M, M, 9.075, "unchanged 1.50/7.50 + 0.075");
// 3.1 Pro: prompt = uncached + cached. 150K + 50K = exactly 200K stays base.
check("gemini-3.1-pro", L(2026, 12, 5), 150000, 100000, 50000, 1.51, "a prompt of exactly 200K stays on 2/12/0.20");
check("gemini-3.1-pro", L(2026, 12, 5), 150001, 100000, 50000, 0.600004 + 1.8 + 0.02, "200,001 tokens bill 4/18/0.40 on every category");
check("gemini-3.1-pro-preview", L(2026, 12, 5), 150001, 100000, 50000, 0.600004 + 1.8 + 0.02, "the -preview id reaches the tier through the prefix rule");
check("gemini-3.1-pro-preview-customtools", L(2026, 12, 5), 150000, 100000, 50000, 1.51, "customtools shares 3.1 Pro (base)");
check("gemini-3.1-pro-preview-customtools", L(2026, 12, 5), 300000, 100000, 0, 1.2 + 1.8, "customtools shares 3.1 Pro (long tier)");
check("gemini-3-pro", L(2026, 12, 5), 300000, 100000, 0, 0.6 + 1.2, "gemini-3-pro keeps its flat row (old >200K tier not re-priced)");
check("gemini-3.6-flash-lite", L(2026, 12, 5), M, M, 0, 11.25, "an unknown tier variant still takes the logged default");
// Antigravity effort suffix
const am = S.antigravityModel;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ok(eq(am("gemini-4-hydrogen-xhigh"), ["gemini-4-hydrogen", "xhigh"]), "-xhigh is split off (Hydrogen)");
ok(eq(am("gemini-4-neon-xhigh"), ["gemini-4-neon", "xhigh"]), "-xhigh is split off (Neon)");
ok(eq(am("gemini-4-neon-high"), ["gemini-4-neon", "high"]), "-high still reads as high, not xhigh");
ok(eq(am("claude-opus-5-5-thinking"), ["claude-opus-5-5", null]), "-thinking still carries no effort");
ok(eq(am("gemini-4-neon"), ["gemini-4-neon", null]), "no suffix: unchanged");
process.exit(fail);
' "$ROOT" || FAIL=1

# ---- fixtures ---------------------------------------------------------------
GCH=$W/gch                                  # GEMINI_CLI_HOME (a HOME, not a .gemini folder)
CID1=11111111-aaaa-4bbb-8ccc-000000000001   # an Antigravity conversation
CID2=22222222-aaaa-4bbb-8ccc-000000000002   # its fork (2.39.0+)
CID3=33333333-aaaa-4bbb-8ccc-000000000003   # a decoy under GEMINI_CLI_HOME
mkdir -p "$GCH/.gemini/tmp/projA/chats" "$GCH/.cache/.gemini/tmp/projSB/chats" "$GCH/tmp/projOld/chats" \
         "$FAKEHOME/.gemini/tmp/projH/chats" "$FAKEHOME/.gemini/antigravity/conversations" \
         "$GCH/.gemini/antigravity/conversations"

node -e '
const fs = require("fs");
const [GCH, HOMEDIR] = process.argv.slice(1);
const rec = (id, at, model, input, output, cached, tool) => ({ id, sessionId: "gs-" + id.split("-")[0], timestamp: at, model,
  tokens: { input, output, cached: cached || 0, thoughts: 0, tool: tool || 0, total: input + output } });
const M = 1e6, NOV = "2026-11-20T12:00:00.000Z", DEC = "2026-12-05T12:00:00.000Z", OCT = "2026-10-15T12:00:00.000Z",
      SEP = "2026-09-15T12:00:00.000Z", DEC6 = "2026-12-06T12:00:00.000Z";
const write = (f, rows) => fs.writeFileSync(f, rows.map(JSON.stringify).join("\n") + "\n");
// Gemini input INCLUDES cached: {input: 2M, cached: 1M} = 1M uncached + 1M cached.
write(GCH + "/.gemini/tmp/projA/chats/session-a.jsonl", [
  rec("n-carbon", NOV, "gemini-4-carbon", 2 * M, M, M),       // 2 + 10 + 0.10 = 12.10
  rec("n-argon", NOV, "gemini-4-argon", M, M),                 // 12
  rec("n-25pro", NOV, "gemini-2.5-pro", M, M),                 // 11.25
  rec("d-carbon", DEC, "gemini-4-carbon", 2 * M, M, M),       // 4 + 20 + 0.20 = 24.20
  rec("d-argon", DEC, "gemini-4-argon", M, M),                 // 24
  rec("d-25pro", DEC, "gemini-2.5-pro", 2 * M, M, M),         // 0.75 + 3.75 + 0.075 = 4.575
  rec("d-38", DEC, "gemini-3.8-flash", M, M),                  // 4.5
  rec("d-36", DEC, "gemini-3.6-flash", M, M),                  // 4.5
  rec("d-37", DEC, "gemini-3.7-flash", M, M),                  // 4.5
  rec("d-neon", DEC, "gemini-4-neon", 2 * M, M, M),           // 3 + 15 + 0.15 = 18.15
  rec("d-lite", DEC, "gemini-3.5-flash-lite", M, M),           // 2.8
  rec("d-ct1", DEC, "gemini-3.1-pro-preview-customtools", 150000, 100000, 50000), // 0.2 + 1.2 + 0.01 = 1.41
  rec("d-ct2", DEC, "gemini-3.1-pro-preview-customtools", 250000, 100000, 50000), // 0.8 + 1.8 + 0.02 = 2.62
  rec("d-31a", DEC, "gemini-3.1-pro", 200000, 100000),         // exactly 200K: 0.4 + 1.2 = 1.6
  rec("d-31b", DEC, "gemini-3.1-pro", 199000, 100000, 0, 1001), // tool prompt pushes it to 200,001: 0.800004 + 1.8
  rec("d-gemma31", DEC, "gemma-4-31b-it", 2 * M, M, M),       // 0
  rec("d-gemma26", DEC, "gemma-4-26b-a4b-it", M, M),           // 0
  rec("a-dup", DEC6, "gemini-3-flash", M, M),                  // 3.5 — also in the Seatbelt file
  rec("o-31long", OCT, "gemini-3.1-pro", 300000, 100000, 100000), // 0.8 + 1.8 + 0.04 = 2.64, saved 0.1 x (4 - 0.40) = 0.36
  rec("o-gemma", OCT, "gemma-4-31b-it", M, 0, M),             // 1M free cached reads: no savings, not counted as reads
  rec("s-31short", SEP, "gemini-3.1-pro", 150000, 1000, 50000), // saved 0.05 x (2 - 0.20) = 0.09
]);
// macOS Seatbelt sandbox session (<home>/.cache/.gemini/tmp) + a duplicate id.
write(GCH + "/.cache/.gemini/tmp/projSB/chats/session-sb.jsonl", [
  rec("sb1", DEC6, "gemini-3.5-flash", M, M),                  // 1.5 + 9 = 10.5
  rec("a-dup", DEC6, "gemini-3-flash", M, M),
]);
// The OLD (wrong) reading of GEMINI_CLI_HOME = the .gemini folder itself.
write(GCH + "/tmp/projOld/chats/session-old.jsonl", [rec("old1", DEC6, "gemini-3.1-flash-lite", M, M)]);
// The OS home .gemini — not Gemini CLI'"'"'s while GEMINI_CLI_HOME is set.
write(HOMEDIR + "/.gemini/tmp/projH/chats/session-h.jsonl", [rec("h1", DEC6, "gemini-2.5-flash-lite", M, M)]);
' "$GCH" "$FAKEHOME"

AGFX=$W/agfx.js
cat > "$AGFX" <<'EOF'
// node agfx.js <ROOT> <file.db> <base|fork|decoy>
const [ROOT, file, what] = process.argv.slice(2);
const { writeDb, pb } = require(ROOT + '/test/mocks/sqlite-fixture.js');
const created = (iso) => { const ms = Date.parse(iso); return [[1, Math.floor(ms / 1000)], [2, (ms % 1000) * 1e6]]; };
const step = (iso, usage) => [null, 1, pb([[1, created(iso)], ...(usage ? [[9, usage]] : [])])];
const gen = (usage, name) => [null, pb([[1, [[4, usage], [19, name]]]])];
// usage: 1 model enum, 2 uncached input, 3 output, 5 cached, 11 response id
const uH  = [[1, 4004], [2, 100000], [3, 100000], [11, 'resp-h']];  // hydrogen 0.15 + 0.75 = 0.90
const uN  = [[1, 5005], [2, 100000], [3, 100000]];                  // neon, NO response id: 0.30 + 1.50 = 1.80
const uE  = [[1, 5005], [2, 200000], [3, 100000]];                  // neon, the fork's own call: 0.60 + 1.50 = 2.10
const uD  = [[1, 6006], [2, 100000], [3, 100000], [11, 'resp-d']];  // decoy gemini-3-pro: 0.20 + 1.20 = 1.40
const gens = what === 'decoy' ? [gen(uD, 'gemini-3-pro-high')]
  : [gen(uH, 'gemini-4-hydrogen-xhigh'), gen(uN, 'gemini-4-neon-xhigh')];
const STEPS = 'CREATE TABLE `steps` (`idx` integer PRIMARY KEY, `step_type` integer, `metadata` blob)';
const GENS = 'CREATE TABLE `gen_metadata` (`idx` integer PRIMARY KEY, `data` blob)';
const T = (hm) => '2026-12-07T' + hm + 'Z';
const rows = {
  base: [step(T('09:59:00.000'), null), step(T('10:00:00.000'), uH), step(T('10:01:00.123'), uN),
         step(T('10:02:00.456'), uN)],     // a SECOND real id-less call: same model + tokens, own time
  // The fork copies the parent's history (same created times; the copy of the
  // id-less step has no id either) and adds its own call.
  fork: [step(T('09:59:00.000'), null), step(T('10:00:00.000'), uH), step(T('10:01:00.123'), uN),
         step(T('11:00:00.000'), uE)],
  decoy: [step(T('10:00:00.000'), uD)],
}[what];
writeDb(file, [{ name: 'steps', sql: STEPS, rows }, { name: 'gen_metadata', sql: GENS, rows: gens }]);
EOF
node "$AGFX" "$ROOT" "$FAKEHOME/.gemini/antigravity/conversations/$CID1.db" base
node "$AGFX" "$ROOT" "$FAKEHOME/.gemini/antigravity/conversations/$CID2.db" fork
node "$AGFX" "$ROOT" "$GCH/.gemini/antigravity/conversations/$CID3.db" decoy

start() { # $1 port, $2 log; PULSE_HOME + the discovery env come from the caller
  node "$ROOT/server.js" --port "$1" --no-update-check --no-open >"$2" 2>&1 & SRV=$!
  for _ in $(seq 1 80); do curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$1/api/health" && return 0; sleep 0.1; done
  return 1
}
stop() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""; }

# ---- B: run 1 — GEMINI_CLI_HOME, no GEMINI_DIR / ANTIGRAVITY_DIR ------------
PULSE_HOME=$W/ph1 GEMINI_CLI_HOME=$GCH start $PORT1 "$W/srv1.log" || { echo "FAIL  server 1 did not start"; FAIL=1; }
curl -s --max-time 20 "http://127.0.0.1:$PORT1/api/summary" > "$W/run1.json"
stop

# ---- C: run 2 — GEMINI_DIR pins the .gemini folder (wins over GEMINI_CLI_HOME)
PULSE_HOME=$W/ph2 GEMINI_DIR=$GCH/.gemini GEMINI_CLI_HOME=$GCH start $PORT2 "$W/srv2.log" || { echo "FAIL  server 2 did not start"; FAIL=1; }
curl -s --max-time 20 "http://127.0.0.1:$PORT2/api/summary" > "$W/run2.json"
stop

node -e '
const fs = require("fs");
const W = process.argv[1];
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 1e-6;
const read = (f) => { try { return JSON.parse(fs.readFileSync(W + "/" + f, "utf8")); } catch (_) { return {}; } };
const r1 = read("run1.json"), r2 = read("run2.json");
const mon = (s, k) => (s.periods || []).find((p) => p.key === k) || {};
const bm = (s, k) => mon(s, k).byModel || {};
const cost = (s, k, m) => (bm(s, k)[m] || {}).cost;
const msgs = (s, k, m) => (bm(s, k)[m] || {}).messages;
const want = (s, k, m, v, why) => ok(near(cost(s, k, m), v), "B: " + k + " " + m + " = " + v + ": " + why + " (got " + cost(s, k, m) + ")");

// Dated steps, read back from month periods (the entry'"'"'s own date decides).
want(r1, "2026-11", "gemini-4-carbon", 12.1, "intro 2/10 + 0.10 cached");
want(r1, "2026-12", "gemini-4-carbon", 24.2, "standard 4/20 + 0.20 cached");
want(r1, "2026-11", "gemini-4-argon", 12, "intro, shares the Carbon row");
want(r1, "2026-12", "gemini-4-argon", 24, "standard, shares the Carbon row");
want(r1, "2026-11", "gemini-2.5-pro", 11.25, "its own 1.25/10 before the shutdown");
want(r1, "2026-12", "gemini-2.5-pro", 4.575, "billed as 3.8 Flash after the 2026-12-01 routing");
for (const m of ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.7-flash"]) want(r1, "2026-12", m, 4.5, "December price");
// New rows (no unknown-model fallback).
want(r1, "2026-12", "gemini-3.5-flash-lite", 2.8, "0.30/2.50");
want(r1, "2026-12", "gemini-3.1-pro-preview-customtools", 1.41 + 2.62, "3.1 Pro price: one prompt under, one over 200K");
want(r1, "2026-12", "gemini-3.1-pro", 1.6 + 0.800004 + 1.8, "exactly 200K stays base; 199,000 + 1,001 tool-prompt tokens go long");
want(r1, "2026-12", "gemma-4-31b-it", 0, "free");
want(r1, "2026-12", "gemma-4-26b-a4b-it", 0, "free");
want(r1, "2026-10", "gemini-3.1-pro", 2.64, "300K prompt: 0.2M x 4 + 0.1M x 18 + 0.1M cached x 0.40");
// Cache savings follow the same tier; a free row reports no reads.
const cs10 = mon(r1, "2026-10").cacheSavings || {};
ok(near(cs10.saved, 0.36) && cs10.readTokens === 100000,
  "B: long-context cache savings = 0.1M x (4 - 0.40) = 0.36 over 100K reads; Gemma'"'"'s 1M free reads not counted (got " + JSON.stringify(cs10) + ")");
const cs09 = mon(r1, "2026-09").cacheSavings || {};
ok(near(cs09.saved, 0.09) && cs09.readTokens === 50000, "B: base-tier cache savings = 0.05M x (2 - 0.20) = 0.09 (got " + JSON.stringify(cs09) + ")");
ok(near(cs10.writePremium, 0), "B: Google rows carry no cache-write premium (no log reports writes)");

// Discovery: GEMINI_CLI_HOME is a HOME; the Seatbelt root is read and deduped.
want(r1, "2026-12", "gemini-3.5-flash", 10.5, "the macOS Seatbelt session under <home>/.cache/.gemini/tmp is read");
ok(msgs(r1, "2026-12", "gemini-3-flash") === 1 && near(cost(r1, "2026-12", "gemini-3-flash"), 3.5),
  "B: an id present in both Gemini roots counts once (got " + msgs(r1, "2026-12", "gemini-3-flash") + " msgs)");
ok(!bm(r1, "2026-12")["gemini-3.1-flash-lite"], "B: <GEMINI_CLI_HOME>/tmp (the old reading of the variable) is NOT read");
ok(!bm(r1, "2026-12")["gemini-2.5-flash-lite"], "B: the OS home'"'"'s ~/.gemini is not Gemini CLI'"'"'s while GEMINI_CLI_HOME is set");

// Antigravity: default folder under the OS home, not GEMINI_CLI_HOME.
const ag1 = (mon(r1, "2026-12").bySource || {}).antigravity || {};
ok(near(ag1.cost, 0.9 + 1.8 + 1.8 + 2.1) && ag1.messages === 4,
  "B: Antigravity = 6.60 over 4 calls — the fork'"'"'s copies (with AND without a response id) count once, two distinct id-less calls count twice (got " + ag1.cost + " / " + ag1.messages + ")");
ok(!bm(r1, "2026-12")["gemini-3-pro"], "B: Antigravity does not follow GEMINI_CLI_HOME (the decoy there is not read)");
const h = bm(r1, "2026-12")["gemini-4-hydrogen"] || {}, n = bm(r1, "2026-12")["gemini-4-neon"] || {};
ok(h.efforts && h.efforts.xhigh === 1 && near(h.cost, 0.9),
  "B: Antigravity hydrogen-xhigh -> gemini-4-hydrogen at its own 1.50/7.50 (0.90), effort xhigh (got " + JSON.stringify(h.efforts) + " / " + h.cost + ")");
ok(n.efforts && n.efforts.xhigh === 3 && n.messages === 4, "B: Antigravity neon-xhigh x3 -> gemini-4-neon effort xhigh, next to the 1 Gemini CLI call (got " + JSON.stringify(n.efforts) + " / " + n.messages + ")");
ok(near(n.cost, 18.15 + 1.8 + 1.8 + 2.1), "B: gemini-4-neon (CLI + Antigravity) = 23.85 (got " + n.cost + ")");
ok(!Object.keys(bm(r1, "2026-12")).some((m) => /-(x?high|low|medium)$/.test(m)), "B: no model row keeps an effort suffix");
const es = mon(r1, "2026-12").effortSpend || {};
ok(es.xhigh && es.xhigh.messages === 4, "B: effortSpend has an xhigh bucket (4 Antigravity calls) (got " + JSON.stringify(es.xhigh) + ")");

const log1 = fs.readFileSync(W + "/srv1.log", "utf8");
const unk = log1.split("\n").filter((l) => /unknown model/.test(l));
ok(unk.length === 0, "B: every model in the fixture prices from its own row — no unknown-model warning (got " + unk.join(" | ") + ")");

// ---- run 2: GEMINI_DIR wins and turns the Seatbelt root off.
ok(near(cost(r2, "2026-12", "gemini-4-carbon"), 24.2), "C: GEMINI_DIR=<GEMINI_CLI_HOME>/.gemini reads the same chats (carbon 24.20)");
ok(!bm(r2, "2026-12")["gemini-3.5-flash"], "C: with GEMINI_DIR set, the Seatbelt root is not read");
ok(msgs(r2, "2026-12", "gemini-3-flash") === 1, "C: the session-a copy of the shared id is still there");
const ag2 = (mon(r2, "2026-12").bySource || {}).antigravity || {};
ok(near(ag2.cost, 1.4) && ag2.messages === 1 && near(cost(r2, "2026-12", "gemini-3-pro"), 1.4),
  "C: Antigravity follows GEMINI_DIR (<GEMINI_DIR>/antigravity: only the decoy, gemini-3-pro-high -> 1.40) (got " + ag2.cost + ")");
const log2 = fs.readFileSync(W + "/srv2.log", "utf8");
ok(!/unknown model/.test(log2), "C: no unknown-model warning");
process.exit(fail);
' "$W" || FAIL=1

echo "---- exit $FAIL"
exit $FAIL
