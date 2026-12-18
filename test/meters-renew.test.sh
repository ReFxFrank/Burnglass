#!/bin/bash
# Opt-in "Keep the Claude login fresh" (3.0.1): when the account meters find
# the saved Claude Code login rejected (401 → the login-rejection latch),
# Nightglass asks CLAUDE CODE to renew its own login by running its CLI —
# here a FAKE CLI (test/mocks/fake-claude-cli.js; the real `claude` is never
# run) against a mock usage endpoint that rejects the old fake token and
# accepts the one the fake CLI writes.
#   A  off by default: an expired login runs no CLI; payload renew.status off
#   B  enabling with the latch already set renews at once; `auth status`
#      renews → no -p run, meters ok, status renewed (method auth-status);
#      CLAUDECODE / CLAUDE_CODE_ENTRYPOINT / CLAUDE_CODE_SSE_PORT not passed,
#      cwd = <home>/claude-renew; the routes need X-Pulse
#   C  auth status is a no-op → --help scan → one -p request (flags from the
#      help text only) → ok, status renewed (method request)
#   D  both fail → failed; later payload builds start nothing
#   E  Recheck now resets it (one more run); the caps: ≤ 4 requests and ≤ 6
#      runs per 24 h
#   F  a latch restored at start-up starts a run; disabling mid-run stops it
#      (the child is killed, nothing renews)
#   G  claudeCliPath set to a missing file → unavailable (no fallback)
#   H  the CLI found on PATH (a claude / claude.cmd shim — on Windows this is
#      the cmd.exe path) renews
#   E2 the caps survive a restart (<home>/claude-renew.json)
#   G2 no claudeCliPath and no CLI on the search path → "Claude Code CLI not found"
#   J  a renewed login that expires AGAIN later (file unchanged) gets a second
#      run; a non-zero exit is not reported as a dead sign-in; a failure
#      clears once the meters work again; a failed login is not retried
#      after a restart
#   K  auth status times out → killed and gone, then step B
#   L  the check after renewing is rate-limited → no verdict (idle), no -p,
#      no second request inside the backoff; the meters recover by themselves
#   M  a home that IS ~/.pulse: a private mkdtemp dir per spawn, removed after
#   I  no fake token and no CLI output text in any server log
# Ports: mock 5181, servers 5182 (fails fast if busy).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TD=$(mktemp -d)
cleanup() { [ -n "${MOCKPID:-}" ] && kill "$MOCKPID" 2>/dev/null; rm -rf "$TD"; }
trap cleanup EXIT

for v in $(env | sed -n 's/^\(\(BURNGLASS\|NIGHTGLASS\)_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
unset PULSE_HISTORY_DIR PULSE_MODES_FILE PULSE_CLAUDE_JSON CLAUDE_CONFIG_DIR PULSE_CLAUDE_CLI_TEST_SCRIPT
IS_WIN=0; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
mkdir -p "$TD/profile/AppData/Roaming" "$TD/profile/AppData/Local" "$TD/profile/tmp" "$TD/cfg/claude/projects/p" \
         "$TD/home" "$TD/none" "$TD/cli" "$TD/bin"
export HOME="$TD/profile"
if [ "$IS_WIN" = 1 ]; then
  command -v cygpath >/dev/null 2>&1 || { echo "FAIL  no cygpath: cannot pin USERPROFILE — refusing to run"; exit 1; }
  W=$(cygpath -w "$TD/profile")
  export USERPROFILE="$W" APPDATA="$W\\AppData\\Roaming" LOCALAPPDATA="$W\\AppData\\Local" TEMP="$W\\tmp" TMP="$W\\tmp"
  TMPN=$(cygpath -m "$TD")
else
  export TMPDIR="$TD/profile/tmp"
  TMPN="$TD"
fi
export TMPN ROOT IS_WIN
if ! node -e '
const path = require("path"), os = require("os");
const norm = (p) => { const r = path.resolve(p); return process.platform === "win32" ? r.toLowerCase() : r; };
const t = norm(process.argv[1]);
const inside = (p) => p && (norm(p) + path.sep).startsWith(t + path.sep);
const bad = [["homedir", os.homedir()], ["tmpdir", os.tmpdir()]].concat(process.platform === "win32"
  ? [["APPDATA", process.env.APPDATA], ["LOCALAPPDATA", process.env.LOCALAPPDATA]] : [])
  .filter(([, p]) => !inside(p));
if (bad.length) { console.log("FAIL  not contained: " + bad.map(([k, p]) => k + "=" + p).join(", ")); process.exit(1); }
' "$TMPN"; then exit 1; fi

for p in 5181 5182; do
  ST=$(node -e '
const s = require("net").connect({ host: "127.0.0.1", port: +process.argv[1] });
const t = setTimeout(() => { s.destroy(); process.stdout.write("timeout"); }, 8000);
s.once("connect", () => { clearTimeout(t); s.destroy(); process.stdout.write("open"); });
s.once("error", () => { clearTimeout(t); process.stdout.write("free"); });' $p)
  [ "$ST" = "free" ] || { echo "FAIL  port $p busy ($ST)"; exit 1; }
done

# Mock usage endpoint: 200 for a NEW token the fake CLI (or the suite) writes,
# 401 for anything else. /revoke rejects every NEW token accepted so far (the
# renewed login expiring hours later, with the credentials file unchanged);
# /mode?new=429 answers 429 (Retry-After 1) to NEW tokens, /mode?new=ok undoes it.
node -e '
const http = require("http");
const hits = { ok: 0, rejected: 0, limited: 0 };
const seen = new Set(), revoked = new Set();
let newMode = "ok";
http.createServer((q, s) => {
  const u = new URL(q.url, "http://x");
  if (u.pathname === "/hits") { s.end(JSON.stringify(hits)); return; }
  if (u.pathname === "/revoke") { for (const t of seen) revoked.add(t); s.end("{}"); return; }
  if (u.pathname === "/mode") { newMode = u.searchParams.get("new") || "ok"; s.end("{}"); return; }
  const auth = q.headers.authorization || "";
  if (auth.startsWith("Bearer sk-test-renew-NEW") && !revoked.has(auth)) {
    if (newMode === "429") { hits.limited++; s.writeHead(429, { "Retry-After": "1" }); s.end("{}"); return; }
    seen.add(auth);
    hits.ok++;
    s.writeHead(200, { "Content-Type": "application/json" });
    s.end(JSON.stringify({
      five_hour: { utilization: 12, resets_at: new Date(Date.now() + 2 * 3600e3).toISOString() },
      seven_day: { utilization: 34, resets_at: new Date(Date.now() + 3 * 86400e3).toISOString() },
    }));
    return;
  }
  hits.rejected++;
  s.writeHead(401, { "Content-Type": "application/json" }); s.end("{}");
}).listen(5181, "127.0.0.1");
' &
MOCKPID=$!
sleep 0.5

node - <<'EOF'
const fs = require('fs'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const T = process.env.TMPN, ROOT = process.env.ROOT, IS_WIN = process.env.IS_WIN === '1';
const CL = path.join(T, 'cfg', 'claude'), HOME = path.join(T, 'home'), CLI = path.join(T, 'cli');
const CREDS = path.join(CL, '.credentials.json'), CFG = path.join(HOME, 'config.json');
const FAKE = path.join(ROOT, 'test', 'mocks', 'fake-claude-cli.js');
const PORT = 5182;
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (p) => { const r = path.resolve(p); return IS_WIN ? r.toLowerCase() : r; };

const oldLogin = () => fs.writeFileSync(CREDS, JSON.stringify({ claudeAiOauth:
  { accessToken: 'sk-test-renew-OLD', refreshToken: 'sk-test-renew-oldrefresh', expiresAt: 1000 + Math.floor(Math.random() * 1000) } }));
const setMode = (m) => fs.writeFileSync(path.join(CLI, 'mode'), m);
const calls = () => { try { return fs.readFileSync(path.join(CLI, 'calls.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } };
const cfg = (patch) => { let c = {}; try { c = JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch (_) {} Object.assign(c, patch);
  for (const k of Object.keys(c)) if (c[k] === undefined) delete c[k]; fs.writeFileSync(CFG, JSON.stringify(c)); };

const req = (method, p, headers = {}) => new Promise((resolve) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => {
    let b = ''; res.on('data', (d) => (b += d));
    res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) {} resolve({ status: res.statusCode, json: j }); });
  });
  r.on('error', () => resolve({ status: 0, json: null }));
  r.end();
});
const post = (p, h = { 'X-Pulse': '1' }) => req('POST', p, h);
const summary = async () => (await req('GET', '/api/summary')).json;
const renewOf = async () => { const s = await summary(); return s && s.meters ? s.meters.renew : null; };
async function waitRenew(pred, ms = 30000) {
  const end = Date.now() + ms; let r = null;
  while (Date.now() < end) { r = await renewOf(); if (r && pred(r)) return r; await sleep(250); }
  return r;
}
const mock = (p) => new Promise((resolve) => http.get('http://127.0.0.1:5181' + p, (res) => {
  let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve(null); } });
}).on('error', () => resolve(null)));
const hits = () => mock('/hits');
const STATE = path.join(HOME, 'claude-renew.json');
const alivePid = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
async function waitMeters(st, ms = 20000) {
  const end = Date.now() + ms; let s = null;
  while (Date.now() < end) { s = await summary(); if (s && s.meters && s.meters.status === st) return s; await sleep(250); }
  return s;
}

let srv = null, n = 0;
const logs = [];
async function start(extraEnv = {}, opts = {}) {
  n++;
  const logf = path.join(T, 'srv-' + n + '.log');
  logs.push(logf);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!(opts.path && k.toUpperCase() === 'PATH')) env[k] = v;
  Object.assign(env, {
    PULSE_HOME: HOME, CLAUDE_DIR: CL, CODEX_DIR: path.join(T, 'none'), GEMINI_DIR: path.join(T, 'none'),
    ANTIGRAVITY_DIR: path.join(T, 'none'), CONTINUE_DIR: path.join(T, 'none'), CLINE_DIR: path.join(T, 'none'), ROO_DIR: path.join(T, 'none'),
    PULSE_NO_TRAY_SPAWN: '1', PULSE_NO_STRIP_SPAWN: '1', PULSE_NO_UPDATE_CHECK: '1', PULSE_SUMMARY_MEMO_MS: '0',
    PULSE_STARTUP_STUB: path.join(T, 'startup.json'), PULSE_ACCOUNT_POLL_MS: '0',
    PULSE_METERS_API: 'http://127.0.0.1:5181/usage', PULSE_METERS_CACHE_MS: '600000',
    PULSE_CODEX_USAGE_API: 'http://127.0.0.1:5181/wham/profiles/me', PULSE_CODEX_LIMITS_API: 'http://127.0.0.1:5181/wham/usage',
    // Claude Code's "inside a session" markers: the CLI child must not get them.
    CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '12345',
    // ...nor anything that would make it bill an API key or call a proxy.
    ANTHROPIC_API_KEY: 'sk-test-renew-apikey', CLAUDE_CODE_OAUTH_TOKEN: 'sk-test-renew-envtoken',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'x',
    FAKE_CLI_DIR: CLI, FAKE_CREDS: CREDS,
  }, extraEnv);
  if (opts.path) env.PATH = opts.path;
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const fd = fs.openSync(logf, 'w');
  srv = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--port', String(PORT), '--no-update-check', '--no-open'],
    { env, stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  for (let i = 0; i < 100; i++) {
    const h = await req('GET', '/api/health');
    if (h.status === 200) return;
    await sleep(150);
  }
  console.log('FAIL  server did not start:\n' + fs.readFileSync(logf, 'utf8')); process.exit(1);
}
async function stop() {
  if (!srv) return;
  const s = srv; srv = null;
  await new Promise((r) => { s.once('exit', r); s.kill(); setTimeout(r, 5000); });
  await sleep(300);
}
const TEST_HOOK = { PULSE_CLAUDE_CLI_TEST_SCRIPT: FAKE };

(async () => {
  cfg({ accountMeters: true, accountTracking: false });
  oldLogin();
  setMode('status');

  // ---- A: off by default
  await start(TEST_HOOK);
  let s = null;
  for (let i = 0; i < 40; i++) { s = await summary(); if (s && s.meters && s.meters.status === 'expired') break; await sleep(250); }
  ok(s && s.meters && s.meters.status === 'expired', 'A: the old fake login is rejected (meters expired)');
  await sleep(1500); await summary(); await summary();
  ok(calls().length === 0, 'A: off by default — no CLI run on an expired login');
  const rA = await renewOf();
  ok(rA && rA.enabled === false && rA.status === 'off' && rA.supported === true && rA.runs24h === 0,
    'A: payload meters.renew = {enabled:false, status:off, supported:true, runs24h:0}');

  // ---- B: enable with the latch set → auth status renews
  const noHdr = await post('/api/meters/renew/enable', {});
  ok(noHdr.status === 403, 'B: /api/meters/renew/enable without X-Pulse is refused (' + noHdr.status + ')');
  const en = await post('/api/meters/renew/enable');
  ok(en.status === 200 && en.json && en.json.ok && en.json.renew && en.json.renew.enabled === true, 'B: enable answers ok with renew.enabled');
  ok(JSON.parse(fs.readFileSync(CFG, 'utf8')).claudeLoginRenew === true, 'B: config.json has claudeLoginRenew: true');
  let r = await waitRenew((x) => x.status !== 'running' && x.status !== 'idle');
  let c = calls();
  ok(r && r.status === 'renewed' && r.method === 'auth-status' && r.cli === 'claude', 'B: renewed by auth status (' + JSON.stringify(r) + ')');
  ok(c.length === 1 && c[0].argv.join(' ') === 'auth status', 'B: exactly one CLI call, `auth status` (' + c.map((x) => x.argv.join(' ')).join(' | ') + ')');
  ok(c.every((x) => !x.cc && !x.ep && !x.sse), 'B: CLAUDECODE / CLAUDE_CODE_ENTRYPOINT / CLAUDE_CODE_SSE_PORT not passed to the CLI');
  ok(c[0] && norm(c[0].cwd) === norm(path.join(HOME, 'claude-renew')), 'B: cwd = <home>/claude-renew (' + (c[0] && c[0].cwd) + ')');
  ok(c.every((x) => !x.key), 'B: API keys / tokens / base URL / Bedrock / model overrides not passed to the CLI');
  ok(c[0] && c[0].ccd && norm(c[0].ccd) === norm(CL), 'B: CLAUDE_DIR (the watched folder) reaches the CLI as CLAUDE_CONFIG_DIR');
  s = await summary();
  ok(s.meters.status === 'ok' && s.meters.buckets.length >= 2, 'B: meters ok with the renewed login');
  ok(r.runs24h === 1, 'B: runs24h = 1');
  ok((s.meters.checks.recent || []).some((k) => k.trigger === 'renew' && k.result === 'ok'), 'B: the check after renewing is journaled with trigger renew');

  // ---- C: auth status no-op → -p renews
  setMode('print'); oldLogin();
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.at > Date.now() - 60000 && x.runs24h === 2);
  c = calls().slice(1);
  ok(r && r.status === 'renewed' && r.method === 'request', 'C: renewed by the -p request (' + JSON.stringify(r) + ')');
  ok(c.length === 3 && c[0].argv.join(' ') === 'auth status' && c[1].argv.join(' ') === '--help' && c[2].argv[0] === '-p',
    'C: auth status, then --help, then -p (' + c.map((x) => x.argv.join(' ')).join(' | ') + ')');
  const pa = c[2] ? c[2].argv : [];
  ok(pa[1] === 'Reply with the single word OK.' && pa.join(' ').includes('--model haiku') && pa.join(' ').includes('--max-turns 1'),
    'C: -p "Reply with the single word OK." --model haiku --max-turns 1');
  ok(pa.includes('--strict-mcp-config') && pa.includes('--no-session-persistence') && !pa.includes('--safe-mode') && !pa.includes('--disable-slash-commands'),
    'C: optional flags only as listed by --help (' + pa.slice(6).join(' ') + ')');
  ok(c.every((x) => !x.cc && !x.ep && !x.sse), 'C: no Claude Code session markers in the CLI env');
  s = await summary();
  ok(s.meters.status === 'ok', 'C: meters ok');

  // ---- D: both fail → failed, nothing more on later payload builds
  setMode('never'); oldLogin();
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.runs24h === 3);
  c = calls().slice(4);
  ok(r && r.status === 'failed' && r.method === 'request' && /run `claude`/.test(r.error || ''), 'D: failed, telling the user to run claude (' + JSON.stringify(r) + ')');
  ok(c.length === 2 && c[0].argv.join(' ') === 'auth status' && c[1].argv[0] === '-p', 'D: auth status then -p (help memoized) (' + c.map((x) => x.argv.join(' ')).join(' | ') + ')');
  s = await summary();
  ok(s.meters.status === 'expired', 'D: meters still expired');
  const nD = calls().length;
  for (let i = 0; i < 6; i++) { await summary(); await sleep(250); }
  ok(calls().length === nD && (await renewOf()).runs24h === 3, 'D: later payload builds start no further run');

  // ---- E: recheck resets; the caps
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.runs24h === 4);
  ok(r && r.status === 'failed' && calls().length === nD + 2, 'E: Recheck now allows one more run (runs24h 4, auth status + -p)');
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.runs24h === 5);
  ok(r && r.status === 'failed' && calls().length === nD + 4, 'E: run 5 still makes its -p request (the 4th of the day)');
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.runs24h === 6);
  c = calls().slice(nD + 4);
  ok(r && r.status === 'failed' && c.length === 1 && c[0].argv.join(' ') === 'auth status' && /limit/.test(r.error || ''),
    'E: run 6: auth status only — the daily cap of 4 requests (' + (r && r.error) + ')');
  const nE = calls().length;
  await post('/api/meters/recheck');
  await sleep(1500);
  r = await renewOf();
  ok(calls().length === nE && r.runs24h === 6 && r.status === 'failed' && /limit/.test(r.error || ''), 'E: run 7 is refused: ≤ 6 runs per 24 h');

  // ---- E2: the caps survive a restart (<home>/claude-renew.json)
  await stop();
  let stTxt = ''; try { stTxt = fs.readFileSync(STATE, 'utf8'); } catch (_) {}
  ok(/"runs":\[/.test(stTxt) && !/sk-|renew-user/.test(stTxt), 'E2: claude-renew.json holds run times, no token or CLI text');
  await start(TEST_HOOK);
  await sleep(2500); await summary();
  r = await renewOf();
  ok(calls().length === nE && r.runs24h === 6 && r.status === 'failed' && /limit/.test(r.error || ''),
    'E2: after a restart the restored latch starts no run — 6 runs already today (' + JSON.stringify(r) + ')');

  // ---- F: a restored latch starts a run at start-up; disable mid-run stops it
  await stop();
  fs.unlinkSync(STATE); // a new day: fresh caps
  setMode('sleep');
  const nF = calls().length;
  await start(TEST_HOOK);
  r = await waitRenew((x) => x.status === 'running', 15000);
  // "running" = spawned; the CLI logs its call (with its pid) only once Node has booted.
  for (let i = 0; i < 100 && calls().length === nF; i++) await sleep(100);
  ok(r && r.status === 'running' && calls().length === nF + 1, 'F: a latch restored at start-up starts a run (' + JSON.stringify(r) + ')');
  const pid = calls()[nF] ? calls()[nF].pid : 0;
  const dis = await post('/api/meters/renew/disable');
  ok(dis.status === 200 && dis.json.renew.status === 'off', 'F: disable mid-run answers status off');
  await sleep(2500);
  let alive = false; try { process.kill(pid, 0); alive = true; } catch (_) {}
  ok(pid > 0 && !alive, 'F: the running CLI was stopped (pid ' + pid + ')');
  ok(!fs.existsSync(path.join(CLI, 'done')), 'F: the stopped run never finished');
  r = await renewOf();
  ok(r.enabled === false && r.status === 'off', 'F: renew off afterwards');
  ok(JSON.parse(fs.readFileSync(CFG, 'utf8')).claudeLoginRenew === false, 'F: config.json has claudeLoginRenew: false');

  // ---- G: claudeCliPath missing → unavailable, no fallback (and no test hook,
  //         and a PATH with no CLI on it at all: the real one can never run)
  await stop();
  cfg({ claudeCliPath: path.join(T, 'missing', IS_WIN ? 'claude.exe' : 'claude') });
  const nG = calls().length;
  await start({}, { path: path.join(T, 'none') });
  await post('/api/meters/renew/enable');
  r = await waitRenew((x) => x.status !== 'idle' && x.status !== 'running', 10000);
  ok(r && r.status === 'unavailable' && /claudeCliPath/.test(r.error || '') && r.cli === null, 'G: claudeCliPath missing → unavailable (' + JSON.stringify(r) + ')');
  ok(calls().length === nG, 'G: nothing was run');
  // G2: no claudeCliPath and no CLI anywhere on the search path → not found
  cfg({ claudeCliPath: undefined });
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status === 'unavailable' && /not found/.test(x.error || '') && !/claudeCliPath/.test(x.error || ''), 10000);
  ok(r && r.status === 'unavailable' && r.error === 'Claude Code CLI not found' && r.cli === null, 'G2: no CLI on PATH → unavailable "Claude Code CLI not found" (' + JSON.stringify(r) + ')');
  ok(calls().length === nG, 'G2: nothing was run');

  // ---- H: the CLI on PATH (a shim — cmd.exe on Windows)
  await stop();
  cfg({ claudeCliPath: undefined });
  setMode('status');
  const BIN = path.join(T, 'bin');
  if (IS_WIN) fs.writeFileSync(path.join(BIN, 'claude.cmd'), '@"' + process.execPath + '" "' + FAKE + '" %*\r\n');
  else { fs.writeFileSync(path.join(BIN, 'claude'), '#!/bin/sh\nexec "' + process.execPath + '" "' + FAKE + '" "$@"\n'); fs.chmodSync(path.join(BIN, 'claude'), 0o755); }
  // Containment: no other claude anywhere the search looks (PATH = BIN only;
  // the profile's .local/bin and AppData\npm are the fake profile's).
  const os = require('os');
  const look = [BIN, path.join(os.homedir(), '.local', 'bin')].concat(IS_WIN ? [path.join(process.env.APPDATA, 'npm')] : []);
  const strays = look.flatMap((d) => ['claude.exe', 'claude.bat'].concat(d === BIN ? [] : ['claude', 'claude.cmd']).map((f) => path.join(d, f))).filter((f) => fs.existsSync(f));
  if (strays.length) { console.log('FAIL  unexpected claude on the search path: ' + strays.join(', ')); process.exit(1); }
  oldLogin();
  const nH = calls().length;
  await start({}, { path: BIN });
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.status !== 'idle', 30000);
  c = calls().slice(nH);
  ok(r && r.status === 'renewed' && r.cli === (IS_WIN ? 'claude.cmd' : 'claude'), 'H: renewed through the CLI found on PATH (' + JSON.stringify(r) + ')');
  ok(c.length === 1 && c[0].argv.join(' ') === 'auth status' && !c[0].cc && !c[0].ep && !c[0].sse && norm(c[0].cwd) === norm(path.join(HOME, 'claude-renew')),
    'H: `auth status` with fixed args, no session markers, cwd = the renew dir' + (IS_WIN ? ' (via cmd.exe)' : ''));
  await stop();

  // ---- J: the renewed login expires again later (file unchanged) → a second
  //         run; a failure clears once the meters work again; the tried
  //         login survives a restart
  try { fs.unlinkSync(STATE); } catch (_) {}
  setMode('status'); oldLogin();
  const J_ENV = Object.assign({ PULSE_METERS_CACHE_MS: '1500' }, TEST_HOOK);
  const nJ = calls().length;
  await start(J_ENV);
  r = await waitRenew((x) => x.status === 'renewed' && x.runs24h === 1, 20000);
  ok(r && r.status === 'renewed' && r.runs24h === 1, 'J: first expiry renewed (' + JSON.stringify(r) + ')');
  const credsAfter1 = fs.readFileSync(CREDS, 'utf8');
  await mock('/revoke'); // the renewed token expires — nothing touches the file
  r = await waitRenew((x) => x.status === 'renewed' && x.runs24h === 2, 20000);
  c = calls().slice(nJ);
  ok(r && r.status === 'renewed' && r.runs24h === 2 && c.length === 2 && c.every((x) => x.argv.join(' ') === 'auth status'),
    'J: the renewed login expiring again starts a second run (' + JSON.stringify(r) + ' | ' + c.map((x) => x.argv.join(' ')).join(' | ') + ')');
  ok(fs.readFileSync(CREDS, 'utf8') !== credsAfter1, 'J: the second run renewed the login again');
  setMode('never');
  await mock('/revoke');
  r = await waitRenew((x) => x.status === 'failed' && x.runs24h === 3, 20000);
  ok(r && r.status === 'failed' && /exited with code 1/.test(r.error || '') && /run `claude`/.test(r.error || '') && !/expired for good/.test(r.error || ''),
    'J: a request that exits non-zero is reported as such, not as a dead sign-in (' + (r && r.error) + ')');
  // The user signs in by hand: the meters work again and the failure clears.
  fs.writeFileSync(CREDS, JSON.stringify({ claudeAiOauth: { accessToken: 'sk-test-renew-NEW-manual', refreshToken: 'sk-test-renew-r', expiresAt: 9999999999999 } }));
  s = await waitMeters('ok');
  r = await renewOf();
  ok(s && s.meters.status === 'ok' && r.status === 'idle' && r.error === null, 'J: meters ok again → renew status back to idle (' + JSON.stringify(r) + ')');
  await mock('/revoke');
  r = await waitRenew((x) => x.status === 'failed' && x.runs24h === 4, 20000);
  ok(r && r.status === 'failed', 'J: the next expiry runs again and fails (runs24h 4)');
  await stop();
  const nJ2 = calls().length;
  await start(J_ENV);
  for (let i = 0; i < 10; i++) { await summary(); await sleep(250); }
  r = await renewOf();
  s = await summary();
  ok(calls().length === nJ2 && r.runs24h === 4 && s.meters.status === 'expired',
    'J: after a restart the login that already failed is not tried again (' + JSON.stringify(r) + ')');
  await stop();

  // ---- K: `auth status` times out → killed (and gone) before step B
  setMode('sleep'); oldLogin();
  const nK = calls().length;
  await start(Object.assign({ PULSE_CLAUDE_RENEW_STATUS_MS: '1500' }, TEST_HOOK));
  await post('/api/meters/recheck'); // the restored reading would wait 10 min for its next check
  r = await waitRenew((x) => x.status === 'failed' && x.runs24h === 5, 30000);
  c = calls().slice(nK);
  ok(r && r.status === 'failed' && c.length === 3 && c[0].argv.join(' ') === 'auth status' && c[1].argv[0] === '--help' && c[2].argv[0] === '-p',
    'K: auth status timed out → --help → -p → failed (' + c.map((x) => x.argv.join(' ')).join(' | ') + ')');
  ok(c[0] && !alivePid(c[0].pid) && !fs.existsSync(path.join(CLI, 'done')), 'K: the timed-out CLI was stopped');

  // ---- L: the check after renewing is rate-limited → no verdict: not failed,
  //         no step B, no second request inside the backoff
  setMode('status'); oldLogin();
  await mock('/mode?new=429');
  const nL = calls().length;
  const h0 = await hits();
  await post('/api/meters/recheck');
  r = await waitRenew((x) => x.status !== 'running' && x.runs24h === 6, 20000);
  c = calls().slice(nL);
  const h1 = await hits();
  ok(r && r.status === 'idle' && c.length === 1 && c[0].argv.join(' ') === 'auth status',
    'L: a rate-limited check after renewing ends idle, no -p (' + JSON.stringify(r) + ')');
  ok(h1.limited - h0.limited === 1, 'L: exactly one request answered 429 (no second request inside the backoff)');
  await mock('/mode?new=ok');
  s = await waitMeters('ok', 20000);
  r = await renewOf();
  ok(s && s.meters.status === 'ok' && r.status === 'idle', 'L: after the backoff the meters check the renewed login by themselves → ok');
  await stop();

  // ---- M: a home that IS ~/.pulse (rule 3b): a private mkdtemp dir per
  //         spawn in the temp folder, removed afterwards; nothing written for
  //         the renewal under ~/.pulse
  const os2 = require('os');
  const LEG = path.join(os2.homedir(), '.pulse');
  fs.mkdirSync(LEG, { recursive: true });
  fs.writeFileSync(path.join(LEG, 'config.json'), JSON.stringify({ accountMeters: true, accountTracking: false, claudeLoginRenew: true }));
  setMode('status'); oldLogin();
  const nM = calls().length;
  await start(Object.assign({ PULSE_HOME: LEG }, TEST_HOOK));
  r = await waitRenew((x) => x.status === 'renewed', 20000);
  c = calls().slice(nM);
  const tmpRoot = norm(os2.tmpdir());
  ok(r && r.status === 'renewed' && c.length === 1 && norm(c[0].cwd).startsWith(path.join(tmpRoot, 'burnglass-claude-renew-')),
    'M: legacy home → the CLI ran in a private temp dir (' + (c[0] && c[0].cwd) + ')');
  ok(c[0] && !fs.existsSync(c[0].cwd), 'M: the temp dir was removed afterwards');
  ok(!fs.existsSync(path.join(LEG, 'claude-renew')) && !fs.existsSync(path.join(LEG, 'claude-renew.json')), 'M: nothing written for the renewal under ~/.pulse');
  await stop();

  // ---- I: hygiene
  const all = logs.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  ok(!/sk-test-renew/.test(all), 'I: no fake token in any server log');
  ok(!/FAKE-CLI|renew-user@example\.com/.test(all), 'I: no CLI output text in any server log');
  ok(!/TypeError|ReferenceError|Unhandled/.test(all), 'I: no crash in any server log');
  ok(/Claude login renewal/.test(all), 'I: the runs are logged (exit codes only)');
  const h = await hits();
  ok(h && h.ok >= 3, 'I: the mock saw the renewed token (' + JSON.stringify(h) + ')');
  console.log(fail ? 'meters-renew: FAILURES' : 'meters-renew: all passed');
  process.exit(fail);
})().catch(async (e) => { console.log('FAIL  ' + (e && e.stack || e)); await stop(); process.exit(1); });
EOF
RC=$?
exit $RC
