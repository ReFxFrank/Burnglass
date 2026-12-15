#!/bin/bash
# v2.5.0 Anthropic pricing refresh (2026-12-11):
#  F  Microsoft Foundry fast-mode deployment ids (claude-opus-5-5-fast,
#     claude-fable-5-2-fast, claude-mythos-5-2-fast) price at the base row's
#     FAST rate, silently; speed:'fast' is inferred only when usage.speed is
#     absent (a recorded speed wins); an undocumented -fast id still LOGS;
#     cost, the standard baseline (fastPremium), the fast bucket and cache
#     economics agree
#  B  Bedrock REGIONAL endpoints (us./eu./apac./jp./au. prefixes) cost 1.1x on
#     Claude 4.5+ rows — every token category, never web search; global.,
#     us-gov. (GovCloud), a bare anthropic. id (Mantle / in-region), Vertex
#     @date ids, rows older than 4.5 and the list-price view stay at list
#  R  refusal fallback: every DECLINED attempt that produced output (a
#     `message` item before the `fallback_message`) is billed on top at its
#     own model; pre-output declines, sticky routing and ordinary turns add
#     nothing; multi-line messages and replays count it once; advisor calls
#     still add; the declined hop never becomes the presence's "model in use"
#  O  Opus 4.8's fast row is kept (not time-bound) after its 2026-11-30 end
#  W  web prettyModel shows "Opus 5.5 Fast" for a Foundry -fast id
# Pinned dates (Oct / Nov / Dec 2026), asserted through calendar-month periods
# and per-file parses, so the suite holds whenever it runs. Port 5101 only.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
SRV=""
cleanup() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT
PORT=5101

# ---------------------------------------------------------------- containment
# Inherited BURNGLASS_* overrides outrank PULSE_* in envv — drop them all, and
# pin every discovery root to the temp dir. On Windows os.homedir() reads
# USERPROFILE (HOME is ignored) and the server prefers %APPDATA% for the
# Claude desktop title store, so those go under $TMP too; then fail CLOSED if
# the home is not inside $TMP.
for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
IS_WIN=0; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
mkdir -p "$TMP/profile/AppData/Roaming" "$TMP/profile/AppData/Local" "$TMP/claude/projects/p" \
         "$TMP/pulse" "$TMP/none" "$TMP/tmpdir"
export HOME="$TMP/profile"
if [ "$IS_WIN" = 1 ]; then
  command -v cygpath >/dev/null 2>&1 || { echo "FAIL  no cygpath: cannot pin USERPROFILE — refusing to run"; echo "---- exit 1"; exit 1; }
  W=$(cygpath -w "$TMP/profile")
  export USERPROFILE="$W" APPDATA="$W\\AppData\\Roaming" LOCALAPPDATA="$W\\AppData\\Local"
  export TMP_NATIVE; TMP_NATIVE=$(cygpath -m "$TMP")
else
  export TMP_NATIVE="$TMP"
fi
export PULSE_HOME="$TMP/pulse" CLAUDE_DIR="$TMP/claude" CODEX_DIR="$TMP/none" GEMINI_DIR="$TMP/none" \
       ANTIGRAVITY_DIR="$TMP/none" CONTINUE_DIR="$TMP/none" CLINE_DIR="$TMP/none" ROO_DIR="$TMP/none" \
       PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_NO_UPDATE_CHECK=1 PULSE_SUMMARY_MEMO_MS=0 \
       PULSE_STARTUP_STUB="$TMP/startup.json"
if ! node -e '
const path = require("path"), os = require("os");
const norm = (p) => { const r = path.resolve(p); return process.platform === "win32" ? r.toLowerCase() : r; };
const t = norm(process.argv[1]);
const inside = (p) => p && (norm(p) + path.sep).startsWith(t + path.sep);
const bad = [["homedir", os.homedir()]].concat(process.platform === "win32"
  ? [["APPDATA", process.env.APPDATA], ["LOCALAPPDATA", process.env.LOCALAPPDATA]] : [])
  .filter(([, p]) => !inside(p));
if (bad.length) { console.log("FAIL  not contained in the temp dir: " + bad.map(([k, p]) => k + "=" + p).join(", ")); process.exit(1); }
' "$TMP_NATIVE"; then echo "---- exit 1"; exit 1; fi

# Fail fast if our port is taken: a stray listener would answer with someone
# else's data. A refused loopback connect takes ~2 s on Windows — node probe.
PSTATE=$(node -e '
const s = require("net").connect({ host: "127.0.0.1", port: +process.argv[1] });
const t = setTimeout(() => { s.destroy(); process.stdout.write("timeout"); }, 8000);
s.once("connect", () => { clearTimeout(t); s.destroy(); process.stdout.write("open"); });
s.once("error", () => { clearTimeout(t); process.stdout.write("free"); });
' $PORT)
if [ "$PSTATE" != "free" ]; then echo "FAIL  port $PORT busy ($PSTATE)"; echo "---- exit 1"; exit 1; fi

# ---------------------------------------------------------------- fixtures
node -e '
const fs = require("fs");
const dir = process.argv[1] + "/claude/projects/p";
const M = 1000000;
const A = (ts, sid, id, model, usage) => ({ type: "assistant", timestamp: ts, sessionId: sid, requestId: "r-" + id,
  cwd: "/p", message: { id: "m-" + id, model, usage } });
const w = (name, lines) => fs.writeFileSync(dir + "/" + name, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
const it = (type, model, inp, out, extra) => Object.assign({ type }, model ? { model } : {},
  { input_tokens: inp, output_tokens: out }, extra || {});

// R — October 2026: refusal fallback turns (top-level usage = served attempt).
const T = (d) => "2026-10-" + d + "T12:00:00.000Z";
const fin = { input_tokens: M, output_tokens: M };
w("oct-refusals.jsonl", [
  // mid-output decline: served Opus 5 (30) + declined Opus 5.5 1M/1M (24) = 54
  A(T("05"), "r-mid", "mid", "claude-opus-5-5", Object.assign({}, fin, { iterations: [
    it("message", "claude-opus-5-5", M, M), it("fallback_message", "claude-opus-5", M, M)] })),
  // decline BEFORE any output (output 0): not added -> served Opus 5.5 only = 24
  A(T("06"), "r-pre", "pre", "claude-fable-5-2", Object.assign({}, fin, { iterations: [
    it("message", "claude-fable-5-2", 500000, 0), it("fallback_message", "claude-opus-5-5", M, M)] })),
  // chain: Fable 5.2 (1M in + 10 out = 8.0004) -> Opus 5.5 (24) -> Sonnet 5.5 served (12) = 44.0004
  A(T("07"), "r-chain", "chain", "claude-fable-5-2", Object.assign({}, fin, { iterations: [
    it("message", "claude-fable-5-2", M, 10), it("message", "claude-opus-5-5", M, M),
    it("fallback_message", "claude-sonnet-5-5", M, M)] })),
  // a hop without its own model = the requested model message.model names: Sonnet 5.5 12 + served Opus 5 30 = 42
  A(T("08"), "r-nomodel", "nomodel", "claude-sonnet-5-5", Object.assign({}, fin, { iterations: [
    it("message", null, M, M), it("fallback_message", "claude-opus-5", M, M)] })),
  // sticky routing: only a fallback_message -> 30
  A(T("09"), "r-sticky", "sticky", "claude-opus-5", Object.assign({}, fin, { iterations: [
    it("fallback_message", "claude-opus-5", M, M)] })),
  // ordinary turn: its message item repeats the usage -> counted once = 12
  A(T("10"), "r-plain", "plain", "claude-sonnet-5-5", Object.assign({}, fin, { iterations: [
    it("message", null, M, M)] })),
  // declined hop with cache tokens, at ITS rates (Opus 5.5: 0.05x read, 1.25x 5m write):
  // 1000 out 0.02 + 1M read 0.2 + 1M write 5 = 5.22 ; served Opus 5 1M out = 25 -> 30.22
  A(T("11"), "r-cache", "cache", "claude-opus-5-5", { input_tokens: 0, output_tokens: M, iterations: [
    it("message", "claude-opus-5-5", 0, 1000, { cache_read_input_tokens: M,
      cache_creation: { ephemeral_5m_input_tokens: M, ephemeral_1h_input_tokens: 0 } }),
    it("fallback_message", "claude-opus-5", 0, M)] }),
  // fast request: served Opus 5 fast (60) + declined Opus 5.5 at ITS fast rate 8/40 (48) = 108
  A(T("12"), "r-fast", "fast", "claude-opus-5-5", Object.assign({ speed: "fast" }, fin, { iterations: [
    it("message", "claude-opus-5-5", M, M), it("fallback_message", "claude-opus-5", M, M)] })),
  // a hop that records its own speed keeps it: declined standard 24 + served fast 60 = 84
  A(T("13"), "r-fast2", "fast2", "claude-opus-5-5", Object.assign({ speed: "fast" }, fin, { iterations: [
    it("message", "claude-opus-5-5", M, M, { speed: "standard" }), it("fallback_message", "claude-opus-5", M, M)] })),
  // advisor + decline in one turn: declined Opus 5.5 24 + advisor Opus 5 1M in 5 + served Sonnet 5.5 12 = 41
  A(T("14"), "r-adv", "adv", "claude-opus-5-5", Object.assign({}, fin, { iterations: [
    it("message", "claude-opus-5-5", M, M), it("advisor_message", "claude-opus-5", M, 0),
    it("fallback_message", "claude-sonnet-5-5", M, M)] })),
  // Claude Code >= 2.1.281 multi-line message: an early PARTIAL line (no iterations), the final line
  // (iterations incl. a declined hop), and a REPLAY of the final line -> served Opus 5 30 + declined
  // Opus 5.5 1M in + 0.5M out 14 = 44, the decline counted ONCE
  A(T("15"), "r-multi", "multi", "claude-opus-5-5", { input_tokens: M, output_tokens: 8 }),
  A("2026-10-15T12:00:05.000Z", "r-multi", "multi", "claude-opus-5-5", Object.assign({}, fin, { iterations: [
    it("message", "claude-opus-5-5", M, 500000), it("fallback_message", "claude-opus-5", M, M)] })),
  A("2026-10-15T12:00:05.000Z", "r-multi", "multi", "claude-opus-5-5", Object.assign({}, fin, { iterations: [
    it("message", "claude-opus-5-5", M, 500000), it("fallback_message", "claude-opus-5", M, M)] })),
]);

// F + O — November 2026: Foundry -fast ids; Opus 4.8 fast before its 11-30 end.
const N = (d) => "2026-11-" + d + "T12:00:00.000Z";
w("nov-foundry.jsonl", [
  A(N("02"), "f-opus", "fo", "claude-opus-5-5-fast", { input_tokens: M, output_tokens: M }),                     // 48 (inferred fast)
  A(N("03"), "f-fable", "ff", "claude-fable-5-2-fast", { input_tokens: M, output_tokens: M, speed: "fast" }),     // 96
  A(N("04"), "f-mythos", "fm", "claude-mythos-5-2-fast", { input_tokens: M, output_tokens: M, cache_read_input_tokens: M }), // 16+80+0.4 = 96.4
  A(N("05"), "f-std", "fs", "claude-opus-5-5-fast", { input_tokens: M, output_tokens: M, speed: "standard" }),   // 24 (recorded speed wins)
  A(N("06"), "f-guard", "fg", "claude-opus-5-fast", { input_tokens: M, output_tokens: M }),                      // undocumented: logs, Opus 5 standard 30
  A(N("15"), "o48", "o48", "claude-opus-4-8", { input_tokens: M, output_tokens: M, speed: "fast" }),             // 60
]);

// B — December 2026: Bedrock / Vertex partner ids (1M in + 1M out unless noted).
const D = (d, h) => "2026-12-0" + d + "T" + (h || "12") + ":00:00.000Z";
const io = { input_tokens: M, output_tokens: M };
w("dec-bedrock.jsonl", [
  A(D(1), "b1", "b1", "us.anthropic.claude-opus-5-5", io),                          // 24 x 1.1 = 26.4
  A(D(1, "13"), "b2", "b2", "eu.anthropic.claude-sonnet-4-5-20250929-v1:0", io),    // 18 x 1.1 = 19.8
  A(D(1, "14"), "b3", "b3", "apac.anthropic.claude-haiku-4-5-20251001-v1:0", io),   // 6 x 1.1 = 6.6
  A(D(2), "b4", "b4", "global.anthropic.claude-opus-5-5", io),                      // 24 (global: no premium)
  A(D(2, "13"), "b5", "b5", "us-gov.anthropic.claude-sonnet-4-5-20250929-v1:0", io),// 18 (GovCloud)
  A(D(2, "14"), "b6", "b6", "anthropic.claude-opus-5-5", io),                       // 24 (bare: Mantle / in-region)
  A(D(3), "b7", "b7", "us.anthropic.claude-opus-4-1-20250805-v1:0", io),            // 90 (pre-4.5: no premium)
  A(D(3, "13"), "b8", "b8", "claude-sonnet-4-5@20250929", io),                      // 18 (Vertex: no region)
  // regional + cache: (1M read x 4 x 0.05 + 1M 5m write x 4 x 1.25) x 1.1 = 5.72
  A(D(4), "b9", "b9", "jp.anthropic.claude-opus-5-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: M,
    cache_creation: { ephemeral_5m_input_tokens: M, ephemeral_1h_input_tokens: 0 } }),
  // regional + fast (the standard baseline carries the premium too): 48 x 1.1 = 52.8, premium 26.4
  A(D(4, "13"), "b10", "b10", "au.anthropic.claude-opus-5-5", { input_tokens: M, output_tokens: M, speed: "fast" }),
]);

// Live line (now - 1 min): a requested Haiku 5.5 declined mid-output, Sonnet 5
// served. The declined entry shares the timestamp and sorts AFTER the served
// one, so without the helper rule it would become the presence model.
w("live.jsonl", [
  A(new Date(Date.now() - 60e3).toISOString(), "live", "live", "claude-haiku-5-5", { input_tokens: 1000, output_tokens: 1000,
    iterations: [it("message", "claude-haiku-5-5", 1000, 50), it("fallback_message", "claude-sonnet-5", 1000, 1000)] }),
]);
' "$TMP"

# ---------------------------------------------------------------- server run
node "$ROOT/server.js" --port $PORT --no-update-check >"$TMP/srv.log" 2>&1 &
SRV=$!
for _ in $(seq 1 40); do
  curl -s -m 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 0.25
done
curl -s -m 10 "http://127.0.0.1:$PORT/api/summary" > "$TMP/out.json"
kill $SRV 2>/dev/null; SRV=""

node -e '
const fs = require("fs");
const [T, ROOT] = process.argv.slice(1);
const S = require(ROOT + "/server.js");
console.warn = () => {}; // the unit calls below re-log the deliberate guard id; the SERVER log is what is asserted
let s = {};
try { s = JSON.parse(fs.readFileSync(T + "/out.json", "utf8")); } catch (_) {}
const log = fs.readFileSync(T + "/srv.log", "utf8");
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, b, eps) => typeof a === "number" && Math.abs(a - b) < (eps || 1e-6);
const mon = (k) => (s.periods || []).find((p) => p.key === k) || {};
const bm = (k, m) => ((mon(k).byModel || {})[m] || {}).cost;
const f2 = (v) => (typeof v === "number" ? +v.toFixed(6) : v);
ok(Array.isArray(s.periods), "server answered /api/summary");
ok(s.selfCheck && s.selfCheck.ok, "selfCheck clean (no duplicate keys, sums agree): " + JSON.stringify(s.selfCheck && s.selfCheck.issues));

// Per-session totals straight from the parser (recentSessions keeps only 20).
const bySid = (file) => {
  const out = {};
  for (const e of S.parseFile(T + "/claude/projects/p/" + file).entries) out[e.sessionId] = (out[e.sessionId] || 0) + e.cost;
  return out;
};

// ---- R: refusal fallback -------------------------------------------------
const r = bySid("oct-refusals.jsonl");
for (const [sid, want] of Object.entries({ "r-mid": 54, "r-pre": 24, "r-chain": 44.0004, "r-nomodel": 42, "r-sticky": 30,
    "r-plain": 12, "r-cache": 30.22, "r-fast": 108, "r-fast2": 84, "r-adv": 41, "r-multi": 44 })) {
  ok(near(r[sid], want), "R " + sid + " = $" + want + " (got " + f2(r[sid]) + ")");
}
const recs = S.parseFile(T + "/claude/projects/p/oct-refusals.jsonl").entries;
const dec = recs.filter((e) => e.declined);
ok(dec.length === 9, "R exactly 9 billed declined hops: mid, chain x2, nomodel, cache, fast, fast2, adv, multi (got " + dec.length + ")");
ok(dec.every((e) => e.key.includes(":dec") && !e.advisor), "R declined entries are keyed :dec<i> and are not advisor entries");
ok(recs.filter((e) => e.advisor).length === 1 && recs.filter((e) => e.advisor && !e.declined).length === 1, "R the advisor call still adds exactly one advisor entry");
ok(!recs.some((e) => e.model === "claude-fable-5-2" && e.sessionId === "r-pre"), "R a pre-output decline (output 0) is NOT billed (category unknown)");
const multi = recs.filter((e) => e.sessionId === "r-multi");
ok(multi.length === 2 && multi.filter((e) => e.declined).length === 1, "R multi-line message + replay: served + ONE declined entry (got " + multi.length + ")");
const fastDec = recs.find((e) => e.sessionId === "r-fast" && e.declined);
ok(fastDec && fastDec.speed === "fast" && near(fastDec.cost, 48), "R a declined hop of a fast turn runs at its own fast rate (48)");
const nm = recs.find((e) => e.sessionId === "r-nomodel" && e.declined);
ok(nm && nm.model === "claude-sonnet-5-5", "R a hop without a model is billed at the requested model (message.model)");
for (const [m, want] of Object.entries({ "claude-opus-5": 270, "claude-opus-5-5": 187.22, "claude-fable-5-2": 8.0004, "claude-sonnet-5-5": 48 })) {
  ok(near(bm("2026-10", m), want, 1e-4), "R Oct byModel " + m + " = $" + want + " (got " + f2(bm("2026-10", m)) + ")");
}
const oct = mon("2026-10");
ok(near(oct.cost, 513.2204, 1e-4), "R Oct total = 513.2204 (got " + f2(oct.cost) + ")");
ok(oct.messages === 21, "R Oct messages = 21 (served + declined + advisor entries; got " + oct.messages + ")");
ok(oct.speedSpend && near(oct.speedSpend.fastPremium, 84, 1e-4) && oct.speedSpend.fast.messages === 3,
   "R Oct fast premium 30 + 24 + 30 = 84 over 3 fast entries (got " + JSON.stringify(oct.speedSpend && { p: oct.speedSpend.fastPremium, n: oct.speedSpend.fast.messages }) + ")");
ok(s.activeNow && s.activeNow.model === "claude-sonnet-5",
   "R the declined hop never becomes the presence model: activeNow = the serving claude-sonnet-5 (got " + JSON.stringify(s.activeNow) + ")");

// ---- F: Foundry -fast ids ------------------------------------------------
const f = bySid("nov-foundry.jsonl");
for (const [sid, want] of Object.entries({ "f-opus": 48, "f-fable": 96, "f-mythos": 96.4, "f-std": 24, "f-guard": 30, "o48": 60 })) {
  ok(near(f[sid], want), "F/O " + sid + " = $" + want + " (got " + f2(f[sid]) + ")");
}
ok(near(bm("2026-11", "claude-opus-5-5-fast"), 72), "F byModel keeps the raw id: claude-opus-5-5-fast = 48 + 24 = 72 (got " + f2(bm("2026-11", "claude-opus-5-5-fast")) + ")");
const nov = mon("2026-11");
// premiums: opus-5-5-fast 24 + fable 48 + mythos (96.4 - 48.2) 48.2 + opus-4-8 30 = 150.2
ok(nov.speedSpend && near(nov.speedSpend.fastPremium, 150.2, 1e-4), "F Nov fast premium = 24 + 48 + 48.2 + 30 = 150.2 (got " + f2(nov.speedSpend && nov.speedSpend.fastPremium) + ")");
ok(nov.speedSpend && nov.speedSpend.fast.messages === 4, "F Nov fast entries = 4 (the explicit-standard and the undocumented -fast id are standard; got " + (nov.speedSpend && nov.speedSpend.fast.messages) + ")");
// cache economics at the FAST input rate: 1M reads x 16 x (1 - 0.025) = 15.6
ok(nov.cacheSavings && near(nov.cacheSavings.saved, 15.6, 1e-4), "F Mythos 5.2 -fast cache saving off the fast input rate = 15.6 (got " + f2(nov.cacheSavings && nov.cacheSavings.saved) + ")");
const nrm = (model, usage) => S.normalize({ type: "assistant", timestamp: "2026-11-02T12:00:00.000Z", sessionId: "x", requestId: "rx",
  message: { id: "mx", model, usage: Object.assign({ input_tokens: 1, output_tokens: 1 }, usage || {}) } });
ok(nrm("claude-opus-5-5-fast").speed === "fast", "F normalize infers speed fast for a documented -fast id with no usage.speed");
ok(nrm("claude-opus-5-5-fast", { speed: "standard" }).speed === "standard", "F a recorded usage.speed is trusted over the id");
ok(nrm("claude-opus-5-fast").speed === "standard" && nrm("claude-opus-5-5").speed === "standard", "F no inference for an undocumented -fast id or a plain id");
const ts = Date.parse("2026-12-11T12:00:00Z");
ok(S.priceFor("claude-fable-5-2-fast", ts, "standard").input === 8 && S.priceFor("claude-fable-5-2-fast", ts, "fast").input === 16,
   "F a -fast id resolves to the base row (8/40 standard, 16/80 fast)");
const unk = log.split("\n").filter((l) => /unknown model/.test(l));
ok(!unk.some((l) => /claude-(?:opus-5-5|fable-5-2|mythos-5-2)-fast/.test(l)), "F the three documented -fast ids price silently");
ok(unk.length === 1 && /claude-opus-5-fast.*priced as "claude-opus-5"/.test(unk[0]),
   "F the undocumented claude-opus-5-fast still LOGS (priced as claude-opus-5), and nothing else does (got " + unk.length + ": " + unk.join(" | ") + ")");

// ---- O: Opus 4.8 fast row kept ------------------------------------------
ok(near(bm("2026-11", "claude-opus-4-8"), 60), "O a 2026-11-15 Opus 4.8 fast entry keeps its 10/50 premium = 60");
ok(S.priceFor("claude-opus-4-8", Date.parse("2027-01-01T00:00:00Z"), "fast").input === 10, "O the 4.8 fast row is not time-bound (no history step)");

// ---- B: Bedrock regional premium ----------------------------------------
for (const [m, want] of Object.entries({
  "us.anthropic.claude-opus-5-5": 26.4, "eu.anthropic.claude-sonnet-4-5-20250929-v1:0": 19.8,
  "apac.anthropic.claude-haiku-4-5-20251001-v1:0": 6.6, "global.anthropic.claude-opus-5-5": 24,
  "us-gov.anthropic.claude-sonnet-4-5-20250929-v1:0": 18, "anthropic.claude-opus-5-5": 24,
  "us.anthropic.claude-opus-4-1-20250805-v1:0": 90, "claude-sonnet-4-5@20250929": 18,
  "jp.anthropic.claude-opus-5-5": 5.72, "au.anthropic.claude-opus-5-5": 52.8 })) {
  ok(near(bm("2026-12", m), want, 1e-4), "B Dec " + m + " = $" + want + " (got " + f2(bm("2026-12", m)) + ")");
}
const decm = mon("2026-12");
ok(decm.speedSpend && near(decm.speedSpend.fastPremium, 26.4, 1e-4), "B regional fast entry: the standard baseline carries the premium too -> 52.8 - 26.4 = 26.4 (got " + f2(decm.speedSpend && decm.speedSpend.fastPremium) + ")");
ok(decm.cacheSavings && near(decm.cacheSavings.saved, 4.18, 1e-4) && near(decm.cacheSavings.writePremium, 1.1, 1e-4),
   "B cache economics scale by 1.1: saved 1M x 4 x 0.95 x 1.1 = 4.18, write premium 1M x 4 x 0.25 x 1.1 = 1.1 (got " + JSON.stringify(decm.cacheSavings) + ")");
const pf = (m, o) => S.priceFor(m, ts, "standard", !!(o && o.list), o && o.prompt);
ok(pf("us.anthropic.claude-opus-5-5").regionMult === 1.1 && pf("eu.anthropic.claude-mythos-5-2").regionMult === 1.1, "B regional prefixes resolve regionMult 1.1");
ok(["global.anthropic.claude-opus-5-5", "us-gov.anthropic.claude-opus-5-5", "anthropic.claude-opus-5-5", "claude-opus-5-5",
    "us.anthropic.claude-3-5-sonnet-20241022-v2:0", "us.anthropic.claude-opus-4-20250514-v1:0"].every((m) => pf(m).regionMult === 1),
   "B global / GovCloud / bare / first-party ids and pre-4.5 rows stay at 1");
ok(pf("us.anthropic.claude-opus-5-5", { list: true }).regionMult === 1, "B never on the list-price view");
const E = (model, o) => Object.assign({ provider: "anthropic", model, ts, inputTokens: 0, outputTokens: 0, cacheWrite5m: 0,
  cacheWrite1h: 0, cacheRead: 0, webSearches: 0, speed: "standard", geoUs: false }, o);
ok(near(S.costForEntry(E("us.anthropic.claude-opus-5-5", { webSearches: 1000 })), 10), "B web searches are never surcharged ($10 / 1,000)");
ok(near(S.costForEntry(E("au.anthropic.claude-haiku-5-5", { inputTokens: 150000 })), 0.15 * 0.5 * 1.1),
   "B stacks on Haiku 5.5 long context: 150K over the 100K tier at 0.50 x 1.1 = 0.0825");
ok(near(S.costForEntry(E("us.anthropic.claude-opus-5-5", { inputTokens: 1000000, geoUs: true })), 4 * 1.1 * 1.1),
   "B with inference_geo us (never together in practice) the two simply multiply: 4 x 1.21");
const view = s.pricing || {};
ok(view["claude-opus-5-5"] && view["claude-opus-5-5"].input === 4 && view["claude-opus-5-5"].output === 20, "B the pricing view still shows the list price");
ok(!unk.some((l) => /anthropic\.|@2025/.test(l)), "B every partner id prices silently");
process.exit(fail);
' "$TMP" "$ROOT"
RES=$?

# ---- W: web prettyModel (cut out of web/src/lib.js; lib.js imports React) ----
node -e '
const src = require("fs").readFileSync(process.argv[1], "utf8").replace(/\r\n/g, "\n"); // a Windows checkout is CRLF
const at = src.indexOf("export function prettyModel(");
const end = src.indexOf("\n}\n", at);
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
if (at < 0 || end < 0) { ok(false, "W prettyModel found in web/src/lib.js"); process.exit(1); }
const prettyModel = new Function(src.slice(at, end + 2).replace("export function", "function") + "\nreturn prettyModel;")();
for (const [m, want] of [["claude-opus-5-5-fast", "Opus 5.5 Fast"], ["claude-fable-5-2-fast", "Fable 5.2 Fast"],
    ["claude-opus-5-5", "Opus 5.5"], ["us.anthropic.claude-opus-5-5", "Opus 5.5"], ["claude-haiku-4-5-20251001", "Haiku 4.5"]]) {
  ok(prettyModel(m) === want, "W prettyModel(" + m + ") = " + want + " (got " + prettyModel(m) + ")");
}
process.exit(fail);
' "$ROOT/web/src/lib.js"
RES2=$?
[ $RES -eq 0 ] && RES=$RES2
echo "---- exit $RES"
exit $RES
