#!/bin/bash
# v2.5.0 OpenAI price refresh (re-verified 2026-12-11 against OpenAI's pricing
# page, model pages, API changelog and deprecations page, and Codex's model
# catalog):
#   A  new rows price SILENTLY at their published rates — GPT-6.3 Astra,
#      GPT-6.2 Astra/Sol, GPT-6.1 Terra, GPT-6 Cyber, gpt-5.5-cyber-preview,
#      the Law / Healthcare configurations and GPT-6 Rosalind (cached rate,
#      30-minute cache write, >272K tier, Fast where published);
#   B  Ultrafast: GPT-6.1 Sol 6×; GPT-6.2 Astra/Sol at the 3× promo before
#      2027-03-01T08:00Z and 6× from then (an EXCLUSIVE untilMs step keyed on
#      the entry's own timestamp); rows without Ultrafast price standard;
#   C  GPT-5.6 Sol (+ the gpt-5.6 alias and Daybreak Blue): $5/$30 list, the
#      $4/$20 promo 2026-08-21..2026-11-30 (entry-local dates), list again
#      from 2026-12-01;
#   D  the >272K tier on gpt-5.4-pro / gpt-5.5-pro; Fast multipliers on
#      gpt-4.1 (1.75×), 4.1-mini (1.75×), 4o (1.7×), 4o-mini (5/3×), none on
#      4.1-nano; a dated 4o snapshot inherits its row's multiplier;
#   E  fast-mode premium and cache economics follow the new multipliers;
#   F  Codex's "ultra" reasoning effort passes through to the payload, and the
#      web effort ramp (web/src/effort.js) ranks it above max under its own
#      name — never as Claude Code's "Ultracode".
# Every entry is pinned to a fixed date (never Date.now()), TZ=UTC so an
# entry-local date equals its UTC date. Owns port 5121 (range 5121-5129) and
# fails fast if it is busy. No network: --no-update-check, no mocks needed.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
SRV=""
cleanup() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT
PORT=5121

# ---- containment ------------------------------------------------------------------
# Inherited BURNGLASS_* overrides are read BEFORE the PULSE_* spellings this
# suite sets (envv), so drop them all.
for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
CL=$TMP/claude; CX=$TMP/codex; PH=$TMP/home-bg; FH=$TMP/profile
mkdir -p "$CL/projects" "$CX/sessions/2026/12/11" "$PH" "$FH/AppData/Roaming" "$FH/AppData/Local" \
  "$TMP/gemini" "$TMP/antigravity" "$TMP/continue" "$TMP/cline" "$TMP/roo"
export HOME="$FH"
IS_WIN=0
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
if [ "$IS_WIN" = 1 ]; then
  # Node's os.homedir() reads USERPROFILE on Windows and IGNORES $HOME.
  USERPROFILE=$(cygpath -w "$FH" 2>/dev/null); APPDATA=$(cygpath -w "$FH/AppData/Roaming" 2>/dev/null)
  LOCALAPPDATA=$(cygpath -w "$FH/AppData/Local" 2>/dev/null)
  export USERPROFILE APPDATA LOCALAPPDATA
fi
export CLAUDE_DIR="$CL" CODEX_DIR="$CX" GEMINI_DIR="$TMP/gemini" ANTIGRAVITY_DIR="$TMP/antigravity" \
  CONTINUE_DIR="$TMP/continue" CLINE_DIR="$TMP/cline" ROO_DIR="$TMP/roo" PULSE_HOME="$PH" \
  PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_NO_UPDATE_CHECK=1 PULSE_SUMMARY_MEMO_MS=0 TZ=UTC
# Fail closed unless every node process below resolves the FAKE profile.
GOT=$(node -p 'require("path").resolve(require("os").homedir()).toLowerCase()')
WANT=$(node -p 'require("path").resolve(process.argv[1]).toLowerCase()' "$FH")
if [ -z "$GOT" ] || [ "$GOT" != "$WANT" ]; then
  echo "FAIL  os.homedir() is '$GOT', not the fixture profile '$WANT' — refusing to run"; exit 1
fi
# Port check by BINDING (a refused connect takes ~2 s on Windows, so a curl
# probe can't tell free from busy there).
if ! node -e 'require("net").createServer().once("error", (e) => { console.log(e.code); process.exit(1); })
  .listen(+process.argv[1], "127.0.0.1", function () { this.close(() => process.exit(0)); })' $PORT >/dev/null; then
  echo "FAIL  port $PORT is busy — stop whatever holds it"; exit 1
fi

# ---- fixture: Codex rollouts on pinned dates -----------------------------------------
# Turn = [model, uncached in, out, cached, cache-written, service tier, effort].
# The tier arrives as a thread_settings_applied snapshot (as Codex persists
# it), the model + effort in turn_context, usage in last_token_usage.
node -e '
const fs = require("fs");
const dir = process.argv[1] + "/sessions/2026/12/11/";
const iso = (ms) => new Date(ms).toISOString();
const roll = (sid, base, turns) => {
  const out = [{ timestamp: iso(base - 60e3), type: "session_meta", payload: { session_id: sid, cwd: "/p" } }];
  turns.forEach(([m, inp, o, cached, written, tier, effort], i) => {
    const t = base + (i + 1) * 60e3;
    out.push({ timestamp: iso(t - 10e3), type: "event_msg", payload: { type: "thread_settings_applied",
      thread_settings: Object.assign({ model: m, model_provider_id: "openai" }, tier ? { service_tier: tier } : {}) } });
    out.push({ timestamp: iso(t), type: "turn_context", payload: { turn_id: sid + "-t" + i, model: m, effort: effort || "medium" } });
    const u = { input_tokens: inp + cached + written, cached_input_tokens: cached, cache_write_input_tokens: written,
                output_tokens: o, total_tokens: inp + cached + written + o };
    out.push({ timestamp: iso(t + 30e3), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: u } } });
  });
  fs.writeFileSync(dir + "rollout-" + sid + ".jsonl", out.map((l) => JSON.stringify(l)).join("\n") + "\n");
};
const K = 100000, M = 1000000;
// ---- October 2026: GPT-6.1 Sol Ultrafast (since 2026-10-08) + GPT-6.1 Terra
roll("oct-sol", Date.parse("2026-10-09T12:00:00Z"), [
  ["eu.openai.gpt-6.1-sol", K, M, 0, 0, "ultrafast", "ultra"],  // 6 x (0.2 + 10) = 61.2, effort "ultra"
]);
roll("oct-terra", Date.parse("2026-10-27T12:00:00Z"), [
  ["gpt-6.1-terra", K, M, K, 0, null],           // 0.1 + 5 + 0.005 = 5.105
  ["gpt-6.1-terra", 3 * K, K, 0, 0, "priority"], // >272K + Fast: 2 x (0.3 x 2 + 0.1 x 7.5) = 2.7
  ["gpt-6.1-terra", K, M, 0, 0, "ultrafast"],    // no Ultrafast price -> standard 0.1 + 5 = 5.1
]);
// ---- November 2026: GPT-6.2 (launch 2026-11-17), GPT-6 Cyber, specialized, Sol promo last day
roll("nov-62", Date.parse("2026-11-20T11:00:00Z"), [
  ["gpt-6.2-sol", K, M, K, 0, null],             // 0.2 + 10 + 0.01 = 10.21
  ["gpt-6.2-sol", K, M, 0, 0, "ultrafast"],      // PROMO 3 x 10.2 = 30.6
  ["gpt-6.2-sol", 3 * K, K, 0, 0, "priority"],   // >272K + Fast: 2 x (0.3 x 4 + 0.1 x 15) = 5.4
  ["gpt-6.2-astra", K, M, K, 0, null],           // 0.8 + 40 + 0.04 = 40.84
  ["gpt-6.2-astra", K, M, 0, 0, "ultrafast"],    // PROMO 3 x 40.8 = 122.4
  // 200K uncached + 100K written = 300K prompt > 272K: 0.2 x 40 + 0.1 x 25 x 2 + 0.1 x 150 = 28
  ["gpt-6-cyber", 2 * K, K, 0, K, null],
  ["gpt-6-cyber", K, M, 0, 0, "priority"],       // no Fast price -> standard 2 + 100 = 102
]);
roll("nov-spec", Date.parse("2026-11-25T12:00:00Z"), [
  ["gpt-6.2-astra-law", K, M, 0, 0, "priority"],        // Law = Standard only -> 0.8 + 40 = 40.8
  ["gpt-6-astra-law", K, M, 0, 0, null],                // 1 + 50 = 51
  ["gpt-6.2-astra-healthcare", K, M, 0, 0, "priority"], // Healthcare Fast 2x -> 81.6
  ["gpt-6.2-sol-healthcare", K, M, 0, 0, null],         // 10.2
  ["gpt-6-astra-healthcare", K, M, 0, 0, "ultrafast"],  // no Ultrafast -> standard 51
  ["gpt-6.1-sol-healthcare", K, M, 0, 0, "priority"],   // Fast 2x -> 20.4
  ["gpt-6-rosalind", 3 * K, K, 0, 0, "priority"],       // >272K, no Fast: 0.3 x 20 + 0.1 x 75 = 13.5
]);
// The promo LAST day: 2026-11-30 23:01:30Z / 23:02:30Z (TZ=UTC -> Nov 30 local)
roll("nov-sol", Date.parse("2026-11-30T23:00:00Z"), [
  ["gpt-5.6-sol", K, M, 0, 0, null],                // 0.4 + 20 = 20.4
  ["gpt-daybreak-blue-latest", K, M, 0, 0, null],   // Sol row object -> 20.4
]);
// ---- December 2026: Sol list again, Pro long context, 4.x Fast, GPT-6.3 Astra
roll("dec-sol", Date.parse("2026-12-01T00:00:00Z"), [
  ["gpt-5.6-sol", K, M, 0, 0, null],                // 0.5 + 30 = 30.5
  ["gpt-daybreak-blue-latest", K, M, 0, 0, null],   // 30.5
]);
roll("dec-misc", Date.parse("2026-12-05T12:00:00Z"), [
  ["gpt-5.5-cyber-preview", K, M, 0, 0, "priority"], // no Fast row -> 1.25 + 75 = 76.25
  ["gpt-5.4-pro", 3 * K, K, 0, 0, null],             // >272K: 0.3 x 60 + 0.1 x 270 = 45
  ["gpt-5.5-pro", 3 * K, K, 0, 0, null],             // 45
  ["gpt-4.1", M, M, M, 0, "priority"],               // 1.75 x (2 + 8 + 0.5) = 18.375
  ["gpt-4.1-mini", M, M, M, 0, "priority"],          // 1.75 x (0.4 + 1.6 + 0.1) = 3.675
  ["gpt-4o", M, M, M, 0, "priority"],                // 1.7 x (2.5 + 10 + 1.25) = 23.375
  ["gpt-4o-mini", M, M, M, 0, "priority"],           // 5/3 x (0.15 + 0.6 + 0.075) = 1.375
  ["gpt-4.1-nano", M, M, M, 0, "priority"],          // no Fast row -> 0.1 + 0.4 + 0.025 = 0.525
  ["gpt-4o-2024-08-06", M, M, M, 0, "priority"],     // dated snapshot -> the 4o row: 23.375
]);
roll("dec-63", Date.parse("2026-12-11T00:00:00Z"), [
  ["gpt-6.3-astra", K, M, K, 0, null],               // 0.8 + 40 + 0.04 = 40.84
  ["gpt-6.3-astra", K, M, 0, 0, "priority"],         // Fast 2x -> 81.6
  ["gpt-6.3-astra", K, M, 0, 0, "ultrafast"],        // no Ultrafast -> standard 40.8
]);
' "$CX"

node "$ROOT/server.js" --port $PORT --no-update-check >"$TMP/srv.log" 2>&1 & SRV=$!
for _ in $(seq 1 100); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health" && break; sleep 0.1; done
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/out.json"
kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""

node -e '
const fs = require("fs");
const [tmp, root] = process.argv.slice(1);
let s = {};
try { s = JSON.parse(fs.readFileSync(tmp + "/out.json", "utf8")); } catch (e) { console.log("FAIL  no summary from the server: " + e.message); }
const log = fs.readFileSync(tmp + "/srv.log", "utf8");
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, b, eps) => typeof a === "number" && Math.abs(a - b) < (eps || 0.0005);
const mon = (k) => (s.periods || []).find((p) => p.key === k) || {};
const byM = (k, m) => ((mon(k).byModel || {})[m] || null);
const chk = (k, m, want, why) => { const r = byM(k, m); ok(r && near(r.cost, want), k + " " + m + " = $" + want + ": " + why + " (got " + (r ? r.cost : "missing") + ")"); };

// ---- A/B/C/D: per-model costs from the live server ------------------------------
chk("2026-10", "eu.openai.gpt-6.1-sol", 61.2, "GPT-6.1 Sol Ultrafast 6x (Bedrock id -> canonical row)");
chk("2026-10", "gpt-6.1-terra", 12.905, "Terra 5.105 + Fast long-context 2.7 + Ultrafast-without-price 5.1");
chk("2026-11", "gpt-6.2-sol", 46.21, "6.2 Sol 10.21 + Ultrafast PROMO 3x 30.6 + Fast long-context 5.4");
chk("2026-11", "gpt-6.2-astra", 163.24, "6.2 Astra 40.84 + Ultrafast PROMO 3x 122.4");
chk("2026-11", "gpt-6-cyber", 130, ">272K incl. a 1.25x write 28 + Fast-without-price 102");
for (const [m, want, why] of [
  ["gpt-6.2-astra-law", 40.8, "Law has no Fast tier -> standard"],
  ["gpt-6-astra-law", 51, "$10/$50 promo rate"],
  ["gpt-6.2-astra-healthcare", 81.6, "Healthcare Fast 2x"],
  ["gpt-6.2-sol-healthcare", 10.2, "$2/$10"],
  ["gpt-6-astra-healthcare", 51, "no Ultrafast -> standard"],
  ["gpt-6.1-sol-healthcare", 20.4, "Healthcare Fast 2x"],
  ["gpt-6-rosalind", 13.5, ">272K tier, no Fast"],
]) chk("2026-11", m, want, why);
chk("2026-11", "gpt-5.6-sol", 20.4, "the promo LAST day (2026-11-30) still at $4/$20");
chk("2026-11", "gpt-daybreak-blue-latest", 20.4, "Daybreak Blue shares the dated Sol row");
chk("2026-12", "gpt-5.6-sol", 30.5, "2026-12-01 back at the $5/$30 list price");
chk("2026-12", "gpt-daybreak-blue-latest", 30.5, "Daybreak Blue follows Sol to $5/$30");
for (const [m, want, why] of [
  ["gpt-5.5-cyber-preview", 76.25, "its own row (was the logged default), no Fast row"],
  ["gpt-5.4-pro", 45, ">272K tier $60/$270 (was $30/$180 = 27)"],
  ["gpt-5.5-pro", 45, ">272K tier $60/$270"],
  ["gpt-4.1", 18.375, "Fast 1.75x"], ["gpt-4.1-mini", 3.675, "Fast 1.75x"],
  ["gpt-4o", 23.375, "Fast 1.7x"], ["gpt-4o-mini", 1.375, "Fast 5/3x"],
  ["gpt-4.1-nano", 0.525, "no Fast row -> standard"],
  ["gpt-4o-2024-08-06", 23.375, "dated snapshot inherits the 4o Fast multiplier"],
  ["gpt-6.3-astra", 163.24, "40.84 + Fast 81.6 + Ultrafast-without-price 40.8"],
]) chk("2026-12", m, want, why);

// ---- E: fast-mode premium and cache economics ---------------------------------------
const fp = (k) => (mon(k).speedSpend || {}).fastPremium;
// Oct: 6.1 Sol Ultrafast (61.2 - 10.2) + Terra Fast (2.7 - 1.35) + Terra "ultrafast" 0 = 52.35
ok(near(fp("2026-10"), 52.35), "Oct fast premium = 51 + 1.35 + 0 = 52.35 (got " + fp("2026-10") + ")");
// Nov: 6.2 Sol UF 20.4 + Fast 2.7, 6.2 Astra UF 81.6, Cyber 0, Law 0,
// 6.2 Astra Healthcare 40.8, 6 Astra Healthcare UF 0, 6.1 Sol Healthcare 10.2, Rosalind 0 = 155.7
ok(near(fp("2026-11"), 155.7), "Nov fast premium = 20.4 + 2.7 + 81.6 + 40.8 + 10.2 = 155.7 (got " + fp("2026-11") + ")");
// Dec: 4.1 7.875 + 4.1-mini 1.575 + 4o 9.625 + 4o-mini 0.55 + nano 0 + dated 4o 9.625
// + 6.3 Astra Fast 40.8 (its "ultrafast" turn and the cyber-preview "priority" turn add 0) = 70.05
ok(near(fp("2026-12"), 70.05), "Dec fast premium = 29.25 (4.x) + 40.8 (6.3 Astra) = 70.05 (got " + fp("2026-12") + ")");
const cs = (k) => mon(k).cacheSavings || {};
// The only cache write in November: Cyber 100K x $20 x 0.25 x 2 (long context) = 1.0
ok(near(cs("2026-11").writePremium, 1.0), "Nov cache-write premium = Cyber 1.25x write at long context = 1.0 (got " + cs("2026-11").writePremium + ")");
// Nov reads: 6.2 Sol 100K x (2 - 0.10) + 6.2 Astra 100K x (8 - 0.40) = 0.19 + 0.76 = 0.95 (the 5% cached rates)
ok(near(cs("2026-11").saved, 0.95), "Nov cache saving uses the 5% cached rates: 0.19 + 0.76 = 0.95 (got " + cs("2026-11").saved + ")");
// Dec reads scale with the Fast multiplier: 4.1 1.5x1.75 + 4.1-mini 0.3x1.75 + 4o 1.25x1.7 + 4o-mini 0.075x5/3
// + nano 0.075 + dated 4o 2.125 + 6.3 Astra 0.1 x 7.6 = 2.625 + 0.525 + 2.125 + 0.125 + 0.075 + 2.125 + 0.76 = 8.36
ok(near(cs("2026-12").saved, 8.36), "Dec cache saving scales with each Fast multiplier = 8.36 (got " + cs("2026-12").saved + ")");

// ---- F: Codex "ultra" effort passes through -------------------------------------------
const oct = mon("2026-10");
const us = (oct.effortSpend || {}).ultra;
ok(us && us.messages === 1 && near(us.cost, 61.2), "Oct effortSpend has an \"ultra\" bucket (1 msg, $61.2) (got " + JSON.stringify(us) + ")");
const ef = (byM("2026-10", "eu.openai.gpt-6.1-sol") || {}).efforts || {};
ok(ef.ultra === 1 && !(oct.effortSpend || {}).ultracode, "the model row counts effort \"ultra\" and nothing is filed as ultracode (got " + JSON.stringify(ef) + ")");

// ---- every new id prices silently ------------------------------------------------------
const unk = log.split("\n").filter((l) => /unknown model/.test(l));
ok(unk.length === 0, "no unknown-model warning for any refreshed row (got " + unk.length + ": " + unk.join(" | ") + ")");

// ---- direct price-model checks (pinned timestamps; TZ=UTC) ----------------------------
const S = require(root + "/server.js");
const E = (model, ts, o) => Object.assign({ provider: "openai", model, ts: ts == null ? null : Date.parse(ts),
  inputTokens: 0, outputTokens: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, webSearches: 0, speed: "standard" }, o || {});
const UF = { inputTokens: 1e5, outputTokens: 1e6, speed: "fast", serviceTier: "ultrafast" };
const c = (m, ts, o) => S.costForEntry(E(m, ts, o));
const eq = (got, want, msg) => ok(near(got, want), msg + " = " + want + " (got " + got + ")");
// B: the GPT-6.2 promo step is EXCLUSIVE at 2027-03-01T08:00Z (00:00 PST).
eq(c("gpt-6.2-sol", "2027-03-01T07:59:59.999Z", UF), 30.6, "6.2 Sol Ultrafast one ms before the step: 3x");
eq(c("gpt-6.2-sol", "2027-03-01T08:00:00.000Z", UF), 61.2, "6.2 Sol Ultrafast at 2027-03-01T08:00Z: 6x list");
eq(c("gpt-6.2-astra", "2027-02-28T23:00:00Z", UF), 122.4, "6.2 Astra Ultrafast on 2027-02-28: 3x");
eq(c("gpt-6.2-astra", "2027-03-01T08:00:00Z", UF), 244.8, "6.2 Astra Ultrafast from the step: 6x");
eq(c("us.openai.gpt-6.2-sol", "2026-12-01T12:00:00Z", { ...UF, inputTokens: 3e5, outputTokens: 1e5 }), 8.1,
   "6.2 Sol Ultrafast promo x long context (Bedrock id): 3 x (1.2 + 1.5)");
eq(c("gpt-6.2-sol", null, UF), 61.2, "an entry without a timestamp gets the row (list 6x), never the promo");
eq(c("gpt-6.2-sol", "2026-12-01T12:00:00Z", { inputTokens: 1e5, outputTokens: 1e6, speed: "fast", serviceTier: "priority" }), 20.4,
   "6.2 Sol Fast is 2x, untouched by the Ultrafast step");
eq(c("gpt-6.1-sol", "2026-10-09T12:00:00Z", { ...UF, inputTokens: 3e5, outputTokens: 1e5 }), 16.2, "6.1 Sol Ultrafast x long context: 6 x (1.2 + 1.5)");
eq(c("gpt-6.1-sol", "2026-10-09T12:00:00Z", { speed: "fast", serviceTier: "ultrafast", cacheWrite5m: 1e5 }), 1.5, "6.1 Sol Ultrafast cache write: 100K x $15");
eq(c("gpt-6-sol", "2026-12-01T12:00:00Z", UF), 10.2, "GPT-6 Sol still has no Ultrafast price -> standard");
// A: the 30-minute cache-write rate per row (100K written, standard — written
// tokens count toward the 272K prompt, so 1M would hit the long-context tier).
for (const [m, want, why] of [
  ["gpt-6.3-astra", 1, "1.25 x $8"], ["gpt-6.2-astra", 1, "1.25 x $8"], ["gpt-6.2-sol", 0.25, "1.25 x $2"],
  ["gpt-6.1-terra", 0.125, "1.25 x $1"], ["gpt-6-cyber", 2.5, "1.25 x $20"], ["gpt-6-rosalind", 1.25, "1.25 x $10"],
  ["gpt-6.2-astra-law", 1, "1.25 x $8"], ["gpt-6.2-sol-healthcare", 0.25, "1.25 x $2"],
  ["gpt-6-astra-law", 1, "no published write price -> plain input $10"], ["gpt-6.1-sol-healthcare", 0.2, "plain input $2"],
  ["gpt-5.5-cyber-preview", 1.25, "plain input $12.50"],
]) eq(c(m, "2026-12-05T12:00:00Z", { cacheWrite5m: 1e5 }), want, m + " 100K cache-written (" + why + ")");
// ...and the written tokens DO count toward the >272K test: 300K written on 6.2 Sol = 0.3 x 2.5 x 2 = 1.5
eq(c("gpt-6.2-sol", "2026-12-05T12:00:00Z", { cacheWrite5m: 3e5 }), 1.5, "6.2 Sol 300K cache-written crosses 272K: long-context write rate");
eq(c("gpt-5.5-cyber", "2026-12-05T12:00:00Z", { inputTokens: 1e5, outputTokens: 1e6 }), 76.25, "the bare gpt-5.5-cyber key prices like the preview id");
// Healthcare configs of 2026-12-11 + the Rosalind research/discovery rows (verified 2026-12-13)
eq(c("gpt-6.3-astra-healthcare", "2026-12-12T12:00:00Z", { inputTokens: 1e5, outputTokens: 1e6, speed: "fast", serviceTier: "priority" }), 81.6, "6.3 Astra Healthcare Fast 2x: 2 x (0.8 + 40)");
eq(c("gpt-6.1-terra-healthcare", "2026-12-12T12:00:00Z", { inputTokens: 3e5, outputTokens: 1e5 }), 1.35, "6.1 Terra Healthcare >272K: 0.3 x 2 + 0.1 x 7.5");
eq(c("gpt-6-luna-healthcare", "2026-12-12T12:00:00Z", { cacheWrite5m: 1e5 }), 0.0125, "6 Luna Healthcare 100K cache-written: 1.25 x $0.10");
eq(c("gpt-rosalind-research", "2026-12-12T12:00:00Z", { inputTokens: 3e5, outputTokens: 1e5, speed: "fast", serviceTier: "priority" }), 4, "Rosalind Research: no long-context tier, no Fast -> 0.3 x 5 + 0.1 x 25");
eq(c("gpt-rosalind-discovery", "2026-12-12T12:00:00Z", { inputTokens: 1e5, cacheRead: 1e6 }), 1, "Rosalind Discovery cached $0.50: 0.5 + 0.5");
// C: GPT-5.6 Sol steps on entry-local dates (TZ=UTC here).
const SOL = { inputTokens: 1e5, outputTokens: 1e6 };
eq(c("gpt-5.6-sol", "2026-08-20T23:59:00Z", SOL), 30.5, "Sol on 2026-08-20 (before the promo): $5/$30");
eq(c("gpt-5.6-sol", "2026-08-21T00:00:00Z", SOL), 20.4, "Sol on 2026-08-21 (promo start): $4/$20");
eq(c("gpt-5.6-sol", "2026-11-30T23:59:59Z", SOL), 20.4, "Sol on 2026-11-30 (promo last day): $4/$20");
eq(c("gpt-5.6-sol", "2026-12-01T00:00:00Z", SOL), 30.5, "Sol on 2026-12-01: $5/$30 list");
eq(c("gpt-5.6", "2026-12-01T00:00:00Z", SOL), 30.5, "the gpt-5.6 alias follows Sol");
eq(c("gpt-5.6-sol", "2026-12-01T12:00:00Z", { ...SOL, speed: "fast", serviceTier: "priority" }), 61, "Sol Fast on the list price: 2 x 30.5");
eq(c("gpt-5.6-sol", "2026-12-01T12:00:00Z", { inputTokens: 3e5, outputTokens: 1e5 }), 7.5, "Sol >272K on the list price: 0.3 x 10 + 0.1 x 45");
eq(c("gpt-5.6-sol", null, SOL), 30.5, "Sol without a timestamp: the $5/$30 row");
// D: the Pro >272K threshold counts cached tokens and is STRICTLY over.
eq(c("gpt-5.4-pro", "2026-12-05T12:00:00Z", { inputTokens: 200000, cacheRead: 72000 }), 8.16, "5.4-pro at exactly 272K (cached incl.): base $30 on all of it");
eq(c("gpt-5.4-pro", "2026-12-05T12:00:00Z", { inputTokens: 200000, cacheRead: 72001 }), 16.32006, "5.4-pro one token over: 2x on input AND cached (no cache discount)");
eq(c("gpt-4o", "2026-12-05T12:00:00Z", { inputTokens: 1e6, outputTokens: 1e6, cacheRead: 1e6 }), 13.75, "gpt-4o standard is unchanged");

// ---- F: the web effort ramp (React-free module) ----------------------------------------
const path = require("path");
const { pathToFileURL } = require("url");
const src = (f) => fs.readFileSync(path.join(root, "web", "src", f), "utf8");
const lib = src("lib.js"), ui = src("ui.jsx"), bd = src(path.join("sections", "Breakdown.jsx")), act = src(path.join("sections", "Activity.jsx"));
const reexp = (lib.match(/export\s*\{([^}]*)\}\s*from\s*["\x27]\.\/effort\.js["\x27]/) || [])[1] || "";
ok(["EFFORT_LEVELS", "EFFORT_RAMP", "effortLabel", "effortBars", "effortRank"].every((n) => new RegExp("\\b" + n + "\\b").test(reexp)),
   "lib.js re-exports the effort helpers from effort.js (got {" + reexp.trim() + "})");
const fnBody = (ui.match(/export function EffortLabel[\s\S]*?\n\}/) || [""])[0];
ok(fnBody && !/["\x27]ultracode["\x27]\s*:/.test(fnBody) && /effortLabel\(lv\)/.test(fnBody),
   "ui.jsx EffortLabel names the level itself — \"ultra\" is never swapped for ultracode");
ok(/HIGH_OR_ABOVE = new Set\([^)]*["\x27]ultra["\x27]/.test(bd), "Breakdown counts ultra as high-or-above");
ok(/\beffortRank\b/.test(act) && !/EFFORT_LEVELS\.indexOf/.test(act), "Activity sorts session efforts with the shared effortRank");
import(pathToFileURL(path.join(root, "web", "src", "effort.js")).href).then((m) => {
  const L = m.EFFORT_LEVELS;
  ok(L.indexOf("ultra") === L.length - 1 && L.indexOf("max") === L.length - 2, "EFFORT_LEVELS ends max, ultra (got " + L.join(",") + ")");
  ok(m.effortRank("ultra") > m.effortRank("max") && m.effortRank("persistent") === -1, "effortRank: ultra above max; an unknown level ranks last");
  ok(m.effortBars("ultra") === 5 && m.effortBars("max") === 5 && m.effortBars("ultracode") === 5 && m.effortBars("persistent") === 0, "effortBars: ultra lights all five bars");
  ok(m.effortLabel("ultra") === "Ultra" && m.effortLabel("ultracode") === "Ultracode" && m.effortLabel("xhigh") === "Extra high", "effortLabel: Ultra / Ultracode / Extra high");
  ok(m.EFFORT_RAMP.ultra === "var(--ef5)" && m.EFFORT_RAMP.max === "var(--ef5)", "EFFORT_RAMP.ultra is the top ramp step");
  const sorted = ["low", "ultra", "persistent", "max"].sort((a, b) => m.effortRank(b) - m.effortRank(a));
  ok(sorted.join(",") === "ultra,max,low,persistent", "session levels sort ultra, max, low, then unknown (got " + sorted.join(",") + ")");
  process.exit(fail);
}).catch((e) => { console.log("FAIL  could not import web/src/effort.js: " + e.message); process.exit(1); });
' "$TMP" "$ROOT"
RES=$?
echo "---- exit $RES"
exit $RES
