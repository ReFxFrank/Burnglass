#!/bin/bash
# Per-account Claude usage and limits (2.7.0). Two fake Claude logins (A, B)
# take turns in ONE fake Claude Code config folder, the way /logout + /login
# swaps them: .credentials.json + the oauthAccount block of .claude.json.
#   1  single account: payload additive only (meters unchanged, accounts list
#      of one, byAccount sums to the Claude Code total), accounts.json written
#      with no token, no raw email anywhere in the payload
#   2  switch A -> B: B's numbers never shown as A's and vice versa; A keeps
#      its last good reading ("last seen", not current); B's fetch is filed
#      under B only
#   3  a switch WHILE a check runs: the answer is dropped (never filed or shown
#      under the new account), the new login is asked at once; a status-line
#      reading from a session of the old login is ignored until Anthropic
#      answers that session again
#   4  downtime: changed account -> the gap is Unattributed and the saved
#      meters-cache.json of the old account is not restored as the new one's;
#      same account on both sides -> the gap is that account's
#   5  oauthAccount rewritten with no credentials change (the desktop app's
#      overwrite) -> pending, no switch
#   6  labels (sanitised, <= 32, unknown key 400, X-Pulse required) + forget
#   6b per-account plan value: own cost vs its share, Claude Desktop counted for
#      the ONE account the user picks, validation, accounts.json, clear
#   7  attribution A/B/Unattributed/Desktop/other-vendor adds up to the Claude
#      Code total; archive cells carry the split after the logs are pruned
#   9  a /login to an account that was ALREADY pending (the desktop app's
#      overwrite minutes earlier) is accepted; a token refresh alone is not
#  10  meters-cache.json keeps the current account's tag while pending
#  11  a saved 429 backoff of the old account survives a start under another
#      account (filed under the old one)
#  12  a signed-out start never restores the previous account's reading; a
#      timeline entry whose account record is missing becomes Unattributed
#   8  (runs last) nothing written under the Claude folder or Claude Code's
#      .claude.json; no token in any file, log, payload or /api/accounts reply
# Ports: mock 5171, server 5172 (fails fast if busy).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
cleanup() { [ -n "${MOCKPID:-}" ] && kill "$MOCKPID" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
unset PULSE_HISTORY_DIR PULSE_MODES_FILE PULSE_CLAUDE_JSON CLAUDE_CONFIG_DIR
IS_WIN=0; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
mkdir -p "$TMP/profile/AppData/Roaming" "$TMP/profile/AppData/Local" "$TMP/cfg/claude/projects/p" "$TMP/home" "$TMP/none"
export HOME="$TMP/profile"
if [ "$IS_WIN" = 1 ]; then
  command -v cygpath >/dev/null 2>&1 || { echo "FAIL  no cygpath: cannot pin USERPROFILE — refusing to run"; exit 1; }
  W=$(cygpath -w "$TMP/profile")
  export USERPROFILE="$W" APPDATA="$W\\AppData\\Roaming" LOCALAPPDATA="$W\\AppData\\Local"
  TMPN=$(cygpath -m "$TMP")
else
  TMPN="$TMP"
fi
export TMPN
export PULSE_HOME="$TMPN/home" CLAUDE_DIR="$TMPN/cfg/claude" CODEX_DIR="$TMPN/none" GEMINI_DIR="$TMPN/none" \
       ANTIGRAVITY_DIR="$TMPN/none" CONTINUE_DIR="$TMPN/none" CLINE_DIR="$TMPN/none" ROO_DIR="$TMPN/none" \
       PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_NO_UPDATE_CHECK=1 PULSE_SUMMARY_MEMO_MS=0 \
       PULSE_STARTUP_STUB="$TMPN/startup.json" PULSE_ACCOUNT_POLL_MS=0 \
       PULSE_METERS_API=http://127.0.0.1:5171/usage PULSE_METERS_CACHE_MS=600000
if ! node -e '
const path = require("path"), os = require("os");
const norm = (p) => { const r = path.resolve(p); return process.platform === "win32" ? r.toLowerCase() : r; };
const t = norm(process.argv[1]);
const inside = (p) => p && (norm(p) + path.sep).startsWith(t + path.sep);
const bad = [["homedir", os.homedir()]].concat(process.platform === "win32"
  ? [["APPDATA", process.env.APPDATA], ["LOCALAPPDATA", process.env.LOCALAPPDATA]] : [])
  .filter(([, p]) => !inside(p));
if (bad.length) { console.log("FAIL  not contained: " + bad.map(([k, p]) => k + "=" + p).join(", ")); process.exit(1); }
' "$TMPN"; then exit 1; fi

for p in 5171 5172; do
  ST=$(node -e '
const s = require("net").connect({ host: "127.0.0.1", port: +process.argv[1] });
const t = setTimeout(() => { s.destroy(); process.stdout.write("timeout"); }, 8000);
s.once("connect", () => { clearTimeout(t); s.destroy(); process.stdout.write("open"); });
s.once("error", () => { clearTimeout(t); process.stdout.write("free"); });' $p)
  [ "$ST" = "free" ] || { echo "FAIL  port $p busy ($ST)"; exit 1; }
done

# Mock usage endpoint: a DIFFERENT reading per fake token; /delay?ms= slows it.
node -e '
const http = require("http");
let delay = 0, hits = { A: 0, B: 0 }, fail429 = new Set();
const body = (a, b) => JSON.stringify({
  five_hour: { utilization: a, resets_at: new Date(Date.now() + 2.4 * 3600e3).toISOString() },
  seven_day: { utilization: b, resets_at: new Date(Date.now() + 3 * 86400e3).toISOString() },
});
http.createServer((q, s) => {
  const u = new URL(q.url, "http://x");
  if (u.pathname === "/delay") { delay = +u.searchParams.get("ms") || 0; s.end("ok"); return; }
  if (u.pathname === "/hits") { s.end(JSON.stringify(hits)); return; }
  if (u.pathname === "/fail429") { const w = u.searchParams.get("who"); if (u.searchParams.get("on") === "1") fail429.add(w); else fail429.delete(w); s.end("ok"); return; }
  const auth = q.headers.authorization || "";
  const who = auth === "Bearer sk-test-acct-AAAA" ? "A" : auth === "Bearer sk-test-acct-BBBB" ? "B" : null;
  setTimeout(() => {
    if (!who) { s.writeHead(401); s.end("{}"); return; }
    if (fail429.has(who)) { s.writeHead(429, { "Retry-After": "600" }); s.end("{}"); return; }
    hits[who]++;
    s.writeHead(200, { "Content-Type": "application/json" });
    s.end(who === "A" ? body(11, 22) : body(77, 88));
  }, delay);
}).listen(5171, "127.0.0.1");
' &
MOCKPID=$!
sleep 0.5

ROOT="$ROOT" node - <<'EOF'
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const { spawn } = require('child_process');
const T = process.env.TMPN, ROOT = process.env.ROOT;
const CL = path.join(T, 'cfg', 'claude'), CJ = path.join(T, 'cfg', '.claude.json'), HOME = path.join(T, 'home');
const PROJ = path.join(CL, 'projects', 'p');
const PORT = 5172;
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID = { A: '0aaaaaaa-1111-4111-8111-aaaaaaaaaaaa', B: '0bbbbbbb-2222-4222-8222-bbbbbbbbbbbb', C: '0ccccccc-3333-4333-8333-cccccccccccc' };
const KEY = { A: crypto.createHash('sha256').update('claude-account:' + UUID.A).digest('hex').slice(0, 16),
              B: crypto.createHash('sha256').update('claude-account:' + UUID.B).digest('hex').slice(0, 16) };
const EMAIL = { A: 'alice@example.com', B: 'bob@example.org' };
// Like the owner's two real accounts: A is Ultra (subscriptionType only says
// "max"), B was upgraded Pro → Max after its login (subscriptionType still "pro").
const login = (who, credsToo = true) => {
  if (credsToo) fs.writeFileSync(path.join(CL, '.credentials.json'), JSON.stringify({ claudeAiOauth:
    { accessToken: 'sk-test-acct-' + who.repeat(4), refreshToken: 'sk-test-refresh-' + who, expiresAt: 9999999999999, subscriptionType: who === 'A' ? 'max' : 'pro' } }));
  fs.writeFileSync(CJ, JSON.stringify({ numStartups: 3, projects: { '/x': { allowedTools: [] } },
    oauthAccount: { accountUuid: UUID[who], organizationUuid: 'org-' + who, emailAddress: EMAIL[who],
      displayName: who === 'A' ? '' : 'Bob', organizationName: EMAIL[who] + "'s Organization", organizationType: 'claude_max',
      ...(who === 'A' ? { planDisplayName: 'Ultra', organizationRateLimitTier: 'default_claude_max_20x' } : {}) } }));
};
let seq = 0;
const lines = (file, ts, n, out, model = 'claude-sonnet-5', entrypoint) => {
  const L = [];
  for (let i = 0; i < n; i++) {
    const id = 'x' + (++seq);
    L.push(JSON.stringify({ type: 'assistant', timestamp: new Date(ts + i).toISOString(), sessionId: 's-' + file,
      requestId: 'r' + id, cwd: '/p', entrypoint, message: { id: 'm' + id, model, usage: { input_tokens: 0, output_tokens: out } } }));
  }
  fs.appendFileSync(path.join(PROJ, file + '.jsonl'), L.join('\n') + '\n');
  return n * out;
};
const req = (method, p, body, headers = {}) => new Promise((resolve) => {
  const data = body == null ? null : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method,
    headers: Object.assign({ Host: '127.0.0.1:' + PORT }, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}, headers) }, (res) => {
    let b = ''; res.on('data', (c) => b += c); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) {} resolve({ status: res.statusCode, body: j, raw: b }); });
  });
  r.on('error', () => resolve({ status: 0, body: null, raw: '' }));
  if (data) r.write(data);
  r.end();
});
const post = (p, body) => req('POST', p, body, { 'X-Pulse': '1' });
const summary = async () => (await req('GET', '/api/summary')).body;
let srv = null, logs = '', srvN = 0;
const start = async () => {
  srvN++;
  srv = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--port', String(PORT), '--no-update-check', '--no-open'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => logs += d); srv.stderr.on('data', (d) => logs += d);
  for (let i = 0; i < 100; i++) { if ((await req('GET', '/api/health')).status === 200) return; await sleep(150); }
  throw new Error('server did not start\n' + logs);
};
const stop = async () => {
  await post('/api/shutdown');
  await new Promise((r) => { if (!srv || srv.exitCode != null) return r(); srv.on('exit', r); setTimeout(r, 4000); });
  srv = null;
};
const pct = (s, key = 'five_hour') => { const b = s && s.meters && (s.meters.buckets || []).find((x) => x.key === key); return b ? b.pct : null; };
const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await summary(); if (fn(s)) return s; await sleep(150); } return s; };
const acct = (s, k) => s.accounts.list.find((a) => a.key === k);
const split = (s, period = 'last7') => (s.periods.find((p) => p.key === period) || {}).byAccount || {};
const tok = (s, k, period) => (split(s, period)[k] || { tokens: 0 }).tokens;
const noTok = (o, m) => ok(!/sk-test/.test(JSON.stringify(o)), m + ': no token in it');
const mock = (p) => new Promise((r) => http.get('http://127.0.0.1:5171' + p, (res) => { res.resume(); res.on('end', r); }));
const readJ = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

(async () => {
  try {
    const now = Date.now();
    login('A');
    fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ accountMeters: true }));
    // Seeded timeline: A signed in since 3 days ago, Burnglass last looked 5 s ago.
    const credsMtime = fs.statSync(path.join(CL, '.credentials.json')).mtimeMs;
    fs.writeFileSync(path.join(HOME, 'accounts.json'), JSON.stringify({ v: 1, checkedAt: now - 5000, credsMtime,
      accounts: { [KEY.A]: { firstSeen: now - 3 * 86400e3, lastSeen: now - 5000, plan: 'Max' } }, timeline: [{ at: now - 3 * 86400e3, key: KEY.A }] }));
    const exp = { u: 0, A: 0, B: 0, desk: 0, other: 0, cloud: 0 };
    exp.u += lines('pre', now - 4 * 86400e3, 2, 1000);         // before the timeline → Unattributed
    exp.A += lines('hist', now - 2 * 86400e3, 1, 2000);        // A, sealed then pruned (part 7)
    exp.A += lines('a1', now - 60e3, 3, 100);                  // A today
    exp.desk += lines('desk', now - 50e3, 1, 7, 'claude-sonnet-5', 'claude-desktop');             // Claude Desktop: its own login
    exp.other += lines('glm', now - 40e3, 1, 9, 'glm-5.4');     // another vendor via Claude Code
    exp.cloud += lines('bedrock', now - 30e3, 1, 11, 'us.anthropic.claude-sonnet-5-5-v1:0'); // partner cloud: not the claude.ai login

    // ---- 1: single account -------------------------------------------------
    await start();
    let s = await waitFor((x) => pct(x) === 11);
    ok(pct(s) === 11 && pct(s, 'seven_day') === 22, '1  A signed in: meters show A (11/22)');
    ok(s.accounts && s.accounts.enabled && s.accounts.current === KEY.A && s.accounts.count === 1, '1  payload.accounts: one account, A current');
    ok(acct(s, KEY.A).email === 'a***@example.com' && acct(s, KEY.A).label === 'a***@example.com', '1  default label = masked email (no display name)');
    ok(acct(s, KEY.A).plan === 'Ultra', '1  plan name from the account profile (Ultra), not subscriptionType "max" or the "Max" an older version stored (got ' + acct(s, KEY.A).plan + ')');
    {
      const { identityFromOauthAccount: idOf } = require(path.join(ROOT, 'server.js'));
      const plan = (o) => idOf(Object.assign({ accountUuid: UUID.A }, o)).plan;
      ok(plan({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' }) === 'Ultra', '1  no planDisplayName: the 20x tier is Ultra');
      ok(plan({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' }) === 'Max', '1  no planDisplayName: the 5x tier is Max');
      ok(plan({ organizationType: 'claude_pro' }) === 'Pro' && plan({}) === null, '1  organizationType alone; nothing known = null');
      ok(plan({ planDisplayName: 'Claude Max', organizationType: 'claude_pro' }) === 'Max', '1  planDisplayName wins, without "Claude"');
      ok(plan({ planDisplayName: '<b>x</b>', organizationType: 'claude_pro' }) === 'Pro' && plan({ planDisplayName: 7, organizationType: 'claude_team' }) === 'Team', '1  an odd planDisplayName is ignored');
    }
    ok(!JSON.stringify(s).includes(EMAIL.A) && !JSON.stringify(s).includes('alice@'), '1  no raw email anywhere in the payload (org name masked too)');
    ok(s.meters.buckets.every((b) => !('account' in b)) && s.meters.enabled === true, '1  payload.meters keeps its shape');
    ok(acct(s, KEY.A).meters === null, '1  the signed-in account carries no list meters (its live reading is payload.meters)');
    noTok(s, '1  summary');
    const tot1 = s.totals.byAccount;
    ok(tot1 && Math.abs(Object.values(tot1).reduce((a, v) => a + v.tokens, 0) - s.totals.tokens) < 1e-6, '1  totals.byAccount adds up to the Claude Code total');
    await sleep(300);
    const aj = fs.readFileSync(path.join(HOME, 'accounts.json'), 'utf8');
    ok(!/sk-test/.test(aj) && !aj.includes(EMAIL.A) && !aj.includes(UUID.A), '1  accounts.json: no token, no raw email, no raw uuid');
    ok(JSON.parse(aj).accounts[KEY.A].meters.buckets.length === 2, '1  A\'s reading filed under A');

    // ---- 2: switch A -> B -------------------------------------------------
    login('B');
    s = await summary();
    ok(s.accounts.current === KEY.B, '2  switch accepted (credentials + oauthAccount changed together)');
    ok(pct(s) !== 11, '2  right after the switch A\'s numbers are not shown as B\'s (got ' + pct(s) + ')');
    s = await waitFor((x) => pct(x) === 77);
    ok(pct(s) === 77, '2  B\'s own fetch: 77');
    const a2 = acct(s, KEY.A);
    ok(a2 && !a2.current && a2.meters && a2.meters.buckets.find((b) => b.key === 'five_hour').pct === 11, '2  A keeps its last good reading (11), not current');
    ok(a2.lastSeen && a2.lastSeen <= Date.now(), '2  A has a last-seen time');
    ok(acct(s, KEY.B).label === 'Bob' && acct(s, KEY.B).plan === 'Max', '2  B labelled by display name, plan Max although its login still says pro (got ' + acct(s, KEY.B).plan + ')');
    noTok(s, '2  summary after the switch');
    exp.B += lines('b1', Date.now() + 5, 2, 200);
    await sleep(50);

    // ---- 3: status-line reading of B, then a switch while a check runs ----------
    const r5h = Math.round((Date.now() + 2.4 * 3600e3) / 1000);
    let o = await post('/api/meters/observe', { five_hour: { used_percentage: 90, resets_at: r5h }, sid: 'aaaaaaaaaaaaaaaa', api: 10 });
    s = await summary();
    ok(o.body && o.body.accepted >= 1 && pct(s) === 90, '3  B status-line reading shown (90)');
    await new Promise((r) => http.get('http://127.0.0.1:5171/delay?ms=1500', (res) => { res.resume(); res.on('end', r); }));
    const recheck = post('/api/meters/recheck'); // B's token, slow answer
    await sleep(300);
    login('A');
    let sawWrong = false;
    s = await summary();
    ok(s.accounts.current === KEY.A, '3  switch back to A accepted mid-check');
    if (pct(s) === 77 || pct(s) === 90) sawWrong = true;
    await recheck;
    await new Promise((r) => http.get('http://127.0.0.1:5171/delay?ms=0', (res) => { res.resume(); res.on('end', r); }));
    for (let i = 0; i < 40; i++) { s = await summary(); if (pct(s) === 77 || pct(s) === 90) sawWrong = true; if (pct(s) === 11) break; await sleep(150); }
    ok(!sawWrong && pct(s) === 11, '3  B\'s late answer never shown as A\'s; A asked at once (11)');
    ok(acct(s, KEY.B).meters.buckets.find((b) => b.key === 'five_hour').pct === 77, '3  B\'s saved reading still 77 (the dropped answer was not filed)');
    o = await post('/api/meters/observe', { five_hour: { used_percentage: 90, resets_at: r5h }, sid: 'aaaaaaaaaaaaaaaa', api: 10 });
    s = await summary();
    ok(o.body && o.body.accepted === 0 && pct(s) === 11, '3  redraw from the old login\'s session ignored');
    o = await post('/api/meters/observe', { five_hour: { used_percentage: 15, resets_at: r5h }, sid: 'aaaaaaaaaaaaaaaa', api: 11 });
    s = await summary();
    ok(o.body && o.body.accepted >= 1 && pct(s) === 15, '3  that session answered again (api moved): its reading is used (15)');
    exp.A += lines('a2', Date.now() + 5, 1, 300);
    await sleep(50);
    await summary();

    // ---- 4: downtime with a change, then without ---------------------------------
    await stop();
    login('B');
    await sleep(30);
    exp.u += lines('down', Date.now(), 1, 4000);               // while not running, account changed → Unattributed
    await sleep(30);
    await start();
    s = await summary();
    ok(s.accounts.current === KEY.B, '4  start after a switch while down: B current');
    noTok(s, '4  summary');
    ok(pct(s) !== 11 && pct(s) !== 15, '4  A\'s saved meters-cache.json not restored as B\'s (got ' + pct(s) + ')');
    exp.B += lines('b2', Date.now() + 5, 1, 50);
    await sleep(50);
    await summary();
    await stop();
    exp.B += lines('b3', Date.now(), 1, 60);                   // down, same account on both sides → B
    await sleep(30);
    await start();
    s = await waitFor((x) => pct(x) === 77);
    ok(s.accounts.current === KEY.B && pct(s) === 77, '4  restart with the same account: B, 77');

    // ---- 5: desktop-style overwrite of oauthAccount (no credentials change) -------
    login('A', false);
    s = await summary();
    ok(s.accounts.current === KEY.B && s.accounts.pending, '5  oauthAccount names A but the login did not change: pending, B stays');
    login('B', false);
    s = await summary();
    ok(s.accounts.current === KEY.B && !s.accounts.pending, '5  back to B: pending cleared');

    // ---- 6: labels + forget ---------------------------------------------------
    let r = await post('/api/accounts/label', { key: KEY.A, label: '  Work\u0007 account with a very long name indeed  ' });
    ok(r.status === 200 && acct(r.body, KEY.A).label === 'Work account with a very long na' && acct(r.body, KEY.A).labelSet, '6  label set, control char stripped, capped at 32');
    noTok(r.body, '6  label reply');
    r = await post('/api/accounts/label', { key: 'ffffffffffffffff', label: 'x' });
    ok(r.status === 400, '6  unknown key -> 400');
    r = await req('POST', '/api/accounts/label', { key: KEY.A, label: 'x' });
    ok(r.status === 403, '6  no X-Pulse -> 403');
    r = await post('/api/accounts/label', { key: KEY.A, label: '' });
    ok(acct(r.body, KEY.A).labelSet === false, '6  empty label clears it');
    await post('/api/accounts/label', { key: KEY.A, label: 'Work' });
    r = await post('/api/accounts/forget', { key: KEY.A });
    const fa = acct(r.body, KEY.A);
    noTok(r.body, '6  forget reply');
    ok(r.status === 200 && fa && !fa.labelSet && fa.meters === null && fa.email === null && /^Account \d$/.test(fa.label), '6  forget: reading, label and display fields gone');

    // ---- 6b: per-account plan value (2.7.1) ------------------------------------
    s = await summary();
    const pvA = (x) => ((x.planValue && x.planValue.accounts) || []).find((r) => r.key === KEY.A);
    const pvB = (x) => ((x.planValue && x.planValue.accounts) || []).find((r) => r.key === KEY.B);
    const l30 = s.periods.find((p) => p.key === 'last30').byAccount;
    const c30 = (k) => (l30[k] ? l30[k].cost : 0);
    ok(pvA(s) && pvA(s).configured === false && pvA(s).multiplier === null && Math.abs(pvA(s).spend30 - c30(KEY.A)) < 1e-9, '6b unset: row per account, spend30 = its 30-day share, no multiple');
    r = await post('/api/accounts/plan', { key: KEY.A, amount: 200, currency: 'USD' });
    ok(r.status === 200 && pvA(r.body).cost === 200 && acct(r.body, KEY.A).planCost === 200, '6b set A $200: echoed in planValue + accounts');
    ok(Math.abs(pvA(r.body).multiplier - c30(KEY.A) / 200) < 1e-9, '6b A multiple = its share / 200');
    ok(r.body.planValue.cost === s.planValue.cost, '6b the global plan is untouched');
    r = await post('/api/accounts/plan', { key: KEY.A, desktop: true });
    ok(r.status === 200 && pvA(r.body).desktop && r.body.accounts.desktopAccount === KEY.A && pvA(r.body).cost === 200, '6b desktop on: A holds it, cost kept (amount absent = unchanged)');
    ok(Math.abs(pvA(r.body).spend30 - (c30(KEY.A) + c30('_desktop'))) < 1e-9 && c30('_desktop') > 0, '6b A spend30 now includes Claude Desktop');
    r = await post('/api/accounts/plan', { key: KEY.B, amount: 100, desktop: true });
    ok(r.body.accounts.desktopAccount === KEY.B && !pvA(r.body).desktop && pvB(r.body).desktop, '6b only one account holds Claude Desktop');
    ok(Math.abs(pvA(r.body).spend30 - c30(KEY.A)) < 1e-9, '6b A loses the Desktop part again');
    for (const bad of [{ key: KEY.A, amount: 'x' }, { key: KEY.A, amount: 5e-324 }, { key: KEY.A, amount: 2e6 }, { key: KEY.A, amount: 5, currency: 'XX1' }, { key: KEY.A, desktop: 'yes' }, { key: 'ffffffffffffffff', amount: 5 }]) {
      r = await post('/api/accounts/plan', bad);
      ok(r.status === 400, '6b bad body -> 400 ' + JSON.stringify(bad));
    }
    r = await req('POST', '/api/accounts/plan', { key: KEY.A, amount: 5 });
    ok(r.status === 403, '6b no X-Pulse -> 403');
    const ajp = readJ(path.join(HOME, 'accounts.json'));
    ok(ajp && ajp.accounts[KEY.A].planCost === 200 && ajp.desktopAccount === KEY.B, '6b persisted in accounts.json (planCost, desktopAccount)');
    r = await post('/api/accounts/plan', { key: KEY.A, amount: 0 });
    ok(pvA(r.body).configured === false && acct(r.body, KEY.A).planCost === null, '6b amount 0 clears');
    await post('/api/accounts/plan', { key: KEY.A, amount: 50 });
    r = await post('/api/accounts/plan', { key: KEY.B, amount: 0 });
    ok(r.body.accounts.desktopAccount === KEY.B, '6b clearing the cost alone keeps the Desktop choice');
    await post('/api/accounts/plan', { key: KEY.B, desktop: false });

    // ---- 7: attribution ------------------------------------------------------
    s = await summary();
    const sp = split(s);
    const sum = Object.values(sp).reduce((a, v) => a + v.tokens, 0);
    const l7 = s.periods.find((p) => p.key === 'last7');
    ok(Math.abs(sum - l7.tokens) < 1e-6, '7  byAccount adds up to the period\'s Claude Code tokens (' + sum + ' / ' + l7.tokens + ')');
    ok(tok(s, KEY.A) === exp.A, '7  A tokens ' + tok(s, KEY.A) + ' = ' + exp.A);
    ok(tok(s, KEY.B) === exp.B, '7  B tokens ' + tok(s, KEY.B) + ' = ' + exp.B);
    ok(tok(s, '_u') === exp.u, '7  Unattributed ' + tok(s, '_u') + ' = ' + exp.u + ' (before the timeline + the changed downtime)');
    ok(tok(s, '_desktop') === exp.desk && tok(s, '_other') === exp.other, '7  Desktop and other-vendor rows kept apart');
    ok(tok(s, '_cloud') === exp.cloud, '7  partner-cloud id (Bedrock) kept apart from the accounts (' + tok(s, '_cloud') + ')');
    const cost = Object.values(sp).reduce((a, v) => a + v.cost, 0);
    ok(Math.abs(cost - l7.cost) < 1e-9, '7  costs add up too');
    // archive: the sealed past day keeps its split after the log is pruned
    const month = new Date(now - 2 * 86400e3);
    const mf = path.join(HOME, 'history', month.getFullYear() + '-' + String(month.getMonth() + 1).padStart(2, '0') + '.json');
    let sealed = null;
    try { sealed = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch (_) {}
    const rows = sealed ? Object.values(sealed).flatMap((d) => d.rows) : [];
    ok(rows.some((x) => x.acct && x.acct[KEY.A] && x.acct[KEY.A].tokens === 2000), '7  archive cell carries acct for A');
    await stop();
    fs.unlinkSync(path.join(PROJ, 'hist.jsonl'));
    fs.unlinkSync(path.join(PROJ, 'pre.jsonl'));
    await start();
    s = await summary();
    ok(tok(s, KEY.A) === exp.A && tok(s, '_u') === exp.u, '7  after pruning, the archive keeps the split (A ' + tok(s, KEY.A) + ', _u ' + tok(s, '_u') + ')');
    await stop();

    // ---- 9: a /login to the account that was already pending ---------------------
    process.env.PULSE_ACCOUNT_SWITCH_WINDOW_MS = '1000';
    await start();
    s = await summary();
    ok(s.accounts.current === KEY.B, '9  start: B current');
    login('A', false);                                          // desktop app overwrites oauthAccount
    s = await summary();
    ok(s.accounts.current === KEY.B && s.accounts.pending, '9  oauthAccount names A, credentials unchanged: pending');
    await sleep(1600);                                          // longer than the switch window
    fs.writeFileSync(path.join(CL, '.credentials.json'), JSON.stringify({ claudeAiOauth:
      { accessToken: 'sk-test-acct-BBBB', refreshToken: 'sk-test-refresh-B2', expiresAt: 9999999999998, subscriptionType: 'pro' } }));
    await summary();
    s = await summary();
    ok(s.accounts.current === KEY.B && s.accounts.pending, '9  a token refresh alone (no account-file rewrite) does not confirm A');
    await sleep(1600);
    login('A');                                                 // the real /login A
    s = await summary();
    ok(s.accounts.current === KEY.A && !s.accounts.pending, '9  the real /login A is accepted although A was pending for longer than the window');
    s = await waitFor((x) => pct(x) === 11);
    ok(pct(s) === 11, '9  A\'s own reading (11)');
    noTok(s, '9  summary');

    // ---- 10: meters-cache.json keeps the current account's tag while pending ----------
    await sleep(1600);                                          // the /login above is outside the window now
    login('B', false);
    s = await summary();
    ok(s.accounts.current === KEY.A && s.accounts.pending, '10 pending B (A\'s token still in use)');
    await post('/api/meters/recheck');
    await sleep(300);
    let mc = readJ(path.join(HOME, 'meters-cache.json'));
    ok(mc && mc.account === KEY.A && mc.buckets.find((b) => b.key === 'five_hour').pct === 11, '10 cache tagged with A while pending (got ' + (mc && mc.account) + ')');
    login('A', false);
    s = await summary();
    ok(s.accounts.current === KEY.A && !s.accounts.pending, '10 back to A: pending cleared');

    // ---- 11: A's 429 backoff survives a start under B ----------------------------------
    await mock('/fail429?who=A&on=1');
    await post('/api/meters/recheck');
    s = await waitFor((x) => x.meters.status === 'rate-limited');
    ok(s.meters.status === 'rate-limited', '11 A rate-limited');
    await sleep(200);
    mc = readJ(path.join(HOME, 'meters-cache.json'));
    ok(mc && mc.account === KEY.A && mc.nextAttemptAt > Date.now(), '11 cache holds A\'s backoff');
    await stop();
    login('B');
    await start();
    s = await summary();
    ok(s.accounts.current === KEY.B && pct(s) !== 11, '11 start as B: A\'s reading not shown (got ' + pct(s) + ')');
    const a11 = acct(s, KEY.A);
    ok(a11 && a11.meters && a11.meters.rateLimitedUntil > Date.now(), '11 A keeps its backoff (filed under A)');
    await mock('/fail429?who=A&on=0');

    // ---- 13: Claude Desktop's own sign-in (credential_org in its sessions) ---------
    const org = (file, ts, uuid, entrypoint) => fs.appendFileSync(path.join(PROJ, file + '.jsonl'), JSON.stringify({ type: 'attachment',
      timestamp: new Date(ts).toISOString(), sessionId: 's-' + file, entrypoint, isSidechain: false,
      attachment: { type: 'credential_org', organizationUuid: 'org-x', accountUuid: uuid } }) + '\n');
    s = await summary();
    ok(s.accounts.desktopCurrent === null && s.accounts.active === KEY.B, '13 no Desktop record yet: unknown, B (Claude Code) in use');
    const t13 = { A: tok(s, KEY.A), B: tok(s, KEY.B), d: tok(s, '_desktop') };
    let tn = Date.now();
    org('cliorg', tn - 100, UUID.A, 'cli');
    org('deska', tn, UUID.A, 'claude-desktop');
    lines('deska', tn + 1, 1, 30, 'claude-sonnet-5', 'claude-desktop');
    s = await summary();
    ok(s.accounts.current === KEY.B && s.accounts.desktopCurrent === KEY.A && s.accounts.active === KEY.A && s.accounts.desktopSince === tn,
      '13 Desktop session on A while Claude Code stays on B: A is in use, with no login file touched');
    ok(acct(s, KEY.A).desktopCurrent === true && acct(s, KEY.A).current === false && acct(s, KEY.B).current === true, '13 list rows say which app each account is signed in to');
    ok(tok(s, KEY.A) === t13.A + 30 && tok(s, '_desktop') === t13.d && tok(s, KEY.B) === t13.B, '13 its usage counts under A; earlier Desktop usage (no record) stays Claude Desktop');
    ok(pct(s) !== 11, '13 the meters stay Claude Code\'s login (B), never A\'s numbers');
    const row13 = s.planValue.accounts.find((r) => r.key === KEY.A);
    ok(row13.desktopSeen === true, '13 plan value row A counts Claude Desktop');
    await sleep(20); tn = Date.now();
    org('deska', tn, UUID.B, 'claude-desktop');
    lines('deska', tn + 1, 1, 40, 'claude-sonnet-5', 'claude-desktop');
    s = await summary();
    ok(s.accounts.desktopCurrent === KEY.B && s.accounts.active === KEY.B && tok(s, KEY.B) === t13.B + 40 && tok(s, KEY.A) === t13.A + 30, '13 a switch inside one session: new usage to B, A keeps its own');
    await sleep(20); tn = Date.now();
    const KC = crypto.createHash('sha256').update('claude-account:' + UUID.C).digest('hex').slice(0, 16);
    org('deskc', tn, UUID.C, 'claude-desktop');
    lines('deskc', tn + 1, 1, 5, 'claude-sonnet-5', 'claude-desktop');
    s = await summary();
    ok(s.accounts.count === 3 && s.accounts.desktopCurrent === KC && s.accounts.active === KC && s.accounts.current === KEY.B, '13 an account used only in Claude Desktop is listed and in use');
    ok(tok(s, KC) === 5 && tok(s, '_desktop') === t13.d && tok(s, KEY.A) === t13.A + 30 && tok(s, KEY.B) === t13.B + 40, '13 its usage counts under itself, not under another account or Claude Desktop');
    ok(acct(s, KC).label === 'Account 3' && acct(s, KC).email === null && acct(s, KC).firstSeen === tn, '13 it has no name until labelled (' + acct(s, KC).label + ')');
    ok(s.planValue.accounts.some((r) => r.key === KC && r.desktopSeen && !r.configured), '13 it can have its own plan cost');
    const lr = await post('/api/accounts/label', { key: KC, label: 'Third' });
    ok(lr && acct(await summary(), KC).label === 'Third', '13 it can be labelled');
    await sleep(20); tn = Date.now();
    org('deska', tn, UUID.A, 'claude-desktop');
    lines('deska', tn + 1, 1, 30, 'claude-sonnet-5', 'claude-desktop');
    lines('cli13', tn + 10, 1, 1);
    s = await summary();
    ok(s.accounts.desktopCurrent === KEY.A && s.accounts.active === KEY.B, '13 newest usage is Claude Code\'s again: its login is the one in use');
    exp.A += 60;
    ok(!JSON.stringify(s).includes('cccccccc') && !JSON.stringify(s).includes(UUID.A), '13 no raw account id in the payload');
    await stop();
    let aj13 = readJ(path.join(HOME, 'accounts.json'));
    ok(aj13.desktopTimeline.length === 4 && !JSON.stringify(aj13).includes(UUID.A), '13 the Desktop changes are saved, hashed (' + aj13.desktopTimeline.length + ')');
    fs.writeFileSync(path.join(PROJ, 'deskc.jsonl'), '');        // pruned evidence
    await start();
    s = await summary();
    ok(s.accounts.desktopCurrent === KEY.A && tok(s, KEY.A) === t13.A + 60, '13 after a restart the split and the current Desktop account are back');
    ok(s.accounts.count === 3 && acct(s, KC).label === 'Third' && !acct(s, KC).desktopCurrent, '13 the Desktop-only account and its label survive a restart without its transcript');
    s = await waitFor((x) => pct(x) === 77);

    // ---- 12: signed-out start; a timeline key without a record ----------------------
    s = await waitFor((x) => pct(x) === 77);
    ok(pct(s) === 77, '12 B live (77)');
    await stop();
    fs.unlinkSync(path.join(CL, '.credentials.json'));
    fs.writeFileSync(CJ, JSON.stringify({ numStartups: 4, projects: { '/x': { allowedTools: [] } } }));
    const ajx = readJ(path.join(HOME, 'accounts.json'));
    ajx.timeline.push({ at: now - 70e3, key: 'ffffffffffffffff' }); // before a1; no record for this key
    ajx.timeline.sort((x, y) => x.at - y.at);
    ok(ajx.accounts[KEY.A].planSrc === 'profile' && ajx.accounts[KEY.B].planSrc === 'profile', '12 accounts.json records where the plan name came from');
    ajx.accounts[KEY.B].plan = 'Pro'; delete ajx.accounts[KEY.B].planSrc; // as 2.7–3.0.4 stored it
    fs.writeFileSync(path.join(HOME, 'accounts.json'), JSON.stringify(ajx));
    await start();
    s = await summary();
    ok(s.accounts.current === null, '12 signed out: no current account');
    ok(acct(s, KEY.B).plan === null && acct(s, KEY.A).plan === 'Ultra', '12 an unverified plan name from an older version is dropped, a profile one is kept');
    ok(pct(s) === null && pct(s, 'seven_day') === null, '12 the previous account\'s saved reading is not restored (got ' + pct(s) + '/' + pct(s, 'seven_day') + ')');
    ok(tok(s, '_u') === exp.u + 300 && tok(s, KEY.A) === exp.A - 300,
      '12 recordless timeline key -> Unattributed, not the previous account (_u ' + tok(s, '_u') + ', A ' + tok(s, KEY.A) + ')');
    noTok(s, '12 summary');
    await stop();
    const cjSnap = fs.readFileSync(CJ, 'utf8'), cjM = fs.statSync(CJ).mtimeMs;

    // ---- 8: containment ------------------------------------------------------
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const clFiles = walk(CL).map((f) => path.relative(CL, f).replace(/\\/g, '/')).sort();
    ok(clFiles.every((f) => f === '.credentials.json' || /^projects\/p\/[a-z0-9]+\.jsonl$/.test(f)), '8  nothing written under the Claude folder (' + clFiles.length + ' files)');
    ok(fs.readFileSync(CJ, 'utf8') === cjSnap && fs.statSync(CJ).mtimeMs === cjM, '8  .claude.json untouched');
    ok(JSON.stringify(fs.readdirSync(path.join(T, 'cfg')).sort()) === JSON.stringify(['.claude.json', 'claude']), '8  nothing new beside the Claude folder');
    const homeText = walk(HOME).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    ok(!/sk-test/.test(homeText) && !/sk-test/.test(logs), '8  no token in any Burnglass file or log');
    ok(!logs.includes(EMAIL.A) && !logs.includes(EMAIL.B), '8  no email in the logs');
  } catch (e) {
    console.log('FAIL  driver error: ' + (e && e.stack || e));
    fail = 1;
  } finally {
    if (srv) { try { srv.kill(); } catch (_) {} }
  }
  console.log(fail ? '---- multi-account: FAIL' : '---- multi-account: all passed');
  process.exit(fail);
})();
EOF
RC=$?
exit $RC
