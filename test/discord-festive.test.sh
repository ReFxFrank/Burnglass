#!/bin/bash
# Holiday art for the Discord presence (v3.0.3), end to end against the real
# server + a mock Discord IPC endpoint. The in-process side (season boundaries,
# the tables, slot precedence) is phase K of test/discord.test.sh.
#   A: in season (hook = 2026-12-20): Claude, Codex and the idle presence all
#      publish the festive WebP files; payload.discord.festive + images.defaults say so.
#   B: out of season (hook = 2026-06-15): the frozen v2.0.0 / PR #4 art, 'pulse'.
#   C: a slot the user set (Claude Code image / Idle image) always wins in season.
#   D: config discordFestive:false -> the usual art in season (payload agrees).
#   E: discordShowState:false -> static 'claude' / 'pulse' in season; payload
#      reports festive.active false + static images.defaults (season still true).
#   H: a copy that still carries the __FESTIVE_SHA__ placeholder (run from
#      source) keeps the usual art in season and says so (festive.active false).
#   F: POST /api/discord/festive: X-Pulse required, bad bodies 400, a verified
#      write (config.json) with an immediate re-publish, NOT a phone-edit route,
#      a failed write answers 500 and changes nothing.
#   G: build/check-release-slug.mjs rejects the __FESTIVE_SHA__ placeholder (or
#      any ref that is not a 40-hex commit — a v-tag too), still checks the
#      festive slug, passes a pinned copy, and with --verify-git proves the
#      commit exists and holds all 13 festive files (temp git repo).
# Owns port 5183 and fails fast if it is busy.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
W=$(mktemp -d)
SRV=""; MOCK=""
cleanup() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; [ -n "$MOCK" ] && kill "$MOCK" 2>/dev/null; rm -rf "$W"; }
trap cleanup EXIT
PORT=5183
if curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$PORT/"; then echo "FAIL  port $PORT is busy"; echo "---- exit 1"; exit 1; fi

# ---- containment (CLAUDE.md "Windows (Git Bash) rules") ---------------------
for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
unset GEMINI_CLI_HOME CLAUDE_CONFIG_DIR CODEX_HOME CONTINUE_GLOBAL_DIR PULSE_DISCORD_FESTIVE_NOW
FAKEHOME=$W/home
mkdir -p "$FAKEHOME" "$W/none" "$W/empty-claude/projects"
export HOME="$FAKEHOME"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    mkdir -p "$FAKEHOME/AppData/Roaming" "$FAKEHOME/AppData/Local" "$FAKEHOME/tmp"
    export USERPROFILE="$(cygpath -w "$FAKEHOME")" APPDATA="$(cygpath -w "$FAKEHOME/AppData/Roaming")" \
           LOCALAPPDATA="$(cygpath -w "$FAKEHOME/AppData/Local")" TEMP="$(cygpath -w "$FAKEHOME/tmp")" TMP="$(cygpath -w "$FAKEHOME/tmp")" ;;
esac
if ! node -e '
const p = require("path"), h = require("os").homedir(), w = process.argv[1];
const n = (x) => { const r = p.resolve(x); return process.platform === "win32" ? r.toLowerCase() : r; };
if (!h || n(h) !== n(w)) { console.error("os.homedir() = " + JSON.stringify(h) + ", fake home = " + JSON.stringify(w)); process.exit(1); }' "$FAKEHOME"; then
  echo "FAIL  the fake home is not in effect — refusing to start a server"; echo "---- exit 1"; exit 1
fi
export CODEX_DIR=$W/none GEMINI_DIR=$W/none ANTIGRAVITY_DIR=$W/none CONTINUE_DIR=$W/none CLINE_DIR=$W/none ROO_DIR=$W/none \
       PULSE_STARTUP_STUB=$W/startup.json PULSE_SUMMARY_MEMO_MS=0 PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1

# Windows has no unix-domain listeners: the mock listens on a named pipe there.
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) IPC='\\.\pipe\pulse-fest-'$$ ;;
  *) IPC=$W/dipc/discord-ipc-0 ;;
esac

# The checkout's server.js holds the __FESTIVE_SHA__ placeholder until a release
# pins the art commit, and a real commit after that; either is fine. Every phase
# works from $W/src/server.js = the checkout with that base put back to the
# placeholder: a copy with the placeholder offers no holiday art (phase H runs
# it), and the e2e phases run that copy with a commit filled in (what a release
# ships). Phase G also checks the checkout's own base (placeholder or 40-hex).
SHA=$(printf 'abcdef0123%.0s' 1 2 3 4)
export FEST_SHA=$SHA
mkdir -p "$W/pin" "$W/src"
sed "s#^\(const DISCORD_FESTIVE_ART_BASE = 'https://raw.githubusercontent.com/[^/]*/[^/]*/\)[^/]*/#\1__FESTIVE_SHA__/#" "$ROOT/server.js" > "$W/src/server.js"
grep -q "^const DISCORD_FESTIVE_ART_BASE = '.*/__FESTIVE_SHA__/" "$W/src/server.js" || { echo "FAIL  setup: could not put the holiday-art base back to the placeholder"; exit 1; }
SRC=$W/src/server.js
sed "s/__FESTIVE_SHA__/$SHA/" "$SRC" > "$W/pin/server.js"
SERVER=$W/pin/server.js

# ---- fixtures ---------------------------------------------------------------
CL=$W/claude; CX=$W/codex
mkdir -p "$CL/projects/demo" "$CX/sessions/2026/12/20"
node -e '
const fs = require("fs"); const now = Date.now();
const iso = (m) => new Date(now - m * 60e3).toISOString();
const [cl, cx] = process.argv.slice(1);
fs.writeFileSync(cl + "/projects/demo/s.jsonl", [
  { type: "user", timestamp: iso(6), sessionId: "s1", cwd: "/p", message: { role: "user", content: "hello" } },
  { type: "assistant", timestamp: iso(5), sessionId: "s1", requestId: "r1", cwd: "/p", effort: "high",
    message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 5000, output_tokens: 2500 } } },
].map(JSON.stringify).join("\n") + "\n");
fs.writeFileSync(cx + "/sessions/2026/12/20/rollout-a.jsonl", [
  { timestamp: iso(3), type: "session_meta", payload: { cwd: "/p", session_id: "c1", id: "c1", source: "cli" } },
  { timestamp: iso(2.5), type: "turn_context", payload: { model: "gpt-6-luna", effort: "low" } },
  { timestamp: iso(2), type: "event_msg", payload: { type: "token_count",
    info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 500, total_tokens: 1500 } } } },
].map(JSON.stringify).join("\n") + "\n");
' "$CL" "$CX"

# run <name> <config-json> <festive-now> <claude-dir> <codex-dir> [<tick-ms>]
# starts a mock + a server, waits for the presence, saves the summary + frames.
run() {
  local name=$1 cfg=$2 now=$3 cld=$4 cxd=$5 tick=${6:-400}
  mkdir -p "$W/ph-$name"; echo "$cfg" > "$W/ph-$name/config.json"
  node "$ROOT/test/mocks/mock-discord.js" "$IPC" "$W/frames-$name.log" >/dev/null & MOCK=$!
  sleep 0.5
  CLAUDE_DIR=$cld CODEX_DIR=$cxd PULSE_HOME=$W/ph-$name PULSE_DISCORD_IPC="$IPC" PULSE_DISCORD_TICK_MS=$tick PULSE_DISCORD_ROTATE_MS=60000 \
    PULSE_DISCORD_FESTIVE_NOW=$now node "${SERVER_OVERRIDE:-$SERVER}" --port $PORT --no-update-check >"$W/srv-$name.log" 2>&1 &
  SRV=$!
  sleep 2.8
  curl -s "http://127.0.0.1:$PORT/api/summary" > "$W/sum-$name.json"
}
stop() {
  kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""
  kill "$MOCK" 2>/dev/null; wait "$MOCK" 2>/dev/null; MOCK=""
}
CFG='{"discordPresence": true, "discordClientId": "123456789012345678"}'

run A-claude "$CFG" 2026-12-20 "$CL" "$W/none"; stop
run A-codex  "$CFG" 2026-12-20 "$W/empty-claude" "$CX"; stop
run A-idle   "$CFG" 2026-12-20 "$W/empty-claude" "$W/none"; stop
run B-claude "$CFG" 2026-06-15 "$CL" "$W/none"; stop
run B-codex  "$CFG" 2026-06-15 "$W/empty-claude" "$CX"; stop
run B-idle   "$CFG" 2026-06-15 "$W/empty-claude" "$W/none"; stop
run C-claude '{"discordPresence": true, "discordClientId": "123456789012345678", "discordClaudeImage": "https://x.test/mine.gif"}' 2026-12-20 "$CL" "$W/none"; stop
run C-idle   '{"discordPresence": true, "discordClientId": "123456789012345678", "discordLargeImage": "my_idle_key"}' 2026-12-20 "$W/empty-claude" "$W/none"; stop
run C-codex  '{"discordPresence": true, "discordClientId": "123456789012345678", "discordCodexImage": "https://x.test/cx.gif"}' 2026-12-20 "$W/empty-claude" "$CX"; stop
run D-claude '{"discordPresence": true, "discordClientId": "123456789012345678", "discordFestive": false}' 2026-12-20 "$CL" "$W/none"; stop
run D-idle   '{"discordPresence": true, "discordClientId": "123456789012345678", "discordFestive": false}' 2026-12-20 "$W/empty-claude" "$W/none"; stop
run E-claude '{"discordPresence": true, "discordClientId": "123456789012345678", "discordShowState": false}' 2026-12-20 "$CL" "$W/none"; stop
run E-idle   '{"discordPresence": true, "discordClientId": "123456789012345678", "discordShowState": false}' 2026-12-20 "$W/empty-claude" "$W/none"; stop

# ---- H: the unpinned source copy (placeholder in the base) -------------------
SERVER_OVERRIDE=$SRC
run H-claude "$CFG" 2026-12-20 "$CL" "$W/none"; stop
run H-idle   "$CFG" 2026-12-20 "$W/empty-claude" "$W/none"; stop
SERVER_OVERRIDE=

# ---- F: the route (slow ticks: the publish must be immediate) ---------------
run F "$CFG" 2026-12-20 "$CL" "$W/none" 60000
U="http://127.0.0.1:$PORT/api/discord/festive"
post() { curl -s -o "$W/f-$1.json" -w "%{http_code}" -X POST -H 'X-Pulse: 1' -H 'Content-Type: application/json' --data "$2" "$U"; }
{
  echo "noheader $(curl -s -o /dev/null -w '%{http_code}' -X POST --data '{"enabled":false}' -H 'Content-Type: application/json' "$U")"
  echo "get $(curl -s -o /dev/null -w '%{http_code}' "$U")"
  echo "str $(post str '{"enabled":"false"}')"
  echo "num $(post num '{"enabled":0}')"
  echo "empty $(post empty '{}')"
  echo "badjson $(post badjson '{nope')"
  cp "$W/ph-F/config.json" "$W/f-cfg-bad.json"
  echo "off $(post off '{"enabled":false}')"
  cp "$W/ph-F/config.json" "$W/f-cfg-off.json"
  sleep 0.3
  curl -s "http://127.0.0.1:$PORT/api/summary" > "$W/f-sum-off.json"
  echo "on $(post on '{"enabled":true}')"
  cp "$W/ph-F/config.json" "$W/f-cfg-on.json"
  # a config.json that cannot be written: the route must say so and change nothing
  rm -f "$W/ph-F/config.json"; mkdir "$W/ph-F/config.json"
  echo "locked $(post locked '{"enabled":false}')"
  rmdir "$W/ph-F/config.json"
} > "$W/f-codes.txt"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$W/f-sum-on.json"
stop

# ---- G: the release guard, against temp copies of server.js -----------------
CHK=$ROOT/build/check-release-slug.mjs
SLUG=$(sed -n "s/^const UPDATE_REPO = '\([^']*\)';.*/\1/p" "$ROOT/server.js" | head -1)
mkdir -p "$W/g"
gcheck() { # <name> <sed-expr>  -> "<rc>|<output>"
  sed "$2" "$SRC" > "$W/g/$1.js"
  local out rc; out=$(node "$CHK" "$SLUG" "$W/g/$1.js" 2>&1); rc=$?
  printf '%s|%s' "$rc" "$out"
}
{
  echo "real|$(node "$CHK" "$SLUG" "$SRC" 2>&1; echo "rc=$?")"
} > "$W/g-real.txt"
# the checkout's own base: the placeholder (before the pin) or a full commit (after)
sed -n "s/^const DISCORD_FESTIVE_ART_BASE = 'https:\/\/raw\.githubusercontent\.com\/[^/]*\/[^/]*\/\([^/]*\)\/.*/\1/p" "$ROOT/server.js" > "$W/g-checkout-ref.txt"
{ node "$CHK" "$SLUG" 2>&1; echo "rc=$?"; } > "$W/g-checkout.txt"
gcheck sha    "s/__FESTIVE_SHA__/$SHA/"                                                  > "$W/g-sha.txt"
gcheck vtag   "s/__FESTIVE_SHA__/v3.0.3/"                                                > "$W/g-vtag.txt"
# --verify-git against a throwaway repo: one commit without the art, one with it
GR=$W/gr; mkdir -p "$GR"
(
  cd "$GR" && git init -q . && git config user.email t@t && git config user.name t && git config commit.gpgsign false
  echo x > a.txt && git add a.txt && git commit -q -m before
  git rev-parse HEAD > "$W/gr-before.txt"
  mkdir -p .github/assets/discord/festive
  for f in idle claude-working claude-thinking claude-waiting claude-idle codex-working codex-thinking codex-waiting codex-idle antigravity-working antigravity-thinking antigravity-waiting antigravity-idle; do
    case $f in idle) n=idle-512.webp ;; *) n=$f-512.webp ;; esac
    echo webp > ".github/assets/discord/festive/$n"
  done
  git add -A && git commit -q -m art && git rev-parse HEAD > "$W/gr-art.txt"
  rm .github/assets/discord/festive/codex-idle-512.webp && git add -A && git commit -q -m dropped && git rev-parse HEAD > "$W/gr-partial.txt"
) >/dev/null 2>&1
vcheck() { # <name> <sha>  -> "<rc>|<output>"
  sed "s/__FESTIVE_SHA__/$2/" "$SRC" > "$W/g/$1.js"
  local out rc; out=$(node "$CHK" --verify-git --repo-dir "$GR" "$SLUG" "$W/g/$1.js" 2>&1); rc=$?
  printf '%s|%s' "$rc" "$out"
}
vcheck vart     "$(cat "$W/gr-art.txt")"     > "$W/g-vart.txt"
vcheck vbefore  "$(cat "$W/gr-before.txt")"  > "$W/g-vbefore.txt"
vcheck vpartial "$(cat "$W/gr-partial.txt")" > "$W/g-vpartial.txt"
vcheck vtypo    "0123456789012345678901234567890123456789" > "$W/g-vtypo.txt"
vcheck vshape   "v3.0.3"                     > "$W/g-vshape.txt"
gcheck main   "s/__FESTIVE_SHA__/main/"                                                  > "$W/g-main.txt"
gcheck short  "s/__FESTIVE_SHA__/abcdef0/"                                               > "$W/g-short.txt"
gcheck upper  "s/__FESTIVE_SHA__/$(printf 'ABCDEF0123%.0s' 1 2 3 4)/"                    > "$W/g-upper.txt"
gcheck slug   "s#^\(const DISCORD_FESTIVE_ART_BASE = 'https://raw.githubusercontent.com/\)[^/]*/[^/]*/[^/]*/#\1ReFxFrank/Burnglass/$SHA/#" > "$W/g-slug.txt"
gcheck gone   "/^const DISCORD_FESTIVE_ART_BASE = /d"                                    > "$W/g-gone.txt"

node -e '
const fs = require("fs");
const W = process.argv[1], ROOT = process.argv[2];
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? "PASS" : "FAIL") + "  " + msg); if (!cond) fail = 1; };
const rd = (f) => JSON.parse(fs.readFileSync(W + "/" + f, "utf8"));
const lastAct = (name) => {
  const frames = fs.readFileSync(W + "/frames-" + name + ".log", "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  const acts = frames.filter((f) => f.op === 1 && f.payload.cmd === "SET_ACTIVITY" && f.payload.args.activity).map((f) => f.payload.args.activity);
  return { act: acts[acts.length - 1] || null, all: acts };
};
const imgOf = (n) => { const a = lastAct(n).act; return a ? a.assets.large_image : "none"; };
const txtOf = (n) => { const a = lastAct(n).act; return a ? a.assets.large_text : "none"; };

const FB = "https://raw.githubusercontent.com/ReFxFrank/Nightglass/" + process.env.FEST_SHA + "/.github/assets/discord/festive/";
const V2 = "https://raw.githubusercontent.com/ReFxFrank/Nightglass/v2.0.0/.github/assets/discord/";
const PR4 = "https://raw.githubusercontent.com/ReFxFrank/Nightglass/6ded8285b7f84b7098ebdee062d5c4aec42eb6b5/.github/assets/discord/";

// A: in season
ok(imgOf("A-claude") === FB + "claude-idle-512.webp" && txtOf("A-claude") === "Using Claude Code", "A: Claude presence = the festive Clawd (" + imgOf("A-claude") + ")");
ok(imgOf("A-codex") === FB + "codex-idle-512.webp" && txtOf("A-codex") === "Using OpenAI Codex", "A: Codex presence = the festive Codex art (" + imgOf("A-codex") + ")");
ok(imgOf("A-idle") === FB + "idle-512.webp" && txtOf("A-idle") === "Nightglass — idle", "A: idle presence = the festive idle WebP, was the key pulse (" + imgOf("A-idle") + ")");
const aSum = rd("sum-A-claude.json").discord;
ok(aSum.festive && aSum.festive.enabled === true && aSum.festive.active === true && aSum.festive.from === "12-01" && aSum.festive.to === "01-06",
   "A: payload.discord.festive = {enabled, active, from, to} (" + JSON.stringify(aSum.festive) + ")");
const aDef = aSum.images.defaults;
ok(aDef.claude === FB + "claude-idle-512.webp" && aDef.claudeWorking === FB + "claude-working-512.webp" && aDef.claudeThinking === FB + "claude-thinking-512.webp" &&
   aDef.claudeWaiting === FB + "claude-waiting-512.webp" && aDef.codex === FB + "codex-idle-512.webp" && aDef.antigravity === FB + "antigravity-idle-512.webp" && aDef.idle === FB + "idle-512.webp",
   "A: images.defaults = what an empty slot shows now (festive)");
ok(aSum.images.claude === null && aSum.images.codex === null && aSum.images.idle === null, "A: the festive art never lands in the user slots");
for (const n of ["A-claude", "A-codex", "A-idle"]) {
  const u = imgOf(n);
  ok(u.length <= 256 && /^https:\/\/[^/\\?#@]/.test(u), "A: " + n + " image passes the presence URL rules");
}

// B: out of season
ok(imgOf("B-claude") === V2 + "idle-512.gif", "B: out of season Claude = the v2.0.0 Clawd (" + imgOf("B-claude") + ")");
ok(imgOf("B-codex") === PR4 + "codex-idle-512.gif", "B: out of season Codex = the PR #4 art (" + imgOf("B-codex") + ")");
ok(imgOf("B-idle") === "pulse", "B: out of season idle = the frozen key pulse (" + imgOf("B-idle") + ")");
const bSum = rd("sum-B-claude.json").discord;
ok(bSum.festive && bSum.festive.enabled === true && bSum.festive.active === false, "B: payload.festive.active false out of season (" + JSON.stringify(bSum.festive) + ")");
ok(bSum.images.defaults.claude === V2 + "idle-512.gif" && bSum.images.defaults.codex === PR4 + "codex-idle-512.gif" && bSum.images.defaults.idle === "pulse",
   "B: images.defaults = the frozen art out of season");

// C: user slots win
ok(imgOf("C-claude") === "https://x.test/mine.gif", "C: the Claude Code image set by the user beats the festive Clawd (" + imgOf("C-claude") + ")");
ok(imgOf("C-idle") === "my_idle_key" && txtOf("C-idle") === "Nightglass — idle", "C: the Idle image set by the user beats the festive idle WebP (" + imgOf("C-idle") + ")");
ok(imgOf("C-codex") === "https://x.test/cx.gif", "C: the Codex image set by the user beats the festive Codex art (" + imgOf("C-codex") + ")");

// D: opt-out
ok(imgOf("D-claude") === V2 + "idle-512.gif" && imgOf("D-idle") === "pulse", "D: discordFestive:false -> the usual art in season (" + imgOf("D-claude") + ", " + imgOf("D-idle") + ")");
const dSum = rd("sum-D-claude.json").discord;
ok(dSum.festive.enabled === false && dSum.festive.active === false && dSum.images.defaults.claude === V2 + "idle-512.gif" && dSum.images.defaults.idle === "pulse",
   "D: payload says disabled / inactive and the defaults follow (" + JSON.stringify(dSum.festive) + ")");

// E: static art
ok(imgOf("E-claude") === "claude" && imgOf("E-idle") === "pulse", "E: discordShowState:false stays static in season (" + imgOf("E-claude") + ", " + imgOf("E-idle") + ")");
{
  const e = rd("sum-E-claude.json").discord, ed = e.images.defaults;
  ok(e.festive.active === false && e.festive.season === true && e.festive.enabled === true, "E: festive.active is false (nothing festive is shown) while the season is still true (" + JSON.stringify(e.festive) + ")");
  ok(ed.claude === "claude" && ed.claudeWorking === "claude" && ed.codex === "codex" && ed.antigravity === "pulse" && ed.idle === "pulse",
     "E: images.defaults are the static keys, not the festive WebP files (" + JSON.stringify(ed) + ")");
}

// H: the unpinned source copy
ok(imgOf("H-claude") === V2 + "idle-512.gif" && imgOf("H-idle") === "pulse", "H: a copy with the placeholder keeps the usual art in season (" + imgOf("H-claude") + ", " + imgOf("H-idle") + ")");
{
  const h = rd("sum-H-claude.json").discord;
  ok(h.festive.enabled === true && h.festive.active === false && h.festive.season === true && h.images.defaults.claude === V2 + "idle-512.gif" && h.images.defaults.idle === "pulse",
     "H: payload.festive.active is false and the defaults are the usual art (" + JSON.stringify(h.festive) + ")");
  ok(!/__FESTIVE_SHA__/.test(JSON.stringify(h)) && !/__FESTIVE_SHA__/.test(fs.readFileSync(W + "/frames-H-claude.log", "utf8")), "H: no placeholder link ever reaches the payload or Discord");
}

// F: the route
const codes = Object.fromEntries(fs.readFileSync(W + "/f-codes.txt", "utf8").trim().split("\n").map((l) => l.split(" ")));
ok(codes.noheader === "403" && codes.get === "403", "F: mutation guard (no X-Pulse " + codes.noheader + ", GET " + codes.get + ")");
for (const k of ["str", "num", "empty", "badjson"]) {
  const b = rd("f-" + k + ".json");
  ok(codes[k] === "400" && b.ok === false && typeof b.error === "string", "F: rejects " + k + " (" + codes[k] + ": " + b.error + ")");
}
ok(rd("f-cfg-bad.json").discordFestive === undefined, "F: rejected requests wrote nothing");
const off = rd("f-off.json"), on = rd("f-on.json");
ok(codes.off === "200" && off.ok === true && off.discord.festive.enabled === false && off.discord.festive.active === false && off.discord.images.defaults.claude === V2 + "idle-512.gif",
   "F: enabled:false -> 200, the reply carries payload.discord (" + JSON.stringify(off.discord && off.discord.festive) + ")");
ok(rd("f-cfg-off.json").discordFestive === false && rd("f-cfg-off.json").discordPresence === true && rd("f-cfg-off.json").discordClientId === "123456789012345678",
   "F: written to config.json as discordFestive:false, other keys kept");
ok(rd("f-sum-off.json").discord.festive.enabled === false, "F: the next payload agrees");
ok(codes.on === "200" && on.discord.festive.enabled === true && on.discord.festive.active === true && on.discord.images.defaults.claude === FB + "claude-idle-512.webp" && rd("f-cfg-on.json").discordFestive === true,
   "F: enabled:true -> 200, festive again, stored as discordFestive:true");
ok(rd("f-sum-on.json").discord.festive.active === true, "F: and the payload follows");
{
  const frames = fs.readFileSync(W + "/frames-F.log", "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  const imgs = frames.filter((f) => f.op === 1 && f.payload.cmd === "SET_ACTIVITY" && f.payload.args.activity).map((f) => f.payload.args.activity.assets.large_image);
  ok(imgs[0] === FB + "claude-idle-512.webp" && imgs.includes(V2 + "idle-512.gif") && imgs[imgs.length - 1] === FB + "claude-idle-512.webp",
     "F: every change republishes at once with 60 s ticks (" + imgs.map((u) => u.split("/").pop()).join(" -> ") + ")");
}
const lk = rd("f-locked.json");
ok(codes.locked === "500" && lk.ok === false && /couldn.t save config\.json/.test(lk.error), "F: a config.json that cannot be written -> 500, nothing claimed (" + codes.locked + ": " + lk.error + ")");
{
  const R = require(ROOT + "/server.js").PHONE_EDIT_ROUTES; // the real set, not a grep of its source
  ok(R instanceof Set && R.has("/api/budget/set") && !R.has("/api/discord/festive"), "F: /api/discord/festive is NOT one of the phone-edit routes (" + Array.from(R).length + " routes)");
}
ok(!/TypeError|ReferenceError|at .*server\.js/.test(["A-claude", "D-claude", "F"].map((n) => fs.readFileSync(W + "/srv-" + n + ".log", "utf8")).join("")), "no server errors in logs");

// G: the release guard
const g = (n) => { const t = fs.readFileSync(W + "/g-" + n + ".txt", "utf8"); const i = t.indexOf("|"); return { rc: Number(t.slice(0, i)), out: t.slice(i + 1) }; };
const real = fs.readFileSync(W + "/g-real.txt", "utf8");
ok(/::error::.*__FESTIVE_SHA__/.test(real) && /rc=1/.test(real), "G: a server.js with the placeholder still in FAILS the guard with an ::error:: naming it");
{
  const ref = fs.readFileSync(W + "/g-checkout-ref.txt", "utf8").trim(), chk = fs.readFileSync(W + "/g-checkout.txt", "utf8");
  ok(ref === "__FESTIVE_SHA__" ? /rc=1/.test(chk) : (/^[0-9a-f]{40}$/.test(ref) && /rc=0/.test(chk)),
     "G: the checkout holds either the placeholder (guard fails) or a full 40-hex commit (guard passes): " + ref);
}
ok(g("sha").rc === 0 && /DISCORD_FESTIVE_ART_BASE/.test(g("sha").out), "G: a full 40-hex commit passes (" + g("sha").out.trim().slice(0, 60) + ")");
ok(g("vtag").rc === 1 && /not a full 40-hex commit SHA/.test(g("vtag").out), "G: a v-tag is refused (only a full commit is accepted, as documented)");
for (const n of ["main", "short", "upper"]) ok(g(n).rc === 1 && /^::error::.*DISCORD_FESTIVE_ART_BASE still points at/m.test(g(n).out), "G: a ref that is not a 40-hex commit fails (" + n + ")");
ok(g("vart").rc === 0 && /holds all 13 files/.test(g("vart").out), "G: --verify-git passes for a commit that holds all 13 festive files (" + g("vart").out.trim().slice(-70) + ")");
ok(g("vbefore").rc === 1 && /does not hold \.github\/assets\/discord\/festive\/ .*idle-512\.webp/.test(g("vbefore").out), "G: --verify-git fails for the commit BEFORE the art landed");
ok(g("vpartial").rc === 1 && /codex-idle-512\.webp/.test(g("vpartial").out) && !/claude-idle-512/.test(g("vpartial").out), "G: --verify-git names the one missing file of a partial set");
ok(g("vtypo").rc === 1 && /::error::.*(cannot be fetched|does not exist)/.test(g("vtypo").out), "G: --verify-git fails for a mistyped 40-hex SHA that no commit has");
ok(g("vshape").rc === 1, "G: --verify-git still refuses a bad ref shape");
ok(g("sha").rc === 0 && !/holds all/.test(g("sha").out), "G: without --verify-git only the shape is checked");
ok(g("slug").rc === 1 && /DISCORD_FESTIVE_ART_BASE = ReFxFrank\/Burnglass/.test(g("slug").out), "G: the festive base on an old slug fails the release");
ok(g("gone").rc === 1 && /no raw\.githubusercontent\.com `const DISCORD_FESTIVE_ART_BASE`/.test(g("gone").out), "G: a server.js without the festive base fails closed");
process.exit(fail);
' "$W" "$ROOT"
RES=$?
echo "---- exit $RES"
exit $RES
