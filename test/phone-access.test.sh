#!/bin/bash
# Phone access e2e (opt-in, paired, VIEW-ONLY listener on the home network).
#  A  off by default: payload.phone off, nothing listens on the phone port
#  B  POST /api/phone/enable needs X-Pulse; it returns the pairing code + URLs
#     (code in the URL FRAGMENT) and the listener comes up
#  C  the code lives only in config.json (+ the enable/pairing replies): never
#     in /api/summary, the JSON export or the server log
#  D  unpaired: every path is refused (pair page for GET pages, 401 JSON for
#     the API), with a strict CSP; /pair wants the custom header + the code
#  E  paired: HttpOnly SameSite=Lax cookie = HMAC(code); /api/summary says
#     access.readOnly; every POST and every non-allowlisted API route is 403
#     (shutdown, logs, statusline, the phone routes themselves)
#  E2 per-phone edit rights: a one-time edit code (one phone, 10 min), the edit
#     cookie, only PHONE_EDIT_ROUTES, revoke one, off revokes all
#  F  "New code" revokes the old cookie; the listener survives a restart with
#     the same code (and cookie)
#  G  a busy port at start is retried for ~5 s (status starting), then shows
#     status error with a reason; enable keeps the code
#  G2 /api/shutdown frees the phone port with the main one (even while a
#     half-sent request holds the main server open), and a start while the
#     old copy still holds the phone port comes up by itself
#  H  repeated wrong codes are rate-limited (429) per source address
#  I  off revokes: listener closed, code deleted from config.json
#  K  a malformed request target (absolute-form "http://[::1/api") sent to
#     the MAIN port answers 400 instead of stopping the server
#  L  codeId (first 8 hex of sha256(code)) in payload.phone and every
#     pairing reply — never the code
#  M  lastSeen is cleared by off -> on and by New code
#  N  the pairing page lands on /?paired=1; without the cookie that page says
#     the browser didn't keep it; the CSP hashes match the inline script/style
#  O  "phoneAccess": false by hand shuts out a paired phone at once and closes
#     the listener (a phone request or a payload build notices); the
#     dashboard's On after it makes a NEW code (old phones stay out); true
#     again by hand re-opens the listener by itself, with the code kept
#  P  a phonePort edited while listening is not advertised until the listener
#     moves; pairing / enable move it (paired phones stay paired)
#  Q  a read-only config.json: New code / off / on answer 500 and say why,
#     nothing is claimed revoked (off still stops the listener for now)
#  Q2 config.json locked against reads AND writes (a `node -r` preload
#     throws EBUSY while a marker file exists): off answers 500, logs no
#     "revoked", and the file still holds phone access + the code
#  U  connection limits: past 256 connections the rest are dropped at once;
#     a socket that sends nothing, or half a request line, gets 408 and is
#     closed within ~10-14 s
#  H2 concurrent slow /pair bodies can't get more than 10 attempts checked
#  R  phoneAccess on without a valid code: the server makes one (logged once);
#     if config.json can't take it, status error with the reason
#  S  the live home IS the legacy ~/.pulse: supported false + reason, enable
#     409, nothing started or written there
#  S2 (unit) ~/.burnglass linked to ~/.pulse: the reason says they are the
#     same folder, not that a move is retried at the next start
#  T  phonePortFor (unit): main + 1, main - 1 at 65535, a valid configured port
#  J  the source-address filter (unit): private / link-local / CGNAT only
# The phone listener binds 127.0.0.1 here (PULSE_PHONE_HOST) so the suite
# never raises the Windows Firewall prompt; the product binds 0.0.0.0.
# Ports: main 4975, phone 4976, and 4981 for the phonePort move (P).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
SRV=""; HOLD=""; RO_FILES=()
IS_WIN=0; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
# Read-only on/off for config.json (Q, R). NTFS has no POSIX modes, so Windows
# uses the read-only attribute; is_ro asks Node (root ignores chmod 444).
ro_on()  { RO_FILES+=("$1"); if [ "$IS_WIN" = 1 ]; then cmd //c attrib +R "$(cygpath -w "$1")" >/dev/null; else chmod 444 "$1"; fi; }
ro_off() { if [ "$IS_WIN" = 1 ]; then cmd //c attrib -R "$(cygpath -w "$1")" >/dev/null; else chmod 644 "$1"; fi; }
is_ro()  { node -e 'try { require("fs").appendFileSync(process.argv[1], ""); process.stdout.write("rw"); } catch (e) { process.stdout.write("ro"); }' "$1"; }
cleanup() {
  [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; [ -n "$HOLD" ] && kill "$HOLD" 2>/dev/null
  for f in "${RO_FILES[@]}"; do [ -f "$f" ] && ro_off "$f" 2>/dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT
PORT=4975; PPORT=4976; PPORT2=4981
FAIL=0
ok() { if [ "$1" = 1 ]; then echo "PASS  $2"; else echo "FAIL  $2"; FAIL=1; fi; }

# Free ports only ("connection refused"); on Windows a refused loopback connect
# takes ~2 s, so probe with node and a long timeout rather than curl -m 1.
portstate() { node -e '
const s = require("net").connect({ host: "127.0.0.1", port: +process.argv[1] });
const t = setTimeout(() => { s.destroy(); process.stdout.write("timeout"); }, 8000);
s.once("connect", () => { clearTimeout(t); s.destroy(); process.stdout.write("open"); });
s.once("error", (e) => { clearTimeout(t); process.stdout.write(e.code === "ECONNREFUSED" ? "closed" : e.code); });' "$1"; }
for p in $PORT $PPORT $PPORT2; do
  st=$(portstate $p)
  if [ "$st" != closed ]; then echo "FAIL  port $p is not free ($st) — stop whatever holds it"; exit 1; fi
done

CL=$TMP/claude; PH=$TMP/home; mkdir -p "$CL/projects/demo" "$PH" "$TMP/nocodex" "$TMP/noagents" "$TMP/noappdata"
node -e '
const t = new Date(Date.now() - 10 * 60e3).toISOString();
require("fs").writeFileSync(process.argv[1] + "/projects/demo/s.jsonl", JSON.stringify({ type: "assistant", timestamp: t,
  sessionId: "s1", requestId: "r1", cwd: "/p", message: { id: "m1", model: "claude-sonnet-4-5",
  usage: { input_tokens: 1000000, output_tokens: 0 } } }) + "\n");' "$CL"
echo '{}' > "$PH/config.json"
WINENV=(); [ "$IS_WIN" = 1 ] && WINENV=(APPDATA="$TMP/noappdata")
# Inherited BURNGLASS_* overrides win over the PULSE_* spellings (envv), so
# every one is dropped; every agent folder points at an empty one.
UNSET=(); for v in $(compgen -e | grep -E '^(BURNGLASS|NIGHTGLASS)_'); do UNSET+=(-u "$v"); done
AGENTS=(CODEX_DIR="$TMP/nocodex" GEMINI_DIR="$TMP/noagents" ANTIGRAVITY_DIR="$TMP/noagents"
  CONTINUE_DIR="$TMP/noagents" CLINE_DIR="$TMP/noagents" ROO_DIR="$TMP/noagents")
PPENV=(PULSE_PHONE_PORT=$PPORT)

# start [VAR=value …] — the extra assignments come last, so they win.
start() {
  env "${UNSET[@]}" "${WINENV[@]}" \
    PULSE_HOME="$PH" CLAUDE_DIR="$CL" "${AGENTS[@]}" PULSE_PHONE_HOST=127.0.0.1 "${PPENV[@]}" \
    PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_SUMMARY_MEMO_MS=0 "$@" \
    node "$ROOT/server.js" --port $PORT --no-update-check >>"$TMP/srv.log" 2>&1 &
  SRV=$!
  for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health" && return; sleep 0.25; done
}
# Hand-edit config.json the way a user would: cfgset FILE 'c.key = value; …'
cfgset() { node -e 'const fs = require("fs"); const f = process.argv[1]; const c = JSON.parse(fs.readFileSync(f, "utf8"));
(function () { eval(process.argv[2]); })(); fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");' "$1" "$2"; }
sha8() { node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0, 8))' "$1"; }
stop() { kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""; sleep 0.5; }
M=http://127.0.0.1:$PORT; P=http://127.0.0.1:$PPORT
post() { curl -s -o "$TMP/$2.json" -w '%{http_code}' -X POST -H 'X-Pulse: 1' "$M$1"; }
jv() { node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String((function(){return eval(process.argv[2])})()))' "$1" "$2"; }
pair() { # code jarfile -> http status
  curl -s -o /dev/null -w '%{http_code}' -c "$2" -X POST -H 'Content-Type: application/json' -H 'X-Burnglass: 1' \
    --data-binary "{\"code\":\"$1\"}" "$P/pair"; }
# waitphone STATUS SECONDS: poll the payload until phone.status is STATUS (or
# time runs out); prints the last status seen, the payload is in $TMP/wp.json.
waitphone() {
  local st="" end=$((SECONDS + $2))
  while :; do
    curl -s "$M/api/summary" > "$TMP/wp.json"; st=$(jv "$TMP/wp.json" 's.phone && s.phone.status')
    { [ "$st" = "$1" ] || [ $SECONDS -ge $end ]; } && break
    sleep 0.25
  done
  echo "$st"
}

start

# ---- A: off by default
curl -s "$M/api/summary" > "$TMP/a.json"
ok "$(jv "$TMP/a.json" 's.phone && s.phone.enabled === false && s.phone.status === "off" && s.phone.addresses.length === 0 ? 1 : 0')" "A: phone access off by default"
ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "A: nothing listens on the phone port"
ok "$(jv "$TMP/a.json" 's.access && s.access.mode === "local" && s.access.readOnly === false ? 1 : 0')" "A: the PC's dashboard is access.mode local"

# ---- B: enable
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$M/api/phone/enable")
ok "$([ "$code" = 403 ] && echo 1)" "B: enable without X-Pulse is refused (got $code)"
code=$(post /api/phone/enable en)
ok "$([ "$code" = 200 ] && echo 1)" "B: enable answers 200 (got $code)"
CODE=$(jv "$TMP/en.json" 's.pairing && s.pairing.code')
ok "$(echo "$CODE" | grep -Eq '^[A-Za-z0-9_-]{43}$' && echo 1)" "B: a 256-bit base64url pairing code"
ok "$(jv "$TMP/en.json" 's.phone.status === "listening" && s.phone.port === '$PPORT' ? 1 : 0')" "B: the listener is up on the phone port"
ok "$(jv "$TMP/en.json" 's.pairing.urls[0].url === "http://127.0.0.1:'$PPORT'/#pair=" + s.pairing.code ? 1 : 0')" "B: the pairing URL carries the code in the fragment"

# ---- C: the code never leaks
ok "$(jv "$PH/config.json" 's.phoneAccess === true && s.phoneToken === "'"$CODE"'" ? 1 : 0')" "C: config.json holds phoneAccess + the code"
curl -s "$M/api/summary" > "$TMP/c1.json"; curl -s "$M/api/export?format=json" > "$TMP/c2.json"
ok "$(! grep -q "$CODE" "$TMP/c1.json" "$TMP/c2.json" && echo 1)" "C: the code is in neither /api/summary nor the JSON export"
ok "$(jv "$TMP/c1.json" 's.phone.enabled && s.phone.addresses[0].url === "http://127.0.0.1:'$PPORT'/" ? 1 : 0')" "C: payload.phone lists the address without the code"

# ---- D: unpaired
hdr=$(curl -s -D - -o "$TMP/d1.html" "$P/")
ok "$(echo "$hdr" | head -1 | grep -q ' 401' && grep -q 'paired yet' "$TMP/d1.html" && echo 1)" "D: an unpaired GET / gets the pairing page (401)"
ok "$(echo "$hdr" | grep -qi "content-security-policy: default-src 'none'; script-src 'sha256-" && echo 1)" "D: the pairing page has a strict hashed-script CSP"
ok "$(echo "$hdr" | grep -qi 'x-frame-options: DENY' && echo 1)" "D: frames refused"
ok "$(! grep -q "$CODE" "$TMP/d1.html" && ! grep -q 'claude-sonnet' "$TMP/d1.html" && echo 1)" "D: the pairing page carries no data"
code=$(curl -s -o /dev/null -w '%{http_code}' "$P/api/summary")
ok "$([ "$code" = 401 ] && echo 1)" "D: an unpaired /api/summary is 401 (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' "$P/index.html")
ok "$([ "$code" = 401 ] && echo 1)" "D: an unpaired static file is refused too (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data-binary "{\"code\":\"$CODE\"}" "$P/pair")
ok "$([ "$code" = 403 ] && echo 1)" "D: /pair without the custom header is 403 (got $code)"
code=$(pair "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" "$TMP/bad.jar")
ok "$([ "$code" = 401 ] && echo 1)" "D: a wrong code is 401 (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' "$P/pair")
ok "$([ "$code" = 401 ] && echo 1)" "D: GET /pair is the pairing page (401, got $code)"

# ---- E: paired, view only
code=$(curl -s -D "$TMP/e.hdr" -o /dev/null -w '%{http_code}' -c "$TMP/jar" -X POST -H 'Content-Type: application/json' -H 'X-Burnglass: 1' --data-binary "{\"code\":\"$CODE\"}" "$P/pair")
ok "$([ "$code" = 204 ] && echo 1)" "E: the right code pairs (204, got $code)"
WANT=$(node -e 'process.stdout.write(require(process.argv[1]).phoneCookieValue(process.argv[2]))' "$ROOT/server.js" "$CODE" 2>/dev/null | tail -c 43)
ok "$(grep -i '^set-cookie:' "$TMP/e.hdr" | grep -q "burnglass_phone=$WANT; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000" && echo 1)" "E: cookie = HMAC(code), HttpOnly, SameSite=Lax"
ok "$(! grep -q "$CODE" "$TMP/e.hdr" && echo 1)" "E: the cookie is not the code itself"
code=$(curl -s -o "$TMP/e1.json" -w '%{http_code}' -b "$TMP/jar" "$P/api/summary")
ok "$([ "$code" = 200 ] && jv "$TMP/e1.json" 's.access.mode === "phone" && s.access.readOnly === true && s.totals && s.totals.cost > 0 ? 1 : 0')" "E: a paired phone reads the dashboard, marked read-only"
ok "$(! grep -q "$CODE" "$TMP/e1.json" && echo 1)" "E: ...without the code in it"
# Nightglass: the rename notice is for the PC's own dashboard only; the pair page / POST accepts X-Nightglass.
curl -s "$M/api/summary" > "$TMP/e1-pc.json"
ok "$(jv "$TMP/e1-pc.json" 's.rename && s.rename.from === "Burnglass" ? 1 : 0')" "E: the PC summary carries the rename notice (the home already held config.json)"
ok "$(jv "$TMP/e1.json" 's.rename === null && s.brand === "Nightglass" ? 1 : 0')" "E: ...a paired phone's summary has rename null (brand Nightglass)"
code=$(curl -s -o /dev/null -w '%{http_code}' -c "$TMP/jar-ng" -X POST -H 'Content-Type: application/json' -H 'X-Nightglass: 1' --data-binary "{\"code\":\"$CODE\"}" "$P/pair")
ok "$([ "$code" = 204 ] && echo 1)" "E: /pair accepts X-Nightglass as the request header (got $code)"
ok "$(grep -q 'burnglass_phone' "$TMP/jar-ng" && echo 1)" "E: ...and the cookie keeps its frozen name burnglass_phone"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar" "$P/")
ok "$([ "$code" = 200 ] && echo 1)" "E: a paired GET / serves the app (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar" "$P/api/export?format=csv&data=daily")
ok "$([ "$code" = 200 ] && echo 1)" "E: exports are allowed (got $code)"
for r in "POST /api/shutdown" "POST /api/budget/set?amount=5" "POST /api/phone/pairing" "POST /api/phone/disable" "GET /api/logs" "GET /api/statusline" "GET /api/phone/pairing" "GET /api/meters/recheck"; do
  m=${r%% *}; u=${r#* }
  code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar" -X "$m" -H 'X-Pulse: 1' "$P$u")
  ok "$([ "$code" = 403 ] && echo 1)" "E: $r through the phone port is 403 (got $code)"
done
ok "$([ "$(curl -s -o /dev/null -w '%{http_code}' "$M/api/health")" = 200 ] && echo 1)" "E: the server is still running"
ok "$(jv "$PH/config.json" 's.budget === undefined && s.phoneAccess === true ? 1 : 0')" "E: nothing the phone sent changed config.json"

# ---- F: new code revokes; restart keeps the code
code=$(post /api/phone/pairing pr)
ok "$([ "$code" = 200 ] && [ "$(jv "$TMP/pr.json" 's.pairing.code')" = "$CODE" ] && echo 1)" "F: /api/phone/pairing returns the current code"
post /api/phone/reset rs >/dev/null
CODE2=$(jv "$TMP/rs.json" 's.pairing.code')
ok "$([ -n "$CODE2" ] && [ "$CODE2" != "$CODE" ] && echo 1)" "F: New code replaces the code"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar" "$P/api/summary")
ok "$([ "$code" = 401 ] && echo 1)" "F: the old cookie no longer works (got $code)"
ok "$([ "$(pair "$CODE2" "$TMP/jar2")" = 204 ] && echo 1)" "F: the new code pairs"
stop; start
ok "$([ "$(portstate $PPORT)" = open ] && echo 1)" "F: the listener comes back after a restart"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar2" "$P/api/summary")
ok "$([ "$code" = 200 ] && echo 1)" "F: ...and the paired phone stays paired (got $code)"

# ---- E2: per-phone edit rights (2.7.2)
pairx() { # code edit jarfile hdrfile -> http status
  curl -s -D "$4" -o /dev/null -w '%{http_code}' -c "$3" -X POST -H 'Content-Type: application/json' -H 'X-Burnglass: 1' \
    --data-binary "{\"code\":\"$1\",\"edit\":\"$2\"}" "$P/pair"; }
code=$(post '/api/phone/pairing?edit=1' ed)
GRANT=$(jv "$TMP/ed.json" 's.pairing.edit && s.pairing.edit.secret')
EID=$(jv "$TMP/ed.json" 's.pairing.edit && s.pairing.edit.id')
ok "$([ "$code" = 200 ] && echo "$GRANT" | grep -Eq '^[A-Za-z0-9_-]{43}$' && [ "$GRANT" != "$CODE2" ] && echo 1)" "E2: pairing?edit=1 makes a separate one-time edit code (got $code)"
ok "$(jv "$TMP/ed.json" 's.pairing.urls[0].url === "http://127.0.0.1:'$PPORT'/pair#pair='"$CODE2"'&edit='"$GRANT"'" ? 1 : 0')" "E2: the edit QR opens /pair with both codes in the fragment"
ok "$(jv "$TMP/ed.json" 's.phone.editPending && s.phone.editPending.id === "'"$EID"'" && s.phone.editPending.expiresAt > Date.now() ? 1 : 0')" "E2: payload.phone.editPending names it, with an expiry"
ok "$(jv "$PH/config.json" 'Array.isArray(s.phoneEditors) && s.phoneEditors.length === 1 && /^[0-9a-f]{64}$/.test(s.phoneEditors[0].h)' | grep -q true && ! grep -q "$GRANT" "$PH/config.json" && echo 1)" "E2: config.json keeps only a hash of the edit code"
curl -s "$M/api/summary" > "$TMP/e2s.json"
ok "$(! grep -q "$GRANT" "$TMP/e2s.json" && echo 1)" "E2: the edit code is not in /api/summary"
code=$(curl -s -o "$TMP/e2p.html" -w '%{http_code}' -b "$TMP/jar2" "$P/pair")
ok "$([ "$code" = 401 ] && grep -q 'edit=' "$TMP/e2p.html" && echo 1)" "E2: GET /pair serves the pairing page even to a paired phone (got $code)"
code=$(pairx "$CODE2" "$GRANT" "$TMP/jar3" "$TMP/e2.hdr")
ok "$([ "$code" = 204 ] && grep -i '^set-cookie:' "$TMP/e2.hdr" | grep -q "burnglass_phone_edit=$EID\.$GRANT; Path=/; HttpOnly; SameSite=Lax" && echo 1)" "E2: the edit code pairs and sets the edit cookie (got $code)"
code=$(pairx "$CODE2" "$GRANT" "$TMP/jar4" "$TMP/e2b.hdr")
ok "$([ "$code" = 204 ] && ! grep -qi 'burnglass_phone_edit' "$TMP/e2b.hdr" && echo 1)" "E2: a second phone with the same edit code pairs view-only (one phone per code)"
curl -s -b "$TMP/jar3" "$P/api/summary" > "$TMP/e2a.json"
ok "$(jv "$TMP/e2a.json" 's.access.mode === "phone" && s.access.readOnly === false && s.access.edit === true && s.access.allow.includes("/api/update/install") && !s.access.allow.includes("/api/shutdown") ? 1 : 0')" "E2: the edit phone's payload says edit, with the allowed routes"
code=$(curl -s -o "$TMP/e2b.json" -w '%{http_code}' -b "$TMP/jar3" -X POST -H 'X-Pulse: 1' "$P/api/budget/set?amount=7&period=month")
ok "$([ "$code" = 200 ] && jv "$PH/config.json" 's.budget === 7' | grep -q true && echo 1)" "E2: the edit phone sets the budget (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar3" -X POST "$P/api/budget/set?amount=8")
ok "$([ "$code" = 403 ] && echo 1)" "E2: ...but not without the custom header (got $code)"
for r in /api/shutdown /api/phone/disable /api/phone/pairing /api/meshy/enable /api/meters/enable /api/tray/enable /api/anthropic-api/key; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar3" -X POST -H 'X-Pulse: 1' "$P$r")
  ok "$([ "$code" = 403 ] && echo 1)" "E2: edit phone POST $r is 403 (got $code)"
done
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar4" -X POST -H 'X-Pulse: 1' "$P/api/budget/set?amount=9")
ok "$([ "$code" = 403 ] && echo 1)" "E2: a view-only phone still can't (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "burnglass_phone_edit=$EID.$GRANT" -X POST -H 'X-Pulse: 1' "$P/api/budget/set?amount=9")
ok "$([ "$code" = 401 ] && echo 1)" "E2: the edit cookie alone (no pairing cookie) gets nothing (got $code)"
curl -s "$M/api/summary" > "$TMP/e2c.json"
ok "$(jv "$TMP/e2c.json" 's.phone.editors.length === 1 && s.phone.editors[0].id === "'"$EID"'" && s.phone.editors[0].pairedAt > 0 && s.phone.editPending === null ? 1 : 0')" "E2: payload.phone.editors lists the phone, nothing pending"
code=$(post "/api/phone/editors/revoke?id=$EID" rv)
ok "$([ "$code" = 200 ] && jv "$TMP/rv.json" 's.phone.editors.length === 0' | grep -q true && echo 1)" "E2: revoke one phone's edit rights (got $code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar3" -X POST -H 'X-Pulse: 1' "$P/api/budget/set?amount=9")
ok "$([ "$code" = 403 ] && echo 1)" "E2: ...it can't edit any more (got $code)"
ok "$(jv "$(curl -s -o "$TMP/e2d.json" -b "$TMP/jar3" "$P/api/summary"; echo "$TMP/e2d.json")" 's.access.readOnly === true' | grep -q true && echo 1)" "E2: ...and stays paired view-only"
ok "$([ "$(post '/api/phone/editors/revoke?id=zzzz' rv2)" = 400 ] && echo 1)" "E2: revoking an unknown id is 400"
post '/api/phone/pairing?edit=1' ed2 >/dev/null
pairx "$CODE2" "$(jv "$TMP/ed2.json" 's.pairing.edit.secret')" "$TMP/jar5" "$TMP/e2e.hdr" >/dev/null
ok "$(jv "$PH/config.json" 's.phoneEditors.length === 1 && !!s.phoneEditors[0].claimedAt' | grep -q true && echo 1)" "E2: a second edit phone (kept for part I)"
ok "$(! grep -q "$GRANT" "$TMP/srv.log" && echo 1)" "E2: the edit code never reached the log"

# ---- G: a busy port
stop
node -e 'require("net").createServer(()=>{}).listen(+process.argv[1], "127.0.0.1", () => console.log("held"))' $PPORT > "$TMP/hold.log" 2>&1 &
HOLD=$!; sleep 0.8
start
curl -s "$M/api/summary" > "$TMP/g0.json"
ok "$(jv "$TMP/g0.json" 's.phone.status === "starting" && !s.phone.error ? 1 : 0')" "G: a busy phone port at start is retried first (status starting, no error yet)"
st=$(waitphone error 12)
ok "$([ "$st" = error ] && jv "$TMP/wp.json" '/already in use/.test(s.phone.error) ? 1 : 0')" "G: ...and when it stays busy, status error with the reason (got $st)"
kill "$HOLD" 2>/dev/null; wait "$HOLD" 2>/dev/null; HOLD=""; sleep 0.5
post /api/phone/enable en2 >/dev/null
ok "$(jv "$TMP/en2.json" 's.phone.status === "listening" && s.pairing.code === "'"$CODE2"'" ? 1 : 0')" "G: enable retries the listener and keeps the code"

# ---- G2: stop, then start while the old copy is still exiting
# Half a request on the MAIN port keeps server.close() waiting until the 1 s
# fallback exit; the phone port must not stay bound for that second.
SD=$(node -e '
const net = require("net"), http = require("http");
const [main, phone] = process.argv.slice(1).map(Number);
const done = (s) => { process.stdout.write(s); try { hold.destroy(); } catch (_) {} process.exit(0); };
const hold = net.connect(main, "127.0.0.1", () => hold.write("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n"));
hold.on("error", () => {}); hold.on("data", () => {});
setTimeout(() => {
  const r = http.request({ host: "127.0.0.1", port: main, path: "/api/shutdown", method: "POST", headers: { "X-Pulse": "1" }, agent: false }, (res) => {
    res.resume();
    // the server acts 200 ms after answering; check well inside its 1 s fallback
    setTimeout(() => {
      const s = net.connect(phone, "127.0.0.1");
      s.once("connect", () => { s.destroy(); done("open"); });
      s.once("error", (e) => done(e.code === "ECONNREFUSED" ? "closed" : e.code));
    }, 450);
  });
  r.on("error", (e) => done("shutdown " + e.code));
  r.end();
}, 300);
setTimeout(() => done("timeout"), 8000);' $PORT $PPORT)
ok "$([ "$SD" = closed ] && echo 1)" "G2: /api/shutdown frees the phone port at once, even while the main server waits on a half-sent request ($SD)"
wait "$SRV" 2>/dev/null; SRV=""
# A predecessor that still holds the phone port when the new copy starts.
node -e 'require("net").createServer(()=>{}).listen(+process.argv[1], "127.0.0.1", () => console.log("held"))' $PPORT > "$TMP/hold.log" 2>&1 &
HOLD=$!; sleep 0.8
start
curl -s "$M/api/summary" > "$TMP/g2.json"
ok "$(jv "$TMP/g2.json" 's.phone.status === "starting" ? 1 : 0')" "G2: a start while the phone port is still held keeps retrying"
kill "$HOLD" 2>/dev/null; wait "$HOLD" 2>/dev/null; HOLD=""
st=$(waitphone listening 8)
ok "$([ "$st" = listening ] && [ "$(portstate $PPORT)" = open ] && echo 1)" "G2: ...and comes up by itself once the port frees, nothing pressed (got $st)"

# ---- H: rate limit
for i in $(seq 1 10); do pair "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" "$TMP/x.jar" >/dev/null; done
code=$(pair "$CODE2" "$TMP/x.jar")
ok "$([ "$code" = 429 ] && echo 1)" "H: after 10 wrong codes this address is rate-limited, even with the right code (got $code)"

# ---- I: off revokes
post /api/phone/disable off >/dev/null
ok "$(jv "$TMP/off.json" 's.phone.enabled === false && s.phone.status === "off" ? 1 : 0')" "I: disable answers phone off"
ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "I: the listener is closed"
ok "$(jv "$PH/config.json" 's.phoneAccess === false && s.phoneToken === undefined ? 1 : 0')" "I: the code is deleted from config.json"
ok "$(jv "$PH/config.json" 's.phoneEditors === undefined ? 1 : 0')" "I: every edit phone is revoked too"
code=$(post /api/phone/pairing pr2)
ok "$([ "$code" = 409 ] && echo 1)" "I: no pairing info while off (got $code)"

# ---- C (log): the code never reached the log
ok "$(! grep -q "$CODE" "$TMP/srv.log" && ! grep -q "$CODE2" "$TMP/srv.log" && echo 1)" "C: neither code ever appeared in the server log"
ok "$(grep -q 'phone access: a device paired' "$TMP/srv.log" && echo 1)" "C: pairing is logged (without the code)"

# ---- K: a request target url.parse throws on must not stop the MAIN server
RAW=$(node -e '
const s = require("net").connect(+process.argv[1], "127.0.0.1", () =>
  s.write("GET http://[::1/api HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"));
let out = ""; s.on("data", (d) => { out += d; }); s.on("error", (e) => { out = out || "socket " + e.code; });
s.on("close", () => process.stdout.write(out.split("\r\n")[0] || "(no answer)"));
setTimeout(() => s.destroy(), 5000);' $PORT)
sleep 0.3
ok "$([ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$M/api/health")" = 200 ] && echo 1)" "K: GET http://[::1/api on the main port doesn't stop the server"
ok "$(echo "$RAW" | grep -q ' 400' && echo 1)" "K: ...it answers 400 ($RAW)"

# ---- L + M: codeId; lastSeen cleared by off -> on and by New code
stop; start # a fresh process: H's lockout of 127.0.0.1 lives in memory only
post /api/phone/enable en3 >/dev/null
CODE3=$(jv "$TMP/en3.json" 's.pairing && s.pairing.code'); ID3=$(sha8 "$CODE3")
ok "$(jv "$TMP/en3.json" 's.pairing.codeId === "'"$ID3"'" && s.phone.codeId === "'"$ID3"'" ? 1 : 0')" "L: enable answers codeId = first 8 hex of sha256(code), in pairing and phone"
curl -s "$M/api/summary" > "$TMP/l1.json"
ok "$(jv "$TMP/l1.json" 's.phone.codeId === "'"$ID3"'" ? 1 : 0')" "L: payload.phone.codeId is the same"
ok "$(! grep -q "$CODE3" "$TMP/l1.json" && echo 1)" "L: ...and the payload still has no code"
ok "$([ "$(pair "$CODE3" "$TMP/jar3")" = 204 ] && echo 1)" "M: a phone pairs"
curl -s -o /dev/null -b "$TMP/jar3" "$P/api/health"
curl -s "$M/api/summary" > "$TMP/m1.json"
ok "$(jv "$TMP/m1.json" 's.phone.lastSeen > 0 ? 1 : 0')" "M: ...which sets lastSeen"
post /api/phone/pairing pr3 >/dev/null
ok "$(jv "$TMP/pr3.json" 's.pairing.codeId === "'"$ID3"'" && s.phone.codeId === "'"$ID3"'" ? 1 : 0')" "L: /api/phone/pairing carries the same codeId"
post /api/phone/reset rs3 >/dev/null
CODE4=$(jv "$TMP/rs3.json" 's.pairing && s.pairing.code'); ID4=$(sha8 "$CODE4")
ok "$([ "$ID4" != "$ID3" ] && jv "$TMP/rs3.json" 's.pairing.codeId === "'"$ID4"'" && s.phone.codeId === "'"$ID4"'" ? 1 : 0')" "L: New code changes codeId"
ok "$(jv "$TMP/rs3.json" 's.phone.lastSeen === null ? 1 : 0')" "M: New code clears lastSeen (those phones are unpaired)"
ok "$([ "$(pair "$CODE4" "$TMP/jar3")" = 204 ] && echo 1)" "M: a phone pairs with the new code"
curl -s -o /dev/null -b "$TMP/jar3" "$P/api/health"
curl -s "$M/api/summary" > "$TMP/m2.json"
ok "$(jv "$TMP/m2.json" 's.phone.lastSeen > 0 ? 1 : 0')" "M: ...lastSeen again"
post /api/phone/disable off3 >/dev/null
ok "$(jv "$TMP/off3.json" 's.phone.codeId === null && s.phone.lastSeen === null ? 1 : 0')" "L+M: off: codeId null, lastSeen cleared"
post /api/phone/enable en4 >/dev/null
CODE4=$(jv "$TMP/en4.json" 's.pairing && s.pairing.code')
ok "$(jv "$TMP/en4.json" 's.phone.lastSeen === null && s.phone.status === "listening" ? 1 : 0')" "M: ...and still empty after off -> on"

# ---- N: the pairing page's ?paired=1 landing + CSP hashes
curl -s -D "$TMP/n.hdr" -o "$TMP/n1.html" "$P/"
ok "$(grep -qF 'location.replace("/?paired=1")' "$TMP/n1.html" && echo 1)" "N: a successful pairing lands on /?paired=1"
CSPOK=$(node -e '
const fs = require("fs"), c = require("crypto");
const html = fs.readFileSync(process.argv[1], "utf8"), hdr = fs.readFileSync(process.argv[2], "utf8");
const csp = (/^content-security-policy:(.*)$/im.exec(hdr) || [])[1] || "";
const h = (s) => "sha256-" + c.createHash("sha256").update(s, "utf8").digest("base64");
const js = (/<script>([\s\S]*?)<\/script>/.exec(html) || [])[1], css = (/<style>([\s\S]*?)<\/style>/.exec(html) || [])[1];
process.stdout.write(js && css && csp.includes("script-src \x27" + h(js) + "\x27") && csp.includes("style-src \x27" + h(css) + "\x27") ? "ok" : "mismatch");' "$TMP/n1.html" "$TMP/n.hdr")
ok "$([ "$CSPOK" = ok ] && echo 1)" "N: the CSP hashes match the page's inline script and style ($CSPOK)"
code=$(curl -s -o "$TMP/n2.html" -w '%{http_code}' "$P/?paired=1")
ok "$([ "$code" = 401 ] && grep -q 'keep the pairing. Allow cookies for this address' "$TMP/n2.html" && echo 1)" "N: /?paired=1 without the cookie says the browser didn't keep it (got $code)"
ok "$(! grep -q 'keep the pairing' "$TMP/n1.html" && echo 1)" "N: ...the plain pairing page doesn't"
ok "$([ "$(pair "$CODE4" "$TMP/jar4")" = 204 ] && echo 1)" "N: pairing again"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar4" "$P/?paired=1")
ok "$([ "$code" = 200 ] && echo 1)" "N: /?paired=1 with the cookie is the dashboard (got $code)"

# ---- O: "phoneAccess": false by hand
cfgset "$PH/config.json" 'c.phoneAccess = false'
code=$(curl -s -o "$TMP/o1.json" -w '%{http_code}' -b "$TMP/jar4" "$P/api/summary")
ok "$([ "$code" = 401 ] && jv "$TMP/o1.json" 's.error === "phone access is off" ? 1 : 0')" "O: a paired phone is shut out at once (got $code)"
sleep 0.5
ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "O: ...and the listener closes"
ok "$(grep -q 'turned off in config.json' "$TMP/srv.log" && echo 1)" "O: ...which is logged"
post /api/phone/enable en5 >/dev/null
NEW4=$(jv "$TMP/en5.json" 's.pairing.code')
ok "$(echo "$NEW4" | grep -Eq '^[A-Za-z0-9_-]{43}$' && [ "$NEW4" != "$CODE4" ] && [ "$(portstate $PPORT)" = open ] && echo 1)" "O: the dashboard's On after a hand-edited off makes a NEW code"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar4" "$P/api/summary")
ok "$([ "$code" = 401 ] && echo 1)" "O: ...so the phone paired before stays out (got $code)"
ok "$([ "$(pair "$NEW4" "$TMP/jar4")" = 204 ] && echo 1)" "O: ...until it scans the new code"
CODE4OLD=$CODE4; CODE4=$NEW4
cfgset "$PH/config.json" 'c.phoneAccess = false'
curl -s "$M/api/summary" > "$TMP/o2.json"
ok "$(jv "$TMP/o2.json" 's.phone.enabled === false && s.phone.status === "off" && s.phone.codeId === null ? 1 : 0')" "O: a payload build sees it off"
sleep 0.3
ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "O: ...and closes the listener without any phone request"
# Back on by hand: a payload build re-opens the listener (it used to stay
# "off" under enabled:true — "Starting…" forever), with the code in the file.
cfgset "$PH/config.json" 'c.phoneAccess = true'
st=$(waitphone listening 5)
ok "$([ "$st" = listening ] && [ "$(portstate $PPORT)" = open ] && echo 1)" "O: true again by hand: the listener comes back by itself (got $st)"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar4" "$P/api/summary")
ok "$([ "$code" = 200 ] && jv "$PH/config.json" 's.phoneToken === "'"$CODE4"'" ? 1 : 0')" "O: ...with the code kept, so that phone is in again (got $code)"

# ---- P: phonePort edited while listening (no PULSE_PHONE_PORT: config decides)
stop; PPENV=(); start
post /api/phone/enable en6 >/dev/null
ok "$(jv "$TMP/en6.json" 's.phone.status === "listening" && s.phone.port === '$PPORT' ? 1 : 0')" "P: default phone port = main + 1"
curl -s -o /dev/null -b "$TMP/jar4" "$P/api/health" # a paired phone looks in: lastSeen set
cfgset "$PH/config.json" 'c.phonePort = '$PPORT2
curl -s "$M/api/summary" > "$TMP/p1.json"
ok "$(jv "$TMP/p1.json" 's.phone.port === '$PPORT' && s.phone.addresses[0].url === "http://127.0.0.1:'$PPORT'/" ? 1 : 0')" "P: an edited phonePort isn't advertised before the listener moves"
post /api/phone/pairing pr6 >/dev/null
ok "$(jv "$TMP/pr6.json" 's.phone.status === "listening" && s.phone.port === '$PPORT2' && s.pairing.urls[0].url.startsWith("http://127.0.0.1:'$PPORT2'/#pair=") ? 1 : 0')" "P: Pair moves the listener to the new port"
ok "$(jv "$TMP/pr6.json" 's.phone.lastSeen > 0 ? 1 : 0')" "P: a move keeps lastSeen (the phones are still paired)"
ok "$([ "$(portstate $PPORT2)" = open ] && [ "$(portstate $PPORT)" = closed ] && echo 1)" "P: ...the old port is closed"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar4" "http://127.0.0.1:$PPORT2/api/summary")
ok "$([ "$code" = 200 ] && echo 1)" "P: ...and paired phones stay paired (got $code)"
cfgset "$PH/config.json" 'delete c.phonePort'
post /api/phone/enable en7 >/dev/null
ok "$(jv "$TMP/en7.json" 's.phone.status === "listening" && s.phone.port === '$PPORT' ? 1 : 0')" "P: enable moves it back too"
ok "$([ "$(portstate $PPORT2)" = closed ] && echo 1)" "P: ...closing the other port"
PPENV=(PULSE_PHONE_PORT=$PPORT)

# ---- Q: config.json can't be written
ro_on "$PH/config.json"
if [ "$(is_ro "$PH/config.json")" != ro ]; then
  ro_off "$PH/config.json"
  echo "SKIP  Q: config.json can't be made read-only here (running as root?)"
else
  code=$(post /api/phone/reset q1)
  ok "$([ "$code" = 500 ] && jv "$TMP/q1.json" 's.ok === false && /save config\.json/.test(s.error) && /not replaced/.test(s.error) && !s.pairing ? 1 : 0')" "Q: New code with a read-only config.json answers 500 and says the code was not replaced (got $code)"
  code=$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/jar4" "$P/api/summary")
  ok "$([ "$code" = 200 ] && [ "$(portstate $PPORT)" = open ] && echo 1)" "Q: ...the listener and the old code keep working, as reported (got $code)"
  ok "$(jv "$PH/config.json" 's.phoneToken === "'"$CODE4"'" ? 1 : 0')" "Q: ...config.json still holds the old code"
  code=$(post /api/phone/disable q2)
  ok "$([ "$code" = 500 ] && jv "$TMP/q2.json" 's.ok === false && /save config\.json/.test(s.error) && /still on in the file/.test(s.error) ? 1 : 0')" "Q: off with a read-only config.json answers 500 and says it is still on in the file (got $code)"
  sleep 0.3
  ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "Q: ...but the listener stops for this session"
  curl -s "$M/api/summary" > "$TMP/q3.json"
  ok "$(jv "$TMP/q3.json" 's.phone.enabled === true && s.phone.status === "error" && /save config\.json/.test(s.phone.error) ? 1 : 0')" "Q: the dashboard shows why"
  ok "$(grep -q 'could not write config' "$TMP/srv.log" && echo 1)" "Q: the failed writes are logged"
  ro_off "$PH/config.json"
  code=$(post /api/phone/disable q4)
  ok "$([ "$code" = 200 ] && jv "$PH/config.json" 's.phoneAccess === false && s.phoneToken === undefined ? 1 : 0')" "Q: writable again, off works (got $code)"
  ro_on "$PH/config.json"
  code=$(post /api/phone/enable q5)
  ok "$([ "$code" = 500 ] && jv "$TMP/q5.json" '/was not turned on/.test(s.error) && s.phone.enabled === false ? 1 : 0')" "Q: on with a read-only config.json answers 500 (got $code)"
  ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "Q: ...and starts nothing"
  ro_off "$PH/config.json"
fi

# ---- Q2: config.json locked against reads AND writes (antivirus / OneDrive)
# A read-only attribute still lets reads through; a sharing lock doesn't, and
# the old lenient re-read then saw {} = "off, no code" and claimed revoked.
stop
LOCKJS=$TMP/lock.js; LOCKON=$TMP/lock.on
cat > "$LOCKJS" <<'EOF'
// While the marker file exists, config.json can be neither read nor written.
const fs = require('fs'), path = require('path');
const marker = process.env.PHONE_TEST_LOCK;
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
start NODE_OPTIONS="--require=$LOCKJSN" PHONE_TEST_LOCK="$LOCKONN"
post /api/phone/enable q6 >/dev/null
CODEQ=$(jv "$TMP/q6.json" 's.pairing && s.pairing.code')
ok "$([ "$(pair "$CODEQ" "$TMP/jarq")" = 204 ] && echo 1)" "Q2: a phone pairs"
REVOKED=$(grep -c 'paired devices revoked' "$TMP/srv.log")
: > "$LOCKON"
code=$(post /api/phone/disable q7)
rm -f "$LOCKON"
ok "$([ "$code" = 500 ] && jv "$TMP/q7.json" 's.ok === false && /save config\.json \(EBUSY\)/.test(s.error) && /still on in the file/.test(s.error) ? 1 : 0')" "Q2: off while config.json can be neither read nor written answers 500 and says why (got $code)"
ok "$([ "$(grep -c 'paired devices revoked' "$TMP/srv.log")" = "$REVOKED" ] && echo 1)" "Q2: ...and logs nothing as revoked"
ok "$(jv "$PH/config.json" 's.phoneAccess === true && s.phoneToken === "'"$CODEQ"'" ? 1 : 0')" "Q2: ...config.json indeed still holds phone access and the code"
curl -s "$M/api/summary" > "$TMP/q8.json"
ok "$(jv "$TMP/q8.json" 's.phone.enabled === true && s.phone.status === "error" && /save config\.json/.test(s.phone.error) ? 1 : 0')" "Q2: once readable again, the dashboard shows why (not off, not restarted)"
ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "Q2: ...and the listener stays stopped for this session"

# ---- R: phoneAccess on without a valid code (hand-edited)
stop
cfgset "$PH/config.json" 'c.phoneAccess = true; c.phoneToken = "not-a-code"'
start
curl -s "$M/api/summary" > "$TMP/r1.json"
CODE5=$(jv "$PH/config.json" 's.phoneToken')
ok "$(echo "$CODE5" | grep -Eq '^[A-Za-z0-9_-]{43}$' && echo 1)" "R: the server made a valid code"
ok "$(jv "$TMP/r1.json" 's.phone.status === "listening" && s.phone.codeId === "'"$(sha8 "$CODE5")"'" ? 1 : 0')" "R: ...and listens"
ok "$([ "$(grep -c 'no valid pairing code' "$TMP/srv.log")" = 1 ] && echo 1)" "R: ...logged once"
code=$(post /api/phone/pairing r2)
ok "$([ "$code" = 200 ] && [ "$(jv "$TMP/r2.json" 's.pairing.code')" = "$CODE5" ] && echo 1)" "R: Pair works (got $code)"

# ---- U: connection limits (every device on the LAN can reach the listener)
U1=$(node -e '
const net = require("net"); const port = +process.argv[1]; const N = 270; const t0 = Date.now(); let dropped = 0; const socks = [];
for (let i = 0; i < N; i++) {
  const s = net.connect(port, "127.0.0.1"); s.on("data", () => {}); s.on("error", () => {});
  s.on("close", () => { if (Date.now() - t0 < 1500) dropped++; }); socks.push(s);
}
setTimeout(() => { socks.forEach((s) => s.destroy()); process.stdout.write(String(dropped)); }, 2000);' $PPORT)
ok "$([ "${U1:-0}" -ge 14 ] && echo 1)" "U: 270 connections at once: the ones past 256 are dropped at once ($U1 dropped)"
# Idle sockets are timed in the background while H2 runs on this server; the
# clients READ (an unread 408 would hold back their 'close').
node -e '
const net = require("net"); const port = +process.argv[1]; const t0 = Date.now(); const out = {};
const fin = () => { if (out.idle && out.idle.ms && out.half && out.half.ms) { process.stdout.write(JSON.stringify(out)); process.exit(0); } };
for (const [name, send] of [["idle", ""], ["half", "GET / HTT"]]) {
  out[name] = {};
  const s = net.connect(port, "127.0.0.1", () => { if (send) s.write(send); });
  s.on("data", (d) => { out[name].first = out[name].first || String(d).split("\r\n")[0]; });
  s.on("close", () => { out[name].ms = Date.now() - t0; fin(); }); s.on("error", () => {});
}
setTimeout(() => { process.stdout.write(JSON.stringify(out)); process.exit(0); }, 20000);' $PPORT > "$TMP/u2.json" &
UPID=$!

# ---- H2: concurrent slow bodies (fresh server: the H lockout is gone)
H2=$(node -e '
const http = require("http"); const port = +process.argv[1]; const N = 15; const got = [];
const body = JSON.stringify({ code: "C".repeat(43) });
const fin = () => { if (got.length === N) process.stdout.write(got.filter((x) => x === 401).length + "/" + got.filter((x) => x === 429).length); };
for (let i = 0; i < N; i++) {
  const r = http.request({ host: "127.0.0.1", port, path: "/pair", method: "POST", agent: false,
    headers: { "Content-Type": "application/json", "X-Burnglass": "1", "Content-Length": Buffer.byteLength(body) } },
    (res) => { got.push(res.statusCode); res.resume(); fin(); });
  r.on("error", (e) => { got.push(e.code); fin(); });
  r.write(body.slice(0, 5)); setTimeout(() => r.end(body.slice(5)), 500);
}' $PPORT)
ok "$([ "$H2" = 10/5 ] && echo 1)" "H2: 15 concurrent slow wrong codes: 10 checked (401), 5 refused up front (429) — got $H2"

wait "$UPID" 2>/dev/null
for w in idle half; do
  ok "$(jv "$TMP/u2.json" 's.'$w'.ms >= 9000 && s.'$w'.ms <= 15000 && / 408 /.test(s.'$w'.first || "") ? 1 : 0')" "U: a socket sending $([ $w = idle ] && echo nothing || echo 'half a request line') gets 408 and is closed within 10-14 s ($(cat "$TMP/u2.json"))"
done

stop
cfgset "$PH/config.json" 'delete c.phoneToken'
ro_on "$PH/config.json"
if [ "$(is_ro "$PH/config.json")" != ro ]; then
  ro_off "$PH/config.json"
  echo "SKIP  R: config.json can't be made read-only here (running as root?)"
else
  start
  curl -s "$M/api/summary" > "$TMP/r3.json"
  ok "$(jv "$TMP/r3.json" 's.phone.enabled && s.phone.status === "error" && /save config\.json/.test(s.phone.error) && /no phone can pair/.test(s.phone.error) ? 1 : 0')" "R: no code and a read-only config.json: status error with the reason"
  ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "R: ...nothing listens"
  code=$(post /api/phone/pairing r4)
  ok "$([ "$code" = 500 ] && jv "$TMP/r4.json" '!s.pairing && /save config\.json/.test(s.error) ? 1 : 0')" "R: ...and Pair says why (got $code)"
  ro_off "$PH/config.json"
  stop
fi

# ---- S: the live home is the legacy ~/.pulse (pinned to it here)
stop
FH=$TMP/fh; mkdir -p "$FH/.pulse"; echo '{}' > "$FH/.pulse/config.json"
FHN=$FH; [ "$IS_WIN" = 1 ] && FHN=$(cygpath -w "$FH")
LEGENV=(PULSE_HOME="$FH/.pulse" HOME="$FH" USERPROFILE="$FHN")
# os.homedir() must really be the fake home (Windows reads USERPROFILE, not
# HOME) — else the server would compare against the REAL ~/.pulse. Fail closed.
HG=$(env "${LEGENV[@]}" node -e 'const p = require("path"); const a = p.resolve(require("os").homedir()), b = p.resolve(process.argv[1]);
process.stdout.write(a.toLowerCase() === b.toLowerCase() ? "ok" : a + " != " + b)' "$FH")
if [ "$HG" != ok ]; then
  ok 0 "S: the fake home isn't in effect ($HG) — not starting a server"
else
  start "${LEGENV[@]}"
  curl -s "$M/api/summary" > "$TMP/s1.json"
  ok "$(jv "$TMP/s1.json" 's.phone.supported === false && /old Pulse data folder/.test(s.phone.reason) && s.phone.enabled === false && s.phone.codeId === null ? 1 : 0')" "S: on the legacy home, payload.phone is supported:false with a reason"
  code=$(post /api/phone/enable s2)
  ok "$([ "$code" = 409 ] && jv "$TMP/s2.json" '/old Pulse data folder/.test(s.error) && !s.pairing ? 1 : 0')" "S: enable is refused with the reason (got $code)"
  code=$(post /api/phone/pairing s3)
  ok "$([ "$code" = 409 ] && echo 1)" "S: so is Pair (got $code)"
  ok "$(jv "$FH/.pulse/config.json" 's.phoneToken === undefined && s.phoneAccess === undefined ? 1 : 0')" "S: nothing was written to the legacy config.json"
  stop
  cfgset "$FH/.pulse/config.json" 'c.phoneAccess = true'
  start "${LEGENV[@]}"
  ok "$([ "$(portstate $PPORT)" = closed ] && echo 1)" "S: phoneAccess on by hand: no listener on the legacy home"
  ok "$(jv "$FH/.pulse/config.json" 's.phoneToken === undefined ? 1 : 0')" "S: ...and no code is made there"
  ok "$(grep -q 'phone access is on in config.json but was not started' "$TMP/srv.log" && echo 1)" "S: ...which is logged"
  stop
fi

# ---- S2 (unit): ~/.burnglass is a link to ~/.pulse. No move is pending (it
# exists), so the reason must not promise one at the next start.
LH=$TMP/lh; mkdir -p "$LH/.pulse"; echo '{}' > "$LH/.pulse/config.json"
LHN=$LH; [ "$IS_WIN" = 1 ] && LHN=$(cygpath -w "$LH")
S2=$(env -u PULSE_HOME "${UNSET[@]}" HOME="$LH" USERPROFILE="$LHN" node -e '
const fs = require("fs"), p = require("path"), os = require("os");
const [srv, home] = process.argv.slice(1);
if (p.resolve(os.homedir()).toLowerCase() !== p.resolve(home).toLowerCase()) { process.stdout.write("fake home not in effect: " + os.homedir()); process.exit(0); }
try { fs.symlinkSync(p.join(home, ".pulse"), p.join(home, ".burnglass"), process.platform === "win32" ? "junction" : "dir"); }
catch (e) { process.stdout.write("SKIP " + e.code); process.exit(0); }
process.stdout.write(String(require(srv).phoneLegacyHomeReason()));' "$ROOT/server.js" "$LH" 2>/dev/null | tail -1)
case "$S2" in
  SKIP*) echo "SKIP  S2: can't link ~/.burnglass to ~/.pulse here ($S2)" ;;
  *) ok "$(echo "$S2" | grep -q 'same folder' && ! echo "$S2" | grep -q 'next start' && echo 1)" "S2: a linked ~/.burnglass -> ~/.pulse is named as such, no retry promised ($S2)" ;;
esac

# ---- C (log), again: none of the later codes reached the log either
ok "$(! grep -q "$CODE3" "$TMP/srv.log" && ! grep -q "$CODE4" "$TMP/srv.log" && ! grep -q "$CODE4OLD" "$TMP/srv.log" && ! grep -q "$CODE5" "$TMP/srv.log" && ! grep -q "${CODEQ:-none}" "$TMP/srv.log" && echo 1)" "C: no later code appeared in the server log"

# ---- T: phonePortFor (unit)
T=$(env PULSE_HOME="$PH" node -e '
const f = require(process.argv[1]).phonePortFor;
const cases = [[4747, undefined, 4748], [4747, "", 4748], [65535, undefined, 65534], [65535, 65535, 65534], [65535, "4800", 4800],
  [4747, 4747, 4748], [4747, "4800", 4800], [4747, 4800, 4800], [4747, " 4800 ", 4800], [4747, "0", 4748], [4747, "65536", 4748],
  [4747, "48x", 4748], [4747, -1, 4748], [4747, 4800.5, 4748], [1, undefined, 2]];
const bad = cases.filter(([m, c, w]) => f(m, c) !== w).map(([m, c, w]) => m + "/" + c + "->" + f(m, c) + " (want " + w + ")");
process.stdout.write(bad.length ? "wrong: " + bad.join(", ") : "ok");' "$ROOT/server.js" 2>/dev/null | tail -1)
ok "$([ "$T" = ok ] && echo 1)" "T: phonePortFor: main + 1, main - 1 at 65535, a valid configured port wins ($T)"

# ---- J: source filter (unit)
J=$(node -e '
const S = require(process.argv[1]);
const yes = ["192.168.1.5","10.0.0.2","172.16.0.1","172.31.255.1","100.64.1.1","169.254.3.4","127.0.0.1","::1","::ffff:192.168.0.9","fe80::1","fd12::3"];
const no = ["172.32.0.1","8.8.8.8","100.128.0.1","::ffff:8.8.8.8","2001:db8::1","1.1.1.1",""];
const bad = yes.filter((a) => !S.phonePrivateAddress(a)).concat(no.filter((a) => S.phonePrivateAddress(a)));
process.stdout.write(bad.length ? "wrong: " + bad.join(",") : "ok");' "$ROOT/server.js" 2>/dev/null | tail -1)
ok "$([ "$J" = ok ] && echo 1)" "J: only private / link-local / CGNAT sources are answered ($J)"

stop
echo "---- exit $FAIL"
exit $FAIL
