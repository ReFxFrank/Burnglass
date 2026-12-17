#!/bin/bash
# Discord Rich Presence e2e via mock IPC socket.
# A: handshake + rotating SET_ACTIVITY pages (Today / Past 7 days / All-time).
# B: disable endpoint clears the activity (activity: null).
# C: no client id configured -> shipped default works out of the box.
# D: discord not running -> status discord-not-found, server unaffected.
# E: an https image URL reaches large_image verbatim (animated-GIF route); an
#    activity Discord rejects shows status error, and the next accepted one
#    clears it WITHOUT a reconnect.
# F: Codex — a spawned subagent (current AND legacy rollout shapes) never
#    flips the model/effort, the auto-reviewer never counts as a session, and
#    a dated OpenAI snapshot id shows without its date: "GPT-5 · High · 1 session".
# G: Claude long workflow — the main thread went quiet > 15 min while only its
#    subagents write: still the MAIN model + effort, not the Haiku explorer.
# H: POST /api/discord/images (Server-panel field): mutation guard, per-slot
#    validation (https only, no spaces, length cap, asset keys lowercased),
#    all-or-nothing writes, partial updates, empty = built-in art, and an
#    immediate re-publish (no 15 s wait).
# K: holiday art (v3.0.3), in-process — festiveSeason() boundaries (local time,
#    Dec 1 00:00 .. Jan 6 23:59:59.999), the PULSE_DISCORD_FESTIVE_NOW hook,
#    the tables each presence uses in/out of season, user slots always winning,
#    discordFestive:false, discordShowState:false, and no caching across a
#    season change. The e2e side (presence frames, route, payload, release
#    guard) is test/discord-festive.test.sh.
# Second line (state): "<model> · <effort> · N sessions" from the newest MAIN-
# conversation entry (a newer subagent line must not flip it) + live sessions;
# config discordShowModel:false removes it (checked in phase C).
set -u
# The built-in art is festive from Dec 1 to Jan 6 (local time); every phase
# below asserts the usual art, so the season decision is pinned to June.
# test/discord-festive.test.sh owns the season (it sets this hook itself).
export PULSE_DISCORD_FESTIVE_NOW=2026-06-15
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
CL=$TMP/claude; PH=$TMP/pulse
# Phase K needs two copies of server.js, whatever the checkout holds (the
# __FESTIVE_SHA__ placeholder before a release pins the art, a real commit after):
# UNPINDIR = the holiday-art base put back to the placeholder (a source copy run
# before the pin), PINDIR = that copy with a commit filled in (what a release ships).
UNPINDIR=$TMP/unpinned; PINDIR=$TMP/pinned; mkdir -p "$UNPINDIR" "$PINDIR"
sed "s#^\(const DISCORD_FESTIVE_ART_BASE = 'https://raw.githubusercontent.com/[^/]*/[^/]*/\)[^/]*/#\1__FESTIVE_SHA__/#" "$ROOT/server.js" > "$UNPINDIR/server.js"
grep -q "^const DISCORD_FESTIVE_ART_BASE = '.*/__FESTIVE_SHA__/" "$UNPINDIR/server.js" || { echo "FAIL  setup: could not put the holiday-art base back to the placeholder"; exit 1; }
sed "s/__FESTIVE_SHA__/$(printf 'abcdef0123%.0s' 1 2 3 4)/" "$UNPINDIR/server.js" > "$PINDIR/server.js"
# Windows has no unix-domain listeners — the mock listens on a named pipe there
# and PULSE_DISCORD_IPC points the server at the same name (no server change;
# discordIpcCandidates returns the override verbatim on every platform).
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    IPC='\\.\pipe\pulse-dipc-'$$
    NOIPC='\\.\pipe\pulse-dipc-none-'$$ ;;
  *)
    IPC=$TMP/dipc/discord-ipc-0
    NOIPC=$TMP/dipc/nonexistent-sock ;;
esac
DLOG=$TMP/discord-frames.log
mkdir -p "$CL/projects/demo" "$PH"
echo '{"discordPresence": true, "discordClientId": "123456789012345678"}' > "$PH/config.json"

node -e '
const fs = require("fs"); const now = Date.now();
const iso = (m) => new Date(now - m * 60e3).toISOString();
const lines = [
  // recent (within the 15-min active window) so the active provider is Claude
  { type: "user", timestamp: iso(6), sessionId: "s1", cwd: "/p", message: { role: "user", content: "hello" } },
  { type: "assistant", timestamp: iso(5), sessionId: "s1", requestId: "r1", cwd: "/p", effort: "xhigh",
    message: { id: "m1", model: "claude-fable-5", usage: { input_tokens: 500000, output_tokens: 250000 } } },
  // a SECOND live session (older than m1, zero tokens: totals unchanged)
  { type: "assistant", timestamp: iso(7), sessionId: "s2", requestId: "r2", cwd: "/q",
    message: { id: "m2", model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: 0 } } },
  // the NEWEST line is a subagent (Haiku explorer) in s1 — it must not flip
  // the presence model away from the main conversation
  { type: "assistant", timestamp: iso(4), sessionId: "s1", requestId: "r3", cwd: "/p", isSidechain: true,
    message: { id: "m3", model: "claude-haiku-4-5", usage: { input_tokens: 0, output_tokens: 0 } } },
];
fs.writeFileSync(process.argv[1] + "/projects/demo/s.jsonl", lines.map(JSON.stringify).join("\n") + "\n");
' "$CL"

node "$ROOT/test/mocks/mock-discord.js" "$IPC" "$DLOG" & MOCK=$!
sleep 0.5

PORT=4886
start_pulse() {
  CLAUDE_DIR=${CLD:-$CL} PULSE_HOME=$PH CODEX_DIR=${CXD:-$TMP/no-codex} \
  PULSE_DISCORD_IPC="$1" PULSE_DISCORD_TICK_MS=400 PULSE_DISCORD_ROTATE_MS=900 PULSE_SUMMARY_MEMO_MS=0 \
  node "$ROOT/server.js" --port $PORT --no-update-check >"$TMP/srv.log" 2>&1 &
  SRV=$!
  sleep 2.5
}

# --- A: connect + publish (rotation: 0.9s pages, 0.4s ticks -> all 3 pages)
start_pulse "$IPC"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/a.json"
sleep 3
# --- B: disable clears
curl -s -X POST -H 'X-Pulse: 1' "http://127.0.0.1:$PORT/api/discord/disable" > "$TMP/b.json"
sleep 0.7
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null

# --- C: no client id -> shipped default kicks in, works out of the box
echo '{"discordPresence": true, "discordShowModel": false}' > "$PH/config.json"
start_pulse "$IPC"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/c.json"
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null

# --- D: discord not running
echo '{"discordPresence": true, "discordClientId": "123456789012345678"}' > "$PH/config.json"
start_pulse "$NOIPC"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/d.json"
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null
cp "$TMP/srv.log" "$TMP/d.log" # later phases overwrite srv.log

# --- E: rejected image -> error; fixed image -> ok again on the same socket
echo '{"discordPresence": true, "discordClientId": "123456789012345678", "discordClaudeImage": "https://example.com/reject-me.gif"}' > "$PH/config.json"
start_pulse "$IPC"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/e1.json"
echo '{"discordPresence": true, "discordClientId": "123456789012345678", "discordClaudeImage": "https://example.com/clawd.gif"}' > "$PH/config.json"
sleep 1.5
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/e2.json"
ECONN=$(grep -c 'discord presence connected' "$TMP/srv.log")
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null

# --- F / G fixtures
echo '{"discordPresence": true, "discordClientId": "123456789012345678"}' > "$PH/config.json"
CX=$TMP/codex; CL2=$TMP/claude2
mkdir -p "$CX/sessions/2026/09/25" "$CL2/projects/demo/s1/subagents" "$TMP/empty-claude/projects"
node -e '
const fs = require("fs"); const now = Date.now();
const iso = (m) => new Date(now - m * 60e3).toISOString();
const [cx, cl2] = process.argv.slice(1);
const rollout = (name, meta, model, effort, mins) => fs.writeFileSync(cx + "/sessions/2026/09/25/rollout-" + name + ".jsonl", [
  { timestamp: iso(mins + 1), type: "session_meta", payload: Object.assign({ cwd: "/p" }, meta) },
  { timestamp: iso(mins + 0.5), type: "turn_context", payload: { model, effort } },
  { timestamp: iso(mins), type: "event_msg", payload: { type: "token_count",
    info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 500, total_tokens: 1500 } } } },
].map(JSON.stringify).join("\n") + "\n");
const spawn = { subagent: { thread_spawn: { parent_thread_id: "root-1", depth: 1 } } };
// the user session: a DATED snapshot id at high effort, 6 min ago
rollout("parent", { session_id: "root-1", id: "root-1", source: "cli" }, "gpt-5-2025-08-07", "high", 6);
// current Codex: the spawned child shares the ROOT session_id
rollout("child", { session_id: "root-1", id: "child-1", source: spawn, parent_thread_id: "root-1", thread_source: "subagent" }, "gpt-6-luna", "low", 2);
// legacy Codex: no session_id, only the child own thread id
rollout("legacy", { id: "child-2", source: spawn }, "gpt-6-luna", "low", 3);
// legacy auto-reviewer thread with its own id, NEWEST of all
rollout("guardian", { id: "rev-1", source: { subagent: { other: "guardian" } }, parent_thread_id: "root-1" }, "codex-auto-review", "low", 1);
// G: main at -20m, only sidechain Haiku lines inside the 15-min window
fs.writeFileSync(cl2 + "/projects/demo/s1.jsonl", [
  { type: "user", timestamp: iso(21), sessionId: "s1", cwd: "/p", message: { role: "user", content: "run the workflow" } },
  { type: "assistant", timestamp: iso(20), sessionId: "s1", requestId: "g1", cwd: "/p", effort: "xhigh",
    message: { id: "gm1", model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 500 } } },
].map(JSON.stringify).join("\n") + "\n");
fs.writeFileSync(cl2 + "/projects/demo/s1/subagents/agent-a1.jsonl", [12, 8, 4].map((m, i) => JSON.stringify(
  { type: "assistant", timestamp: iso(m), sessionId: "s1", requestId: "gs" + i, cwd: "/p", isSidechain: true,
    message: { id: "gsm" + i, model: "claude-haiku-4-5", usage: { input_tokens: 100, output_tokens: 50 } } })).join("\n") + "\n");
' "$CX" "$CL2"

# --- F: Codex subagents + auto-reviewer + dated id
CLD=$TMP/empty-claude CXD=$CX start_pulse "$IPC"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/f.json"
cp "$TMP/srv.log" "$TMP/f.log"
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null

# --- G: Claude main thread quiet for 20 min, subagents live
CLD=$CL2 start_pulse "$IPC"
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/g.json"
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null

# --- H: image slots from the dashboard (slow ticks: the publish must be immediate)
echo '{"discordPresence": true, "discordClientId": "123456789012345678", "discordCodexImage": "codex_old"}' > "$PH/config.json"
CLAUDE_DIR=$CL PULSE_HOME=$PH CODEX_DIR=$TMP/no-codex PULSE_SUMMARY_MEMO_MS=0 \
  PULSE_DISCORD_IPC="$IPC" PULSE_DISCORD_TICK_MS=60000 PULSE_DISCORD_ROTATE_MS=60000 \
  node "$ROOT/server.js" --port $PORT --no-update-check >"$TMP/h.log" 2>&1 &
SRV=$!
sleep 2.5
U="http://127.0.0.1:$PORT/api/discord/images"
post() { curl -s -o "$TMP/h-$1.json" -w "%{http_code}" -X POST -H 'X-Pulse: 1' -H 'Content-Type: application/json' --data "$2" "$U"; }
cfgsnap() { cp "$PH/config.json" "$TMP/h-cfg-$1.json"; }
{
  echo "noheader $(curl -s -o /dev/null -w '%{http_code}' -X POST --data '{"claude":"x"}' "$U")"
  echo "get $(curl -s -o /dev/null -w '%{http_code}' "$U")"
  echo "http $(post http '{"claude":"http://i.imgur.com/6XNR72Z.gif"}')"
  echo "js $(post js '{"claude":"javascript:alert(1)"}')"
  echo "space $(post space '{"claude":"https://i.imgur.com/a b.gif"}')"
  echo "long $(post long "{\"claude\":\"https://x.test/$(printf 'a%.0s' $(seq 1 260)).gif\"}")"
  echo "number $(post number '{"claude":123}')"
  echo "noslash $(post noslash '{"claude":"https:i.imgur.com/6XNR72Z.gif"}')"
  echo "userinfo $(post userinfo '{"claude":"https://me:secret@x.test/a.gif"}')"
  echo "empty $(post empty '{}')"
  # one bad slot rejects the whole request: claude is valid, idle is not
  echo "mixed $(post mixed '{"claude":"https://i.imgur.com/6XNR72Z.gif","idle":"ftp://x.test/a.gif"}')"
  cfgsnap bad
  echo "ok $(post ok '{"claude":"  HTTPS://i.imgur.com/6XNR72Z.gif  ","idle":"Pulse_Anim"}')"
  cfgsnap ok
  echo "partial $(post partial '{"codex":""}')"
  cfgsnap partial
} > "$TMP/h-codes.txt"
sleep 0.5
curl -s "http://127.0.0.1:$PORT/api/summary" > "$TMP/h-sum.json"
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null
kill $MOCK 2>/dev/null

node -e '
const fs = require("fs");
const SP = process.argv[1];
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? "PASS" : "FAIL") + "  " + msg); if (!cond) fail = 1; };

const frames = fs.readFileSync(SP + "/discord-frames.log", "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const hs = frames.find((f) => f.op === 0);
ok(hs && hs.payload.v === 1 && hs.payload.client_id === "123456789012345678", "A: handshake with configured client id");
const acts = frames.filter((f) => f.op === 1 && f.payload.cmd === "SET_ACTIVITY");
ok(acts.length >= 1, "A: SET_ACTIVITY sent (" + acts.length + " frame(s))");
const a = acts[0] && acts[0].payload.args;
ok(a && a.pid > 0, "A: pid present");
const act = a && a.activity;
const detailSet = new Set(acts.filter((f) => f.payload.args.activity).map((f) => f.payload.args.activity.details.split(":")[0]));
ok(detailSet.has("Today") && detailSet.has("Past 7 days") && detailSet.has("All-time"),
   "A: rotation cycles Today / Past 7 days / All-time (saw: " + Array.from(detailSet).join(", ") + ")");
ok(act && /^(Today|Past 7 days|All-time): 750K tokens · \$17\.50$/.test(act.details), "A: page format label: tokens · spend (" + (act && act.details) + ")");
// Second line: main-conversation model + effort + LIVE session count
ok(act && act.state === "Fable 5 · Extra High · 2 sessions",
   "A: state = model · effort · live sessions (" + (act && act.state) + ")");
const AN = require(SP + "/a.json").activeNow;
ok(AN && AN.model === "claude-fable-5" && AN.effort === "xhigh" && AN.sessions === 2,
   "A: activeNow skips the newer subagent line (" + JSON.stringify(AN) + ")");
const anyMeters = acts.some((f) => f.payload.args.activity && /5h|wk \d|%/.test(JSON.stringify(f.payload.args.activity)));
ok(!anyMeters, "A: no 5h/weekly text anywhere in the activity");
ok(act && act.buttons && act.buttons[0].url.includes("github.com/ReFxFrank/Nightglass") && act.buttons[0].label === "Get Nightglass", "A: Get Nightglass button (" + (act && act.buttons && act.buttons[0].label) + ")");
ok(act && act.timestamps && act.timestamps.start > 0, "A: elapsed timestamp (continuous across pages)");
const A = require(SP + "/a.json").discord;
ok(A && A.enabled && A.status === "ok", "A: payload.discord.status ok (" + (A && A.status) + ")");
// provider logo: recent Claude activity -> claude art + "Using Claude Code"
ok(require(SP + "/a.json").activeProvider === "claude", "A: activeProvider = claude (recent Claude entry)");
ok(act && act.assets && act.assets.large_image === "https://raw.githubusercontent.com/ReFxFrank/Nightglass/v2.0.0/.github/assets/discord/idle-512.gif" && act.assets.large_text === "Using Claude Code",
   "A: large logo tracks provider (img=" + (act && act.assets && act.assets.large_image) + ", text=" + (act && act.assets && act.assets.large_text) + ")");

const clear = acts.find((f) => f.payload.args.activity === null);
ok(!!clear, "B: disable sent SET_ACTIVITY(null) to clear presence");
const B = require(SP + "/b.json").discord;
ok(B && B.enabled === false, "B: disable response shows off");

const C = require(SP + "/c.json").discord;
ok(C && C.status === "ok", "C: NO config id -> shipped default works out of the box (" + (C && C.status) + ")");
const defaultHs = frames.filter((f) => f.op === 0).find((f) => f.payload.client_id === "1527236432375189535");
ok(!!defaultHs, "C: handshake used the shipped default application ID");
const cStart = frames.indexOf(defaultHs);
const cEnd = frames.findIndex((f, i) => i > cStart && f.op === 0); // the next phase handshake
const cActs = frames.slice(cStart, cEnd < 0 ? undefined : cEnd).filter((f) => f.op === 1 && f.payload.cmd === "SET_ACTIVITY" && f.payload.args.activity);
ok(cActs.length >= 1 && cActs.every((f) => f.payload.args.activity.state === undefined),
   "C: discordShowModel:false -> no second line (" + cActs.length + " frame(s))");

const D = require(SP + "/d.json").discord;
ok(D && (D.status === "discord-not-found" || D.status === "connecting"), "D: no Discord -> " + (D && D.status));
const dlog = fs.readFileSync(SP + "/d.log", "utf8");
ok(/listening: http/.test(dlog) && !/discord presence connected/.test(dlog), "D: server unaffected by missing Discord");

const E1 = require(SP + "/e1.json").discord, E2 = require(SP + "/e2.json").discord;
ok(E1 && E1.status === "error" && /Invalid asset/.test(E1.error || ""),
   "E: rejected activity -> status error (" + (E1 && E1.status) + ", " + (E1 && E1.error) + ")");
ok(E2 && E2.status === "ok" && !E2.error, "E: next accepted activity clears the error (" + (E2 && E2.status) + ")");
ok(process.argv[2] === "1", "E: cleared on the SAME connection, no reconnect (connects=" + process.argv[2] + ")");
const urlAct = frames.find((f) => f.op === 1 && f.payload.cmd === "SET_ACTIVITY" && f.payload.args.activity &&
  f.payload.args.activity.assets.large_image === "https://example.com/clawd.gif");
ok(!!urlAct, "E: https image URL reaches large_image verbatim");

// Frames of the k-th Discord connection (split at each handshake). The last
// three connections are phases F, G, H in that order.
const conns = []; for (const f of frames) { if (f.op === 0) conns.push([]); else if (conns.length) conns[conns.length - 1].push(f); }
const lastState = (k) => { const a = (conns[k] || []).filter((f) => f.payload.cmd === "SET_ACTIVITY" && f.payload.args.activity);
  return a.length ? a[a.length - 1].payload.args.activity.state : undefined; };
const F = require(SP + "/f.json").activeNow;
ok(F && F.provider === "codex" && F.model === "gpt-5-2025-08-07" && F.effort === "high",
   "F: Codex subagents (current + legacy) never flip the model/effort (" + JSON.stringify(F) + ")");
ok(F && F.sessions === 1, "F: auto-reviewer + legacy child fold into ONE session (" + (F && F.sessions) + ")");
ok(lastState(conns.length - 3) === "GPT-5 · High · 1 session", "F: state drops the snapshot date (" + lastState(conns.length - 3) + ")");
ok(!/unknown model/i.test(fs.readFileSync(SP + "/f.log", "utf8")), "F: no unknown-model warnings");
const G = require(SP + "/g.json").activeNow;
ok(G && G.model === "claude-opus-5-5" && G.effort === "xhigh" && G.sessions === 1,
   "G: quiet main thread still wins over its live subagents (" + JSON.stringify(G) + ")");
ok(lastState(conns.length - 2) === "Opus 5.5 · Extra High · 1 session", "G: state (" + lastState(conns.length - 2) + ")");

const codes = Object.fromEntries(fs.readFileSync(SP + "/h-codes.txt", "utf8").trim().split("\n").map((l) => l.split(" ")));
ok(codes.noheader === "403" && codes.get === "403", "H: mutation guard (no X-Pulse " + codes.noheader + ", GET " + codes.get + ")");
for (const k of ["http", "js", "space", "long", "number", "noslash", "userinfo", "empty", "mixed"]) {
  const body = JSON.parse(fs.readFileSync(SP + "/h-" + k + ".json", "utf8"));
  ok(codes[k] === "400" && typeof body.error === "string", "H: rejects " + k + " (" + codes[k] + ": " + body.error + ")");
}
const cBad = JSON.parse(fs.readFileSync(SP + "/h-cfg-bad.json", "utf8"));
ok(cBad.discordClaudeImage === undefined && cBad.discordCodexImage === "codex_old" && cBad.discordLargeImage === undefined,
   "H: rejected requests wrote nothing (all-or-nothing)");
const cOk = JSON.parse(fs.readFileSync(SP + "/h-cfg-ok.json", "utf8"));
ok(codes.ok === "200" && cOk.discordClaudeImage === "https://i.imgur.com/6XNR72Z.gif" && cOk.discordLargeImage === "pulse_anim" && cOk.discordCodexImage === "codex_old",
   "H: valid save trims links, lowercases the scheme and asset keys, leaves absent slots alone");
ok(cOk.discordPresence === true && cOk.discordClientId === "123456789012345678", "H: other config keys preserved");
const cPart = JSON.parse(fs.readFileSync(SP + "/h-cfg-partial.json", "utf8"));
ok(codes.partial === "200" && cPart.discordCodexImage === null && cPart.discordClaudeImage === "https://i.imgur.com/6XNR72Z.gif",
   "H: empty value restores the built-in art for that slot only");
const hImgs = require(SP + "/h-sum.json").discord.images;
ok(hImgs && hImgs.claude === "https://i.imgur.com/6XNR72Z.gif" && hImgs.codex === null && hImgs.idle === "pulse_anim",
   "H: payload.discord.images mirrors config (" + JSON.stringify(hImgs) + ")");
const hActs = (conns[conns.length - 1] || []).filter((f) => f.payload.cmd === "SET_ACTIVITY" && f.payload.args.activity);
ok(hActs.length >= 2 && hActs[0].payload.args.activity.assets.large_image === "https://raw.githubusercontent.com/ReFxFrank/Nightglass/v2.0.0/.github/assets/discord/idle-512.gif" &&
   hActs.some((f) => f.payload.args.activity.assets.large_image === "https://i.imgur.com/6XNR72Z.gif"),
   "H: saved link re-published immediately with 60 s ticks (" + hActs.map((f) => f.payload.args.activity.assets.large_image).join(" -> ") + ")");

// ---- I: built-in ANIMATED Clawd (v2.0.1) — the art choice, every combination
{
  const { discordClaudeArt: art, DISCORD_DEFAULT_CLAUDE_ART: D } = require(process.argv[3] + "/server.js");
  const BASE = "https://raw.githubusercontent.com/ReFxFrank/Nightglass/v2.0.0/.github/assets/discord/";
  ok(D.working === BASE + "working-512.gif" && D.thinking === BASE + "thinking-512.gif" && D.waiting === BASE + "waiting-512.gif" && D.idle === BASE + "idle-512.gif",
     "I: the defaults are the committed 512 px GIFs, pinned to the v2.0.0 tag (never main)");
  ok(art({}, "working") === D.working && art({}, "thinking") === D.thinking && art({}, "waiting") === D.waiting,
     "I: no config -> each state gets its animated Clawd");
  ok(art({}, "idle") === D.idle && art({}, null) === D.idle, "I: idle between turns / unknown state -> Clawd asleep");
  const mine = { discordClaudeWorkingImage: "https://x.test/w.gif", discordClaudeImage: "https://x.test/c.gif" };
  ok(art(mine, "working") === "https://x.test/w.gif", "I: a state link set by the user wins");
  ok(art(mine, "thinking") === "https://x.test/c.gif" && art(mine, "idle") === "https://x.test/c.gif",
     "I: an empty state slot uses the Claude Code image set by the user before the built-in (as it always did)");
  ok(art({ discordShowState: false }, "working") === "claude" && art({ discordShowState: false, discordClaudeImage: "k" }, null) === "k",
     "I: discordShowState:false -> static art, no built-in GIF");
  for (const [k, u] of Object.entries(D)) ok(u.length <= 256 && /^https:\/\/[^/\\?#@]/.test(u), "I: " + k + " default passes the presence URL rules (" + u.length + " chars)");
  const dflt = require(SP + "/h-sum.json").discord.images.defaults || {};
  const E = "https://raw.githubusercontent.com/ReFxFrank/Nightglass/6ded8285b7f84b7098ebdee062d5c4aec42eb6b5/.github/assets/discord/";
  ok(dflt.claudeWorking === D.working && dflt.claude === D.idle && dflt.codex === E + "codex-idle-512.gif" && dflt.antigravity === E + "antigravity-idle-512.gif" && dflt.idle === "pulse",
     "I: payload.discord.images.defaults says what an empty slot shows (additive)");
  const { discordProviderArt: pArt, DISCORD_DEFAULT_CODEX_ART: CXD, DISCORD_DEFAULT_ANTIGRAVITY_ART: AGD } = require(process.argv[3] + "/server.js");
  ok(pArt(null, CXD, "codex", {}, "working") === E + "codex-working-512.gif" && pArt(null, AGD, "pulse", {}, "thinking") === E + "antigravity-thinking-512.gif" && pArt(null, AGD, "pulse", { discordShowState: false }, "working") === "pulse" && pArt("https://x.test/c.gif", CXD, "codex", {}, "working") === "https://x.test/c.gif",
     "I: Codex and Antigravity use their animated GIFs by default, static fallback when discordShowState:false, and custom override when set");
  const { discordAntigravityArt: agArt } = require(process.argv[3] + "/server.js");
  ok(agArt({}, "working") === E + "antigravity-working-512.gif" && agArt({ discordLargeImage: "https://x.test/idle.gif" }, "working") === "https://x.test/idle.gif" &&
     agArt({ discordAntigravityImage: "https://x.test/ag.gif", discordLargeImage: "https://x.test/idle.gif" }, "working") === "https://x.test/ag.gif" &&
     agArt({ discordShowState: false }, "working") === "pulse",
     "I: an empty Antigravity slot still uses the Idle image first, then the animated star");
}
// ---- K: holiday art — the season decision and the tables it picks (v3.0.3)
{
  // A copy with the __FESTIVE_SHA__ placeholder offers NO holiday art (links
  // would 404): U = that copy, S = a copy with a commit filled in, which is what
  // a release ships. The checkout itself may hold either (see the setup above).
  const U = require(process.argv[5] + "/server.js");
  const S = require(process.argv[4] + "/server.js");
  const HOOK = process.env.PULSE_DISCORD_FESTIVE_NOW;
  const at = (y, mo, d, h, mi, s, ms) => S.festiveSeason(new Date(y, mo - 1, d, h || 0, mi || 0, s || 0, ms || 0));
  ok(at(2026, 11, 30, 23, 59, 59, 999) === false, "K: Nov 30 23:59:59.999 is out of season");
  ok(at(2026, 12, 1, 0, 0, 0, 0) === true, "K: Dec 1 00:00 starts the season");
  ok(at(2026, 12, 31, 23, 59, 59, 999) === true && at(2027, 1, 1, 0, 0, 0, 0) === true, "K: the season crosses New Year");
  ok(at(2027, 1, 6, 23, 59, 59, 999) === true, "K: Jan 6 23:59:59.999 is still in season (inclusive)");
  ok(at(2027, 1, 7, 0, 0, 0, 0) === false, "K: Jan 7 00:00 ends it");
  ok(at(2028, 2, 29, 12) === false && at(2026, 6, 15, 12) === false && at(2026, 10, 31, 23, 59) === false, "K: leap day and the rest of the year are out of season");
  ok(at(2027, 1, 1, 0, 0, 0, 0) === true && at(2026, 1, 3, 9) === true && at(2026, 1, 7, 9) === false, "K: it is the same window every year");
  ok(S.festiveSeason("2026-12-25T12:00:00") === true && S.festiveSeason("garbage") === false, "K: festiveSeason(now) takes a date or an ISO string; junk is out of season");
  // The test hook replaces "now" for the no-argument form only.
  const hook = (v) => { if (v === undefined) delete process.env.PULSE_DISCORD_FESTIVE_NOW; else process.env.PULSE_DISCORD_FESTIVE_NOW = v; };
  hook("2026-12-01"); ok(S.festiveSeason() === true, "K: hook, a bare date is LOCAL midnight (Dec 1 = in)");
  hook("2026-11-30"); ok(S.festiveSeason() === false, "K: hook, Nov 30 = out");
  hook("2027-01-06"); ok(S.festiveSeason() === true, "K: hook, Jan 6 = in");
  hook("2027-01-07T00:00:00"); ok(S.festiveSeason() === false, "K: hook, a zone-less time is LOCAL (Jan 7 00:00 = out)");
  hook("not a date"); ok(S.festiveSeason() === S.festiveSeason(new Date()), "K: an unreadable hook value falls back to the real clock");
  ok(S.festiveSeason(new Date(2026, 5, 1)) === false, "K: an explicit argument ignores the hook");
  const C = S.DISCORD_FESTIVE_CLAUDE_ART, X = S.DISCORD_FESTIVE_CODEX_ART, G = S.DISCORD_FESTIVE_ANTIGRAVITY_ART;
  const FB = S.DISCORD_FESTIVE_ART_BASE;
  ok(U.DISCORD_FESTIVE_ART_BASE === "https://raw.githubusercontent.com/ReFxFrank/Nightglass/__FESTIVE_SHA__/.github/assets/discord/festive/" && U.DISCORD_FESTIVE_PINNED === false,
     "K: the source keeps the placeholder commit the release manager fills in, and is NOT pinned");
  ok(S.DISCORD_FESTIVE_PINNED === true && /\/[0-9a-f]{40}\/\.github\/assets\/discord\/festive\/$/.test(FB), "K: a copy with a 40-hex commit is pinned (" + FB + ")");
  ok(S.festiveSeason(null) === S.festiveSeason() && S.festiveSeason(undefined) === S.festiveSeason(), "K: festiveSeason(null) is the clock / hook, not 1970-01-01");
  ok(!S.PHONE_EDIT_ROUTES.has("/api/discord/festive") && !S.PHONE_EDIT_ROUTES.has("/api/discord/images") && S.PHONE_EDIT_ROUTES.has("/api/budget/set"),
     "K: /api/discord/festive is NOT a phone-edit route");
  for (const st of ["working", "thinking", "waiting", "idle"]) {
    ok(C[st] === FB + "claude-" + st + "-512.webp" && X[st] === FB + "codex-" + st + "-512.webp" && G[st] === FB + "antigravity-" + st + "-512.webp",
       "K: festive files for " + st + " are <presence>-" + st + "-512.webp");
  }
  ok(S.DISCORD_FESTIVE_IDLE_ART === FB + "idle-512.webp", "K: festive idle (no provider) = idle-512.webp");
  for (const u of [].concat(Object.values(C), Object.values(X), Object.values(G), [S.DISCORD_FESTIVE_IDLE_ART])) {
    if (u.length > 256 || !/^https:\/\/[^/\\?#@]/.test(u)) ok(false, "K: " + u + " fails the presence URL rules");
  }
  // out of season (the pinned June): the frozen art, byte for byte
  hook("2026-06-15");
  const OFF = S.DISCORD_DEFAULT_CLAUDE_ART;
  ok(S.discordClaudeArt({}, "working") === OFF.working && S.discordIdleArt({}) === "pulse" && S.discordAntigravityArt({}, "idle") === S.DISCORD_DEFAULT_ANTIGRAVITY_ART.idle,
     "K: out of season every default is the frozen art ('pulse' for idle)");
  // in season
  hook("2026-12-20");
  const st4 = ["working", "thinking", "waiting", "idle"];
  ok(st4.every((st) => S.discordClaudeArt({}, st) === C[st]) && S.discordClaudeArt({}, null) === C.idle && S.discordClaudeArt({}, "bogus") === C.idle,
     "K: Claude — every state (and unknown -> idle) uses the festive set");
  ok(S.discordImageDefaults({}).codex === X.idle && st4.every((st) => S.discordProviderArt(null, X, "codex", {}, st) === X[st]),
     "K: Codex — the festive table is what an empty slot resolves to");
  ok(st4.every((st) => S.discordAntigravityArt({}, st) === G[st]), "K: Antigravity — every state uses the festive set");
  ok(S.discordIdleArt({}) === S.DISCORD_FESTIVE_IDLE_ART, "K: no active provider -> the festive idle WebP (was the key 'pulse')");
  const dflt = S.discordImageDefaults({});
  ok(dflt.claude === C.idle && dflt.claudeWorking === C.working && dflt.claudeThinking === C.thinking && dflt.claudeWaiting === C.waiting &&
     dflt.codex === X.idle && dflt.antigravity === G.idle && dflt.idle === S.DISCORD_FESTIVE_IDLE_ART,
     "K: payload defaults say what an empty slot shows now (festive)");
  // user slots always win
  const mine = { discordClaudeWorkingImage: "https://x.test/w.gif", discordClaudeImage: "https://x.test/c.gif", discordCodexImage: "https://x.test/x.gif",
                 discordAntigravityImage: "https://x.test/g.gif", discordLargeImage: "https://x.test/i.gif" };
  ok(S.discordClaudeArt(mine, "working") === "https://x.test/w.gif" && S.discordClaudeArt(mine, "thinking") === "https://x.test/c.gif" &&
     S.discordClaudeArt({ discordClaudeImage: "k" }, "idle") === "k", "K: a Claude slot / the Claude Code image beats festive art");
  ok(S.discordProviderArt(mine.discordCodexImage, X, "codex", mine, "working") === "https://x.test/x.gif" &&
     S.discordAntigravityArt(mine, "working") === "https://x.test/g.gif" && S.discordAntigravityArt({ discordLargeImage: "https://x.test/i.gif" }, "working") === "https://x.test/i.gif" &&
     S.discordIdleArt(mine) === "https://x.test/i.gif", "K: Codex / Antigravity / Idle images set by the user beat festive art");
  // an unpinned copy (placeholder) never offers holiday art, even in season
  ok(U.festiveSeason() === true && U.discordFestiveActive({}) === false && U.discordClaudeArt({}, "working") === U.DISCORD_DEFAULT_CLAUDE_ART.working &&
     U.discordIdleArt({}) === "pulse" && U.discordImageDefaults({}).idle === "pulse" && U.discordImageDefaults({}).codex === U.DISCORD_DEFAULT_CODEX_ART.idle,
     "K: an unpinned copy (placeholder in the base) keeps the usual art in season, defaults included");
  // opt-out and static art
  const off = { discordFestive: false };
  ok(S.discordFestiveActive(off) === false && S.discordFestiveActive({ discordFestive: true }) === true && S.discordFestiveActive({}) === true,
     "K: discordFestive false = never; true and absent = seasonal");
  ok(S.discordClaudeArt(off, "working") === OFF.working && S.discordIdleArt(off) === "pulse" && S.discordAntigravityArt(off, "idle") === S.DISCORD_DEFAULT_ANTIGRAVITY_ART.idle &&
     S.discordImageDefaults(off).claude === OFF.idle && S.discordImageDefaults(off).idle === "pulse",
     "K: discordFestive:false keeps the usual art in season (defaults too)");
  ok(S.discordClaudeArt({ discordShowState: false }, "working") === "claude" && S.discordIdleArt({ discordShowState: false }) === "pulse" &&
     S.discordAntigravityArt({ discordShowState: false }, "working") === "pulse",
     "K: discordShowState:false stays static (claude / pulse) in season");
  const ns = S.discordImageDefaults({ discordShowState: false });
  ok(S.discordFestiveActive({ discordShowState: false }) === false && ns.claude === "claude" && ns.claudeWorking === "claude" && ns.codex === "codex" && ns.antigravity === "pulse" && ns.idle === "pulse",
     "K: discordShowState:false -> images.defaults are the static keys and holiday art is not in force (" + JSON.stringify(ns) + ")");
  ok(S.discordImageDefaults({ discordShowState: false, discordLargeImage: "mine" }).idle === "pulse" && S.discordImageDefaults({ discordLargeImage: "mine" }).idle === S.DISCORD_FESTIVE_IDLE_ART,
     "K: images.defaults.idle is what an EMPTY idle slot shows (a slot the user set never changes it)");
  // no caching: the same config answers differently as the clock crosses a boundary
  const cfg = {};
  const seq = ["2026-11-30T23:59:59", "2026-12-01T00:00:00", "2027-01-06T23:59:59", "2027-01-07T00:00:00"].map((t) => { hook(t); return S.discordClaudeArt(cfg, "idle") === C.idle; });
  ok(seq.join() === "false,true,true,false", "K: nothing caches the default — it follows the clock across Dec 1 / Jan 7 (" + seq.join() + ")");
  hook(HOOK);
}
// ---- J: Unix socket search follows the documented Discord order, incl. TMP / TEMP
if (process.platform !== "win32") {
  const { discordIpcCandidates: cands } = require(process.argv[3] + "/server.js");
  const keep = { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP,
                 PULSE_DISCORD_IPC: process.env.PULSE_DISCORD_IPC, BURNGLASS_DISCORD_IPC: process.env.BURNGLASS_DISCORD_IPC };
  delete process.env.PULSE_DISCORD_IPC; delete process.env.BURNGLASS_DISCORD_IPC;
  process.env.XDG_RUNTIME_DIR = "/run/u"; process.env.TMPDIR = "/run/u"; process.env.TMP = "/x/tmp"; process.env.TEMP = "/x/temp";
  const c = cands();
  const firstOf = (b) => c.indexOf(b + "/discord-ipc-0");
  ok(firstOf("/run/u") === 0 && firstOf("/x/tmp") > 0 && firstOf("/x/temp") > firstOf("/x/tmp") && firstOf("/tmp") > firstOf("/x/temp"),
     "J: socket dirs tried in order XDG_RUNTIME_DIR, TMPDIR, TMP, TEMP, /tmp (deduped)");
  ok(c.filter((p) => p === "/run/u/discord-ipc-0").length === 1, "J: a repeated dir is tried once");
  for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}
process.exit(fail);
' "$TMP" "$ECONN" "$ROOT" "$PINDIR" "$UNPINDIR"
RES=$?
echo "---- exit $RES"
exit $RES
