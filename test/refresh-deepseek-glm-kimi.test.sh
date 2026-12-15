#!/bin/bash
# v2.5.0 pricing refresh — DeepSeek / Z.ai GLM / Moonshot Kimi, all priced
# through the Claude path (their Anthropic-compatible endpoints put the ids in
# ~/.claude):
#   A  DeepSeek off-peak knows the 2027 Chinese public holidays
#      (国办发明电〔2026〕10号); a make-up workday is a weekend anyway.
#   B  DeepSeek's closed per-call web-search fee window: $0.75 / 1,000
#      searches from 2026-10-31 16:00Z until 2026-11-18 04:00Z on every
#      Claude-path DeepSeek row, never halved off-peak, token rates untouched,
#      free before and after; the older dated price steps still win.
#   C  Z.ai GLM: the new rows (5.4, 5.3, 5.3-Flash, 5.3-FlashX(-Legal),
#      4.6V-FlashX, 4-32B's own code), cache reads at Z.ai's published cached
#      price, cache writes as plain input, a display-case "GLM-5.3-Flash" id.
#   D  Kimi K3 / K2 rows: cache writes by TTL (5m 1x, 1h 2x), K2 writes plain,
#      Highspeed reads at its own 0.05x.
#   E  A glm-* / kimi-* id with no row borrows the closest row AND logs it
#      (glm-5.3 sat silently on glm-5's rate); listed ids stay silent.
#   F  End to end against the real server: month byModel costs, cache
#      economics (Kimi's 1h write premium, GLM's none), the list-price view,
#      exactly one deliberate unknown-model warning.
#   G  Web: the Kimi model family (+ its --fam-kimi token, monogram — no
#      glyph) and the "Kimi K3.1 Pro" display name in lib.js AND server.js.
# Owns port 5151 (fails fast if busy). Windows (Git Bash): HOME, USERPROFILE,
# APPDATA, LOCALAPPDATA and TEMP all live in the temp dir, and the server is
# only started once os.homedir() is that fake home.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
PORT=5151
SRV=""
cleanup() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

# envv() reads BURNGLASS_<NAME> before PULSE_<NAME>: drop every inherited one,
# plus the hooks that would point this run at another folder.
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

CL=$TMP/claude; PH=$TMP/burnglass
mkdir -p "$CL/projects/refresh" "$PH" "$TMP/none"
export PULSE_HOME=$PH CLAUDE_DIR=$CL CODEX_DIR=$TMP/none/codex GEMINI_DIR=$TMP/none/gemini \
  ANTIGRAVITY_DIR=$TMP/none/antigravity CONTINUE_DIR=$TMP/none/continue CLINE_DIR=$TMP/none/cline \
  ROO_DIR=$TMP/none/roo PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_NO_UPDATE_CHECK=1 \
  PULSE_SUMMARY_MEMO_MS=0

port_free() { node -e 'const s = require("net").createServer(); s.once("error", () => process.exit(1));
  s.listen(+process.argv[1], "127.0.0.1", () => s.close(() => process.exit(0)));' "$1"; }
if ! port_free $PORT; then echo "FAIL  port $PORT is busy"; exit 1; fi

# ---- A–E: the price model itself (server.js required in-process) ------------------
node -e '
const path = require("path");
const S = require(path.join(process.argv[1], "server.js"));
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 1e-6;
const warns = [];
console.warn = (...a) => warns.push(a.join(" "));
const E = (model, iso, u) => Object.assign({ provider: "anthropic", model, ts: Date.parse(iso), inputTokens: 0, outputTokens: 0,
  cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, webSearches: 0, speed: "standard" }, u || {});
const cost = (model, iso, u) => S.costForEntry(E(model, iso, u));
const io = { inputTokens: 1e6, outputTokens: 1e6 };

// A — 2027 holidays: every case is a WEEKDAY inside peak HOURS, so it is off-peak
// only because of the holiday. deepseek-flash 1M miss + 1M out: peak 1.50, off 0.75.
for (const [iso, what] of [
  ["2027-01-01T02:00:00Z", "Fri New Year"], ["2027-02-05T07:00:00Z", "Fri Spring Festival eve"],
  ["2027-02-08T02:00:00Z", "Mon Spring Festival"], ["2027-02-12T09:00:00Z", "Fri Spring Festival"],
  ["2027-04-05T02:00:00Z", "Mon Qingming"], ["2027-05-03T02:00:00Z", "Mon Labour Day"],
  ["2027-05-05T07:00:00Z", "Wed Labour Day"], ["2027-06-09T07:00:00Z", "Wed Dragon Boat"],
  ["2027-09-15T02:00:00Z", "Wed Mid-Autumn"], ["2027-10-01T02:00:00Z", "Fri National Day"],
  ["2027-10-07T09:00:00Z", "Thu last National Day day"],
]) ok(near(cost("deepseek-flash", iso, io), 0.75), "A: " + what + " " + iso + " = off-peak 0.75 (got " + cost("deepseek-flash", iso, io) + ")");
for (const [iso, what] of [
  ["2027-01-04T02:00:00Z", "Mon after New Year"], ["2027-02-15T02:00:00Z", "Mon after Spring Festival"],
  ["2027-10-08T02:00:00Z", "Fri after National Day"], ["2027-06-10T07:00:00Z", "Thu after Dragon Boat"],
]) ok(near(cost("deepseek-flash", iso, io), 1.5), "A: " + what + " " + iso + " = peak 1.50 (got " + cost("deepseek-flash", iso, io) + ")");
ok(near(cost("deepseek-flash", "2027-01-31T02:00:00Z", io), 0.75), "A: make-up workday Sun 2027-01-31 is a weekend = off-peak");
ok(near(cost("deepseek-flash", "2026-09-25T02:00:00Z", io), 0.75), "A: the 2026 list is untouched (Mid-Autumn 2026-09-25)");
ok(near(cost("deepseek-v4-pro", "2027-02-10T02:00:00Z", io), 2.64), "A: v4-pro on a 2027 holiday = half of 5.28");

// B — DeepSeek web-search fee window (1000 searches, no tokens).
const ws = (model, iso) => cost(model, iso, { webSearches: 1000 });
ok(near(ws("deepseek-flash", "2026-10-31T15:59:59Z"), 0), "B: free one second before 2026-10-31 16:00Z");
ok(near(ws("deepseek-flash", "2026-10-31T16:00:00Z"), 0.75), "B: $0.75/1k from 2026-10-31 16:00Z");
ok(near(ws("deepseek-flash", "2026-11-10T02:00:00Z"), 0.75), "B: in the window at peak = 0.75");
ok(near(ws("deepseek-flash", "2026-11-14T12:00:00Z"), 0.75), "B: Sat off-peak is NOT halved (flat fee)");
ok(near(ws("deepseek-flash", "2026-11-18T03:59:59Z"), 0.75), "B: last second of the window = 0.75");
ok(near(ws("deepseek-flash", "2026-11-18T04:00:00Z"), 0), "B: free again from 2026-11-18 04:00Z (12:00 Beijing)");
ok(near(ws("deepseek-flash", "2026-12-05T02:00:00Z"), 0), "B: free after the window");
for (const m of ["deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"])
  ok(near(ws(m, "2026-11-10T02:00:00Z"), 0.75), "B: " + m + " carries the window too");
ok(near(ws("deepseek-v4-flash", "2026-09-29T02:00:00Z"), 0), "B: v4-flash before the window (after its 09-10 step) = free");
ok(near(ws("deepseek-v4-pro", "2026-08-10T02:00:00Z"), 0), "B: v4-pro inside its OLD price step = free");
ok(near(cost("deepseek-flash", "2026-11-10T02:00:00Z", io), 1.5), "B: token rates inside the window are the current ones (flash peak 1.50)");
ok(near(cost("deepseek-v4-pro", "2026-11-10T02:00:00Z", io), 5.28), "B: v4-pro tokens inside the window = 5.28");
ok(near(cost("deepseek-flash", "2026-11-14T12:00:00Z", io), 0.75), "B: off-peak still halves the tokens inside the window");
ok(near(cost("deepseek-v4-flash", "2026-09-10T03:59:00Z", io), 1.76), "B: the 2026-09-10 V4-Flash step still wins before it (1.76)");
ok(near(cost("deepseek-chat", "2026-04-23T02:00:00Z", io), 0.70), "B: the V3.2 step still wins (0.28 + 0.42)");
ok(near(cost("deepseek-flash", "2026-11-10T02:00:00Z", { cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6 }), 0.606),
   "B: DeepSeek writes stay plain input and reads 0.02x inside the window (0.606)");

// C — Z.ai GLM.
const D = "2026-12-05T12:00:00Z";
for (const [m, want] of Object.entries({ "glm-5.4": 5.8, "glm-5.3": 5.8, "glm-5.3-flash": 0.65, "glm-5.3-flashx": 1.62,
  "glm-5.3-flashx-legal": 1.62, "glm-4.6v-flashx": 0.44, "glm-4-32b-0414-128k": 0.2, "glm-4.6v-flash": 0, "glm-5": 4.2 }))
  ok(near(cost(m, D, io), want), "C: " + m + " 1M+1M = $" + want + " (got " + cost(m, D, io) + ")");
// 1M cache reads alone = Z.ai cached-input price.
for (const [m, want] of Object.entries({ "glm-5.4": 0.26, "glm-5.3": 0.26, "glm-5.2": 0.26, "glm-5.1": 0.26, "glm-5": 0.2,
  "glm-5.3-flash": 0.03, "glm-5.3-flashx": 0.075, "glm-5.3-flashx-legal": 0.075, "glm-4.7": 0.11, "glm-4.6": 0.11,
  "glm-4.5": 0.11, "glm-4.5v": 0.11, "glm-4.7-flashx": 0.01, "glm-4.6v": 0.05, "glm-4.6v-flashx": 0.004,
  "glm-4.5-airx": 0.22, "glm-4.5-air": 0.03, "glm-4.5-x": 0.45, "glm-5-turbo": 0.12, "glm-4-32b": 0.01 }))
  ok(near(cost(m, D, { cacheRead: 1e6 }), want), "C: " + m + " 1M cache reads = $" + want + " (got " + cost(m, D, { cacheRead: 1e6 }) + ")");
// Writes: no Z.ai write charge — 5m and 1h both bill as plain input.
ok(near(cost("glm-5.1", D, Object.assign({ cacheWrite5m: 1e6, cacheWrite1h: 1e6 }, io)), 8.6), "C: glm-5.1 1M in/out + 1M 5m + 1M 1h writes = 8.60 (was 10.35 at 1.25x/2x)");
ok(near(cost("glm-5-turbo", D, { cacheWrite1h: 1e6 }), 1.2), "C: glm-5-turbo (off the page) writes plain too");
ok(near(cost("glm-4.7-flash", D, { cacheWrite5m: 1e6, cacheRead: 1e6 }), 0), "C: the free flash rows stay free");
ok(near(cost("GLM-5.3-Flash", D, io), 0.65), "C: display-case GLM-5.3-Flash prices as glm-5.3-flash");
ok(near(cost("glm-5.4", D, io), cost("glm-5.4", "2026-01-15T12:00:00Z", io)), "C: GLM has no dated step (same price any date)");

// D — Kimi.
ok(near(cost("kimi-k3", D, io), 18), "D: kimi-k3 1M+1M = 3 + 15");
ok(near(cost("kimi-k3.1-pro", D, io), 12), "D: kimi-k3.1-pro 1M+1M = 2 + 10");
ok(near(cost("kimi-k3.1-pro-highspeed", D, io), 24), "D: kimi-k3.1-pro-highspeed 1M+1M = 4 + 20 (its own row, not k3.1-pro)");
ok(near(cost("kimi-k3", D, { cacheWrite5m: 1e6 }), 3), "D: K3 5m write = the input price ($3)");
ok(near(cost("kimi-k3", D, { cacheWrite1h: 1e6 }), 6), "D: K3 1h write = twice the input price ($6)");
ok(near(cost("kimi-k3.1-pro", D, { cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6 }), 2 + 4 + 0.2), "D: K3.1 Pro writes 2/4 + reads 0.20");
ok(near(cost("kimi-k3.1-pro-highspeed", D, { cacheRead: 1e6, cacheWrite1h: 1e6 }), 0.2 + 8), "D: Highspeed reads $0.20 (0.05x) + 1h write $8");
ok(near(cost("kimi-k2.7-code", D, Object.assign({ cacheRead: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6 }, io)), 0.95 + 4 + 0.19 + 0.95 + 0.95),
   "D: K2.7 Code reads $0.19, writes plain input (no write price listed)");
ok(near(cost("kimi-k2.7-code-highspeed", D, Object.assign({ cacheRead: 1e6 }, io)), 1.9 + 8 + 0.38), "D: K2.7 Code Highspeed 1.90/8.00 + reads 0.38");
ok(near(cost("kimi-k2.6", D, Object.assign({ cacheRead: 1e6 }, io)), 0.95 + 4 + 0.16), "D: K2.6 0.95/4.00 + reads 0.16");

// E — borrowing logs (and only then).
const silent = ["glm-5.4", "glm-5.3-flashx-legal", "glm-4.6v-flashx", "glm-4-32b-0414-128k", "GLM-5.3-Flash",
  "kimi-k3", "kimi-k3.1-pro-highspeed", "kimi-k2.6", "deepseek-flash", "deepseek-v4-pro", "claude-haiku-4-5-20251001"];
ok(!warns.some((w) => /unknown model/.test(w)), "E: A–D priced every id silently (" + warns.filter((w) => /unknown model/.test(w)).join(" | ") + ")");
for (const m of silent) cost(m, D, io);
ok(!warns.some((w) => /unknown model/.test(w)), "E: listed ids (incl. GLM-5.3-Flash, dated claude ids) stay silent");
warns.length = 0;
ok(near(cost("glm-5.5", D, io), 4.2), "E: unlisted glm-5.5 borrows glm-5 (4.2)");
ok(warns.some((w) => /unknown model "glm-5\.5" .*priced as "glm-5"/.test(w)), "E: …and it is LOGGED as priced as glm-5");
ok(near(cost("kimi-k3.2-pro", D, io), 18), "E: unlisted kimi-k3.2-pro borrows kimi-k3");
ok(warns.some((w) => /unknown model "kimi-k3\.2-pro" .*priced as "kimi-k3"/.test(w)), "E: …and it is LOGGED as priced as kimi-k3");
cost("claude-sonnet-5-6", D, io);
ok(warns.some((w) => /claude-sonnet-5-6.*priced as "claude-sonnet-5"/.test(w)), "E: the claude-* point-release warning is unchanged");
ok(warns.length === 3, "E: exactly those three warnings (got " + warns.length + ": " + warns.join(" | ") + ")");
process.exit(fail);
' "$ROOT"
RES_A=$?

# ---- F: end to end ----------------------------------------------------------------
node -e '
const fs = require("fs");
const cl = process.argv[1];
let n = 0;
const A = (iso, model, usage) => ({ type: "assistant", timestamp: iso, sessionId: "rf-" + (++n), requestId: "r" + n, cwd: "/p",
  message: { id: "m" + n, model, usage } });
const io = { input_tokens: 1000000, output_tokens: 1000000 };
const lines = [
  // 2026-12: GLM + Kimi
  A("2026-12-02T10:00:00.000Z", "glm-5.4", Object.assign({ cache_read_input_tokens: 1000000,
    cache_creation: { ephemeral_5m_input_tokens: 1000000, ephemeral_1h_input_tokens: 0 } }, io)),   // 1.4+4.4+0.26+1.4 = 7.46
  A("2026-12-02T11:00:00.000Z", "glm-5.3-flash", io),                                                // 0.65
  A("2026-12-02T12:00:00.000Z", "GLM-5.3-Flash", io),                                                // 0.65 (raw key kept)
  A("2026-12-02T13:00:00.000Z", "glm-5.3-flashx-legal", Object.assign({ cache_read_input_tokens: 1000000 }, io)), // 1.695
  A("2026-12-02T14:00:00.000Z", "glm-4.6v-flashx", io),                                              // 0.44
  A("2026-12-03T10:00:00.000Z", "kimi-k3", Object.assign({ cache_read_input_tokens: 1000000,
    cache_creation: { ephemeral_5m_input_tokens: 1000000, ephemeral_1h_input_tokens: 1000000 } }, io)), // 3+15+0.3+3+6 = 27.3
  A("2026-12-03T11:00:00.000Z", "kimi-k3.1-pro-highspeed", Object.assign({ cache_read_input_tokens: 1000000 }, io)), // 24.2
  A("2026-12-03T12:00:00.000Z", "kimi-k2.6", { input_tokens: 1000000, output_tokens: 0, cache_creation_input_tokens: 1000000 }), // 1.9
  A("2026-12-04T10:00:00.000Z", "glm-5.5", io),                                                      // deliberate: 4.2 + a warning
  // 2026-11: DeepSeek web-search window
  A("2026-11-10T02:00:00.000Z", "deepseek-flash", Object.assign({ server_tool_use: { web_search_requests: 1000 } }, io)), // 1.5 + 0.75
  A("2026-11-20T02:00:00.000Z", "deepseek-flash", { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 1000 } }), // 0
  A("2026-11-14T08:00:00.000Z", "deepseek-v4-pro", { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 1000 } }), // 0.75 (Sat)
];
fs.writeFileSync(cl + "/projects/refresh/s.jsonl", lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
' "$CL"

node "$ROOT/server.js" --port $PORT --no-update-check >"$TMP/srv.log" 2>&1 & SRV=$!
UP=0
for _ in $(seq 1 80); do curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/api/health" && { UP=1; break; }; sleep 0.25; done
if [ "$UP" = 1 ]; then curl -s --max-time 20 "http://127.0.0.1:$PORT/api/summary" > "$TMP/sum.json"; else echo "{}" > "$TMP/sum.json"; fi
kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""

node -e '
const fs = require("fs");
const [sumf, logf, up] = process.argv.slice(1);
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 1e-6;
ok(up === "1", "F: the server came up on its port");
const s = JSON.parse(fs.readFileSync(sumf, "utf8") || "{}");
const log = fs.readFileSync(logf, "utf8");
const per = (k) => (s.periods || []).find((p) => p.key === k) || {};
const dec = per("2026-12"), nov = per("2026-11");
const bm = (p, m) => p.byModel && p.byModel[m] ? p.byModel[m].cost : undefined;
for (const [m, want] of Object.entries({ "glm-5.4": 7.46, "glm-5.3-flash": 0.65, "GLM-5.3-Flash": 0.65, "glm-5.3-flashx-legal": 1.695,
  "glm-4.6v-flashx": 0.44, "kimi-k3": 27.3, "kimi-k3.1-pro-highspeed": 24.2, "kimi-k2.6": 1.9, "glm-5.5": 4.2 }))
  ok(near(bm(dec, m), want), "F: Dec " + m + " = $" + want + " (got " + bm(dec, m) + ")");
ok(near(bm(nov, "deepseek-flash"), 2.25), "F: Nov deepseek-flash = 1.50 tokens + 0.75 search fee in the window + 0 after it (got " + bm(nov, "deepseek-flash") + ")");
ok(near(bm(nov, "deepseek-v4-pro"), 0.75), "F: Nov deepseek-v4-pro Saturday searches = 0.75, not halved (got " + bm(nov, "deepseek-v4-pro") + ")");
// Cache economics (December, live): reads saved glm-5.4 1.14 + flashx-legal 0.295 +
// kimi-k3 2.70 + highspeed 3.80 = 7.935; the ONLY write premium is the Kimi K3 1h
// tier, (2 - 1) x $3 = 3.00 (GLM and K2 writes are plain input, K3 5m = 1x).
const cs = dec.cacheSavings || {};
ok(cs.readTokens === 4000000, "F: Dec cache readTokens = 4M (got " + cs.readTokens + ")");
ok(near(cs.saved, 7.935), "F: Dec cache saved = 7.935 at each row own cached rate (got " + cs.saved + ")");
ok(near(cs.writePremium, 3), "F: Dec write premium = Kimi K3 1h only, 3.00 (got " + cs.writePremium + ")");
ok(near(cs.net, 4.935), "F: Dec net = 4.935 (got " + cs.net + ")");
const v = s.pricing || {};
ok(v["kimi-k3"] && v["kimi-k3"].input === 3 && v["kimi-k3"].output === 15, "F: list-price view has kimi-k3 3/15 (got " + JSON.stringify(v["kimi-k3"]) + ")");
ok(v["glm-5.3-flash"] && v["glm-5.3-flash"].input === 0.15 && v["glm-5.3-flash"].output === 0.5, "F: list-price view has glm-5.3-flash 0.15/0.50");
ok(v["deepseek-flash"] && v["deepseek-flash"].input === 0.3, "F: list-price view still shows deepseek-flash at peak 0.30");
const unk = log.split("\n").filter((l) => /unknown model/.test(l));
ok(unk.length === 1 && /glm-5\.5.*priced as "glm-5"/.test(unk[0]), "F: exactly one unknown-model warning, the deliberate glm-5.5 (got " + unk.length + ": " + unk.join(" | ") + ")");
process.exit(fail);
' "$TMP/sum.json" "$TMP/srv.log" "$UP"
RES_F=$?

# ---- G: web (model family, token, display names) ------------------------------------
node -e '
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("node:url");
const root = process.argv[1];
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS" : "FAIL") + "  " + m); if (!c) fail = 1; };
import(pathToFileURL(path.join(root, "web", "src", "model-families.js")).href).then(({ modelFamily, FAMILY_META }) => {
  for (const [m, fam] of Object.entries({ "kimi-k3": "kimi", "kimi-k3.1-pro-highspeed": "kimi", "kimi-k2.6": "kimi",
    "moonshotai/kimi-k3.1-pro": "kimi", "Kimi-K3": "kimi", "glm-5.4": "glm", "deepseek-flash": "deepseek", "claude-opus-5-5": "claude" }))
    ok(modelFamily(m) === fam, "G: \"" + m + "\" -> " + fam + " (got " + modelFamily(m) + ")");
  const k = FAMILY_META.kimi || {};
  ok(k.label === "Kimi" && /^#[0-9A-Fa-f]{6}$/.test(k.color) && k.css === "var(--fam-kimi)", "G: FAMILY_META.kimi = label + hex + the --fam-kimi token");
  const css = fs.readFileSync(path.join(root, "web", "src", "styles.css"), "utf8");
  ok((css.match(/--fam-kimi:\s*#[0-9a-f]{6};/g) || []).length === 3, "G: --fam-kimi defined in the dark, OS-light and forced-light blocks");
  const logos = fs.readFileSync(path.join(root, "web", "src", "logos.jsx"), "utf8");
  ok(!/case .kimi./.test(logos), "G: no Kimi glyph (falls back to the monogram)");
  // Cut the two display-name functions out of their files (both are pure).
  const cut = (src, head) => { const i = src.indexOf(head); if (i < 0) return null; const j = src.indexOf("\n}\n", i); return src.slice(i, j + 2); };
  // (A Windows checkout with core.autocrlf has CRLF line ends.)
  const lib = fs.readFileSync(path.join(root, "web", "src", "lib.js"), "utf8").replace(/\r\n/g, "\n");
  const srv = fs.readFileSync(path.join(root, "server.js"), "utf8").replace(/\r\n/g, "\n");
  const libFn = cut(lib, "export function prettyModel(model) {");
  // canonicalClaudeModel uses two top-level constants (the partner-prefix
  // regex and the Foundry -fast id map): cut them too, from their first line
  // to the line before the function, so the extracted code runs as the real one.
  const constBlock = (src, from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); return i < 0 || j < 0 ? null : src.slice(i, j); };
  const srvSrc = [constBlock(srv, "const CLAUDE_FAST_IDS = new Map([", "function canonicalClaudeModel(model) {"),
    cut(srv, "function canonicalClaudeModel(model) {"), cut(srv, "function canonicalOpenAIModel(model) {"), cut(srv, "function prettyModelName(model) {")];
  ok(libFn && srvSrc.every(Boolean), "G: found prettyModel (lib.js) and prettyModelName (server.js)");
  const pm = new Function(libFn.replace(/^export /, "") + "\nreturn prettyModel;")();
  const pn = new Function(srvSrc.join("\n") + "\nreturn prettyModelName;")();
  for (const [m, want] of Object.entries({ "kimi-k3": "Kimi K3", "kimi-k3.1-pro": "Kimi K3.1 Pro",
    "kimi-k3.1-pro-highspeed": "Kimi K3.1 Pro Highspeed", "kimi-k2.7-code": "Kimi K2.7 Code", "glm-5.3-flashx": "GLM-5.3-flashx",
    "deepseek-v4-pro": "DeepSeek V4 Pro" })) {
    ok(pm(m) === want, "G: lib.js prettyModel(" + m + ") = " + want + " (got " + pm(m) + ")");
    ok(pn(m) === want, "G: server.js prettyModelName(" + m + ") = " + want + " (got " + pn(m) + ")");
  }
  process.exit(fail);
}).catch((e) => { console.error("FAIL  " + e.message); process.exit(1); });
' "$ROOT"
RES_G=$?

RES=0
for r in $RES_A $RES_F $RES_G; do [ "$r" -ne 0 ] && RES=1; done
echo "---- exit $RES"
exit $RES
