#!/usr/bin/env node
'use strict';

/*
 * Nightglass (formerly Burnglass, and Pulse before that) — a local,
 * zero-dependency usage dashboard for
 * Claude Code, OpenAI Codex and other coding agents.
 *
 * Reads the newline-delimited JSON session logs Claude Code writes under
 * ~/.claude/projects, aggregates them, and serves a self-refreshing
 * dashboard on http://localhost:4747.
 *
 * HARD RULE: this tool only ever READS from ~/.claude. It never writes,
 * moves, or deletes anything under that tree.
 *
 * Node >= 18 built-ins only. No dependencies, no telemetry. Usage data never
 * leaves this machine. NETWORK CALLS, EXHAUSTIVELY — every one of them is
 * either opt-out or opt-in, and none of them sends anything about you:
 *   - api.github.com — version check + community-reach counters (PUBLIC repo
 *     numbers read IN, nothing sent OUT), and — on the start right after a
 *     one-click update, packaged Windows exe only — that release's strip
 *     asset (the Nightglass Strip is refreshed to the server's version).
 *     Opt-out for all of it: --no-update-check.
 *   - api.anthropic.com — Claude account limit meters. Opt-in.
 *   - api.anthropic.com/v1/organizations/… — a Console organization's API
 *     usage + billed cost (analytics/usage, analytics/cost) and the hourly
 *     token report (usage_report/messages). Opt-in TWICE (config
 *     `anthropicApi: true` AND a stored `anthropicAdminKey`), port owner only.
 *   - chatgpt.com — Codex account token totals (wham/profiles/me) + plan
 *     limits (wham/usage). Opt-in (one consent for both).
 *   - api.meshy.ai — Meshy 3D credit balance + task credit usage. Opt-in
 *     TWICE (config `meshy: true` AND a stored `meshyApiKey`).
 *   The Meshy API key and the Anthropic Admin API key are the only
 *   credentials Nightglass stores (both pasted by the user): header-only,
 *   never logged, never in a payload, never in a URL, each sent to its own
 *   provider's host and nowhere else.
 *   - the Discord desktop client's LOCAL socket (opt-in; not the network).
 *   Not a network call of Nightglass's: with the opt-in claudeLoginRenew,
 *   a rejected Claude login makes Nightglass RUN Claude Code's own CLI, which
 *   renews its own login (Claude Code's requests; Nightglass writes nothing
 *   under ~/.claude and never refreshes a token itself).
 *
 * FROZEN COMPATIBILITY IDENTIFIERS (the product was called Pulse up to v1.34
 * and Burnglass in 2.0–2.7; these still say "pulse" / "burnglass" ON PURPOSE
 * — old and new processes, companions and browser tabs meet each other during
 * every upgrade): the `X-Pulse: 1` mutation header (X-Burnglass and
 * X-Nightglass are accepted too, but requestShutdown SENDS X-Pulse so a new
 * server can stop a running v1), the `PulseTray<port>` and
 * `PulseStrip_SingleInstance` mutexes, the HKCU Run value name `Pulse`, the
 * `pulse-*` localStorage keys, the Discord client id + `pulse` asset key,
 * every CLI flag, the /api response shapes, port 4747, the data folder
 * ~/.burnglass and every file name in it, the PULSE_* / BURNGLASS_* env vars
 * (NIGHTGLASS_* > BURNGLASS_* > PULSE_*), the `burnglass_phone*` cookies, the
 * PULSE_VERSION constant name (make-exe greps it) and the older release-asset
 * names (pulse.exe / pulse-linux / pulse-macos and burnglass.exe /
 * burnglass-linux / burnglass-macos / burnglass-strip.exe must stay on every
 * release: v1.x and v2.x self-updaters match them exactly). Never create a
 * GitHub repo named claudeusage, Pulse-Usage-Monitor or Burnglass under
 * ReFxFrank — that drops the rename redirect the installed base depends on.
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const os = require('os');
const url = require('url');
const crypto = require('crypto');
const zlib = require('zlib'); // zstdDecompressSync (Node >= 22.15 / 23.8) for compressed Codex rollouts

// Version — keep in sync with package.json (build/make-exe.mjs enforces this).
// The constant keeps its v1 NAME: make-exe's drift check greps for it.
const PULSE_VERSION = '3.0.7';
// Product name (Burnglass in 2.0–2.7, Pulse up to v1.34). Must equal web/src
// lib.js BRAND; sent as payload.brand and /api/health brand. BRAND_SLUG is the
// lowercase file / exe / User-Agent form. The data folder keeps its Burnglass
// name (~/.burnglass) on purpose — see HOME.
const BRAND = 'Nightglass';
const BRAND_SLUG = 'nightglass';
const FORMER_BRAND = 'Burnglass';
const FORMER_BRANDS = ['Burnglass', 'Pulse'];
// Exe base names, newest first. Every list of exe / asset / strip names below
// is built from this ONE list (a missed name is how upgrade bugs happen); the
// older names are kept forever — installed copies keep their own file name.
const EXE_BASES = [BRAND_SLUG, 'burnglass', 'pulse'];
// A product name another of our servers reported (/api/health, /api/summary):
// plain letters/digits/spaces only, else null — it is printed to terminals.
function cleanBrand(v) { return typeof v === 'string' && /^[A-Za-z][A-Za-z0-9 ]{0,31}$/.test(v) ? v : null; }
// The strip exe under each name (nightglass-strip.exe first). Drives
// findPulseStrip, the launch dedupe, the post-update refresh, stopStrips,
// cleanupStripLeftovers and --uninstall.
const STRIP_NAMES = EXE_BASES.map((b) => b + '-strip.exe');

// NIGHTGLASS_<NAME> wins, then BURNGLASS_<NAME>, then PULSE_<NAME> (the v1
// spelling): both older prefixes stay permanent, silent aliases so no user
// setup or test harness breaks. An empty value counts as unset, so
// `NIGHTGLASS_X=` / `BURNGLASS_X=` can never mask a real later spelling.
function envv(name) {
  for (const prefix of ['NIGHTGLASS_', 'BURNGLASS_']) {
    const v = process.env[prefix + name];
    if (v !== undefined && v !== '') return v;
  }
  return process.env['PULSE_' + name];
}
const SERVER_START = Date.now();
let IS_DAEMON_CHILD = false; // set when running as the hidden background child
let IS_AFTER_UPDATE = false; // set on the relaunch right after a self-update
// Sources that are NOT the Claude Code subscription (each has its own limits /
// billing). Used to keep the Claude 5-hour block honest — it must count ONLY
// Claude Code usage, never Codex or the other ingested agents. GLM stays in
// (it flows through Claude Code itself).
const AGENT_SOURCES = new Set(['codex', 'gemini', 'cline', 'continue', 'roo', 'antigravity']);
// A Console organization's API usage, read with an opt-in Admin key (see
// ANTHROPIC API USAGE). Spend only: never the 5-hour block, the live state,
// sessions, effort/project breakdowns or the plan value.
const API_SOURCE = 'anthropic-api';
// Requests an entry stands for: 1 for a log record; an API row carries its
// billed request count (0 for an hourly estimate — that report has none).
function msgsOf(e) { return e.msgs === undefined ? 1 : e.msgs; }
// Sources whose numbers are self-reported estimates (Continue computes token
// counts locally rather than reading provider billing). Constant so the "est"
// badge survives after the live logs are pruned and only the archive remains.
const KNOWN_ESTIMATE_SOURCES = new Set(['continue']);
// True when an entry is NOT Claude Code subscription usage (it has its own
// limits/billing): the fixed agent roster above plus any config-defined custom
// source (provider 'custom'). Gates the 5h block, selfCheck, and Discord art —
// the roster alone can't know config-defined names, the provider tag can.
function nonClaudeEntry(e) { return AGENT_SOURCES.has(e.source) || e.provider === 'custom' || e.source === API_SOURCE; }
// Which live-state provider an entry belongs to: the agents with a live
// conversation state (Claude Code, Codex, Antigravity), or null for the
// usage-only sources.
function agentProvider(e) {
  return e.source === 'codex' ? 'codex' : e.source === 'antigravity' ? 'antigravity' : nonClaudeEntry(e) ? null : 'claude';
}

// ---------------------------------------------------------------------------
// LOGGING
// Everything logged via console.* is mirrored into a ring buffer — served at
// /api/logs for the dashboard's Server panel — and, when running as a hidden
// background process, appended to ~/.burnglass/burnglass.log.
// ---------------------------------------------------------------------------
const LOG_RING_MAX = 400;
const LOG_FILE_MAX = 2 * 1024 * 1024;
const logRing = [];
let logFileStream = null;
let logFilePath = null;
let logFileBytes = 0;
let logRotating = false;

function pushLogLine(level, args) {
  let text;
  try {
    text = args.map((a) => (typeof a === 'string' ? a : (a && a.stack) || String(a))).join(' ');
  } catch (_) { text = '[unprintable]'; }
  logRing.push({ ts: Date.now(), level, text });
  if (logRing.length > LOG_RING_MAX) logRing.splice(0, logRing.length - LOG_RING_MAX);
  if (logFileStream) {
    const line = new Date().toISOString() + ' ' + level.toUpperCase().padEnd(5) + ' ' + text + '\n';
    try { logFileStream.write(line); logFileBytes += Buffer.byteLength(line); } catch (_) {}
    if (logFileBytes > LOG_FILE_MAX) rotateLogFile(); // rotate during the run, not just at open
  }
}

function rotateLogFile() {
  if (logRotating || !logFileStream || !logFilePath) return;
  logRotating = true;
  try {
    const old = logFileStream;
    logFileStream = null;
    try { old.end(); } catch (_) {}
    try { fs.unlinkSync(logFilePath + '.1'); } catch (_) {}
    try { fs.renameSync(logFilePath, logFilePath + '.1'); } catch (_) {}
  } catch (_) {}
  openLogFile();
  logRotating = false;
}

{
  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origErr = console.error.bind(console);
  console.log = (...a) => { pushLogLine('info', a); try { origLog(...a); } catch (_) {} };
  console.warn = (...a) => { pushLogLine('warn', a); try { origWarn(...a); } catch (_) {} };
  console.error = (...a) => { pushLogLine('error', a); try { origErr(...a); } catch (_) {} };
}

// ---------------------------------------------------------------------------
// HOME — ~/.burnglass is the ONLY place Nightglass writes (config, logs,
// history, caches, effort sidecar). Resolution, first match wins:
//   1. NIGHTGLASS_HOME, else BURNGLASS_HOME, else PULSE_HOME (aliases) — the user pinned it: used
//      VERBATIM, never migrated, and no legacy compat reads/writes apply.
//   2. ~/.burnglass when it exists.
//   3. ~/.pulse (Pulse <= 1.34) when only IT exists and holds Pulse files
//      (isPulseHome — PulseAudio's legacy ~/.pulse is not ours) — the
//      pre-migration state.
//      Deliberately NOT memoized: the first v2 SERVER that owns its port
//      copies ~/.pulse to ~/.burnglass (migrateHome, called from the listen
//      callback) and flips this. Short-lived commands (--statusline,
//      --mode-hook, --summary, setup printers, --startup, --stop) only
//      RESOLVE — before the first v2 server run they keep using ~/.pulse,
//      which the migration then copies.
//   4. ~/.burnglass (fresh install; created lazily by the first write).
// A failed migration memoizes ~/.pulse ("degraded": fully working, retried
// on the next start).
// ---------------------------------------------------------------------------
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const isFileAt = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
const samePathAbs = (a, b) => {
  const ra = path.resolve(String(a)), rb = path.resolve(String(b));
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};
// Are a and b the SAME file or folder on disk? A string compare is not
// enough: `~/.pulse -> ~/.burnglass` (a symlink / junction left for old
// companions), the reverse, or a per-file config.json link all make two
// different path strings name ONE object — and the legacy compat writers
// (the Meshy-key scrub most of all) would then edit the live home while
// believing it is an inert backup. dev+ino identifies the object (stat
// follows links and junctions); a filesystem reporting no inode falls back
// to comparing the resolved real paths. A missing path is never "the same".
function sameEntry(a, b) {
  if (samePathAbs(a, b)) return true;
  let sa, sb;
  try { sa = fs.statSync(a, { bigint: true }); sb = fs.statSync(b, { bigint: true }); } catch (_) { return false; }
  if (sa.ino && sb.ino) return sa.dev === sb.dev && sa.ino === sb.ino;
  try { return samePathAbs(fs.realpathSync.native(a), fs.realpathSync.native(b)); } catch (_) { return false; }
}
// Does this folder hold something PULSE wrote? `~/.pulse` is also the name
// of PulseAudio's legacy per-user folder (and some homes just have an empty
// one): without a Pulse file in it, it is neither the pre-migration home nor
// something to migrate, mirror into or list as "your data".
const PULSE_HOME_FILES = ['config.json', 'meshy.json', 'modes.jsonl', 'discord-presence.json',
  'strip.json', 'strip-ui.json', 'strip_cells.json', 'server.json', 'pulse.log', 'tray.ps1'];
function isPulseHome(dir) {
  if (!isDir(dir)) return false;
  for (const f of PULSE_HOME_FILES) if (isFileAt(path.join(dir, f))) return true;
  return isDir(path.join(dir, 'history'));
}
function explicitHome() { return envv('HOME') || null; }
function newHomePath() { return path.join(os.homedir(), '.burnglass'); }
function legacyHomePath() { return path.join(os.homedir(), '.pulse'); }
let homeResolved = null;
function appHome() {
  if (homeResolved) return homeResolved;
  const ex = explicitHome();
  if (ex) return (homeResolved = ex);
  const next = newHomePath();
  if (isDir(next)) return (homeResolved = next);
  const legacy = legacyHomePath();
  if (isPulseHome(legacy)) return legacy; // pre-migration: NOT memoized (see above)
  return (homeResolved = next);
}
// True while ~/.pulse is still the home and the first v2 server has not yet
// copied it (used to defer the daemon's log file until after the migration,
// so nothing new is created in ~/.pulse just to be abandoned).
function homeMigrationPending() {
  return !homeResolved && !explicitHome() && !isDir(newHomePath()) && isPulseHome(legacyHomePath());
}
// The legacy home, when the v1 compat reads/writes apply: not pinned, it
// holds Pulse files, and it is not itself the active home — by IDENTITY, not
// by path string (pre-migration and degraded runs ARE ~/.pulse, and so is a
// ~/.pulse linked to ~/.burnglass or the other way round: there is nothing
// to be compatible with, and a "backup" write would hit the live home).
function legacyCompatHome() {
  if (explicitHome()) return null;
  const legacy = legacyHomePath();
  if (!isPulseHome(legacy) || sameEntry(appHome(), legacy)) return null;
  return legacy;
}
// A display form for messages: "~/.burnglass" rather than an absolute path
// when the home lives in the user's home directory.
function homeLabel(sub) {
  const h = appHome();
  const rel = path.relative(os.homedir(), h);
  const base = (!rel.startsWith('..') && !path.isAbsolute(rel)) ? '~/' + rel.split(path.sep).join('/') : h;
  return sub ? base + '/' + sub : base;
}

function configFilePath() { return path.join(appHome(), 'config.json'); }
function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFilePath(), 'utf8')) || {}; } catch (_) { return {}; }
}
// For checks that must not fail OPEN (did a phone-access revocation stick?):
// readConfig() turns an unreadable file into {}, which reads as "off, no
// code" — exactly what a lock that blocks reads AND writes (antivirus,
// OneDrive sync) would then falsely confirm. null = the file exists but
// couldn't be read or parsed (the reason in configReadError); {} only when
// there is no file at all.
let configReadError = null;
function readConfigStrict() {
  try {
    const c = JSON.parse(fs.readFileSync(configFilePath(), 'utf8')) || {};
    configReadError = null;
    return c;
  } catch (e) {
    if (e && e.code === 'ENOENT') { configReadError = null; return {}; }
    configReadError = (e && e.code) || (e instanceof SyntaxError ? 'invalid JSON' : 'unreadable');
    return null;
  }
}

// Runtime discovery file (<home>/server.json): lets the short-lived
// `--statusline` / `--summary` processes find the running server's port.
// Best-effort. When the legacy ~/.pulse/server.json EXISTS it is mirrored
// (compat write): a not-yet-updated pulse-strip.exe hard-codes that path and
// an old `pulse --statusline` copy reads it — without the mirror both go
// dark (and the strip exits after 40 misses).
function runtimeFilePath() { return path.join(appHome(), 'server.json'); }
function writeRuntimeFile(port, host) {
  // The statusline always connects over loopback; record 127.0.0.1 unless
  // bound loopback already, so a LAN bind still yields a reachable local URL.
  const connectHost = (host === '0.0.0.0' || host === '::') ? '127.0.0.1' : host;
  const json = JSON.stringify({ port, host: connectHost, pid: process.pid, startedAt: SERVER_START, version: PULSE_VERSION });
  try {
    fs.mkdirSync(appHome(), { recursive: true });
    fs.writeFileSync(runtimeFilePath(), json);
  } catch (_) { /* non-fatal — statusline falls back to the default port */ }
  const legacy = legacyCompatHome();
  if (legacy && isFileAt(path.join(legacy, 'server.json'))) {
    try { fs.writeFileSync(path.join(legacy, 'server.json'), json); } catch (_) {}
  }
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}
// Reads the home's server.json AND (when compat applies) the legacy one, and
// returns the FRESHEST LIVE record: nothing ever deletes a server.json, so
// "new home first" would let a stale ~/.burnglass/server.json shadow a v1
// server that is the one actually running. Live pid beats dead; newer
// startedAt breaks ties; a dead record is still better than none (the caller
// then fails open to its no-server path).
function readRuntimeFile() {
  const files = [runtimeFilePath()];
  const legacy = legacyCompatHome();
  if (legacy) files.push(path.join(legacy, 'server.json'));
  let best = null, bestAlive = false;
  for (const f of files) {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { continue; }
    if (!j || typeof j !== 'object' || !Number.isInteger(j.port)) continue;
    const alive = pidAlive(j.pid);
    const newer = !best || (+j.startedAt || 0) > (+best.startedAt || 0);
    if (!best || (alive && !bestAlive) || (alive === bestAlive && newer)) { best = j; bestAlive = alive; }
  }
  return best;
}
// The last failed write's reason (e.g. "EPERM"), for callers that must tell
// the user a setting did NOT stick (phone access revocation): a read-only
// file, or one locked by antivirus / OneDrive sync, keeps the OLD value.
let configWriteError = null;
// Returns true when config.json was written. Most callers ignore it (a lost
// preference is logged and retried by the next toggle); callers whose reply
// would otherwise claim something that isn't stored check it — or, better,
// re-read the file.
function writeConfig(patch) {
  const next = { ...readConfig(), ...patch };
  let wrote = false;
  try {
    fs.mkdirSync(appHome(), { recursive: true });
    // Written in place, never replaced. A file that carries a key the user
    // supplied (Meshy, the Anthropic Admin key) is user-only: created 0600,
    // and an EXISTING file that other users can read is tightened to 0600 —
    // the dashboard stores the Admin key in a second request, after the
    // toggle already created config.json with the umask default. A user's own
    // chmod is only ever narrowed, never widened.
    const hasKey = !!(next.meshyApiKey || next.anthropicAdminKey);
    fs.writeFileSync(configFilePath(), JSON.stringify(next, null, 2) + '\n', hasKey ? { mode: 0o600 } : undefined);
    if (hasKey && process.platform !== 'win32') {
      try { if (fs.statSync(configFilePath()).mode & 0o077) fs.chmodSync(configFilePath(), 0o600); }
      catch (e) { console.warn('[nightglass] could not make config.json user-only: ' + e.message); }
    }
    wrote = true;
    configWriteError = null;
  } catch (e) {
    configWriteError = (e && e.code) || (e && e.message) || 'error';
    console.warn('[nightglass] could not write config: ' + e.message);
  }
  // Clearing or changing the Meshy key must not leave the OLD plaintext key
  // behind in the v1 home, where a stale v1 copy would keep using it.
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'meshyApiKey')) scrubLegacyMeshyKey();
  // Config affects the summary payload (budget, meters, alerts, …) and the
  // statusline feed (trayEnabled drives the tray's handoff) — a
  // memoized copy must never outlive a settings change.
  summaryMemo = { at: 0, payload: null };
  statuslineMemo = { at: 0, data: null };
  stripMemo = { at: 0, key: null, path: null };
  return wrote;
}

// backfill: write the ring buffer's lines first — a daemon whose log opening
// was deferred until after the home migration keeps its early lines.
function openLogFile(backfill) {
  try {
    fs.mkdirSync(appHome(), { recursive: true });
    const p = path.join(appHome(), 'burnglass.log');
    logFilePath = p;
    try { // rotate an oversized file from a previous run
      const st = fs.statSync(p);
      if (st.size > LOG_FILE_MAX) { try { fs.unlinkSync(p + '.1'); } catch (_) {} fs.renameSync(p, p + '.1'); }
    } catch (_) {}
    logFileBytes = 0;
    try { logFileBytes = fs.statSync(p).size; } catch (_) {}
    const s = fs.createWriteStream(p, { flags: 'a' });
    // An async write error (disk full, folder removed) must never crash the
    // hidden daemon — drop file logging and keep the ring buffer working.
    s.on('error', () => {
      try { s.destroy(); } catch (_) {}
      if (logFileStream === s) logFileStream = null;
    });
    logFileStream = s;
    if (backfill) {
      for (const l of logRing) {
        const line = new Date(l.ts).toISOString() + ' ' + l.level.toUpperCase().padEnd(5) + ' ' + l.text + '\n';
        try { s.write(line); logFileBytes += Buffer.byteLength(line); } catch (_) {}
      }
    }
  } catch (_) {}
}
let logOpenDeferred = false; // see main(): set while the migration is pending

// ---------------------------------------------------------------------------
// HOME MIGRATION  ~/.pulse → ~/.burnglass  (one-way COPY, atomic publish)
// Runs ONLY in a server process, ONLY after it owns its port (top of the
// listen callback): a v2 that loses the bind to a still-running v1 must not
// use the migration up on a snapshot the v1 keeps changing for weeks.
//   - Allowlisted copy of user data + small state (never logs, the runtime
//     file, tray.ps1, the strip's regenerated web/ + WebView2 profile, or the
//     105 MB bin/). Skipped names are recorded in the marker.
//   - Staged in ~/.burnglass.migrating-<pid>-<6 hex>, which gets a SENTINEL
//     file before anything else; cleanup (ours on failure, stale >1h ones on
//     a later start) only ever deletes a directory whose name matches that
//     exact pattern AND that holds the sentinel — never a glob sweep of $HOME.
//   - Published with ONE rename: readers see no ~/.burnglass or a complete
//     one. Two racing servers: the loser's rename fails, it adopts the
//     winner's home.
//   - ~/.pulse is NEVER renamed, moved or deleted. Afterwards it is touched
//     only by compat writes: the server.json mirror, a refresh of an
//     EXISTING tray.ps1 (a running v1 tray relaunches that file on the
//     version change — a stale copy would respawn forever), and stripping the
//     plaintext meshyApiKey out of its config.json (the key moved).
//   - Any failure: keep running on ~/.pulse (degraded, retried next start),
//     payload.homeMigration.status = 'failed'. Never a crash, never a
//     half-switch.
//   - Permissions never widen: the stage is created 0700 and gets the legacy
//     folder's mode (and history/ its own) right before the publish; files
//     keep theirs (copyFileSync). A ~/.pulse without a Pulse file in it
//     (PulseAudio's, an empty one) is not migrated at all, and a copy that
//     moved nothing is not reported as a migration.
// ---------------------------------------------------------------------------
const MIGRATE_FILES = ['config.json', 'meshy.json', 'modes.jsonl', 'discord-presence.json',
  'strip.json', 'strip-ui.json', 'strip_cells.json'];
const MIGRATE_DIRS = { history: /^\d{4}-\d{2}\.json$/ }; // skips *.tmp partials
const MIGRATION_MARKER = 'migrated-from-pulse.json';
const STAGE_PREFIX = '.burnglass.migrating-';
const STAGE_RE = /^\.burnglass\.migrating-\d+-[0-9a-f]{6}$/;
const STAGE_SENTINEL = 'BURNGLASS-MIGRATION-STAGE';
const STAGE_STALE_MS = 3600 * 1000;
let homeMigration = null; // → payload.homeMigration

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {}
}
function isMigrationStage(dir) {
  if (!STAGE_RE.test(path.basename(dir))) return false;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return false; // never follow a link
    return fs.lstatSync(path.join(dir, STAGE_SENTINEL)).isFile();
  } catch (_) { return false; }
}
function removeMigrationStage(dir) {
  if (!isMigrationStage(dir)) return;
  // Sentinel LAST: if anything is locked (Windows AV), the half-removed stage
  // keeps its sentinel and the next start's sweep can still recognise it.
  try {
    for (const n of fs.readdirSync(dir)) {
      if (n !== STAGE_SENTINEL) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}
function sweepStaleMigrationStages() {
  let names;
  try { names = fs.readdirSync(os.homedir()); } catch (_) { return; }
  for (const n of names) {
    if (!STAGE_RE.test(n)) continue;
    const dir = path.join(os.homedir(), n);
    let age;
    try { age = Date.now() - fs.lstatSync(path.join(dir, STAGE_SENTINEL)).mtimeMs; } catch (_) { continue; }
    if (age > STAGE_STALE_MS) removeMigrationStage(dir); // a racing peer's fresh stage is left alone
  }
}
function renameWithRetry(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      // Windows AV / indexers briefly lock freshly written files. Never retry
      // once the target exists — that is a lost race, not a lock.
      if (i >= 8 || !e || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || fs.existsSync(to)) throw e;
      sleepSync(125);
    }
  }
}
// A marker whose copy list is EMPTY (a ~/.pulse holding only a log / a
// runtime file) moved no settings or history: report no migration, so the
// dashboard never claims "your settings and history were copied".
function readMigrationMarker(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, MIGRATION_MARKER), 'utf8'));
    if (!j || typeof j !== 'object') return null;
    const copied = Array.isArray(j.copied) ? j.copied.length : null;
    if (copied === 0) return null;
    return { status: 'migrated', from: j.from || null, at: +j.at || null, by: j.by || null, copied };
  } catch (_) {}
  return null;
}
// POSIX permission bits (links followed), or null. The migration carries a
// user's `chmod 700 ~/.pulse` over to ~/.burnglass — the folder mode may be
// the ONLY thing keeping the plaintext Meshy key from other local users.
function modeBits(p) { try { return fs.statSync(p).mode & 0o777; } catch (_) { return null; } }
function copyModeBits(from, to) {
  if (process.platform === 'win32') return; // chmod there only flips read-only
  const m = modeBits(from);
  // Owner rwx is always kept (a home the server cannot write is no home);
  // group/other bits are copied verbatim — never wider than the source.
  if (m != null) { try { fs.chmodSync(to, m | 0o700); } catch (_) {} }
}
// Every per-home cache must forget what it read from the previous home.
function adoptHome(dir) {
  homeResolved = dir;
  historyCache = { sig: '', data: null };
  modesCache = { sig: '', bySession: {} };
  meshyStore = null;
  aapiStoreMemo = { sig: '', store: null, ver: aapiStoreMemo.ver + 1 };
  aapiEntriesMemo = { sig: '', entries: [], info: null };
  summaryMemo = { at: 0, payload: null };
  statuslineMemo = { at: 0, data: null };
  stripMemo = { at: 0, key: null, path: null };
  renameMarker = { loaded: false, value: null };
}
function migrateHome() {
  if (explicitHome()) { homeMigration = null; return; }
  const next = newHomePath(), legacy = legacyHomePath();
  sweepStaleMigrationStages();
  if (isDir(next)) { adoptHome(next); homeMigration = readMigrationMarker(next); scrubLegacyMeshyKeyIfCopied(); return; }
  if (!isPulseHome(legacy)) { adoptHome(next); homeMigration = null; return; } // absent, empty, or PulseAudio's
  const stage = path.join(os.homedir(), STAGE_PREFIX + process.pid + '-' + crypto.randomBytes(3).toString('hex'));
  const at = Date.now();
  const copied = [], skipped = [];
  try {
    // NOT recursive: must be a directory this call created. Private while it
    // fills (the umask can only remove bits); the legacy folder's own mode is
    // applied just before the publish. copyFileSync keeps each file's mode.
    fs.mkdirSync(stage, { mode: 0o700 });
    fs.writeFileSync(path.join(stage, STAGE_SENTINEL), JSON.stringify({ pid: process.pid, at }) + '\n');
    for (const f of MIGRATE_FILES) {
      const src = path.join(legacy, f);
      if (!isFileAt(src)) continue; // statSync follows a dotfile-synced symlink: its CONTENT is copied
      fs.copyFileSync(src, path.join(stage, f));
      copied.push(f);
    }
    for (const [d, re] of Object.entries(MIGRATE_DIRS)) {
      const srcDir = path.join(legacy, d);
      if (!isDir(srcDir)) continue;
      fs.mkdirSync(path.join(stage, d), { mode: 0o700 });
      for (const n of fs.readdirSync(srcDir)) {
        if (!re.test(n) || !isFileAt(path.join(srcDir, n))) continue;
        fs.copyFileSync(path.join(srcDir, n), path.join(stage, d, n));
        copied.push(d + '/' + n);
      }
      copyModeBits(srcDir, path.join(stage, d));
    }
    try {
      for (const n of fs.readdirSync(legacy)) {
        if (!MIGRATE_FILES.includes(n) && !Object.prototype.hasOwnProperty.call(MIGRATE_DIRS, n)) skipped.push(n);
      }
    } catch (_) {}
    fs.writeFileSync(path.join(stage, MIGRATION_MARKER), JSON.stringify(
      { from: legacy, at, by: PULSE_VERSION, copied, skipped }, null, 2) + '\n');
    copyModeBits(legacy, stage);
    // Anything already at the target that is not a folder (a stray FILE named
    // .burnglass, a dangling link) must stop the publish. On POSIX
    // rename(dir, file) fails with ENOTDIR by itself, but on Windows Node's
    // rename silently REPLACES an existing file with the folder — the user's
    // file would be deleted and the "never a half-switch" contract broken.
    // Throwing here takes the degraded path below: stage removed, ~/.pulse used.
    let blocker = null;
    try { blocker = fs.lstatSync(next); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    if (blocker && !blocker.isDirectory()) {
      throw Object.assign(new Error(next + ' already exists and is not a folder'), { code: 'EEXIST' });
    }
    renameWithRetry(stage, next);
    try { fs.unlinkSync(path.join(next, STAGE_SENTINEL)); } catch (_) {}
    adoptHome(next);
    if (copied.length) {
      homeMigration = { status: 'migrated', from: legacy, at, by: PULSE_VERSION, justNow: true, copied: copied.length };
      console.log('[nightglass] moved your settings and history: copied ' + copied.length + ' item(s) from ' +
        legacy + ' to ' + next + ' (the old folder is kept, untouched, as a backup)');
    } else {
      homeMigration = null; // nothing moved — never claim it did
      console.log('[nightglass] now using ' + next + ' (' + legacy + ' held no settings or history to copy; it is left untouched)');
    }
    scrubLegacyMeshyKeyIfCopied();
  } catch (e) {
    removeMigrationStage(stage);
    if (isDir(next)) { adoptHome(next); homeMigration = readMigrationMarker(next); return; } // a racing peer won
    adoptHome(legacy); // degraded: fully working on ~/.pulse, retried next start
    homeMigration = { status: 'failed', from: legacy, error: (e && e.message) || String(e) };
    console.warn('[nightglass] could not move ' + legacy + ' to ' + next + ' (' + homeMigration.error +
      ') — running from the old folder for now; retried on the next start.');
  }
}
// Strip the plaintext Meshy key out of the legacy config — the one compat
// write that edits a ~/.pulse file. onlyIf: remove it only when it equals
// that value (i.e. it was copied into the new home); omitted: remove it
// unconditionally (the user changed or cleared the key in v2).
function scrubLegacyMeshyKey(onlyIf) {
  const legacy = legacyCompatHome();
  if (!legacy) return false;
  const f = path.join(legacy, 'config.json');
  // A config.json linked to the live one (either direction) is not a backup:
  // "scrubbing" it would delete the user's ONLY copy of the key.
  if (sameEntry(f, configFilePath())) return false;
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return false; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || !j.meshyApiKey) return false;
  if (onlyIf !== undefined && j.meshyApiKey !== onlyIf) return false;
  delete j.meshyApiKey;
  const tmp = f + '.burnglass-tmp';
  const body = JSON.stringify(j, null, 2) + '\n';
  try {
    // tmp + rename keeps a crash from truncating the file — except for a
    // dotfile-synced SYMLINK, which a rename would replace with a plain file:
    // write through the link instead. The replacement keeps the original's
    // mode (a fresh file would get the umask default: 0600 -> 0644).
    let link = false;
    try { link = fs.lstatSync(f).isSymbolicLink(); } catch (_) {}
    if (link) fs.writeFileSync(f, body);
    else {
      const m = modeBits(f);
      fs.writeFileSync(tmp, body, m != null ? { mode: m } : undefined);
      if (m != null && process.platform !== 'win32') fs.chmodSync(tmp, m);
      fs.renameSync(tmp, f);
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    console.warn('[nightglass] could not remove the Meshy API key from ' + f + ': ' + e.message +
      ' — delete the "meshyApiKey" line there yourself.');
    return false;
  }
  console.log('[nightglass] removed the Meshy API key from the old ' + f + ' (it now lives only in ' + configFilePath() + ')');
  return true;
}
function scrubLegacyMeshyKeyIfCopied() {
  const k = readConfig().meshyApiKey;
  if (typeof k === 'string' && k) scrubLegacyMeshyKey(k);
}
// An old, still-running v1 tray relaunches ITS OWN script ($PSCommandPath =
// ~/.pulse/tray.ps1) the moment /api/statusline reports a new version. Keep
// an EXISTING legacy tray.ps1 current, or that relaunch re-runs the v1 script,
// sees the mismatch again, and respawns forever. Never creates the file.
function refreshLegacyTrayScript(port) {
  const legacy = legacyCompatHome();
  if (!legacy) return;
  const f = path.join(legacy, 'tray.ps1');
  if (!isFileAt(f)) return;
  const next = trayScript(port);
  try { if (fs.readFileSync(f, 'utf8') === next) return; } catch (_) {}
  try { fs.writeFileSync(f, next); } catch (_) {}
}

// RENAME NOTICE (Burnglass → Nightglass). The data folder keeps its Burnglass
// name, so nothing moves: the dashboard only says so once. On the first
// Nightglass start of a home that already holds Burnglass data (config.json
// or history/) and no marker, the port owner writes
// <home>/renamed-to-nightglass.json {from:'Burnglass', at, by}; a fresh home
// (or one a Pulse → home copy filled in THIS start — that user gets the Pulse
// notice instead) gets the same marker with fresh:true and shows nothing.
// payload.rename = {from, at} while a non-fresh marker is ≤ 14 days old.
// Never written when the live home IS ~/.pulse (degraded, pinned or linked —
// rule 3b): rename stays null there. Short-lived commands only READ it.
const RENAME_MARKER = 'renamed-to-' + BRAND_SLUG + '.json';
const RENAME_NOTICE_MS = 14 * 86400 * 1000;
let renameMarker = { loaded: false, value: null }; // value = {from, at, fresh}
function readRenameMarker(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, RENAME_MARKER), 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    const at = +j.at;
    if (!Number.isFinite(at) || at <= 0) return null;
    const from = FORMER_BRANDS.includes(j.from) ? j.from : FORMER_BRAND;
    return { from, at, fresh: j.fresh === true };
  } catch (_) { return null; }
}
function noteRename() {
  const home = appHome();
  renameMarker = { loaded: true, value: readRenameMarker(home) };
  if (renameMarker.value) return;
  if (sameEntry(home, legacyHomePath())) return; // never a new file in ~/.pulse
  const fresh = !!(homeMigration && homeMigration.justNow) ||
    !(isFileAt(path.join(home, 'config.json')) || isDir(path.join(home, 'history')));
  const rec = { from: FORMER_BRAND, at: Date.now(), by: PULSE_VERSION };
  if (fresh) rec.fresh = true;
  try {
    fs.mkdirSync(home, { recursive: true });
    // 'wx': a racing peer's marker wins (read back below).
    fs.writeFileSync(path.join(home, RENAME_MARKER), JSON.stringify(rec, null, 2) + '\n', { flag: 'wx' });
    renameMarker.value = { from: rec.from, at: rec.at, fresh };
    if (!fresh) console.log('[nightglass] ' + FORMER_BRAND + ' is now ' + BRAND + ' — same data folder (' + homeLabel() + '), nothing moved.');
  } catch (e) {
    renameMarker.value = readRenameMarker(home);
    if (!renameMarker.value && !(e && e.code === 'EEXIST')) {
      console.warn('[nightglass] could not write ' + RENAME_MARKER + ' (' + ((e && e.code) || errMsg(e)) + ') — the rename notice is skipped.');
    }
  }
}
function renameForPayload(now) {
  if (!renameMarker.loaded) renameMarker = { loaded: true, value: readRenameMarker(appHome()) };
  const m = renameMarker.value;
  if (!m || m.fresh) return null;
  const t = now || Date.now();
  if (t - m.at > RENAME_NOTICE_MS || m.at - t > 86400 * 1000) return null;
  return { from: m.from, at: m.at };
}

// Wrap a callback so multiple emission paths (stream error + end, request
// error + timeout) can never fire it twice — a double res.writeHead from a
// double callback would crash the whole server.
function once(fn) {
  let called = false;
  return function (...a) { if (called) return; called = true; return fn && fn(...a); };
}

// ---------------------------------------------------------------------------
// §5  COST MODEL  — the first of two areas that must be exactly right.
//
// Prices are Anthropic API list prices in US dollars per MILLION tokens.
// On a Pro/Max/Ultra subscription these are NOT a bill — they express relative
// usage. This is stated in the UI.
//
// Verified against Anthropic list pricing (platform.claude.com) — 2026-12-11.
// This object is the single source of truth: updating a price is a one-line
// edit here.
// ---------------------------------------------------------------------------
// DeepSeek rows (shared by aliases). No cache-write premium (cacheWriteMult 1:
// DeepSeek reports no write tokens; if it ever did they are plain input).
// Web search: the server-side Search & Fetch calls Claude Code (and Codex,
// DeepSeek Harness) trigger were free at launch (2026-10-17 notice), billed
// per call from 2026-10-31 16:00Z (= 11-01 00:00 Beijing) at the Search /
// Fetch endpoint rate, $0.75 per 1,000 each (5 CNY), and "no longer billed"
// from 2026-11-18 12:00 Beijing (04:00Z) — since then only the result tokens
// bill (api-docs.deepseek.com news261017 + quick_start/pricing). That closed
// window is DS_SEARCH_FEE_STEPS, keyed on the entry's own time. The fee is
// flat (timeOfDayPrice never halves webSearchPer1k). Only Claude Code's
// usage.server_tool_use.web_search_requests is priced: DeepSeek billed
// SUCCESSFUL calls while that field counts attempts (errored ones included —
// a slight over-count), fetch calls billed too but are not parsed (an
// under-count). Codex counts web_search_call search actions: those price
// through the DSO_* rows' webSearchPerCall (DSO_SEARCH_FEE_STEPS, the same
// window), never at OpenAI's per-call fee.
const DS_ROW = { cacheWriteMult: 1, webSearchPer1k: 0, tod: 'deepseek' };
// Order matters: priceStep takes the FIRST step whose window holds the entry,
// so the empty step keeps every earlier entry (not caught by an older price
// step) out of the fee step. Neither step restates a token rate, so entries
// in them keep the row's current prices. Appended LAST to every history.
const DS_SEARCH_FEE_STEPS = [
  { untilMs: Date.parse('2026-10-31T16:00:00Z') },                       // free launch period
  { untilMs: Date.parse('2026-11-18T04:00:00Z'), webSearchPer1k: 0.75 }, // per-call fee
];
// deepseek-flash: the V4.1-Flash price since 2026-09-10 04:00Z, served by the
// DeepSeek-V4.1-Flash-1017 checkpoint since 2026-10-17 ("pricing remain[s]
// unchanged").
const DS_FLASH = { ...DS_ROW, input: 0.30, output: 1.20, cacheReadMult: 0.02, history: DS_SEARCH_FEE_STEPS };
const DS_V4_FLASH_HISTORY = [
  { untilMs: Date.parse('2026-08-16T16:00:00Z'), input: 0.14, output: 0.28, cacheReadMult: 0.02, tod: null },
  { untilMs: Date.parse('2026-09-10T04:00:00Z'), input: 0.44, output: 1.32, cacheReadMult: 0.014 / 0.44 },
];
// The legacy v4-flash names are still accepted, but those models are retired:
// served by DeepSeek-V4.1-Flash-1017 at the Flash price.
const DS_V4_FLASH = { ...DS_FLASH, history: [...DS_V4_FLASH_HISTORY, ...DS_SEARCH_FEE_STEPS] };
// deepseek-v4-pro = the DeepSeek-V4-Pro-0813 checkpoint.
const DS_V4_PRO = { ...DS_ROW, input: 1.32, output: 3.96, cacheReadMult: 0.044 / 1.32,
  history: [{ untilMs: Date.parse('2026-08-16T16:00:00Z'), input: 0.435, output: 0.87, cacheReadMult: 0.003625 / 0.435, tod: null },
    ...DS_SEARCH_FEE_STEPS] };
const DS_LEGACY_CHAT = { ...DS_FLASH, history: [
  { untilMs: Date.parse('2026-04-24T00:00:00Z'), input: 0.28, output: 0.42, cacheReadMult: 0.1, tod: null },
  ...DS_V4_FLASH_HISTORY,
  ...DS_SEARCH_FEE_STEPS,
] };
// Moonshot Kimi rows: (input, cached input, output, 5m write, 1h write) in
// $/MTok, exactly as Kimi's price table lists them. A K3 cache write bills BY
// TTL — 5m at the input price, 1h at twice it — so cacheWriteMult is the
// [5m, 1h] pair (claudeWriteMults); a row without write prices (K2: implicit
// caching, no write charge listed) passes them as null = plain input.
const KIMI = (input, cached, output, w5m, w1h) => ({ input, output, cacheReadMult: cached / input,
  cacheWriteMult: w5m != null ? [w5m / input, w1h / input] : 1 });
// Z.ai GLM rows: (input, cached input, output) in $/MTok as Z.ai lists them.
// Z.ai caching is implicit: new content bills at the plain input price, hits
// at the published "Cached Input" price (about 0.14–0.20× input, NOT Claude's
// 0.10×), and cached-input storage is "Limited-time Free" — there is no
// cache-write charge, so a reported cache_creation token bills as plain input
// (GLM_ROW's cacheWriteMult 1, like DS_ROW). Whether Z.ai's Anthropic endpoint
// reports write tokens at all is unverified; either way this is the price.
const GLM_ROW = { cacheWriteMult: 1 };
const ZAI = (input, cached, output) => ({ ...GLM_ROW, input, output, cacheReadMult: cached / input });
const PRICING = {
  // model string : { input, output }  in $/MTok
  //
  // Current generation.
  // fastInput/fastOutput = the fast-mode premium (Claude Code's `/fast`, API
  // `speed: "fast"`), applied per-entry when the transcript records
  // usage.speed === 'fast'. Fast mode is offered on Fable/Mythos 5.2
  // ($16/$80), Opus 5.5 ($8/$40) and Opus 5 ($10/$50, research preview, beta
  // header). Opus 4.8's fast mode ($10/$50) ran 2026-05-28 -> 2026-11-30 and
  // was REMOVED (a 4.8 `speed: "fast"` request now errors), so no newer 4.8
  // fast entry can exist; the row stays so the earlier ones keep their
  // premium — never time-bound it. Opus 4.7's fast mode (from 2026-05-12) was
  // removed 2026-07-24 (the flag now errors) and Opus 4.6's (from 2026-02-07)
  // on 2026-06-29 (the flag now runs and bills standard). Neither carries a
  // fast row, so their pre-removal fast entries ($30/$150) price at standard
  // — an under-count the owner chose not to re-price (2026-12-11). Microsoft
  // Foundry gives fast mode its own `-fast` model ids (CLAUDE_FAST_IDS below).
  // Cache multipliers stack on top of the fast rate, which falls out of
  // pricing cache tokens off price.input (per the docs).
  // cacheReadMult = per-row cache-READ multiplier when a model departs from the
  // standard 0.10×: Fable/Mythos 5.1 + 5.2 bill cache reads at 0.025× ($0.25/M
  // and $0.20/M), Opus 5.5 and Sonnet 5.5 at 0.05× ($0.20/M and $0.10/M); the
  // Z.ai GLM and Kimi rows carry their provider's published cached-input ratio.
  // cacheWriteMult = a row-level write multiplier for BOTH TTLs (DeepSeek, GLM:
  // 1 = plain input), or a [5m, 1h] pair (Kimi K3: 1× / 2×).
  // longContext = prompt-length tiering (Haiku 5.5): a request whose prompt —
  // input + cache reads + cache writes — is OVER `over` tokens bills every
  // category at the higher input/output (cache rates scale off input).
  // Per-request, so applied per entry (claudePromptTokens).
  // Mythos = the Glasswing-only twins of Fable (same list price). Mythos
  // Preview (deprecated → Mythos 5) is priced per Anthropic's Project Glasswing
  // page: $25/$125 — its cache multipliers were never published (standard
  // 1.25×/2×/0.1× assumed). Explicit keys only: an unknown future mythos id
  // must still LOG rather than silently take a guessed rate.
  // Fable 5.2 / Mythos 5.2: $8/$40, 0.025× reads ($0.20/M), writes $10/$16
  // (the standard 1.25×/2×), fast mode $16/$80. Verified 2026-11-09 against
  // platform.claude.com pricing + fast-mode pages.
  'claude-fable-5-2':  { input: 8,  output: 40, cacheReadMult: 0.025, fastInput: 16, fastOutput: 80 },
  'claude-mythos-5-2': { input: 8,  output: 40, cacheReadMult: 0.025, fastInput: 16, fastOutput: 80 },
  'claude-fable-5-1':  { input: 10, output: 50, cacheReadMult: 0.025 },
  'claude-mythos-5-1': { input: 10, output: 50, cacheReadMult: 0.025 },
  'claude-fable-5':    { input: 10, output: 50 },
  'claude-mythos-5':   { input: 10, output: 50 },
  'claude-mythos-preview': { input: 25, output: 125 },
  // Opus 5.5 (2026-09-22; Claude Code's default Opus since 2.1.280). Cheaper
  // than Opus 5 at $4/$20, 0.05× cache reads, fast mode $8/$40. Verified
  // 2026-09-24 against platform.claude.com pricing + fast-mode pages.
  'claude-opus-5-5':   { input: 4,  output: 20, cacheReadMult: 0.05, fastInput: 8, fastOutput: 40 },
  'claude-opus-5':     { input: 5,  output: 25, fastInput: 10, fastOutput: 50 },
  'claude-opus-4-8':   { input: 5,  output: 25, fastInput: 10, fastOutput: 50 },
  'claude-opus-4-7':   { input: 5,  output: 25 },
  'claude-opus-4-6':   { input: 5,  output: 25 },
  'claude-opus-4-5':   { input: 5,  output: 25 },
  // Sonnet 5 launched at an "introductory" $2/$10 through 2026-08-31; on
  // 2026-08-10 Anthropic made that the permanent list price (the scheduled
  // $3/$15 step-up never happened), so the row is plain. priceFor still
  // honours intro* fields for any future time-limited launch price.
  // Sonnet 5.5 (2026-09-28; Claude Code's default Sonnet since 2.1.284): the
  // same prices as Sonnet 5 ($2/$10, writes $2.50 / $4), no fast mode, no
  // intro price. Cache reads launched at the standard 0.1× ($0.20/M); on
  // 2026-10-07 Anthropic halved them to 0.05× ($0.10/M), not retroactively —
  // hence the dated step. The announcement gives the day but no time, so the
  // step starts at 00:00 UTC (a few hours either way, reads only). Verified
  // 2026-11-09 against platform.claude.com pricing.
  'claude-sonnet-5-5': { input: 2,  output: 10, cacheReadMult: 0.05,
    history: [{ untilMs: Date.parse('2026-10-07T00:00:00Z'), cacheReadMult: 0.1 }] },
  'claude-sonnet-5':   { input: 2,  output: 10 },
  'claude-sonnet-4-6': { input: 3,  output: 15 },
  'claude-sonnet-4-5': { input: 3,  output: 15 },
  // Haiku 5.5: $0.10/$0.50 for prompts up to 100,000 tokens, $0.50/$2.50 over
  // (the threshold counts cache reads + writes too; each request on its own).
  // Standard cache multipliers on both tiers. Verified 2026-11-09.
  'claude-haiku-5-5':  { input: 0.1, output: 0.5, longContext: { over: 100000, input: 0.5, output: 2.5 } },
  'claude-haiku-4-5':  { input: 1,  output: 5 },

  // Older strings that still appear in real history
  'claude-opus-4-1':   { input: 15, output: 75 },
  'claude-opus-4-0':   { input: 15, output: 75 },
  'claude-sonnet-4-0': { input: 3,  output: 15 },
  // Retired Opus 4 / Sonnet 4 dated + alternate ids. No bare 'claude-opus-4'
  // key prefixes them (…-4-0/-4-1/-4-5 do not prefix a '-4-2025…' string), so
  // without explicit rows they fell to __default__ — Opus 4 history billed 5×
  // under. Explicit (not a bare prefix) so an unknown future 4.x id still logs.
  'claude-opus-4-20250514':   { input: 15, output: 75 },
  'claude-4-opus-20250514':   { input: 15, output: 75 },
  'claude-sonnet-4-20250514': { input: 3,  output: 15 },
  'claude-4-sonnet-20250514': { input: 3,  output: 15 },
  'claude-3-7-sonnet': { input: 3,  output: 15 },
  'claude-3-5-sonnet': { input: 3,  output: 15 },
  'claude-3-5-haiku':  { input: 0.8, output: 4 },
  'claude-3-opus':     { input: 15, output: 75 },
  'claude-3-haiku':    { input: 0.25, output: 1.25 },

  // Zhipu / Z.ai GLM — commonly used THROUGH Claude Code via Z.ai's
  // Anthropic-compatible endpoint (ANTHROPIC_BASE_URL=https://api.z.ai/api/
  // anthropic), so glm-* model ids land in ~/.claude and are priced here.
  // ZAI(input, cached, output): cache READS at Z.ai's own published cached
  // price, cache WRITES as plain input (see ZAI / GLM_ROW). Z.ai list prices
  // ($/MTok) verified 2026-12-11 against docs.z.ai/guides/overview/pricing
  // (built-in web search $0.01/use = the default $10/1k). glm-5-turbo is no
  // longer on that page: it keeps its 2026-07 price and the standard 0.10×
  // reads (unverified). glm-4-32b has no cached price ("-"): 0.10×. The page
  // gives no dates; GLM-5.3 shipped 2026-08-18, GLM-5.3-Flash 2026-08-26 and
  // GLM-5.4 2026-11-23 (API 2026-12-02 on BigModel), each at this price — a
  // reported 50%-off GLM-5.3-Flash launch fortnight has no Z.ai source, so it
  // is not modelled. Only glm-4.7-flash / glm-4.6v-flash / glm-4.5-flash are
  // free: from GLM-5.3 on the flash rows are PAID.
  // priceFor picks the LONGEST key that prefixes the model, so the specific
  // variants (…-air/-airx/-x/-flash/-flashx/-v) must each be listed or a longer
  // name would fall back to a shorter row — every -flash row needs its -flashx
  // sibling, or glm-5.3-flashx would inherit the flash price (and
  // glm-4.6v-flashx was billed $0 through glm-4.6v-flash before v2.5.0).
  'glm-5.4':              ZAI(1.4,  0.26,  4.4),
  'glm-5.3-flashx-legal': ZAI(0.37, 0.075, 1.25),
  'glm-5.3-flashx':       ZAI(0.37, 0.075, 1.25),
  'glm-5.3-flash':        ZAI(0.15, 0.03,  0.5),
  'glm-5.3':              ZAI(1.4,  0.26,  4.4),
  'glm-5.2':              ZAI(1.4,  0.26,  4.4),
  'glm-5.1':              ZAI(1.4,  0.26,  4.4),
  'glm-5-turbo':          { ...GLM_ROW, input: 1.2, output: 4.0 },
  'glm-5':                ZAI(1,    0.2,   3.2),
  'glm-4.7-flashx':       ZAI(0.07, 0.01,  0.4),
  'glm-4.7-flash':        { ...GLM_ROW, input: 0, output: 0 },
  'glm-4.7':              ZAI(0.6,  0.11,  2.2),
  'glm-4.6v-flashx':      ZAI(0.04, 0.004, 0.4),
  'glm-4.6v-flash':       { ...GLM_ROW, input: 0, output: 0 },
  'glm-4.6v':             ZAI(0.3,  0.05,  0.9),
  'glm-4.6':              ZAI(0.6,  0.11,  2.2),
  'glm-4.5v':             ZAI(0.6,  0.11,  1.8),
  'glm-4.5-airx':         ZAI(1.1,  0.22,  4.5),
  'glm-4.5-air':          ZAI(0.2,  0.03,  1.1),
  'glm-4.5-flash':        { ...GLM_ROW, input: 0, output: 0 },
  'glm-4.5-x':            ZAI(2.2,  0.45,  8.9),
  'glm-4.5':              ZAI(0.6,  0.11,  2.2),
  'glm-4-32b-0414-128k':  { ...GLM_ROW, input: 0.1, output: 0.1 }, // Z.ai's own model code
  'glm-4-32b':            { ...GLM_ROW, input: 0.1, output: 0.1 },

  // Moonshot Kimi — used THROUGH Claude Code via Kimi's Anthropic-compatible
  // endpoint (ANTHROPIC_BASE_URL=https://api.moonshot.ai/anthropic, Kimi's own
  // Claude Code guide). Its response `model` is "the model specified in the
  // request", which Claude Code sends without its "[1m]" marker, so kimi-*
  // ids land in ~/.claude like glm-*. That endpoint serves only the K3 series
  // and documents no server tools (no web-search count to price); the K2 rows
  // (retiring end of December 2026) price older transcripts, and a retired K2
  // id that is no longer on the price list (kimi-k2-0905-preview, …) falls to
  // the LOGGED default.
  // platform.kimi.ai list prices ($/MTok, pricing page dated 2026-11-12),
  // verified 2026-12-11. Kimi publishes no price history, so these apply to
  // every date. KIMI(input, cached, output[, 5m write, 1h write]): see KIMI.
  'kimi-k3.1-pro-highspeed': KIMI(4,    0.2,  20, 4, 8),
  'kimi-k3.1-pro':           KIMI(2,    0.2,  10, 2, 4),
  'kimi-k3':                 KIMI(3,    0.3,  15, 3, 6),
  'kimi-k2.7-code-highspeed': KIMI(1.9, 0.38, 8),
  'kimi-k2.7-code':          KIMI(0.95, 0.19, 4),
  'kimi-k2.6':               KIMI(0.95, 0.16, 4),

  // DeepSeek — used THROUGH Claude Code via DeepSeek's Anthropic-compatible
  // endpoint (ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic), so
  // deepseek-* ids land in ~/.claude like glm-* (Codex rows: PRICING_OPENAI).
  // Rows hold the PEAK list price; tod:'deepseek' halves every rate off-peak
  // (deepseekOffPeak, since 2026-08-16 16:00 UTC). Cache reads bill at the
  // row's own hit/miss ratio; DeepSeek has no cache-write charge and no
  // per-search fee since 2026-11-18 04:00Z ($0.75/1k from 2026-10-31 16:00Z
  // until then: DS_SEARCH_FEE_STEPS). Current prices verified 2026-12-11
  // (api-docs.deepseek.com/quick_start/pricing; deepseek-flash =
  // DeepSeek-V4.1-Flash-1017, deepseek-v4-pro = DeepSeek-V4-Pro-0813, both
  // unchanged since 2026-09-10); the older history steps come from third-party
  // price trackers (DeepSeek's docs keep no history), each `untilMs` an
  // EXCLUSIVE UTC instant.
  'deepseek-flash':               DS_FLASH,
  'deepseek-v4-flash':            DS_V4_FLASH,
  'deepseek-v4-flash-vision-exp': DS_V4_FLASH,
  'deepseek-v4-pro':              DS_V4_PRO,
  // Retired 2026-07-24 15:59 UTC (V3.2 until 2026-04-24, then served by
  // V4-Flash). DeepSeek's Anthropic endpoint maps claude-opus* names to
  // deepseek-v4-pro and other claude* names to deepseek-flash; any other
  // unsupported name, these two included, gets a 400 — so these rows only
  // price pre-retirement history.
  'deepseek-chat':                DS_LEGACY_CHAT,
  'deepseek-reasoner':            DS_LEGACY_CHAT,

  // Claude Code's placeholder for non-billable internal turns — free, and not
  // a real model. Priced at zero and hidden from the by-model breakdown.
  '<synthetic>':       { input: 0, output: 0 },

  // Fallback for unknown / new model strings. The string is logged once so it
  // can be added to this map.
  '__default__':       { input: 3, output: 15 },
};

// Models excluded from the by-model list (internal placeholders, no real cost).
const HIDDEN_MODELS = new Set(['<synthetic>']);

// Cache-token multipliers, applied against the model's INPUT price.
const CACHE_WRITE_5M_MULT = 1.25; // 5-minute TTL cache write
const CACHE_WRITE_1H_MULT = 2.00; // 1-hour TTL cache write
const CACHE_READ_MULT     = 0.10; // cache read

const WEB_SEARCH_PER_1K = 10; // $ per 1000 web_search requests

const HOUR_MS  = 3600 * 1000;
const BLOCK_MS = 5 * HOUR_MS; // rolling 5-hour usage window
const MINUTE_MS = 60 * 1000;

const _unknownModels = new Set();
function logUnknownModel(model, borrowedFrom) {
  if (model && !_unknownModels.has(model)) {
    _unknownModels.add(model);
    console.warn(borrowedFrom
      ? `[nightglass] unknown model "${model}" — priced as "${borrowedFrom}" (closest known row). Add it to PRICING.`
      : `[nightglass] unknown model "${model}" — using __default__ pricing. Add it to PRICING.`);
  }
}

// Local-time YYYY-MM-DD for an epoch-ms timestamp (used for the Sonnet-5
// intro-price date check and for day bucketing).
function localDateStr(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Resolve the {input, output} price for a model at a given entry timestamp,
// honouring any time-limited introductory price.
// Partner-cloud forms of a Claude id, as Claude Code logs them on Bedrock /
// Vertex: "[<region>.]anthropic.<id>[-v1[:0]]" and "<id>@YYYYMMDD". The region
// prefix is matched generically (global./us./eu./apac./jp., but also us-gov.
// on GovCloud and au. — AWS keeps adding them) so a new one can never silently
// drop an id onto the $3/$15 default. Reduced to the canonical id for the
// price lookup ONLY — the raw string stays the display model everywhere else.
// Microsoft Foundry gives fast mode its OWN model ids: a deployment of
// "<id>-fast" runs fast and the request sends no `speed` (platform.claude.com
// fast-mode page, Foundry table + footnote; Microsoft's Claude models page;
// verified 2026-12-11). Same model, billed at the base row's fast rate, so the
// id maps to that row here and normalize() infers speed:'fast' when the
// record has no usage.speed. Explicit keys only (a Map, so no inherited key
// can match): an undocumented "-fast" id (claude-opus-5-fast, a Sonnet one)
// must still LOG. Claude Code itself has no fast mode on Foundry, so these
// only appear when a -fast deployment is pinned as the model; a custom
// deployment name (team-opus-fast) is not recognisable and stays unknown.
const CLAUDE_FAST_IDS = new Map([
  ['claude-fable-5-2-fast',  'claude-fable-5-2'],
  ['claude-mythos-5-2-fast', 'claude-mythos-5-2'],
  ['claude-opus-5-5-fast',   'claude-opus-5-5'],
]);
const CLAUDE_PARTNER_PREFIX_RE = /^(?:([a-z]+(?:-[a-z]+)*)\.)?anthropic\./;
function canonicalClaudeModel(model) {
  if (!model) return model;
  const m = model
    .replace(CLAUDE_PARTNER_PREFIX_RE, '')
    .replace(/-v\d+(?::\d+)?$/, '')
    .replace(/@(\d{8})$/, '-$1');
  return CLAUDE_FAST_IDS.get(m) || m;
}
// Bedrock's REGIONAL endpoints cost 10% more than its global one on Claude
// 4.5 and later (platform.claude.com pricing "Regional and multi-region
// endpoint pricing for Claude 4.5 models and beyond" + the bedrock-runtime
// page: "The `global` prefix is the global endpoint. The other prefixes are
// regional endpoints", 10% premium "on Claude 4.5 and later models outside
// AWS GovCloud"; verified 2026-12-11). Only an EXPLICIT geography prefix
// (us./eu./apac./jp./au./… — Claude Code's own default on Bedrock is the
// region's prefix, e.g. us.anthropic.claude-opus-5-5) is recognisable:
// global. carries no premium, us-gov. is GovCloud (AWS sets those prices; not
// the documented 10%, so list price), and a bare "anthropic.<id>" (Mantle, or
// an in-region call) says nothing about the endpoint type — list price. Same
// for Vertex ("<id>@date" carries no region, so its multi-region/regional
// premium can't be seen). Claude Code records the model name message_start
// reports, and on Bedrock that is the CANONICAL name (a 2.1.220 transcript
// logged claude-sonnet-4-6 while it called eu.anthropic.claude-sonnet-4-6,
// anthropics/claude-code#82321), so in most Bedrock transcripts the prefix —
// and with it this premium — is simply not in the log; when it is, it names
// the endpoint that was called. Rows OLDER than the 4.5 generation never
// carry the premium.
const BEDROCK_REGIONAL_MULT = 1.1;
const CLAUDE_PRE_45_ROWS = new Set([
  'claude-opus-4-1', 'claude-opus-4-0', 'claude-sonnet-4-0',
  'claude-opus-4-20250514', 'claude-4-opus-20250514', 'claude-sonnet-4-20250514', 'claude-4-sonnet-20250514',
  'claude-3-7-sonnet', 'claude-3-5-sonnet', 'claude-3-5-haiku', 'claude-3-opus', 'claude-3-haiku',
]);
function bedrockRegionalPrefix(model) {
  const hit = typeof model === 'string' ? CLAUDE_PARTNER_PREFIX_RE.exec(model) : null;
  const geo = hit && hit[1];
  return geo && geo !== 'global' && geo !== 'us-gov' ? geo : '';
}
// Prompt length of one Claude-path entry as Anthropic's long-context tiering
// counts it: every input token, cached or not.
function claudePromptTokens(e) {
  return (e.inputTokens || 0) + (e.cacheRead || 0) + (e.cacheWrite5m || 0) + (e.cacheWrite1h || 0);
}
// promptTokens (optional) selects a row's `longContext` tier; callers without
// an entry (the list-price view) get the base tier.
function priceFor(model, ts, speed, listPrice, promptTokens) {
  let m = canonicalClaudeModel(model);
  // Z.ai names its models in display case ("GLM-5.3-Flash" in its Claude Code
  // guide's default mapping): an id that arrives that way must not drop to the
  // $3/$15 default. Lowercased for the lookup only; no GLM / Kimi row differs
  // from another by case.
  if (m && /^(?:glm|kimi)-/i.test(m)) m = m.toLowerCase();
  let p = PRICING[m];
  let rowKey = p ? m : ''; // the PRICING key that priced it (the 4.5+ test below)
  if (!p && m) {
    // Dated / suffixed variants (e.g. claude-haiku-4-5-20251001) price as their
    // base model: longest PRICING key that prefixes the model string wins. A
    // key never matches part-way through a NUMBER: every date stamp starts
    // with "2", so without that rule claude-fable-5-2 would capture a dated
    // Fable 5 id (claude-fable-5-20260615, e.g. Vertex's claude-fable-5@…) and
    // bill it at Fable 5.2's rate — and likewise claude-opus-4-1 a "-4-10".
    let best = '';
    for (const key of Object.keys(PRICING)) {
      if (key === '__default__' || !m.startsWith(key) || key.length <= best.length) continue;
      if (/\d/.test(key[key.length - 1]) && /\d/.test(m[key.length] || '')) continue;
      best = key;
    }
    if (best) { p = PRICING[best]; rowKey = best; }
    // A claude-* id whose remainder is not a date stamp (or "-latest") is a
    // model Pulse has NO row for — typically a point release (a future
    // claude-sonnet-5-6 would land on claude-sonnet-5). Keep the parent's rate as the closest
    // estimate, but say so: claude-opus-5-5 sat silently on Opus 5's $5/$25
    // (vs its real $4/$20) until this was made visible. The same for glm-* and
    // kimi-*: glm-5.3 / glm-5.4 sat silently on glm-5's $1/$3.20 and
    // glm-5.3-flash 6× too high there. (deepseek-* needs no such rule: its
    // endpoint answers an unlisted non-claude name with a 400.)
    if (best && /^(?:claude|glm|kimi)-/.test(best) && !/^(?:-v\d+)?-(?:\d{8}|latest)$/.test(m.slice(best.length))) {
      logUnknownModel(model, best);
    }
  }
  if (!p) {
    logUnknownModel(model);
    p = PRICING.__default__;
  }
  // The price in force at the entry's own time (dated `history` steps), then
  // DeepSeek's off-peak half price — skipped for the list-price view.
  p = priceStep(p, ts);
  if (!listPrice) p = timeOfDayPrice(p, ts);
  // Cache reads bill at the ROW's multiplier when it has one (Fable/Mythos 5.1
  // = 0.025×), else the standard 0.10× — carried on the resolved price so every
  // cost path (cost, standard baseline, cache economics) agrees. Same for a
  // row-level cache-write multiplier (DeepSeek, Z.ai GLM: 1 = no write
  // premium; Kimi K3: the [5m, 1h] pair) and web-search fee (DeepSeek: none,
  // except its dated 2026-10-31 → 11-18 window).
  const cacheReadMult = p.cacheReadMult != null ? p.cacheReadMult : CACHE_READ_MULT;
  const cacheWriteMult = p.cacheWriteMult != null ? p.cacheWriteMult : null;
  const webSearchPer1k = p.webSearchPer1k != null ? p.webSearchPer1k : WEB_SEARCH_PER_1K;
  // Bedrock regional endpoint (see bedrockRegionalPrefix): 1.1× on every token
  // category of a 4.5+ row, carried on the resolved price like the multipliers
  // above so cost, the standard baseline and cache economics all apply it.
  // Never on the list-price view (it passes bare PRICING keys anyway).
  const regionMult = !listPrice && rowKey.startsWith('claude-') && !CLAUDE_PRE_45_ROWS.has(rowKey) &&
    bedrockRegionalPrefix(model) ? BEDROCK_REGIONAL_MULT : 1;
  // Fast mode is a per-request premium, so it wins over the (model-level)
  // introductory price — no current model carries both. Fast pricing applies
  // across the full context window, so it also wins over a long-context tier.
  if (speed === 'fast' && p.fastInput != null) {
    return { input: p.fastInput, output: p.fastOutput, cacheReadMult, cacheWriteMult, webSearchPer1k, regionMult };
  }
  if (p.longContext && promptTokens > p.longContext.over) {
    return { input: p.longContext.input, output: p.longContext.output, cacheReadMult, cacheWriteMult, webSearchPer1k, regionMult };
  }
  if (p.introUntil && localDateStr(ts) <= p.introUntil) {
    return { input: p.introInput, output: p.introOutput, cacheReadMult, cacheWriteMult, webSearchPer1k, regionMult };
  }
  return { input: p.input, output: p.output, cacheReadMult, cacheWriteMult, webSearchPer1k, regionMult };
}

// Token-category cost on the Claude path at a resolved price row. Cache reads
// use the row's multiplier. `usage.inference_geo === "us"` (US-only inference,
// 4.6+ models) bills EVERY token category at 1.1× — the surcharge applies to
// the token terms only, never to per-call server tools (web search). The
// Bedrock regional premium (price.regionMult) works the same way; the two
// never meet in practice (inference_geo is a first-party / Anthropic-operated
// parameter, Bedrock prices its regions itself), so they simply multiply.
const INFERENCE_GEO_US_MULT = 1.1;
// [5m, 1h] cache-write multipliers: a row's pair (Kimi K3 prices the TTLs
// apart), a row's single multiplier for both, else Anthropic's 1.25× / 2×.
function claudeWriteMults(price) {
  const w = price.cacheWriteMult;
  if (Array.isArray(w)) return w;
  return w != null ? [w, w] : [CACHE_WRITE_5M_MULT, CACHE_WRITE_1H_MULT];
}
// Combined per-entry surcharge on the token terms (inference_geo × region).
function claudeTokenMult(e, price) {
  return (e.geoUs ? INFERENCE_GEO_US_MULT : 1) * (price.regionMult || 1);
}
function claudeTokenCost(e, price) {
  const [w5, w1] = claudeWriteMults(price);
  const tokens =
    (e.inputTokens  / 1e6) * price.input +
    (e.outputTokens / 1e6) * price.output +
    (e.cacheWrite5m / 1e6) * price.input * w5 +
    (e.cacheWrite1h / 1e6) * price.input * w1 +
    (e.cacheRead    / 1e6) * price.input * price.cacheReadMult;
  return tokens * claudeTokenMult(e, price);
}

// §5 per-entry cost. Cache-creation tokens without a TTL breakdown are treated
// as 5-minute writes (×1.25) — documented assumption, handled at normalize().
function costForEntry(e) {
  if (e.provider === 'openai') {
    const p = priceForOpenAI(e.model, e.ts);
    return openaiTokenCost(e, p, e.speed) + openaiSearchCost(e, p);
  }
  if (e.provider === 'google') {
    const p = googlePriceForEntry(e);
    // Cached input = the row's own cachedInput (5% on Gemini 4), else ~10% of
    // the input rate. Gemini 4 cache WRITES (1.25x from 2027-01-12) are in no
    // log, so they bill as plain input — see the GOOGLE / GEMINI PRICING banner.
    const cachedPrice = p.cachedInput != null ? p.cachedInput : p.input * GOOGLE_CACHE_READ_MULT;
    return (
      (e.inputTokens  / 1e6) * p.input +
      (e.outputTokens / 1e6) * p.output +
      (e.cacheRead    / 1e6) * cachedPrice
    );
  }
  const price = priceFor(e.model, e.ts, e.speed, false, claudePromptTokens(e));
  return claudeTokenCost(e, price) + (e.webSearches / 1000) * price.webSearchPer1k;
}

// What prompt caching actually bought on ONE entry, at that entry's own price
// row (fast mode and intro prices included — never a single global rate):
//   saved        cache reads at the FULL input price minus what they really cost
//   writePremium the surcharge paid to CREATE cache entries (5m +0.25x input,
//                1h +1.0x input) — the other half of the trade.
// Netting the two is what makes "caching saved you $X" honest; a session that
// writes more cache than it reads back is genuinely a loss, and must show as one.
function cacheEconomicsForEntry(e) {
  const read = e.cacheRead || 0;
  // Entries whose cost came from the agent's OWN ledger (Cline/Roo record a real
  // per-request `cost`, which we display verbatim) must not be re-priced here:
  // their model id is frequently the literal 'unknown', which falls to
  // __default__ and would invent a "saved" figure with no relationship to the
  // cost shown beside it. No price row we trust ⇒ no savings claim.
  if (e.costFromSource) return { read: 0, saved: 0, writePremium: 0 };
  if (e.provider === 'openai' || e.provider === 'google') {
    const p = e.provider === 'openai' ? priceForOpenAI(e.model, e.ts) : googlePriceForEntry(e);
    const mult = e.provider === 'openai' ? OPENAI_CACHE_READ_MULT : GOOGLE_CACHE_READ_MULT;
    const cached = p.cachedInput != null ? p.cachedInput : p.input * mult;
    // The long-context tier scales the input AND cached rates alike, so the
    // read saving scales with it (openaiTokenCost applies the same test; a
    // Google row arrives with its tier already applied by googlePriceForEntry).
    const isOpenAI = e.provider === 'openai';
    const im = isOpenAI && openaiLongContext(e, p) ? OPENAI_LONG_CTX_INPUT_MULT : 1;
    // Fast / Ultrafast scale every rate, so the read saving and write premium
    // scale too.
    const fm = isOpenAI ? openaiSpeedMult(e, p, e.speed) : 1;
    // Only OpenAI rows with a PUBLISHED cache-write price (cacheWriteMult)
    // carry a write premium. Google rows contribute 0: Gemini 4 bills its
    // implicit cache writes at 1.25x input from 2027-01-12, but no log reports
    // a write count, so those writes price as plain input (a known under-count,
    // never inferred from uncached input — see the GOOGLE / GEMINI banner).
    const wp = isOpenAI && p.cacheWriteMult
      ? (e.cacheWrite5m / 1e6) * p.input * (p.cacheWriteMult - 1) * im * fm : 0;
    // read is reported only when the input price is non-zero: a free row saves
    // nothing, and counting its reads would pad the "off N cached read tokens"
    // denominator with tokens that contributed $0 of the savings above it.
    return { read: p.input > 0 ? read : 0, saved: (read / 1e6) * (p.input - cached) * im * fm, writePremium: wp };
  }
  const price = priceFor(e.model, e.ts, e.speed, false, claudePromptTokens(e));
  const geo = claudeTokenMult(e, price); // the surcharges scale savings and premiums alike
  const [w5, w1] = claudeWriteMults(price);
  return {
    // Same zero-price rule as above — covers "<synthetic>" and the free GLM-4.x
    // flash rows (glm-4.7-flash / glm-4.6v-flash / glm-4.5-flash), whose reads
    // are real tokens but worth nothing saved.
    read: price.input > 0 ? read : 0,
    saved: (read / 1e6) * price.input * (1 - price.cacheReadMult) * geo,
    writePremium: ((e.cacheWrite5m / 1e6) * price.input * (w5 - 1)
                 + (e.cacheWrite1h / 1e6) * price.input * (w1 - 1)) * geo,
  };
}

// costForEntry with the fast-mode premium taken back out — the baseline the
// "what fast mode cost you extra" figure is measured against. Two providers
// carry speed === 'fast': Anthropic (usage.speed) and OpenAI Codex (the
// rollout's REQUESTED service_tier "priority" / "ultrafast", counted fast only
// on a row with that multiplier — codexSpeedFor); each prices through its own
// table, forced to standard.
function standardCostForEntry(e) {
  if (e.provider === 'openai') {
    const p = priceForOpenAI(e.model, e.ts);
    return openaiTokenCost(e, p, 'standard') + openaiSearchCost(e, p);
  }
  const price = priceFor(e.model, e.ts, 'standard', false, claudePromptTokens(e));
  return claudeTokenCost(e, price) + (e.webSearches / 1000) * price.webSearchPer1k;
}

// ---------------------------------------------------------------------------
// OPENAI / CODEX PRICING
// $/MTok at OpenAI API list prices (developers.openai.com/api/docs/pricing).
// On a ChatGPT Plus/Pro subscription these are relative-usage estimates,
// exactly like the Claude table above. Cached input bills at ~10% of the input
// price for the gpt-5 family (5% on GPT-6.1 / 6.2 / 6.3); output prices
// include reasoning tokens.
// ---------------------------------------------------------------------------
// Each row: { input, output, cachedInput } in $/MTok. cachedInput is the
// published cached-input rate for that model (it is NOT a fixed fraction of
// input across the lineup: 5% for GPT-6.1 / 6.2 / 6.3, 10% for the gpt-5
// family and GPT-6, 25% for o3/o4-mini/gpt-4.1, 50% for gpt-4o/o3-mini; models
// without cache discounts bill cached at full input price). Rows without
// cachedInput default to 10% of input.
//   longContext: true — the model has a >272K-input tier: a request whose
//   prompt (uncached + cached input) exceeds OPENAI_LONG_CONTEXT_TOKENS bills
//   the WHOLE request at 2× input/cached and 1.5× output (every such model
//   publishes exactly those multiples). Applied per entry in openaiTokenCost.
//   history: [{ until, ...price }] — OLDER prices, each in force through its
//   `until` (inclusive, entry-local date); an entry dated before a price cut
//   keeps the rate it was actually billed at (priceStep). Ascending by until.
//   A step may restate only the fields that differed (the GPT-6.2 Ultrafast
//   promo step sets just ultrafastMult) — priceStep spreads it over the row.
//   fastMult — the row's published Fast-mode (service_tier "priority"; OpenAI
//   renamed Priority processing to "Fast" on 2026-07-30) multiplier on EVERY
//   rate. Not uniform: 2× for the GPT-6.3 / 6.2 / 6.1 / 6 / 5.6 families, the
//   Healthcare configs, 5.4, 5.3-codex, 5.2, 5.1, 5; 2.5× for gpt-5.5; 1.8×
//   gpt-5-mini; 1.75× gpt-4.1 / 4.1-mini; 1.7× gpt-4o; 5/3× gpt-4o-mini. No
//   fastMult = no published Fast price (a "fast" entry then prices at standard).
//   ultrafastMult — the published Ultrafast multiplier (service_tier
//   "ultrafast"): 6× every rate on GPT-6 Astra (2026-09-29) and GPT-6.1 Sol
//   (2026-10-08). GPT-6.2 Astra/Sol (2026-11-17) carry the 6× list rate plus a
//   dated step at the 3× launch promotion through 2027-02-28 Pacific time. An
//   ultrafast entry on a row without one prices standard, like fast without
//   fastMult (GPT-6.3 Astra, 6.1 Terra, 6 Sol/Luna/Cyber have no Ultrafast).
//   cacheWriteMult — rows with a PUBLISHED cache-write price (1.25× input for
//   the 30-minute write: GPT-6.3 Astra, GPT-6.2 Astra/Sol, GPT-6.1 Sol/Terra,
//   GPT-6 Astra/Sol/Luna/Cyber, the 5.6 family, 5.6-cyber, the GPT-6.2
//   Law/Healthcare configs, GPT-6 Rosalind). Without it, cache-write tokens
//   bill as plain input (older models have no surcharge). OpenAI also sells a
//   12-hour cache write at 2.5× input (2026-10-20); a rollout doesn't say which
//   retention a write used, so every write bills at the 30-minute rate.
//   history steps may use `untilMs` (an EXCLUSIVE UTC instant) instead of
//   `until` — for providers that change prices mid-day (DeepSeek), and for a
//   change OpenAI dates in Pacific time (the GPT-6.2 Ultrafast promo end).
//   tod: 'deepseek' — half price off-peak (timeOfDayPrice).
// Verified 2026-09-06, rows added/extended 2026-09-24 and 2026-09-29, and
// re-verified 2026-12-11 against the developers.openai.com pricing page
// (Standard / Fast / Ultrafast / Specialized tables), the model pages, the API
// changelog and the deprecations page. Not modelled: Batch, Flex, the
// regional-processing uplift, the 12-hour cache write, the Responses-API
// background completion windows (beta 2026-11-17: 2 h = −30%, 8 h = −40% on
// GPT-6.2 Astra/Sol, GPT-6.1 Terra, GPT-6 Luna), and Codex's rule that GPT-6.1
// Sol usage drawn from a SUBSCRIPTION has no long-context surcharge —
// Nightglass prices every row at API list, so a >272K 6.1 Sol turn still
// shows 2×/1.5×.
const GPT56_SOL = {
  // List price $5/$30 (cached $0.50). OpenAI ran a $4/$20 (cached $0.40)
  // promotion from 2026-08-21 (API changelog: "at least through November 21,
  // 2026"); its rate card later said only that the promotion "has now ended",
  // and the pricing + model pages list $5/$30 again (re-verified 2026-12-11).
  // OpenAI never published the exact last promo day: the 2026-11-30 end below
  // rests on third-party trackers quoting OpenAI's pricing page ("available
  // until November 30, 2026"), so entries from 2026-12-01 bill $5/$30. Both
  // steps stay — without the first, pre-promo entries would fall into the $4
  // step.
  input: 5, output: 30, cachedInput: 0.5, longContext: true, fastMult: 2, cacheWriteMult: 1.25,
  history: [
    { until: '2026-08-20', input: 5, output: 30, cachedInput: 0.5 },
    { until: '2026-11-30', input: 4, output: 20, cachedInput: 0.4 },
  ],
};
// GPT-5.5 Cyber (Trusted Access / Daybreak): its API id is
// "gpt-5.5-cyber-preview" (pricing page). No cache-write or long-context
// price and no Fast row are published. Deprecated 2026-11-05, shuts down
// 2027-02-01. The bare "gpt-5.5-cyber" key stays for history (same object).
const GPT55_CYBER = { input: 12.5, output: 75, cachedInput: 1.25 };
// GPT-6.2 Ultrafast: 3× the Standard rate "through February 28, 2027", 6×
// "starting March 1, 2027 (Pacific time)" = 2027-03-01 00:00 PST = 08:00Z
// (US daylight time starts 2027-03-14). The rows hold the 6× list rate; this
// EXCLUSIVE untilMs step is the promo. Re-check 2027-03-01.
const GPT62_ULTRAFAST_PROMO = { untilMs: Date.parse('2027-03-01T08:00:00Z'), ultrafastMult: 3 };
// DeepSeek through Codex (a `model_provider` with wire_api "responses",
// Codex ≥ 0.144): same prices as the Claude-path rows, OpenAI row shape.
// Web search: Codex counts DeepSeek's server-side web_search_call items like
// OpenAI's, but DeepSeek never charged OpenAI's per-call fee — these rows
// carry their own webSearchPerCall (openaiSearchCost): $0, except the $0.75
// per 1,000 window of DS_SEARCH_FEE_STEPS (same instants, same order rule:
// appended LAST to every history).
const DSO_SEARCH_FEE_STEPS = [
  { untilMs: Date.parse('2026-10-31T16:00:00Z') },                                // free launch period
  { untilMs: Date.parse('2026-11-18T04:00:00Z'), webSearchPerCall: 0.75 / 1000 }, // per-call fee
];
const DSO_FLASH = { input: 0.30, output: 1.20, cachedInput: 0.006, tod: 'deepseek', webSearchPerCall: 0,
  history: DSO_SEARCH_FEE_STEPS };
const DSO_V4_FLASH = { ...DSO_FLASH, history: [
  { untilMs: Date.parse('2026-08-16T16:00:00Z'), input: 0.14, output: 0.28, cachedInput: 0.0028, tod: null },
  { untilMs: Date.parse('2026-09-10T04:00:00Z'), input: 0.44, output: 1.32, cachedInput: 0.014 },
  ...DSO_SEARCH_FEE_STEPS,
] };
const PRICING_OPENAI = {
  // GPT-6.3 Astra (API changelog 2026-12-11). GPT-6.2 Astra's Standard rates:
  // cached 5%, 30-minute write $10 (1.25×), >272K tier $16/$60, Fast 2×. Its
  // model page says it does NOT support Ultrafast, so no ultrafastMult. On
  // Codex's main-branch catalog (top priority) but in no release yet (0.177.1).
  'gpt-6.3-astra':      { input: 8,    output: 40,  cachedInput: 0.4, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  // GPT-6.2 Astra + Sol (2026-11-17). Sol is Codex's default catalog selection
  // since CLI 0.171.0 (2026-11-20); both catalog entries have no default
  // service tier, so new sessions run Standard. Cached input 5%, 30-minute
  // write 1.25×, >272K tier, Fast 2×. Ultrafast = 6× list with the 3× launch
  // promo as a dated step (GPT62_ULTRAFAST_PROMO).
  'gpt-6.2-astra':      { input: 8,    output: 40,  cachedInput: 0.4, longContext: true, fastMult: 2, ultrafastMult: 6, cacheWriteMult: 1.25,
                          history: [GPT62_ULTRAFAST_PROMO] },
  'gpt-6.2-sol':        { input: 2,    output: 10,  cachedInput: 0.1, longContext: true, fastMult: 2, ultrafastMult: 6, cacheWriteMult: 1.25,
                          history: [GPT62_ULTRAFAST_PROMO] },
  // GPT-6.1 Sol (2026-09-29) — Codex's bundled default from 0.159.1 until CLI
  // 0.171.0 made GPT-6.2 Sol the default. Cached input is 5% of input (not
  // the family's 10%). Like 6.2 and 6.1 Terra (unlike GPT-6 Sol/Luna) its
  // catalog entry has no default service tier, so new sessions run Standard.
  // Ultrafast (Responses API, 2026-10-08) = 6× every Standard rate; no step —
  // the tier didn't exist for it before.
  'gpt-6.1-sol':        { input: 2,    output: 10,  cachedInput: 0.1, longContext: true, fastMult: 2, ultrafastMult: 6, cacheWriteMult: 1.25 },
  // GPT-6.1 Terra (2026-10-26). Cached 5%, 30-minute write 1.25×, >272K tier,
  // Fast 2×; no Ultrafast price is published.
  'gpt-6.1-terra':      { input: 1,    output: 5,   cachedInput: 0.05, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  // GPT-6 Astra (2026-09-03) — Codex's bundled default from 0.153.4
  // (2026-09-04) until 0.159.1. "-wm" is Codex's undocumented daybreak variant
  // of the same model (codex-rs daybreak.rs maps both ids to Astra) — priced
  // identically. Ultrafast (2026-09-29) = 6× every Standard rate.
  'gpt-6-astra':        { input: 10,   output: 50,  cachedInput: 1, longContext: true, fastMult: 2, ultrafastMult: 6, cacheWriteMult: 1.25 },
  'gpt-6-astra-wm':     { input: 10,   output: 50,  cachedInput: 1, longContext: true, fastMult: 2, ultrafastMult: 6, cacheWriteMult: 1.25 },
  // GPT-6 Sol + Luna (2026-09-22; in Codex's catalog since 0.156). Codex's
  // TUI runs BOTH on Fast (service_tier "priority") by default — the rollout
  // records the selected tier, see parseCodexFile.
  'gpt-6-sol':          { input: 2,    output: 10,  cachedInput: 0.2, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  'gpt-6-luna':         { input: 0.1,  output: 0.5, cachedInput: 0.01, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  // GPT-5.6 family (GA 2026-07-09). Terra and Luna were cut 2026-07-30 (−20% /
  // −80%); Sol ran a $4/$20 promotion 2026-08-21..2026-11-30 (GPT56_SOL).
  // Bare "gpt-5.6" is an OFFICIAL alias for Sol (model page, API changelog,
  // models overview) — same row object. Codex dropped 5.6 Sol and Terra from
  // its picker for most users on 2026-12-02 and, from 2026-12-23, switches an
  // affected thread at its next message (Sol → GPT-6.2 Sol, Terra → GPT-6.1
  // Terra). The rows stay for history.
  'gpt-5.6-sol':        GPT56_SOL,
  'gpt-5.6':            GPT56_SOL,
  'gpt-5.6-terra':      { input: 2,    output: 12,  cachedInput: 0.2, longContext: true, fastMult: 2, cacheWriteMult: 1.25,
                          history: [{ until: '2026-07-29', input: 2.5, output: 15, cachedInput: 0.25 }] },
  'gpt-5.6-luna':       { input: 0.2,  output: 1.2, cachedInput: 0.02, longContext: true, fastMult: 2, cacheWriteMult: 1.25,
                          history: [{ until: '2026-07-29', input: 1, output: 6, cachedInput: 0.1 }] },
  // Specialized models (pricing page "Specialized models" table).
  // GPT-6 Cyber (2026-11-05; Daybreak Red with per-model approval; API +
  // Codex). 1.05M window / 922K max input, so it HAS the >272K tier ($40/$150,
  // cached $4); 30-minute write $25 (1.25×). Fast and Ultrafast are not
  // supported.
  'gpt-6-cyber':        { input: 20,   output: 100, cachedInput: 2, longContext: true, cacheWriteMult: 1.25 },
  // Cyber (Daybreak Red, separately provisioned; Responses API only; 400K
  // window with a 272K max input, so no long-context tier; no fast mode).
  'gpt-5.6-cyber':      { input: 12.5, output: 75,  cachedInput: 1.25, cacheWriteMult: 1.25 },
  // Daybreak aliases (2026-08-07) — follow the underlying model's price; they
  // point at 5.6-sol / 5.6-cyber today (Blue shares Sol's DATED row object).
  // Both are marked Deprecated (no shutdown date yet).
  'gpt-daybreak-blue-latest': GPT56_SOL,
  'gpt-daybreak-red-latest':  { input: 12.5, output: 75, cachedInput: 1.25, cacheWriteMult: 1.25 },
  'gpt-5.5-cyber-preview': GPT55_CYBER,
  'gpt-5.5-cyber':      GPT55_CYBER,
  // Law / Healthcare configurations and GPT-6 Rosalind (life sciences,
  // 2026-10-30, trusted access). PROMOTIONAL prices "available at least
  // through December 31, 2026" with no list price published, so they stay at
  // these rates until OpenAI publishes one — re-check 2027-01-01 and add a
  // dated step if they rise. Healthcare (Responses API, 2026-11-24) has a Fast
  // table at 2×; Law ("Standard mode only") and Rosalind have none. Only the
  // GPT-6.2 / GPT-6.3 Astra / GPT-6.1 Terra / GPT-6 Luna configs and Rosalind
  // publish a cache-write price (30 min = 1.25×); the GPT-6 Astra and GPT-6.1
  // Sol configs list none, so their writes bill as plain input. The GPT-6.3
  // Astra, 6.1 Terra and 6 Luna configs arrived 2026-12-11 at their base
  // models' rates, in the same promo group. None has Ultrafast. FedRAMP
  // (+10% on Rosalind) is not modelled, like the regional uplift. Deliberately NOT sharing the base
  // rows' objects: those carry Ultrafast / write multipliers these lack.
  'gpt-6.2-astra-law':        { input: 8,  output: 40, cachedInput: 0.4, longContext: true, cacheWriteMult: 1.25 },
  'gpt-6.2-astra-healthcare': { input: 8,  output: 40, cachedInput: 0.4, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  'gpt-6.2-sol-healthcare':   { input: 2,  output: 10, cachedInput: 0.1, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  'gpt-6-astra-law':          { input: 10, output: 50, cachedInput: 1,   longContext: true },
  'gpt-6-astra-healthcare':   { input: 10, output: 50, cachedInput: 1,   longContext: true, fastMult: 2 },
  'gpt-6.1-sol-healthcare':   { input: 2,  output: 10, cachedInput: 0.1, longContext: true, fastMult: 2 },
  'gpt-6-rosalind':           { input: 10, output: 50, cachedInput: 1,   longContext: true, cacheWriteMult: 1.25 },
  'gpt-6.3-astra-healthcare': { input: 8,  output: 40, cachedInput: 0.4,  longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  'gpt-6.1-terra-healthcare': { input: 1,  output: 5,  cachedInput: 0.05, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  'gpt-6-luna-healthcare':    { input: 0.1, output: 0.5, cachedInput: 0.01, longContext: true, fastMult: 2, cacheWriteMult: 1.25 },
  // GPT-Rosalind Research (GA 2026-09-08, billed from 2026-10-05) and
  // Discovery (trusted access): $5/$25, cached $0.50 — NOT in the promo note,
  // no long-context tier, no Fast, no write price.
  'gpt-rosalind-research':    { input: 5,  output: 25, cachedInput: 0.5 },
  'gpt-rosalind-discovery':   { input: 5,  output: 25, cachedInput: 0.5 },
  // Pro rows: the pricing page lists a >272K tier for 5.5-pro and 5.4-pro
  // ($60/$270, no cached discount at either length — cached bills at input,
  // ×2 there too); 5.2-pro and 5-pro have none.
  'gpt-5.5-pro':        { input: 30,   output: 180, cachedInput: 30, longContext: true },
  'gpt-5.5':            { input: 5,    output: 30,  cachedInput: 0.5, longContext: true, fastMult: 2.5 },
  // gpt-5.4 / -mini retired from Codex (ChatGPT sign-in) 2026-08-31 → terra /
  // luna and left Codex's bundled catalog in 0.158.0; still on the API, prices
  // unchanged.
  'gpt-5.4-mini':       { input: 0.75, output: 4.5, cachedInput: 0.075, fastMult: 2 },
  'gpt-5.4-nano':       { input: 0.2,  output: 1.25, cachedInput: 0.02 },
  'gpt-5.4-pro':        { input: 30,   output: 180, cachedInput: 30, longContext: true },
  'gpt-5.4':            { input: 2.5,  output: 15,  cachedInput: 0.25, longContext: true, fastMult: 2 },
  'gpt-5.3-codex':      { input: 1.75, output: 14,  cachedInput: 0.175, fastMult: 2 },
  'gpt-5.2-pro':        { input: 21,   output: 168, cachedInput: 21 },
  'gpt-5.2-codex':      { input: 1.75, output: 14,  cachedInput: 0.175 },
  'gpt-5.2':            { input: 1.75, output: 14,  cachedInput: 0.175, fastMult: 2 },
  // Codex's sandbox auto-reviewer: runs GPT-5.4 (low reasoning), which has no
  // published row of its own — priced at gpt-5.4 rates.
  'codex-auto-review':  { input: 2.5,  output: 15,  cachedInput: 0.25, fastMult: 2 },
  'gpt-5.1-codex-mini': { input: 0.25, output: 2,   cachedInput: 0.025 },
  'gpt-5.1-codex-max':  { input: 1.25, output: 10,  cachedInput: 0.125 },
  'gpt-5.1-codex':      { input: 1.25, output: 10,  cachedInput: 0.125 },
  'gpt-5.1':            { input: 1.25, output: 10,  cachedInput: 0.125, fastMult: 2 },
  'gpt-5-codex':        { input: 1.25, output: 10,  cachedInput: 0.125 },
  'gpt-5-mini':         { input: 0.25, output: 2,   cachedInput: 0.025, fastMult: 1.8 },
  'gpt-5-nano':         { input: 0.05, output: 0.4, cachedInput: 0.005 },
  'gpt-5-pro':          { input: 15,   output: 120, cachedInput: 15 },
  'gpt-5':              { input: 1.25, output: 10,  cachedInput: 0.125, fastMult: 2 },
  'codex-mini-latest':  { input: 1.5,  output: 6,   cachedInput: 0.375 },
  // Older strings that can appear in history. NOTE: unlike Anthropic's dated
  // snapshots, OpenAI suffixes (-mini/-pro/-nano) are DIFFERENT models at
  // different prices — each needs its own exact row. Shutdowns (prices hold
  // until then; rows stay for history): gpt-4.1-nano, o3-mini and o4-mini
  // (bare + dated) 2026-10-23; gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro, o3
  // and o3-pro (bare + dated) 2026-12-11 (→ gpt-6.2-sol for gpt-5 / o3, and
  // for gpt-5-pro / o3-pro with reasoning.mode "pro"; gpt-5-mini →
  // gpt-6.1-terra; gpt-5-nano → gpt-6-luna); the DATED gpt-4o / gpt-4o-mini /
  // gpt-4.1 / gpt-4.1-mini snapshots 2027-01-14 (→ gpt-6-luna; the bare
  // aliases have no date); gpt-5.5-cyber-preview 2027-02-01; gpt-5.3-codex
  // and gpt-5.1 2027-04-01 (→ gpt-6.2-sol), gpt-5.4-nano 2027-04-01 (→
  // gpt-6-luna). EU data residency with Fast/priority on gpt-5.2 / 5.4 /
  // 5.4-mini ends 2027-01-11 (the regional uplift is unmodelled anyway).
  'o3-deep-research':   { input: 10,   output: 40,  cachedInput: 2.5 },
  'o3-mini':            { input: 1.1,  output: 4.4, cachedInput: 0.55 },
  'o3-pro':             { input: 20,   output: 80,  cachedInput: 20 },
  'o3':                 { input: 2,    output: 8,   cachedInput: 0.5 },
  'o4-mini':            { input: 1.1,  output: 4.4, cachedInput: 0.275 },
  // Fast (formerly Priority) prices for the 4.x rows are one uniform multiple
  // of each row's Standard rates: 4.1 / 4.1-mini 1.75×, 4o 1.7×, 4o-mini 5/3×
  // (a fraction, so 1M output comes to exactly $1.00). gpt-4.1-nano has no
  // Fast row. No effective date is published.
  'gpt-4.1-mini':       { input: 0.4,  output: 1.6, cachedInput: 0.1, fastMult: 1.75 },
  'gpt-4.1-nano':       { input: 0.1,  output: 0.4, cachedInput: 0.025 },
  'gpt-4.1':            { input: 2,    output: 8,   cachedInput: 0.5, fastMult: 1.75 },
  'gpt-4o-mini':        { input: 0.15, output: 0.6, cachedInput: 0.075, fastMult: 5 / 3 },
  'gpt-4o':             { input: 2.5,  output: 10,  cachedInput: 1.25, fastMult: 1.7 },
  // DeepSeek via Codex (see DSO_FLASH). No cache-write charge.
  'deepseek-flash':     DSO_FLASH,
  'deepseek-v4-flash':  DSO_V4_FLASH,
  'deepseek-v4-flash-vision-exp': DSO_V4_FLASH,
  'deepseek-v4-pro':    { input: 1.32, output: 3.96, cachedInput: 0.044, tod: 'deepseek', webSearchPerCall: 0, history: [
    { untilMs: Date.parse('2026-08-16T16:00:00Z'), input: 0.435, output: 0.87, cachedInput: 0.003625, tod: null },
    ...DSO_SEARCH_FEE_STEPS,
  ] },
  // Fallback for unknown / new model strings (logged once, same as Claude).
  '__default__':        { input: 1.25, output: 10 },
};
const OPENAI_CACHE_READ_MULT = 0.10; // default when a row has no cachedInput
// Long-context tier (rows flagged longContext): prompt > 272K tokens bills the
// whole request at 2× input/cached, 1.5× output.
const OPENAI_LONG_CONTEXT_TOKENS = 272000;
const OPENAI_LONG_CTX_INPUT_MULT = 2;
const OPENAI_LONG_CTX_OUTPUT_MULT = 1.5;
// OpenAI's web_search tool (the non-preview tool Codex sends): $10.00 per 1K
// calls, search content tokens billed at model rates (pricing page "Tools",
// verified 2026-12-11). Only search actions are counted (parseCodexFile).
// A flat per-call fee: no Fast / long-context multiplier, like Claude's.
// A row with its own webSearchPerCall (the DeepSeek-via-Codex DSO_* rows)
// bills that instead.
const OPENAI_WEB_SEARCH_PER_CALL = 10 / 1000;
function openaiSearchCost(e, p) {
  const per = p.webSearchPerCall != null ? p.webSearchPerCall : OPENAI_WEB_SEARCH_PER_CALL;
  return (e.webSearches || 0) * per;
}

// Bedrock-routed Codex sessions log "[<region>.]openai.<id>" — reduced to the
// bare id for the lookup only (raw string stays the display model). Same
// generic region match as the Claude side.
function canonicalOpenAIModel(model) {
  return model ? model.replace(/^(?:[a-z]+(?:-[a-z]+)*\.)?openai\./, '') : model;
}
// The price in force at an entry's own date: `history` steps are older prices,
// each valid through its `until` (inclusive, entry-local date) or before its
// `untilMs` (exclusive UTC instant); the first step the entry falls within
// wins, else the row's current price. The step inherits row-level flags
// (longContext, tod) it doesn't restate — and any rate, so a step on a row
// with a cachedInput must restate cachedInput (null = the table's default
// multiplier). Shared by the Claude, OpenAI and Google tables.
function priceStep(p, ts) {
  if (!p.history || ts == null) return p;
  let ds = null;
  for (const h of p.history) {
    const inStep = h.untilMs != null ? ts < h.untilMs : (ds || (ds = localDateStr(ts))) <= h.until;
    if (inStep) return { ...p, ...h, history: undefined };
  }
  return p;
}

// DeepSeek peak/off-peak pricing (since 2026-08-16 16:00 UTC): "Peak hours are
// 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday, excluding
// Chinese public holidays. All other hours are off-peak, including weekends
// and Chinese public holidays in full", and off-peak rates are half the peak
// rates. Judged in UTC at the entry's own timestamp (never local time).
// CN_PUBLIC_HOLIDAYS = the State Council's holiday periods (Beijing dates —
// inside peak hours the UTC date IS the Beijing date), whole periods incl.
// their swapped rest days. It needs a yearly update (the next year's notice
// usually lands in November); a missing year errs toward peak, never below.
const DEEPSEEK_OFF_PEAK_MULT = 0.5;
const CN_PUBLIC_HOLIDAYS = new Set([
  // 2026 (国办发明电〔2025〕7号)
  ['2026-01-01', 3], ['2026-02-15', 9], ['2026-04-04', 3], ['2026-05-01', 5],
  ['2026-06-19', 3], ['2026-09-25', 3], ['2026-10-01', 7],
  // 2027 (国办发明电〔2026〕10号, 2026-11-05). Its make-up workdays 01-31,
  // 02-14, 05-08, 09-26 and 10-09 all fall on weekends, so DeepSeek's Mon–Fri
  // peak never reaches them and the set (rest days only) needs no exception.
  ['2027-01-01', 3], ['2027-02-05', 9], ['2027-04-03', 3], ['2027-05-01', 5],
  ['2027-06-09', 1], ['2027-09-15', 1], ['2027-10-01', 7],
].flatMap(([start, days]) => Array.from({ length: days }, (_, i) =>
  new Date(Date.parse(start + 'T00:00:00Z') + i * 864e5).toISOString().slice(0, 10))));
function deepseekOffPeak(ts) {
  const d = new Date(ts);
  const dow = d.getUTCDay(), h = d.getUTCHours();
  if (dow === 0 || dow === 6) return true;
  if (!((h >= 1 && h < 4) || (h >= 6 && h < 10))) return true;
  return CN_PUBLIC_HOLIDAYS.has(d.toISOString().slice(0, 10));
}
// Apply a row's time-of-day rule. Ratios (cacheReadMult) are unchanged; the
// absolute rates halve, so cache savings halve with them.
function timeOfDayPrice(p, ts) {
  if (p.tod !== 'deepseek' || ts == null || !deepseekOffPeak(ts)) return p;
  const m = DEEPSEEK_OFF_PEAK_MULT;
  return { ...p, input: p.input * m, output: p.output * m,
    cachedInput: p.cachedInput != null ? p.cachedInput * m : p.cachedInput, tod: null };
}
function priceForOpenAI(model, ts) {
  const m = canonicalOpenAIModel(model);
  let p = PRICING_OPENAI[m];
  if (!p && m) {
    // Prefix fallback ONLY for dated snapshots ("gpt-4.1-2025-04-14"). OpenAI
    // family suffixes (-mini/-pro/-nano) are different models at different
    // prices, so any non-date remainder falls through to the logged default —
    // mispricing must be visible, never silent.
    let best = '';
    for (const key of Object.keys(PRICING_OPENAI)) {
      if (key === '__default__' || !m.startsWith(key) || key.length <= best.length) continue;
      const rest = m.slice(key.length);
      if (/^-(\d{4}-\d{2}-\d{2}|\d{8})$/.test(rest)) best = key;
    }
    if (best) p = PRICING_OPENAI[best];
  }
  if (!p) {
    logUnknownModel(model);
    p = PRICING_OPENAI.__default__;
  }
  return timeOfDayPrice(priceStep(p, ts), ts);
}
// OpenAI token cost at a resolved row. Cached input bills at the row's own
// published rate; the long-context tier scales the whole request.
// Rollout cache-WRITE tokens (`cache_write_input_tokens`, a subset of input)
// arrive in cacheWrite5m and bill at the row's cacheWriteMult (else as plain
// input). `speed === 'fast'` (Codex service_tier "priority"/"fast") multiplies
// EVERY rate by the row's published fastMult, and service_tier "ultrafast" by
// its ultrafastMult; a row without the multiplier prices standard.
// The prompt size for the long-context test is uncached + written + cached.
function openaiSpeedMult(e, p, speed) {
  if (speed !== 'fast') return 1;
  return (e.serviceTier === 'ultrafast' ? p.ultrafastMult : p.fastMult) || 1;
}
function openaiLongContext(e, p) {
  return !!p.longContext && (e.inputTokens + e.cacheWrite5m + e.cacheRead) > OPENAI_LONG_CONTEXT_TOKENS;
}
function openaiTokenCost(e, p, speed) {
  const cachedPrice = p.cachedInput != null ? p.cachedInput : p.input * OPENAI_CACHE_READ_MULT;
  const long = openaiLongContext(e, p);
  const im = long ? OPENAI_LONG_CTX_INPUT_MULT : 1;
  const om = long ? OPENAI_LONG_CTX_OUTPUT_MULT : 1;
  const fm = openaiSpeedMult(e, p, speed);
  const cw = p.cacheWriteMult || 1;
  return fm * (
    (e.inputTokens  / 1e6) * p.input * im +
    (e.cacheWrite5m / 1e6) * p.input * cw * im +
    (e.outputTokens / 1e6) * p.output * om +
    (e.cacheRead    / 1e6) * cachedPrice * im
  );
}

// ---------------------------------------------------------------------------
// GOOGLE / GEMINI PRICING
// $/MTok at Google Gemini API list prices, Standard paid tier
// (aistudio.google.com/docs/pricing — ai.google.dev/gemini-api/docs/pricing
// now redirects there), verified 2026-12-11. Reached via the Gemini CLI
// (source 'gemini') and Antigravity (source 'antigravity'). On a paid key
// these are actual API rates; on the free tier they express relative usage,
// same caveat as the other tables.
// Cached input bills at the row's own `cachedInput` (5% of input on Gemini 4),
// else ~10% of the input rate. Rows may carry dated `history` steps
// (priceStep, keyed on the ENTRY's own timestamp; Google dates its changes
// without a time of day, so `until` is an inclusive local date) and a
// `longContext` tier {over, input, output, cachedInput} that bills EVERY
// category of a request whose prompt is STRICTLY over `over` tokens
// (googlePriceForEntry).
// Retired ids: Gemini CLI logs the id it REQUESTED, so a call Google routes to
// a newer model still arrives under the old id. Where Google says the routed
// calls bill "at <newer model> rates", the old id prices as that model from
// the routing date; where it doesn't say, the row keeps its last known price.
// Gemini 4 cache WRITES cost 1.25x the tier's input rate from 2027-01-12
// (Gemini 3 and older unchanged). No log carries a write count — the API's
// usageMetadata has only cachedContentTokenCount, Gemini CLI records
// {input, output, cached, thoughts, tool, total}, and Antigravity's usage
// message has no known write field — so they bill as plain input: a known
// under-count. Never guess them from uncached input (a turn that opted out
// with cache_control mode "off" writes nothing). If a write count ever
// appears in those logs, price it here as a dated step from 2027-01-12.
// Longest-prefix match, but fallback is allowed ONLY for snapshot-style
// suffixes (-preview/-latest/-exp/-thinking plus an optional date/build stamp,
// or a bare stamp like -001). Tier and modality suffixes (-lite, -8b, -image,
// -preview-tts, …) are DIFFERENT models at different prices: without a row of
// their own they fall through to the LOGGED default — "gemini-3.6-flash-lite"
// must never silently price at gemini-3.6-flash rates (same rule as the
// OpenAI table's -mini/-pro). A same-priced endpoint variant hidden behind
// -preview (gemini-3.1-pro-preview-customtools) gets an EXPLICIT key sharing
// its parent's row object instead of a looser rule.
// ---------------------------------------------------------------------------
// Gemini 4 Carbon: $4/$20, cached $0.20 since 2026-12-01; its introductory
// $2/$10 ran "through November 30, 2026" (Gemini API changelog, 2026-11-10 and
// 2026-12-01). Google never published an introductory CACHED rate: the step's
// $0.10 is inferred (5% of input, the ratio of every Gemini 4 row). Argon is
// deprecated: its standard rates equal Carbon's since 2026-12-01, and from
// 2026-12-15 Google routes gemini-4-argon to Carbon "at Gemini 4 Carbon
// rates", so both ids share ONE row object. Argon's own introductory figures
// were never published either; the step keeps the $2/$10 v2.4.0 listed.
const GEMINI4_CARBON = { input: 4, output: 20, cachedInput: 0.20,
  history: [{ until: '2026-11-30', input: 2, output: 10, cachedInput: 0.10 }] };
// Gemini 3.8 Flash; Google lists 3.6 Flash at the same prices on the same
// dates: $0.75/$3.75, cached $0.075 "through December 31, 2026", then
// $1.50/$7.50, cached $0.15 "starting January 1, 2027" (cache storage, which
// doubles too, is not modelled).
const GEMINI_38_FLASH = { input: 1.5, output: 7.5, cachedInput: 0.15,
  history: [{ until: '2026-12-31', input: 0.75, output: 3.75, cachedInput: 0.075 }] };
// Gemini 3.1 Pro Preview and its custom-tools endpoint (Gemini CLI picks
// gemini-3.1-pro-preview-customtools) share one price table: $2/$12, cached
// $0.20 for prompts up to 200K tokens; $4/$18, cached $0.40 over 200K (no
// change since the 2026-02-19 launch; storage not modelled). Google doesn't
// say what counts toward the 200K: the prompt here is the uncached input
// (Gemini CLI folds its tool-use prompt into it) plus the cached input.
const GEMINI_31_PRO = { input: 2, output: 12, cachedInput: 0.20,
  longContext: { over: 200000, input: 4, output: 18, cachedInput: 0.40 } };
const PRICING_GOOGLE = {
  'gemini-4-carbon':       GEMINI4_CARBON,
  'gemini-4-argon':        GEMINI4_CARBON, // deprecated; routed to Carbon from 2026-12-15
  'gemini-4-neon':         { input: 3,    output: 15,   cachedInput: 0.15 },  // GA 2026-11-18, no intro price
  'gemini-4-hydrogen':     { input: 1.5,  output: 7.5,  cachedInput: 0.075 },
  'gemini-3.8-flash':      GEMINI_38_FLASH,
  'gemini-3.6-flash':      GEMINI_38_FLASH,
  // Deprecated and routed to gemini-3.8-flash since 2026-10-08. Its
  // introductory price ran through 2026-12-31, no regular price was ever
  // published (it is gone from the pricing page) and Google doesn't say how
  // the routed calls bill, so it keeps its last known price. If they bill as
  // 3.8 Flash, entries from 2027-01-01 read low.
  'gemini-3.7-flash':      { input: 0.75, output: 3.75 },
  // Gemini 3 Pro Preview shut down 2026-03-09 (the id now points at 3.1 Pro
  // Preview). Its own >200K tier is NOT modelled: old usage is not re-priced.
  'gemini-3-pro':          { input: 2,    output: 12 },
  'gemini-3.1-pro':        GEMINI_31_PRO,
  'gemini-3.1-pro-preview-customtools': GEMINI_31_PRO,
  // Routed to gemini-3.6-flash since 2026-10-08; Google doesn't say how the
  // routed calls bill, so it keeps its last known price.
  'gemini-3.5-flash':      { input: 1.5,  output: 9 },
  'gemini-3.5-flash-lite': { input: 0.30, output: 2.50, cachedInput: 0.03 }, // GA 2026-07-21
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
  'gemini-3-flash':        { input: 0.5,  output: 3 },
  // Shut down 2026-12-01: Google routes gemini-2.5-pro to gemini-3.8-flash and
  // bills it "at Gemini 3.8 Flash rates". Steps: 2.5 Pro's own $1.25/$10
  // through 2026-11-30 (cachedInput null = the 10% it always priced at; its
  // >200K tier stays unmodelled, old usage is not re-priced), then 3.8 Flash's
  // own steps — spread from GEMINI_38_FLASH so the two never drift apart.
  'gemini-2.5-pro':        { ...GEMINI_38_FLASH, history: [
    { until: '2026-11-30', input: 1.25, output: 10, cachedInput: null },
    ...GEMINI_38_FLASH.history] },
  'gemini-2.5-flash-lite': { input: 0.1,  output: 0.4 },
  // Shut down 2026-12-01 and routed to gemini-3.5-flash-lite at its rates —
  // $0.30/$2.50, cached $0.03 — which equal this row, so no step is needed.
  'gemini-2.5-flash':      { input: 0.3,  output: 2.5 },
  // Gemma 4 on the Gemini API: the two hosted sizes (Gemini CLI lists both in
  // VALID_GEMINI_MODELS). Pricing page: "Free of charge" on the free tier,
  // "Not available" on the paid tier, so there is no rate to charge. Exact
  // ids only: a "gemma-4" prefix would never match ("-31b-it" is not a
  // snapshot suffix), and the smaller sizes aren't hosted.
  'gemma-4-31b-it':        { input: 0,    output: 0,    cachedInput: 0 },
  'gemma-4-26b-a4b-it':    { input: 0,    output: 0,    cachedInput: 0 },
  // Fallback for unknown / new gemini strings (logged once, same as the others).
  '__default__':           { input: 1.25, output: 10 },
};
const GOOGLE_CACHE_READ_MULT = 0.10;

// The row in force at `ts` (its dated `history` step; ts null = today's row).
function priceForGoogle(model, ts) {
  let p = PRICING_GOOGLE[model];
  if (!p && model) {
    // Longest PRICING_GOOGLE key that prefixes the model string wins, but only
    // when the remainder is a snapshot-style suffix: -preview/-latest/-exp/
    // -thinking, optionally followed by ONE date/build stamp ("-preview-05-20",
    // "-exp-1206"), or a bare stamp ("-001", "-11-2025", "-20250520"). Any
    // other remainder — a tier like "-lite"/"-8b", a modality like "-image" or
    // "-preview-tts" — is a DIFFERENT model at a different price: mispricing
    // must be visible, never silent, so it falls through to the logged default
    // instead of the parent tier's rate.
    let best = '';
    for (const key of Object.keys(PRICING_GOOGLE)) {
      if (key === '__default__' || !model.startsWith(key) || key.length <= best.length) continue;
      const rest = model.slice(key.length);
      if (/^-(?:(?:preview|latest|exp|thinking)(?:-(?:\d{1,2}-\d{2,4}|\d{4}-\d{2}-\d{2}|\d{8}|\d{3,4}))?|\d{3,4}|\d{1,2}-\d{2,4}|\d{4}-\d{2}-\d{2}|\d{8})$/.test(rest)) best = key;
    }
    if (best) p = PRICING_GOOGLE[best];
  }
  if (!p) {
    logUnknownModel(model);
    p = PRICING_GOOGLE.__default__;
  }
  return priceStep(p, ts);
}
// The rates ONE entry pays: the row in force on its date, then — when the row
// has a `longContext` tier and the prompt (uncached + cached input; Google
// entries never carry cache writes) is STRICTLY over its threshold — the
// tier's rates for every category, the way Google bills a ">200k" prompt.
// costForEntry and cacheEconomicsForEntry both price through this, so the
// "cache saved you" figure stays consistent with the cost beside it.
function googlePriceForEntry(e) {
  const p = priceForGoogle(e.model, e.ts);
  const lc = p.longContext;
  if (!lc || (e.inputTokens || 0) + (e.cacheRead || 0) <= lc.over) return p;
  return { ...p, input: lc.input, output: lc.output, cachedInput: lc.cachedInput, longContext: undefined };
}

// ---------------------------------------------------------------------------
// PATHS & FILE DISCOVERY
// ---------------------------------------------------------------------------

// Resolve the .claude directory. Precedence:
//   1. CLAUDE_DIR         — Pulse's own override
//   2. CLAUDE_CONFIG_DIR  — Claude Code's own env var (so if Claude Code writes
//                           to a custom location, Pulse follows it automatically)
//   3. ~/.claude          — the default
// IMPORTANT for Windows users running Claude Code under WSL: the WSL home is a
// different filesystem from C:\Users\<you>. Run Pulse inside the same
// environment as Claude Code, or point CLAUDE_DIR at the right .claude.
function claudeDir() {
  return process.env.CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// Hand-rolled recursive walker for *.jsonl files. We deliberately avoid
// fs.readdir(..., {recursive:true}) because its availability varies across the
// Node 18.x line. READ-ONLY: only readdirSync/statSync/realpathSync, never a
// write op.
//
// Cycle-safe: symlinks and (on Windows) directory junctions can point back at
// an ancestor, which would make a naive recursion loop forever. We canonicalize
// each directory with realpathSync and skip any real path already visited, and
// cap recursion depth as a backstop. Without this, a single junction cycle in
// ~/.claude wedges the whole server (the request never returns).
const WALK_MAX_DEPTH = 40;
// `zst` (Codex only) also collects compressed `*.jsonl.zst` rollouts.
function walkJsonl(dir, out, seen, depth, zst) {
  if (out === undefined) { out = []; seen = new Set(); depth = 0; }
  if (depth > WALK_MAX_DEPTH) return out;

  // Canonical path (breaks symlink / junction cycles).
  let real;
  try {
    real = (fs.realpathSync.native || fs.realpathSync)(dir);
  } catch (_) {
    real = dir;
  }
  if (seen.has(real)) return out; // already walked this directory — cycle
  seen.add(real);

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out; // missing / unreadable dir — skip silently
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    let isDir = ent.isDirectory();
    let isFile = ent.isFile();
    // Resolve symlinks defensively (still read-only).
    if (ent.isSymbolicLink()) {
      try {
        const st = fs.statSync(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch (_) { continue; }
    }
    if (isDir) {
      walkJsonl(full, out, seen, depth + 1, zst);
    } else if (isFile && (ent.name.endsWith('.jsonl') || (zst && ent.name.endsWith('.jsonl.zst')))) {
      out.push(full);
    }
  }
  return out;
}

function projectsRoot() {
  return path.join(claudeDir(), 'projects');
}

// OpenAI Codex CLI home (same read-only rules as ~/.claude). Codex writes
// rollout logs to ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl,
// moves archived threads to ~/.codex/archived_sessions/ and can compress cold
// rollouts to rollout-….jsonl.zst (all read below, never written).
function codexDir() {
  return process.env.CODEX_DIR || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function codexSessionsRoot() {
  return path.join(codexDir(), 'sessions');
}

// `/archive` (TUI) and thread/archive (app / IDE) MOVE a rollout, and its
// spawned subagent rollouts, to <codex>/archived_sessions/<same file name>
// (a flat folder; a restore moves it back). Same bytes and same name give
// the same replay-safe keys, so reading both trees never double-counts.
// Without this an archived thread's usage vanished from every live view
// (sealed history kept only its per-day totals).
function codexArchivedRoot() {
  return path.join(codexDir(), 'archived_sessions');
}

// Every Codex rollout: sessions/ FIRST, then archived_sessions/ — if a move
// lands between the two walks the file shows up twice (the stale path fails
// statSync, the keys dedup) instead of zero times (which would drop its
// cached parse for one cycle).
// Codex's OPT-IN rollout compression (features.local_thread_store_compression,
// or the experimental app-server rollout/compress RPC; still off by default
// on 2026-12-11) replaces a rollout whose mtime is >= 7 days old with
// rollout-….jsonl.zst and deletes the .jsonl; an append / resume decodes it
// back to .jsonl. Mid-swap both can exist: the plain sibling wins.
function codexRolloutFiles() {
  const pick = (all) => {
    const plain = new Set(all.filter((f) => f.endsWith('.jsonl')));
    return all.filter((f) => !f.endsWith('.jsonl.zst') || !plain.has(f.slice(0, -4)));
  };
  const live = pick(walkJsonl(codexSessionsRoot(), undefined, undefined, undefined, true));
  const archived = pick(walkJsonl(codexArchivedRoot(), undefined, undefined, undefined, true));
  return { files: live.concat(archived), archived: new Set(archived) };
}

// --- Other agents (all read-only, same as ~/.claude) --------------------------
// Pulse also ingests a few other coding agents whose local logs carry per-turn
// model + token counts in a plain-JSON format we can read with Node builtins:
// Gemini CLI, Continue, and Cline. Each shows up as its own `source`, only when
// its logs are actually present on the machine.

// Gemini CLI — <home>/.gemini/tmp/<projectHash>/chats/session-*.jsonl (one
// JSON record per line, with a `tokens` object and a `model`). <home> is
// GEMINI_CLI_HOME, else the OS home: GEMINI_CLI_HOME is Gemini CLI's OWN
// variable and names the folder it creates `.gemini` INSIDE (gemini-cli
// paths.ts homedir(), since 2026-01-07; an empty value counts as unset, as
// there). Nightglass used to read it as the .gemini folder itself, so a
// relocated Gemini CLI was never found. GEMINI_DIR is Nightglass's own override
// and pins the `.gemini` folder itself.
function geminiHome() { return process.env.GEMINI_CLI_HOME || os.homedir(); }
function geminiDir() { return process.env.GEMINI_DIR || path.join(geminiHome(), '.gemini'); }
// Since Gemini CLI v0.61.0 (2026-09-23, #29214) a session run under the macOS
// Seatbelt sandbox (SANDBOX=sandbox-exec) keeps its runtime state, chats
// included, in <home>/.cache/.gemini (Storage.getGlobalRuntimeDir: the
// Seatbelt profiles deny writes to ~/.gemini). Read-only like every agent dir,
// and an absent folder walks to []. GEMINI_DIR pins Gemini to ONE folder
// (run-all.sh and the agent suites set it), so it turns this root off.
function geminiChatsRoots() {
  const roots = [path.join(geminiDir(), 'tmp')];
  if (!process.env.GEMINI_DIR) roots.push(path.join(geminiHome(), '.cache', '.gemini', 'tmp'));
  return roots;
}

// Continue — ~/.continue/dev_data/<version>/tokensGenerated.jsonl (one record
// per generation: model/provider + promptTokens/generatedTokens). These are
// Continue's own LOCAL estimates, not provider-billed, so entries are flagged
// `estimate`. CONTINUE_DIR / CONTINUE_GLOBAL_DIR relocate the home.
function continueDir() {
  return process.env.CONTINUE_DIR || process.env.CONTINUE_GLOBAL_DIR || path.join(os.homedir(), '.continue');
}
function continueDevDataRoot() { return path.join(continueDir(), 'dev_data'); }

// Cline — a VS Code extension: task history lives under the editor's
// globalStorage/saoudrizwan.claude-dev/tasks/<taskId>/ as ui_messages.json (+
// task_metadata.json). We probe every common editor flavour × OS. CLINE_DIR
// overrides with an explicit .../saoudrizwan.claude-dev directory.
// Roo Code is a Cline fork with the SAME task layout, under its own extension
// ids (it shipped as roo-cline, later roo-code — probe both). ROO_DIR overrides.
const CLINE_EXT_ID = 'saoudrizwan.claude-dev';
const ROO_EXT_IDS = ['rooveterinaryinc.roo-cline', 'rooveterinaryinc.roo-code'];
function vscodeGlobalStorageBases() {
  const home = os.homedir();
  const editors = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'];
  const bases = [];
  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    for (const e of editors) bases.push(path.join(appdata, e, 'User', 'globalStorage'));
  } else if (process.platform === 'darwin') {
    for (const e of editors) bases.push(path.join(home, 'Library', 'Application Support', e, 'User', 'globalStorage'));
  } else {
    for (const e of editors) bases.push(path.join(home, '.config', e, 'User', 'globalStorage'));
    bases.push(path.join(home, '.vscode-server', 'data', 'User', 'globalStorage')); // remote/SSH/WSL
  }
  return bases;
}
function clineExtensionDirs() {
  if (process.env.CLINE_DIR) return [process.env.CLINE_DIR];
  return vscodeGlobalStorageBases().map((b) => path.join(b, CLINE_EXT_ID));
}
function rooExtensionDirs() {
  if (process.env.ROO_DIR) return [process.env.ROO_DIR];
  const out = [];
  for (const b of vscodeGlobalStorageBases()) for (const id of ROO_EXT_IDS) out.push(path.join(b, id));
  return out;
}
// Discover every task's ui_messages.json under the given extension dirs.
// READ-ONLY: readdirSync/statSync only.
function taskFilesUnder(extDirs) {
  const out = [];
  for (const ext of extDirs) {
    const tasksDir = path.join(ext, 'tasks');
    let ids;
    try { ids = fs.readdirSync(tasksDir, { withFileTypes: true }); } catch (_) { continue; }
    for (const d of ids) {
      if (!d.isDirectory()) continue;
      const f = path.join(tasksDir, d.name, 'ui_messages.json');
      try { if (fs.statSync(f).isFile()) out.push(f); } catch (_) { /* no ui_messages here */ }
    }
  }
  return out;
}
function clineTaskFiles() { return taskFilesUnder(clineExtensionDirs()); }
function rooTaskFiles() { return taskFilesUnder(rooExtensionDirs()); }

// ---- custom user-defined sources (config `customSources`) ------------------
// The user's OWN tooling (a local model harness, a homemade agent) appends one
// JSON object per line to a JSONL log; Pulse reads it READ-ONLY like every
// other source. Record schema is documented in README "Custom sources".
// Config row: { name, path, label? } — `name` is the source key everywhere
// (filters, CSV columns, colors), `path` is a .jsonl file or a directory
// walked for *.jsonl, `label` is the display name (defaults to the name).
const CUSTOM_SOURCE_NAME_RE = /^[a-z][a-z0-9_-]{0,23}$/;
// Names that would collide with (or spoof) a built-in source — including
// 'mixed', the sessions table's multi-source label.
const CUSTOM_SOURCE_RESERVED = new Set(['cli', 'claude', 'codex', 'gemini', 'cline', 'continue', 'roo', 'antigravity', 'mixed',
  'anthropic-api', 'anthropic api']);
const CUSTOM_SOURCES_MAX = 8;
const customSourceWarned = new Set(); // warn ONCE per dropped row / oversized file
function customSourcesConfig() {
  const raw = readConfig().customSources;
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  const takenLabels = new Set(); // lowercased display identities (names + labels)
  for (const row of raw) {
    if (out.length >= CUSTOM_SOURCES_MAX) break;
    if (!row || typeof row !== 'object') continue;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const p = typeof row.path === 'string' ? row.path.trim() : '';
    if (!CUSTOM_SOURCE_NAME_RE.test(name) || CUSTOM_SOURCE_RESERVED.has(name) || seen.has(name) || !p) {
      // Dropped rows must be diagnosable (this runs per aggregate — warn once).
      const why = !CUSTOM_SOURCE_NAME_RE.test(name)
        ? 'invalid name (letter-first lowercase slug of a-z 0-9 _ -, max 24 chars)'
        : CUSTOM_SOURCE_RESERVED.has(name) ? 'reserved name'
        : seen.has(name) ? 'duplicate name' : 'missing path';
      const k = JSON.stringify(row.name);
      if (!customSourceWarned.has(k)) {
        customSourceWarned.add(k);
        console.warn('[nightglass] customSources: dropped ' + k + ' — ' + why);
      }
      continue;
    }
    seen.add(name);
    takenLabels.add(name);
    // The label reaches the DOM, CSV headers and the terminal — sanitize like
    // the plan label: control chars stripped BEFORE the length cap. It is a
    // display alias, so it must not read as a built-in source or as another
    // source's name/label (case-insensitively) — fall back to the name.
    let label = typeof row.label === 'string'
      ? row.label.replace(CONTROL_CHARS, '').trim().slice(0, 24) : '';
    const lc = label.toLowerCase();
    if (!label || CUSTOM_SOURCE_RESERVED.has(lc) || (takenLabels.has(lc) && lc !== name)) label = name;
    else takenLabels.add(lc);
    out.push({ name, path: p, label });
  }
  return out;
}
// The currently-configured custom source names, as a Set — the identity roster
// the archive-merge paths check stale custom cells against.
function customSourceNames() { return new Set(customSourcesConfig().map((s) => s.name)); }
// One source's files: the configured path itself when it's a file (any
// extension — the config names it explicitly), else every *.jsonl under the
// directory. A missing path yields [] — the harness just hasn't logged yet.
// Paths come back path.resolve'd — the same absolute, native-separator form
// walkJsonl builds for the builtin roots — so one file is never cached (or
// dispatched) under two spellings of its name.
function customSourceFiles(src) {
  const p = path.resolve(src.path);
  try {
    const st = fs.statSync(p);
    if (st.isDirectory()) return walkJsonl(p);
    if (st.isFile()) return [p];
  } catch (_) { /* not created yet */ }
  return [];
}
// "Is this the same file?" key for the builtin-overlap guard and custom-vs-
// custom dedup in parseAll. A raw string compare is not enough on Windows:
// paths there are case-insensitive and accept / or \, so a config path like
// C:/Users/x/.CLAUDE/projects/a.jsonl names the very file auto-discovery holds
// as C:\Users\x\.claude\projects\a.jsonl. Case is folded ONLY on win32 —
// Linux filesystems are case-sensitive, so folding there could refuse a
// genuinely different file.
function customPathKey(f) {
  const r = path.resolve(f);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
// Every key a custom file is known by: its resolved spelling plus, when it
// differs, its real path (a symlink / junction / 8.3 short name pointing at a
// builtin file). Only custom files pay the realpath — the builtin side is the
// form walkJsonl built from the discovery roots, which is what those files
// are cached and sealed under.
function customFileKeys(f) {
  const keys = [customPathKey(f)];
  try {
    const real = customPathKey((fs.realpathSync.native || fs.realpathSync)(f));
    if (real !== keys[0]) keys.push(real);
  } catch (_) { /* vanished between walk and here — the resolved key stands */ }
  return keys;
}
// Display metadata for custom sources: { key: { label } }, only where the
// label differs from the raw key (the UI falls back to the key otherwise).
// Config-derived, so it is identical in filtered and unfiltered builds.
function sourceMetaForPayload() {
  // The built-in API source carries its label here too, so a strip or an old
  // dashboard that doesn't know the key still shows a readable name.
  const meta = { [API_SOURCE]: { label: 'Anthropic API' } };
  for (const src of customSourcesConfig()) {
    if (src.label !== src.name) meta[src.name] = { label: src.label };
  }
  return meta;
}

// ---------------------------------------------------------------------------
// §3  RECORD ACCESSORS — read field names via small helpers with fallbacks.
// Field names have drifted across Claude Code versions; never assume a key
// exists. (Phase 0 confirmed the shapes on the target machine.)
// ---------------------------------------------------------------------------

function num(v) { return typeof v === 'number' && isFinite(v) ? v : 0; }

// Stable dedup key identifying a unique assistant message.
//
// The brief describes a composite `message.id + ":" + requestId`. In practice
// message.id is a globally-unique per-message id that is CONSISTENT across the
// duplicate lines the log writes as a message streams — so we key on it alone
// when present. Folding requestId into the key would SPLIT a message whose
// requestId is present on some copies but absent on others (a real log quirk),
// double-counting its usage; message.id alone dedups those copies correctly.
// We fall back to requestId, then uuid, then a timestamp+model+token-count
// composite so two genuinely-distinct messages at the same instant are not
// collapsed while true duplicate writes (identical counts) still dedup.
function dedupKey(rec) {
  const msg = rec.message || {};
  if (msg.id) return 'm:' + msg.id;
  if (rec.requestId) return 'r:' + rec.requestId;
  if (rec.uuid) return 'u:' + rec.uuid;
  const u = msg.usage || {};
  return 't:' + (rec.timestamp || '') + ':' + (msg.model || '') + ':' +
    num(u.input_tokens) + ':' + num(u.output_tokens);
}

// Extract the plain-text of a user record's content (string, or an array of
// blocks with {type:'text', text}). Used only for the title fallback.
function userText(rec) {
  const c = rec.message && rec.message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    for (const block of c) {
      if (block && block.type === 'text' && typeof block.text === 'string') return block.text;
      if (typeof block === 'string') return block;
    }
  }
  return '';
}

// LIVE CONVERSATION STATE (for the Discord state art). parseFile/parseCodexFile
// record, in the pass they already make, where each conversation's MAIN
// thread stopped: the kind of its last meaningful line and any tool calls
// still waiting for a result. computeAgentState() turns that — plus Claude
// Code's own live status file — into working / thinking / waiting / idle.
// Open tool calls that mean the agent is waiting on YOU, not working.
// Claude Code: AskUserQuestion / ExitPlanMode. Codex: its own
// request_user_input (Plan-mode questions by default): the function_call is
// persisted before the tool runs and its output only after the answer. NOT
// request_user_input_async, which returns {"accepted":true} at once (see
// codexConvStep for how a foreign namespace is kept out).
const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'request_user_input']);
// Classify one main-thread transcript record, updating `open` (tool_use id →
// tool name) as calls start and resolve. Returns the step kind or null.
function claudeConvStep(rec, open, st) {
  // st.caveat: the previous main-thread line was Claude Code's isMeta
  // <local-command-caveat> ("DO NOT respond…"), written before local
  // commands and before `!` shell lines that Claude will NOT answer.
  const cav = st.caveat;
  st.caveat = false;
  if (rec.type === 'system') return rec.subtype === 'compact_boundary' ? 'prompt' : null; // compaction ends → model resumes
  const content = rec.message && rec.message.content;
  if (rec.type === 'user') {
    if (rec.isMeta) {
      if (/<local-command-caveat>/.test(userText(rec))) st.caveat = true;
      return null;
    }
    if (Array.isArray(content)) {
      let results = 0;
      for (const b of content) if (b && b.type === 'tool_result') { open.delete(b.tool_use_id); results++; }
      // Parallel / sequential calls resolve one line at a time: while others
      // are still open, a tool is still running.
      if (results) return open.size ? 'tool_use' : 'tool_result';
    }
    const txt = userText(rec).trim();
    if (!txt) return null;
    if (/^\[Request interrupted by user/.test(txt)) { open.clear(); return 'interrupt'; }
    if (parseLocalCommand(txt)) return 'command';
    if (/^<user-memory-input>/.test(txt)) return 'command'; // `#` memory line
    // `!` shell mode: since Claude Code 2.1.186 Claude ANSWERS the output by
    // default (respondToBashCommands) — a prompt. Only with the caveat line
    // before it (respondToBashCommands:false) is it context-only.
    if (/^<(?:bash-input|bash-stdout|bash-stderr)>/.test(txt) && cav) { st.caveat = true; return 'command'; }
    open.clear(); // a new prompt: anything still "open" was abandoned
    return 'prompt';
  }
  if (rec.type === 'assistant') {
    if (rec.isApiErrorMessage) return 'error';
    let tools = 0;
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b && b.type === 'tool_use' && typeof b.id === 'string') { open.set(b.id, String(b.name || '')); tools++; }
      }
    }
    return tools ? 'tool_use' : 'reply';
  }
  return null;
}

// Reasoning-effort level names Claude Code accepts for `/effort` (ultracode is
// handled separately — workflow orchestration on top of a level, shown as ULTRA).
const EFFORT_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

// Claude Code 2.1.284 made Ultracode its own toggle (`/effort ultracode
// [on|off]`, Tab in the picker): it no longer forces xhigh, stays on at any
// level, and setting a level leaves it alone. Before that, `/effort
// ultracode` WAS a level (xhigh + workflows) and any other level ended it.
// Events carry the era so both kinds of transcript keep their own meaning;
// the record's own `version` decides (a line without one is the old era).
const ULTRACODE_TOGGLE_VERSION = versionNum('2.1.284');
function ultracodeToggleEra(rec) {
  return !!rec && typeof rec.version === 'string' && versionNum(rec.version) >= ULTRACODE_TOGGLE_VERSION;
}

// Parse `/effort <args>` into an effort event, or null. An event field left
// UNDEFINED means "unchanged" (a toggle-era level leaves ultracode alone, an
// ultracode toggle leaves the level alone); null effort = back to the default.
function parseEffortArgs(args, toggle) {
  const w = String(args || '').toLowerCase().split(/\s+/).filter(Boolean);
  const lvl = w[0];
  if (!lvl) return null;
  if (lvl === 'ultracode') {
    if (!toggle) return { effort: null, ultracode: true };
    // Claude Code's own grammar: `ultracode`, `ultracode on`, `ultracode off`;
    // anything longer is rejected as an invalid argument.
    if (w.length > 2) return null;
    if (w[1] === undefined || w[1] === 'on') return { ultracode: true, toggle: true };
    return w[1] === 'off' ? { ultracode: false, toggle: true } : null;
  }
  if (lvl === 'auto' || lvl === 'unset') return toggle ? { effort: null, toggle: true } : { effort: null, ultracode: false };
  if (EFFORT_LEVELS.has(lvl)) return toggle ? { effort: lvl, toggle: true } : { effort: lvl, ultracode: false };
  return null;
}

// Detect a local-command user record (`/effort`, `/model`, …). Claude Code
// writes these into the transcript as XML-ish tags:
//   <command-name>/effort</command-name> ... <command-args>max</command-args>
// and echoes their output in a follow-up <local-command-stdout> record.
// Returns { name, args } for a command record, { name: '', args: '', stdout }
// for a stdout echo, or null for a real prompt.
function parseLocalCommand(txt) {
  const m = /<command-name>\s*(\/[\w:.-]+)\s*<\/command-name>/.exec(txt);
  if (m) {
    const a = /<command-args>([\s\S]*?)<\/command-args>/.exec(txt);
    return { name: m[1], args: a ? a[1].trim() : '' };
  }
  if (txt.indexOf('<local-command-stdout>') !== -1) {
    const s = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(txt);
    return { name: '', args: '', stdout: s ? s[1].trim() : '' };
  }
  return null;
}

// Parse an /effort confirmation echo into an effort event, or null. Bare
// `/effort` opens an interactive picker — the command record carries NO args
// (so the args path yields nothing), but the CLI-generated confirmation names
// the chosen level:
//   "Set effort level to high (this session only)"
//   "Set effort level to ultracode (this session only): xhigh + dynamic ..."
//   "Kept effort level as max" · "Effort level set to auto"
// Toggle era (Claude Code ≥ 2.1.284, `toggle` true) adds
//   "Ultracode on (this session only): … Effort stays high."
//   "Ultracode off. Effort stays high."
// and the picker joins its parts with " · ", so a level echo may end in
// " · Ultracode on" / " · Ultracode off" (a level alone leaves it unchanged).
// Only CLI-written stdout is matched (never prompt text), anchored at the
// start, so a user QUOTING these words can't forge an event.
function parseEffortStdout(stdout, toggle) {
  const s = stdout || '';
  if (toggle) {
    const u = /^Ultracode (on|off)\b/i.exec(s);
    if (u) return { ultracode: u[1].toLowerCase() === 'on', toggle: true };
  }
  const m = /^(?:Set effort level to|Kept effort level as|Effort level set to)\s+([a-z]+)/i.exec(s);
  if (!m) return null;
  const lvl = m[1].toLowerCase();
  if (!toggle) {
    if (lvl === 'ultracode') return { effort: null, ultracode: true };
    if (lvl === 'auto') return { effort: null, ultracode: false }; // back to default → no chip
    if (EFFORT_LEVELS.has(lvl)) return { effort: lvl, ultracode: false };
    return null;
  }
  let ev;
  if (lvl === 'ultracode') ev = { ultracode: true, toggle: true };
  else if (lvl === 'auto') ev = { effort: null, toggle: true };
  else if (EFFORT_LEVELS.has(lvl)) ev = { effort: lvl, toggle: true };
  else return null;
  const t = /\s\u00b7\s+Ultracode (on|off)\b/i.exec(s);
  if (t) ev.ultracode = t[1].toLowerCase() === 'on';
  return ev;
}

// String intern pool. model/source/project/sessionId values repeat across
// tens of thousands of retained entries, and JSON.parse allocates a FRESH
// string for each occurrence — interning keeps one copy per distinct value,
// which is a real RSS win on large histories. Capped so a pathological log
// (e.g. unique session ids forever) can't grow the pool unbounded; overflow
// strings simply skip the pool.
const _intern = new Map();
function intern(s) {
  if (typeof s !== 'string' || !s) return s;
  const hit = _intern.get(s);
  if (hit !== undefined) return hit;
  if (_intern.size < 50000) _intern.set(s, s);
  return s;
}

// Turn one assistant-with-usage record into a normalized Entry, or null if the
// record carries no usage.
function normalize(rec) {
  const msg = rec.message;
  if (!msg || !msg.usage) return null; // skip non-usage records for cost
  const u = msg.usage;

  const ts = Date.parse(rec.timestamp);
  if (!isFinite(ts)) return null;

  // Cache-creation TTL breakdown (§5). If the breakdown object is present, use
  // it and DO NOT also add the lump `cache_creation_input_tokens` (it is the
  // sum of the two). If absent, treat the whole lump as a 5-minute write.
  let cacheWrite5m, cacheWrite1h;
  const cc = u.cache_creation;
  if (cc && (typeof cc.ephemeral_5m_input_tokens === 'number' ||
             typeof cc.ephemeral_1h_input_tokens === 'number')) {
    cacheWrite5m = num(cc.ephemeral_5m_input_tokens);
    cacheWrite1h = num(cc.ephemeral_1h_input_tokens);
  } else {
    cacheWrite5m = num(u.cache_creation_input_tokens);
    cacheWrite1h = 0;
  }

  const stu = u.server_tool_use || {};
  const model = servedModel(msg, u);

  const e = {
    ts,
    provider: 'anthropic',
    model: intern(model),
    source: intern(rec.entrypoint || 'cli'), // §3.4 — default cli when absent
    // Execution mode as recorded by Claude Code. `speed` (fast vs standard)
    // and `service_tier` live in usage. Reasoning effort: Claude Code ≥ 2.1.212
    // records it per assistant entry (top-level `effort`, captured below as
    // parseEffort); older transcripts lack it and "ultracode" is never logged —
    // both are recovered from the effort sidecar / echoes in annotateModes().
    // A Foundry "-fast" deployment id runs fast without sending `speed`
    // (CLAUDE_FAST_IDS): inferred ONLY when the record has no usage.speed — a
    // recorded speed is always trusted. Set here, not in priceFor, so cost,
    // the standard baseline, cache economics and the fast-mode buckets agree.
    speed: intern(u.speed || (CLAUDE_FAST_IDS.has(model) ? 'fast' : 'standard')),
    serviceTier: intern(u.service_tier || 'standard'),
    // US-only inference (`inference_geo: "us"`) bills all token categories at
    // 1.1× on 4.6+ models — applied in claudeTokenCost. Absent/other = 1×.
    geoUs: u.inference_geo === 'us',
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    cacheWrite5m,
    cacheWrite1h,
    cacheRead: num(u.cache_read_input_tokens),
    webSearches: num(stu.web_search_requests),
    sessionId: intern(rec.sessionId || ''),
    project: intern(rec.cwd || ''),
    // Subagent / workflow transcript line (Claude Code marks them isSidechain;
    // they carry the PARENT's sessionId). Used to pick the main conversation's
    // model for the live Discord line.
    sidechain: rec.isSidechain === true,
    // messageId/requestId are folded into `key` (dedupKey) at parse time and
    // never read again — retaining two unique strings per entry was pure RSS.
    key: dedupKey(rec),
  };
  // `effort` = the level Claude Code actually SENT (written only when set).
  // `perTurnEffort` (≥ 2.1.281) is deliberately IGNORED: it is always written
  // but only sent when a beta is active, so a level taken from it may never
  // have run — and a parseEffort is authoritative, so it would also BLOCK a
  // real /effort echo from filling this entry in annotateModes.
  const recorded = recordedEffort(rec.effort);
  if (recorded) e.parseEffort = recorded; // authoritative for this message — see annotateModes
  e.cost = costForEntry(e);
  return e;
}
// The model that actually produced a message. Server-side refusal fallback
// (Claude Code ≥ 2.1.285 sends server-side-fallback-2026-07-01): when the
// requested model declines, another model serves the turn and
// usage.iterations records every attempt — the declined one as an ordinary
// `message` item, the one that served as `fallback_message` — while the
// top-level usage counts ONLY the served attempt. On a mid-stream decline
// message.model can still name the REQUESTED model (message_start went out
// first), so the last fallback_message item's model is the one those tokens
// bill at (Claude Code's own /cost does the same). On an ordinary turn the
// `message` items just repeat the top-level usage and are never added; the
// DECLINED attempts of a fallback turn are billed on top — see
// declinedAttempts().
function servedModel(msg, u) {
  const its = u && u.iterations;
  if (Array.isArray(its)) {
    for (let i = its.length - 1; i >= 0; i--) {
      const it = its[i];
      if (it && it.type === 'fallback_message' && typeof it.model === 'string' && it.model) return it.model;
    }
  }
  return msg.model || 'unknown';
}

// The per-message reasoning-effort level Claude Code ≥ 2.1.212 writes on each
// assistant transcript entry (a short lowercase word: low/medium/high/xhigh/max).
// Non-levels: "auto"/"default" mean "no explicit level" (the /effort echo
// parser already clears the chip for "set to auto") — never a chip or an
// effort-spend bucket of their own.
const NON_EFFORT_LEVELS = new Set(['auto', 'default', 'none', 'off', 'unset', 'adaptive']);
function recordedEffort(v) {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return /^[a-z]{1,12}$/.test(s) && !NON_EFFORT_LEVELS.has(s) ? intern(s) : undefined;
}

// Declined attempts of a server-side refusal fallback turn that are BILLED.
// platform.claude.com "Refusals and fallback" (Billing and rate limits,
// verified 2026-12-11): "Every attempt that produced output, including one
// that declined partway through its response, is billed separately. The
// usage.iterations array is the per-attempt record of what you're billed. The
// top-level usage counts describe only the attempt that produced the returned
// message." A declined hop is an ordinary `message` item BEFORE the
// `fallback_message` (one per hop in a chain), at the rates of the model that
// ran it — so every such item with output_tokens > 0 (a mid-output decline)
// is its own entry. A decline BEFORE any output (output 0) is billed only for
// the categories bio / frontier_llm / reasoning_extraction, and the iteration
// carries no category, so those stay unmodelled (an under-count, never a
// guess). Sticky routing (a fallback_message with no message item) adds
// nothing; an ordinary turn has no fallback_message, so its message items —
// copies of the top-level usage — are never added.
function declinedAttempts(its) {
  const fb = its.findIndex((it) => it && it.type === 'fallback_message');
  if (fb <= 0) return [];
  return its.slice(0, fb).filter((it) => it && it.type === 'message' && num(it.output_tokens) > 0);
}

// Advisor-tool sub-inferences (Claude Code's advisor, API server tool
// advisor_20260301): each is a usage.iterations[] item of type
// "advisor_message" with its OWN model and token counts, billed at the
// advisor model's rates and EXCLUDED from the top-level usage — so without
// this they were invisible spend. One extra entry per advisor iteration,
// inheriting the executor entry's time/session/project/source; key suffix
// keeps them unique and replay-stable. The billed declined attempts of a
// refusal fallback (mark.dec) expand the same way, keyed ':dec<i>'; each is a
// helper entry (`declined`), never "the model you're using" in the presence.
function iterationEntry(parent, it, model, speed, kind, key) {
  const cc = it.cache_creation;
  let w5, w1;
  if (cc && (typeof cc.ephemeral_5m_input_tokens === 'number' || typeof cc.ephemeral_1h_input_tokens === 'number')) {
    w5 = num(cc.ephemeral_5m_input_tokens); w1 = num(cc.ephemeral_1h_input_tokens);
  } else { w5 = num(it.cache_creation_input_tokens); w1 = 0; }
  const e = {
    ts: parent.ts,
    provider: 'anthropic',
    model: intern(model),
    source: parent.source,
    speed: intern(speed),
    serviceTier: parent.serviceTier,
    geoUs: parent.geoUs,
    inputTokens: num(it.input_tokens),
    outputTokens: num(it.output_tokens),
    cacheWrite5m: w5,
    cacheWrite1h: w1,
    cacheRead: num(it.cache_read_input_tokens),
    webSearches: 0,
    sessionId: parent.sessionId,
    project: parent.project,
    sidechain: parent.sidechain,
    // Both flags on every iteration entry (one literal shape for both kinds).
    advisor: kind === 'advisor',
    declined: kind === 'declined',
    key,
  };
  e.cost = costForEntry(e);
  return e;
}
function iterationEntries(parent, mark) {
  if (!mark) return [];
  const out = [];
  (mark.adv || []).forEach((it, i) => {
    const model = typeof it.model === 'string' && it.model ? it.model : (mark.advModel || parent.model);
    out.push(iterationEntry(parent, it, model, 'standard', 'advisor', parent.key + ':adv' + i));
  });
  (mark.dec || []).forEach((it, i) => {
    // Its own model; a hop without one is the REQUESTED model, which
    // message.model still names after a mid-stream decline. Speed: the item's
    // own if recorded, else the turn's — a fast request runs every hop fast
    // where that model has fast mode (priceFor applies fast only on rows with a
    // fast rate); a hop whose fast limit was hit and ran standard can't be seen.
    const model = typeof it.model === 'string' && it.model ? it.model : (mark.reqModel || parent.model);
    const speed = typeof it.speed === 'string' && it.speed ? it.speed
      : CLAUDE_FAST_IDS.has(model) ? 'fast' : parent.speed;
    out.push(iterationEntry(parent, it, model, speed, 'declined', parent.key + ':dec' + i));
  });
  return out;
}

// ---------------------------------------------------------------------------
// PARSE + mtime CACHE
//
// In-memory cache keyed by filepath: { mtimeMs, entries, sessionMeta }.
// Parsing is the expensive part and is skipped entirely for files whose mtime
// is unchanged; the arithmetic rollup is cheap and redone every request.
// ---------------------------------------------------------------------------

const fileCache = new Map();

// Parse a single .jsonl file into normalized entries + per-session metadata,
// with per-file dedup applied. Malformed lines (incl. a partial trailing write
// on a live session) are caught and skipped — this is normal, not an error.
function parseFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    // Read failed — e.g. the file is locked mid-write by Claude Code (common on
    // Windows). Return null (not empty) so the caller does NOT cache this as
    // "no data" and instead retries on the next request.
    return null;
  }
  const lines = raw.split('\n');
  const entries = [];
  const seen = new Map();       // per-file dedup: key -> index in entries
  const marks = [];             // parallel to entries: parse-time marks (see below)
  const sessionMeta = {};       // sessionId -> { firstUserText, project }
  const ultracodeSessions = []; // sessions whose prompts invoked ultracode
  const effortEvents = [];      // time-stamped /effort changes parsed from the transcript
  // Where the MAIN thread stopped (see claudeConvStep) + newest subagent line.
  const openTools = new Map();
  const convSt = { caveat: false };
  let convKind = null, convTs = 0, convSid = '', sideTs = 0;
  const desktopLogins = [];     // [{at, key}] — see noteDesktopAccounts

  for (const line of lines) {
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch (_) {
      continue; // partial/truncated line — skip
    }
    if (!rec || typeof rec !== 'object') continue;

    // Which account a Claude Desktop session runs with (hashed at once; the
    // raw ids never leave this line).
    if (rec.type === 'attachment') {
      const a = rec.attachment;
      if (a && a.type === 'credential_org' && rec.entrypoint === 'claude-desktop' && typeof a.accountUuid === 'string') {
        const at = Date.parse(rec.timestamp), key = claudeAccountKey({ accountUuid: a.accountUuid });
        if (isFinite(at) && key) desktopLogins.push({ at, key });
      }
      continue;
    }

    if (rec.type === 'user' || rec.type === 'assistant' || rec.type === 'system') {
      const t = Date.parse(rec.timestamp);
      if (isFinite(t)) {
        if (rec.isSidechain === true) {
          if (t > sideTs) sideTs = t;
          if (!convSid && typeof rec.sessionId === 'string') convSid = rec.sessionId;
        } else {
          const k = claudeConvStep(rec, openTools, convSt);
          if (k) {
            convKind = k; convTs = t;
            if (typeof rec.sessionId === 'string' && rec.sessionId) convSid = rec.sessionId;
          }
        }
      }
    }

    // Each user record is either a real prompt or a local-command invocation
    // (`/effort`, `/model`, …, plus their <local-command-stdout> echoes).
    if (rec.type === 'user') {
      const sid = rec.sessionId || '';
      const txt = userText(rec);
      const cmd = parseLocalCommand(txt);
      // First real prompt per session → title fallback (commands make bad titles).
      if (sid && !cmd && !sessionMeta[sid]) {
        sessionMeta[sid] = {
          firstUserText: txt.trim(),
          project: rec.cwd || '',
        };
      }
      if (cmd) {
        // `/effort <level>` applies to the live session only and is persisted
        // nowhere — but the invocation IS in the transcript. Parse it into a
        // time-stamped event: works retroactively, no hook required.
        if (sid && cmd.name === '/effort' && cmd.args) {
          const ts = Date.parse(rec.timestamp);
          const ev = parseEffortArgs(cmd.args, ultracodeToggleEra(rec));
          if (ev && isFinite(ts)) effortEvents.push({ sessionId: sid, ts, ...ev });
        }
        // Bare `/effort` (the interactive picker, the desktop-app default)
        // leaves args empty — the chosen level only exists in the CLI's
        // confirmation echo. Parse that too. Inline usage produces both a
        // command event and an echo event with the same value — harmless,
        // the join reads them as identical state snapshots.
        if (sid && cmd.stdout) {
          const ev = parseEffortStdout(cmd.stdout, ultracodeToggleEra(rec));
          const ts = Date.parse(rec.timestamp);
          if (ev && isFinite(ts)) effortEvents.push({ sessionId: sid, ts, ...ev });
        }
        // Command records and their stdout echoes are not prompt text —
        // never keyword-flag ultracode from them.
      } else if (sid && /\bultracode\b/i.test(txt)) {
        // The keyword in a real prompt opts the whole session in — works
        // retroactively, even before any effort source was set up.
        ultracodeSessions.push(sid);
      }
      continue;
    }

    if (rec.type !== 'assistant') continue;
    const e = normalize(rec);
    if (!e) continue;
    // Parse-time marks kept in a SIDE array, never on the entry: adding then
    // deleting properties flips a V8 object into slow dictionary mode — on
    // every entry (current transcripts carry iterations on nearly every line)
    // that was 3.4× the heap. iters = this line carries usage.iterations (only
    // the FINAL line of a multi-block message does); adv = its advisor calls;
    // dec = the billed declined attempts of a refusal fallback (reqModel = the
    // requested model message.model names, for a hop without its own model).
    const its = rec.message.usage.iterations;
    const mark = Array.isArray(its) && its.length ? {
      iters: true,
      adv: its.filter((it) => it && it.type === 'advisor_message'),
      advModel: typeof rec.advisorModel === 'string' ? rec.advisorModel : '',
      dec: declinedAttempts(its),
      reqModel: typeof rec.message.model === 'string' ? rec.message.model : '',
    } : null;
    const at = seen.get(e.key);
    if (at !== undefined) {
      // Per-file dedup. Claude Code ≥ 2.1.281 writes one line per content
      // block, all sharing message.id; in subagent transcripts the EARLY lines
      // carry the streaming PARTIAL usage (e.g. 8 output tokens) and a later
      // line the final count (297). First-wins kept the partial copy and lost
      // ~99% of those messages' output. Keep the FULLER copy (more output;
      // tie → the one carrying usage.iterations, which only the final line
      // has) at the FIRST line's timestamp — when the request was made.
      const prev = entries[at];
      if (e.outputTokens > prev.outputTokens || (e.outputTokens === prev.outputTokens && mark && !marks[at])) {
        e.ts = prev.ts;
        e.cost = costForEntry(e);
        entries[at] = e;
        marks[at] = mark;
      }
      continue;
    }
    seen.set(e.key, entries.length);
    entries.push(e);
    marks.push(mark);

    // Record project path for sessions even if no user record was seen.
    if (e.sessionId && !sessionMeta[e.sessionId]) {
      sessionMeta[e.sessionId] = { firstUserText: '', project: e.project };
    } else if (e.sessionId && sessionMeta[e.sessionId] && !sessionMeta[e.sessionId].project) {
      sessionMeta[e.sessionId].project = e.project;
    }
  }
  // Expand advisor sub-inferences and billed declined attempts from the KEPT
  // copy of each message. The marks array is local, so nothing transient ever
  // reaches the mtime cache.
  let expanded = entries;
  if (marks.some((m) => m && (m.adv.length || m.dec.length))) {
    expanded = [];
    entries.forEach((e, i) => {
      expanded.push(e);
      for (const a of iterationEntries(e, marks[i])) expanded.push(a);
    });
  }
  const conv = convSid && (convKind || sideTs)
    ? { provider: 'claude', sessionId: convSid, kind: convKind, ts: convTs, open: Array.from(openTools.values()), sideTs }
    : null;
  return { entries: expanded, sessionMeta, ultracodeSessions, effortEvents, conv, desktopLogins };
}

// ---------------------------------------------------------------------------
// OPENAI CODEX PARSER
// Codex rollout files are JSONL event streams:
//   {"timestamp":"ISO","type":"session_meta"|"turn_context"|"event_msg"|…,
//    "payload":{…}}
// Usage arrives in event_msg payloads of type "token_count":
//   payload.info.last_token_usage   — the newest response's usage
//   payload.info.total_token_usage  — cumulative session usage
// with { input_tokens (INCLUDES cached), cached_input_tokens, output_tokens
// (includes reasoning), reasoning_output_tokens, total_tokens }.
// Model + reasoning effort come from turn_context; the session id and cwd
// from the FIRST session_meta; the first user prompt from user_message
// (legacy) / item_completed UserMessage (paginated, Codex >= 0.147.0) events.
// Shapes verified against a real rollout written by codex 0.144.3, and
// against openai/codex main (codex-rs/protocol, codex-rs/rollout) 2026-12-11.
// ---------------------------------------------------------------------------
const CODEX_USAGE_FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'];
function diffUsage(tot, prev) {
  const d = {};
  for (const k of CODEX_USAGE_FIELDS) d[k] = Math.max(0, num(tot[k]) - num(prev[k]));
  return d;
}
// Every field of a cumulative total at least the previous one's (a missing
// field counts as 0, like num()).
function usageAdvanced(tot, prev) {
  return CODEX_USAGE_FIELDS.every((k) => num(tot[k]) >= num(prev[k]));
}

// The quota family of a rate_limits snapshot (`limit_id`). Absent / empty =
// 'codex', as in Codex's own merge_rate_limit_fields; normalised like its
// normalize_limit_id (lowercase, '-' → '_'). null = unusable → ignored.
function codexLimitFamily(v) {
  if (v == null || v === '') return 'codex';
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase().replace(/-/g, '_');
  if (!s) return 'codex';
  return /^[a-z0-9_]{1,40}$/.test(s) && !METER_KEY_RESERVED.has(s) ? s : null;
}

// Model providers that run on the user's OWN hardware (or a server they run
// themselves): nobody bills per token, so their usage costs $0 and their
// model names (gpt-oss:20b, qwen2.5-coder:7b…) never reach a price table
// (no "unknown model" line, no borrowed default rate).
//   Codex (session_meta.model_provider / thread_settings.model_provider_id):
//   its built-in OSS providers "ollama" and "lmstudio" (model-provider-info
//   OLLAMA_OSS_PROVIDER_ID / LMSTUDIO_OSS_PROVIDER_ID), "oss" (the single
//   --oss provider id of older releases) and "ollama-chat" (removed, older
//   rollouts still carry it).
//   Continue (`provider` on every tokensGenerated event): Ollama, LM Studio,
//   llama.cpp, llamafile, Msty, text-generation-webui, Docker Model Runner,
//   Lemonade, Llama Stack and vLLM (core/llm/llms providerName values).
// Ollama's paid cloud models ride the same provider; they bill by
// subscription, not per token, so $0 is still the honest per-token figure.
const LOCAL_MODEL_PROVIDERS = new Set(['ollama', 'lmstudio', 'oss', 'ollama-chat',
  'llama.cpp', 'llamacpp', 'llamafile', 'msty', 'text-gen-webui', 'docker', 'lemonade', 'llamastack', 'vllm']);

// Codex >= 0.151.0 sends NO service tier on a guardian-reviewer request
// (core/src/client.rs: header x-codex-guardian: reviewer → request.service_tier
// = None), whatever the reviewer thread's own settings say.
const CODEX_GUARDIAN_NO_TIER = versionNum('0.151.0');
// Forks made by Codex >= 0.152 stamp their own startup thread_settings_applied
// with the thread_id — the fork boundary parseCodexFile looks for.
const CODEX_FORK_BOUNDARY_MIN = versionNum('0.152.0');

// Codex's thread_settings.service_tier is the tier the session SELECTED, not
// the one billed: per request Codex drops a tier the model's catalog entry
// doesn't list (ModelInfo::service_tier_for_request; flex always passes) and
// the explicit-standard "default". An entry therefore counts as Fast /
// Ultrafast only on a row with a published multiplier — the same rows
// openaiSpeedMult prices — so a priority turn on a model without a Fast price
// is a standard message, not a zero-premium "fast" one.
function codexSpeedFor(model, tier, ts) {
  if (tier !== 'priority' && tier !== 'fast' && tier !== 'ultrafast') return 'standard';
  const p = priceForOpenAI(model, ts);
  return (tier === 'ultrafast' ? p.ultrafastMult : p.fastMult) ? 'fast' : 'standard';
}

// Compressed rollouts (*.jsonl.zst, see codexRolloutFiles). zlib's zstd is
// Node >= 22.15 / 23.8 (the packaged executables build on Node 22.x, which
// has it); older Node skips them with one log line.
// Returns the text, null = transient (retried next request) or undefined =
// permanent (an empty parse is cached until the file's mtime changes).
const ZSTD_MAX_OUT = require('buffer').constants.MAX_STRING_LENGTH; // can't become a string past this anyway
let zstdMissingWarned = false;
const zstdBadWarned = new Set();
function readCodexZst(f) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    if (!zstdMissingWarned) {
      zstdMissingWarned = true;
      console.warn(`[nightglass] compressed Codex rollouts (*.jsonl.zst) skipped — reading them needs Node >= 22.15 or >= 23.8 (running ${process.version})`);
    }
    return undefined;
  }
  let buf;
  try { buf = fs.readFileSync(f); } catch (_) { return null; }
  try {
    return zlib.zstdDecompressSync(buf, { maxOutputLength: ZSTD_MAX_OUT }).toString('utf8');
  } catch (err) {
    if (!zstdBadWarned.has(f)) {
      zstdBadWarned.add(f);
      console.warn(`[nightglass] could not decompress Codex rollout ${path.basename(f)}: ${err.code || err.message}`);
    }
    return undefined;
  }
}

const CODEX_EMPTY_PARSE = () => ({ entries: [], sessionMeta: {}, ultracodeSessions: [], effortEvents: [], codexRateSnapshot: null, conv: null });

function parseCodexFile(filePath) {
  let raw;
  if (filePath.endsWith('.zst')) {
    raw = readCodexZst(filePath);
    if (raw === null) return null;
    if (raw === undefined) return CODEX_EMPTY_PARSE();
  } else {
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch (_) {
      return null; // locked mid-write — retry next request, do not cache
    }
  }
  // The file's own name without .jsonl / .jsonl.zst — the identity of a
  // rollout without a session_meta. Shared by both forms so a compressed
  // rollout keeps its plain twin's keys (global dedup + archive identity).
  const base = path.basename(filePath).replace(/\.jsonl(\.zst)?$/, '');
  const entries = [];
  const sessionMeta = {};
  let sid = '';
  let groupSid = ''; // session the rollout's usage belongs to (see session_meta)
  let isSub = false; // a subagent rollout (spawned agent, auto-reviewer, /review)
  let isGuardian = false; // the auto-reviewer's own rollout (see token_usage_record)
  // FORKS (/fork, `codex fork`, spawn_agent fork mode) copy the parent's
  // history into the child's rollout, re-stamped with the fork time — its
  // session_meta and every token_count included. The FIRST session_meta is
  // the file's own (Codex's recorder uses the same rule); everything before
  // the child's own startup snapshot (the first thread_settings_applied whose
  // thread_id is the file's own id — Codex's fork boundary, core/src/agent/
  // history.rs) is inherited: no entries, no rate readings, no live state.
  // LIMITATION: Codex < 0.152 wrote no thread_id on that snapshot, so those
  // forks still count their copy (fail open, as before). The boundary is
  // honoured only when the file's FIRST session_meta (the version that made
  // the fork) is >= 0.152: resuming an older fork on a newer Codex appends an
  // owned snapshot at the RESUME point, and taking that as the boundary would
  // drop every own turn before it. An unknown version fails open too.
  let metaSeen = false;
  let ownId = '';
  let forked = false;
  let boundaryAt = -1;    // entries.length at the boundary
  let cliVersion = 0;     // versionNum(session_meta.cli_version), 0 = unknown
  let providerId = '';    // model provider; '' = not recorded (older rollouts)
  // Where the turn stopped (live state for the Discord art): turn start/end
  // events and tool calls still waiting for their output.
  const openCalls = new Map();
  let convKind = null, convTs = 0;
  let project = '';
  let model = 'gpt-unknown';
  let effort = null;
  let serviceTier = 'standard'; // REQUESTED tier from thread_settings_applied (state snapshot)
  let prevTotal = null;
  let pendingSearches = 0; // billed web searches since the last usage entry
  // Codex token_count events also carry a rate_limits snapshot of the ChatGPT
  // account's Codex allowance — official meters, straight from the local log.
  // Snapshots come one per quota FAMILY (`limit_id`) and Codex persists only
  // the LAST family recorded for a response, so "the newest snapshot of any
  // kind" can be another model's quota (codex_bengalfox / gpt-5.2-codex-sonic,
  // a Reserve bucket). Only the 'codex' family counts, and each window (slot)
  // keeps its OWN newest usable reading: Codex 0.175 merges partial updates
  // that carry one window only.
  let rateWins = null;    // { primary?: {ts, w}, secondary?: {ts, w} }
  let rateLatest = null;  // newest codex-family snapshot of ANY shape: {ts, reached}
  let ratePlan = null;    // newest non-null plan_type: {ts, v}
  let rateCredits = null; // newest credits snapshot: {ts, v}
  // token_count events can precede the first turn_context in a rollout; buffer
  // those entries and backfill the model (and cost) once it is known instead
  // of leaving a "gpt-unknown" row on the dashboard.
  const preModelEntries = [];
  const recEntries = []; // guardian rollouts: one entry per token_usage_record

  // A guardian-reviewer request carries no tier on current Codex.
  const tierNow = () => (isGuardian && cliVersion >= CODEX_GUARDIAN_NO_TIER ? 'standard' : serviceTier);
  // One usage entry from a Codex TokenUsage object. Every field stays in the
  // literal (memory rule: no add-then-delete on entry objects).
  const usageEntry = (u, ts, o) => {
    const input = num(u.input_tokens), cached = num(u.cached_input_tokens), output = num(u.output_tokens);
    if (input + output <= 0) return null;
    // cache_write_input_tokens (rollouts ≥ 0.145) is ALSO a subset of input,
    // disjoint from cached; absent in older rollouts → 0.
    const written = Math.min(num(u.cache_write_input_tokens), Math.max(0, input - cached));
    const local = LOCAL_MODEL_PROVIDERS.has(providerId);
    const e = {
      ts,
      provider: 'openai',
      model: o.model,
      source: 'codex',
      // Ultrafast (2026-09-29, GPT-6 Astra) is a faster, pricier tier of the
      // same kind — speed 'fast' keeps the fast-mode spend and chips; its own
      // multiplier comes from serviceTier (openaiSpeedMult).
      speed: local ? 'standard' : codexSpeedFor(o.model, o.tier, ts),
      serviceTier: intern(local ? 'standard' : o.tier), // a local server has no tiers
      // OpenAI semantics: input INCLUDES cached and cache-written; split so
      // tokensOf() and the per-category cost both come out right.
      inputTokens: Math.max(0, input - cached - written),
      outputTokens: output,
      cacheWrite5m: written,
      cacheWrite1h: 0,
      cacheRead: cached,
      webSearches: o.webSearches || 0,
      sessionId: groupSid || sid || base,
      project,
      sidechain: o.sidechain, // never the "what you're running" model (activeNow)
      // Parse-time effort lives in its own immutable field; annotateModes
      // seeds from it every pass, so e.effort stays a pure per-pass output
      // (cached entries are re-annotated on every request).
      parseEffort: o.effort,
      key: o.key,
    };
    if (local) { e.cost = 0; e.costFromSource = true; } // nothing re-prices it
    else e.cost = costForEntry(e);
    return e;
  };
  const noteRateLimits = (rl, ts) => {
    if (!rl || typeof rl !== 'object') return;
    // Only OpenAI's own Codex quota: a custom provider can report quota
    // headers of its own (Codex 0.175 shows them in /status).
    if (providerId && providerId !== 'openai') return;
    if (codexLimitFamily(rl.limit_id) !== 'codex') return;
    for (const slot of ['primary', 'secondary']) {
      const w = rl[slot];
      // An at-limit snapshot can carry a window without used_percent.
      if (!w || typeof w !== 'object' || typeof w.used_percent !== 'number' || !isFinite(w.used_percent)) continue;
      rateWins = rateWins || {};
      if (!rateWins[slot] || ts >= rateWins[slot].ts) rateWins[slot] = { ts, w };
    }
    // rate_limit_reached_type is set only on the snapshot written right after
    // a usage-limit 429 (Codex never carries it forward), which is often one
    // without used_percent — so it is read from the newest snapshot of any shape.
    if (!rateLatest || ts >= rateLatest.ts) {
      rateLatest = { ts, reached: typeof rl.rate_limit_reached_type === 'string' ? rl.rate_limit_reached_type : null };
    }
    // plan_type arrives only over Codex's websocket transport (null on header
    // snapshots), credits on both: keep the newest non-null of each.
    if (typeof rl.plan_type === 'string' && rl.plan_type && (!ratePlan || ts >= ratePlan.ts)) ratePlan = { ts, v: rl.plan_type };
    if (rl.credits && typeof rl.credits === 'object' && (!rateCredits || ts >= rateCredits.ts)) rateCredits = { ts, v: rl.credits };
  };

  for (const line of raw.split('\n')) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; } // partial trailing write
    if (!rec || typeof rec !== 'object') continue;
    const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};

    if (rec.type === 'event_msg' || rec.type === 'response_item') {
      const k = codexConvStep(rec.type, p, openCalls);
      const t = k ? Date.parse(rec.timestamp) : NaN;
      if (k && isFinite(t)) { convKind = k; convTs = t; }
    }

    if (rec.type === 'session_meta') {
      if (metaSeen) {
        // Copied fork history: never re-identify the file.
        if (typeof p.id === 'string' && p.id && p.id !== ownId) forked = true;
        continue;
      }
      metaSeen = true;
      ownId = typeof p.id === 'string' ? p.id : '';
      if (p.forked_from_id) forked = true;
      sid = p.session_id || p.id || sid;
      // Subagent rollouts (spawn_agent threads, the auto-reviewer, /review,
      // memory consolidation): source {subagent: …} / {internal: …} and/or
      // parent_thread_id. Current Codex already gives them the ROOT's
      // session_id; legacy ones (< 0.144) only carry their own thread id, so
      // group them under the parent — one session, like Claude Code
      // subagents. `sid` (= session_id, else the file's own id) feeds the
      // dedup key and sessionMeta, so for a CURRENT subagent it is the ROOT
      // id, shared with the parent's rollout. That is harmless for the key,
      // which also carries the ms timestamp and this thread's own cumulative
      // total; sessionMeta merges first-fill and subagents never set the
      // title, so the root's own prompt wins.
      const so = p.source && typeof p.source === 'object' ? p.source : null;
      const src = so ? so.subagent : null;
      isGuardian = !!((so && (so.internal === 'guardian' || (src && typeof src === 'object' && src.other === 'guardian')))
        || p.thread_source === 'guardian_review');
      isSub = !!(src || (so && so.internal) || p.parent_thread_id || p.thread_source === 'subagent' || isGuardian);
      const parentId = p.parent_thread_id || (src && src.thread_spawn && src.thread_spawn.parent_thread_id) || '';
      groupSid = p.session_id || (isSub && parentId) || sid;
      project = p.cwd || project;
      cliVersion = typeof p.cli_version === 'string' ? versionNum(p.cli_version) : 0;
      if (typeof p.model_provider === 'string' && p.model_provider) providerId = p.model_provider.toLowerCase();
      if (sid && !sessionMeta[sid]) sessionMeta[sid] = { firstUserText: '', project };
      continue;
    }
    if (rec.type === 'turn_context') {
      if (p.model) {
        model = String(p.model);
        while (preModelEntries.length) {
          const pe = preModelEntries.pop();
          pe.model = model;
          if (pe.costFromSource) continue; // a local model stays $0
          // The speed depends on the price row (codexSpeedFor): resolve it
          // again now the model is known — gpt-unknown has no multiplier.
          pe.speed = codexSpeedFor(model, pe.serviceTier, pe.ts);
          pe.cost = costForEntry(pe);
        }
      }
      const eff = p.effort ||
        (p.collaboration_mode && p.collaboration_mode.settings && p.collaboration_mode.settings.reasoning_effort);
      if (eff) effort = String(eff);
      continue;
    }
    // Requested service tier (state snapshot, latest wins).
    // thread_settings_applied.thread_settings.service_tier is the session's
    // tier PREFERENCE, including a model default the TUI resolved (GPT-6
    // Sol/Luna → "priority"). It is not the billed tier: per request Codex
    // drops the explicit-standard sentinel "default", any tier the model's
    // catalog entry doesn't list (flex always passes), an unadvertised tier on
    // Bedrock, and every tier on guardian-reviewer requests. Values: priority
    // (Fast; "fast" is its config alias), flex, default, catalog ids such as
    // ultrafast; absent = no tier (core never applies the catalog default).
    if (rec.type === 'event_msg' && p.type === 'thread_settings_applied') {
      const tset = p.thread_settings && typeof p.thread_settings === 'object' ? p.thread_settings : {};
      const st = tset.service_tier;
      serviceTier = typeof st === 'string' && st ? st.toLowerCase() : 'standard';
      if (typeof tset.model_provider_id === 'string' && tset.model_provider_id) providerId = tset.model_provider_id.toLowerCase();
      if (forked && boundaryAt < 0 && ownId && p.thread_id === ownId && cliVersion >= CODEX_FORK_BOUNDARY_MIN) {
        // The fork boundary (see above): the copied readings above it are the
        // parent's old ones under new timestamps, its turn events not this
        // thread's live state.
        boundaryAt = entries.length;
        rateWins = null; rateLatest = null; ratePlan = null; rateCredits = null;
        convKind = null; convTs = 0; openCalls.clear();
        pendingSearches = 0;
      }
      continue;
    }
    // First prompt = the session title. Legacy rollouts write a user_message
    // event; PAGINATED rollouts (Codex >= 0.147.0 TUI, >= 0.148.0 `codex
    // exec`, every non-ephemeral thread) persist only item_completed
    // {item:{type:'UserMessage', content:[{type:'text', text}, …]}}, whose text
    // parts are joined the way Codex's UserMessageItem::message does it.
    // Subagent rollouts never set it: a current one carries the ROOT's
    // session_id, so its synthetic prompt would become the root's title.
    if (rec.type === 'event_msg' && (p.type === 'user_message' || p.type === 'item_completed')) {
      let txt = null;
      if (p.type === 'user_message') txt = typeof p.message === 'string' ? p.message : null;
      else if (p.item && p.item.type === 'UserMessage' && Array.isArray(p.item.content)) {
        txt = p.item.content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('');
      }
      if (txt !== null && !isSub && sid && sessionMeta[sid] && !sessionMeta[sid].firstUserText) {
        sessionMeta[sid].firstUserText = txt.replace(/\s+/g, ' ').trim();
      }
      continue;
    }
    // Web searches: OpenAI bills its web_search tool per SEARCH action
    // ("Search actions incur a tool call cost"; $10 per 1K calls,
    // OPENAI_WEB_SEARCH_PER_CALL); the search content tokens are billed at
    // model rates and already arrive in the response's usage. open_page /
    // find_in_page actions are not counted — OpenAI doesn't say they are
    // billed. Codex persists web_search_call items in both history modes,
    // before the token_count of the response they belong to.
    if (rec.type === 'response_item' && p.type === 'web_search_call') {
      const a = p.action;
      if (a && typeof a === 'object' && a.type === 'search' && p.status !== 'failed') pendingSearches++;
      continue;
    }
    // Guardian usage (Codex >= 0.175.0): auto-review, background review
    // compaction and guardian-v2 classifier requests are recorded in the
    // REQUESTING session's rollout as raw_response_completed with a
    // `guardian` attribution (persisted only with one). No tier is recorded
    // (reviewer requests send none), and guardian.model is whatever made the
    // request — never fall back to this thread's model or effort.
    // incomplete_error responses still reported usage: billed.
    if (rec.type === 'event_msg' && p.type === 'raw_response_completed') {
      const g = p.guardian;
      if (!g || typeof g !== 'object' || !p.token_usage || typeof p.token_usage !== 'object'
        || typeof p.response_id !== 'string' || !p.response_id) continue;
      const ts = Date.parse(rec.timestamp);
      if (!isFinite(ts)) continue;
      const e = usageEntry(p.token_usage, ts, {
        model: typeof g.model === 'string' && g.model ? g.model : 'gpt-unknown',
        tier: 'standard', effort: null, sidechain: true, key: 'cxr:' + p.response_id,
      });
      if (e) entries.push(e);
      continue;
    }
    // A non-ephemeral reviewer ALSO writes its own rollout, with the same
    // response ids in top-level token_usage_record lines. Read them ONLY in a
    // guardian rollout (Codex writes one for every response of every session;
    // in a main rollout token_count already carries that usage), under the
    // same cxr:<response_id> key, so the response counts once. Records copied
    // from a forked parent carry the parent's thread_id and are skipped.
    if (rec.type === 'token_usage_record') {
      if (!isGuardian) continue;
      const rid = p.response_id;
      if (typeof rid !== 'string' || !rid || !p.usage || typeof p.usage !== 'object') continue;
      if (ownId && typeof p.thread_id === 'string' && p.thread_id && p.thread_id !== ownId) continue;
      const ts = Date.parse(rec.timestamp);
      if (!isFinite(ts)) continue;
      const m = typeof p.model === 'string' && p.model ? p.model : model;
      const e = usageEntry(p.usage, ts, { model: m, tier: tierNow(), effort, sidechain: true, key: 'cxr:' + rid });
      if (e) { recEntries.push(e); if (m === 'gpt-unknown') preModelEntries.push(e); }
      continue;
    }
    if (rec.type === 'event_msg' && p.type === 'token_count') {
      const info = p.info && typeof p.info === 'object' ? p.info : {};
      const ts = Date.parse(rec.timestamp);
      if (!isFinite(ts)) continue;
      noteRateLimits(p.rate_limits, ts);
      const tot = info.total_token_usage && typeof info.total_token_usage === 'object' ? info.total_token_usage : null;
      const last = info.last_token_usage && typeof info.last_token_usage === 'object' ? info.last_token_usage : null;
      // The usage is what the cumulative total ADVANCED by. Codex re-emits
      // token_count with an UNCHANGED total when only the rate limits moved
      // (every request's headers up to 0.130; still on local compaction,
      // usage/spend-limit errors and attempts that end without
      // response.completed), and on incomplete / resampled responses it adds
      // to the total while last_token_usage still holds the PREVIOUS
      // response. The delta is 0 for a re-emit, the response itself normally
      // and the real usage of an incomplete one. last_token_usage is used
      // only when the total went DOWN (fill_to_context_window resets it; its
      // own "usage" has no input or output) or there is no earlier total.
      // The rate limits of a re-emit were read above. LIMITATION: a
      // REFERENCED fork (paginated, >= 0.147) copies no token_count but seeds
      // its token info with the parent's last one; if its first request ends
      // before any output, that seed's re-emit is the file's first token_count
      // and its last_token_usage (the parent's last response) counts again.
      let u;
      if (tot && prevTotal && usageAdvanced(tot, prevTotal)) u = diffUsage(tot, prevTotal);
      else u = last || (tot && prevTotal ? diffUsage(tot, prevTotal) : tot);
      if (tot) prevTotal = tot;
      if (!u) continue;
      const e = usageEntry(u, ts, {
        model, tier: tierNow(), effort, sidechain: isSub, webSearches: pendingSearches,
        // Replay-safe key: a resumed rollout replaying the same cumulative
        // snapshot at the same timestamp dedups to one entry. Falls back to
        // the filename so sid-less files can never collide with each other.
        key: 'cx:' + (sid || base) + ':' + ts + ':' + (tot ? num(tot.total_tokens) : num(u.input_tokens) + num(u.output_tokens)),
      });
      if (!e) continue;
      pendingSearches = 0;
      entries.push(e);
      if (model === 'gpt-unknown') preModelEntries.push(e);
      continue;
    }
  }
  // A guardian rollout's token_usage_record entries replace its token_count
  // ones (same usage, one per response; token_count carries no response id
  // to dedup against the parent's copy). One written by Codex before the
  // records existed keeps the token_count path.
  const own = isGuardian && recEntries.length ? recEntries
    : boundaryAt > 0 ? entries.slice(boundaryAt) : entries;
  const convSid = groupSid || sid || base;
  // A subagent rollout only ever signals "the session's helpers are busy".
  const subActiveTs = isSub && (convKind === 'prompt' || convKind === 'tool_use' || convKind === 'tool_result') ? convTs : 0;
  const conv = convKind
    ? (isSub ? { provider: 'codex', sessionId: convSid, kind: null, ts: 0, open: [], sideTs: convTs, subActiveTs }
      : { provider: 'codex', sessionId: convSid, kind: convKind, ts: convTs, open: Array.from(openCalls.values()), sideTs: 0, subActiveTs: 0 })
    : null;
  let rate = null;
  if (rateWins || rateLatest || ratePlan || rateCredits) {
    const wts = rateWins ? Object.values(rateWins).map((x) => x.ts) : [];
    rate = {
      ts: wts.length ? Math.max(...wts) : (rateLatest ? rateLatest.ts : 0),
      windows: rateWins || {}, latest: rateLatest, plan: ratePlan, credits: rateCredits,
    };
  }
  return { entries: own, sessionMeta, ultracodeSessions: [], effortEvents: [], codexRateSnapshot: rate, conv };
}

// Merge the per-file Codex rate readings (parseCodexFile's codexRateSnapshot)
// into one: the newest reading PER WINDOW across all rollouts, so a newer
// file that reported one window can't hide an older file's other window;
// the newest extras likewise. Also used to lay an account reading
// (refreshCodexLimits) over the rollouts — each window then comes from
// whichever is fresher.
function mergeCodexRate(acc, rs) {
  if (!rs) return acc;
  const out = acc || { ts: 0, windows: {}, latest: null, plan: null, credits: null };
  for (const slot of ['primary', 'secondary']) {
    const w = rs.windows && rs.windows[slot];
    if (w && (!out.windows[slot] || w.ts > out.windows[slot].ts)) out.windows[slot] = w;
  }
  for (const k of ['latest', 'plan', 'credits']) {
    if (rs[k] && (!out[k] || rs[k].ts > out[k].ts)) out[k] = rs[k];
  }
  if (rs.extra && (!out.extra || rs.ts > out.extraTs)) { out.extra = rs.extra; out.extraTs = rs.ts; }
  const wts = Object.values(out.windows).map((x) => x.ts);
  out.ts = wts.length ? Math.max(...wts) : Math.max(out.ts || 0, rs.ts || 0);
  return out;
}

// Codex counterpart of claudeConvStep: turn_started/task_started open a turn
// (model thinking), a function/custom/shell call without its output yet is a
// running tool, task_complete / turn_aborted end the turn. Codex never
// persists approval requests (ExecApprovalRequest, ApplyPatchApprovalRequest,
// RequestPermissions and RequestUserInput are transient events), so a pending
// approval still reads as a running tool. Its request_user_input TOOL CALL is
// different: a persisted function_call that stays open until the user
// answers — in WAITING_TOOLS, so "waiting".
function codexConvStep(type, p, open) {
  const t = p && p.type;
  if (type === 'event_msg') {
    // A new turn: calls left open by a killed turn (no turn_aborted) are dead.
    if (t === 'task_started' || t === 'turn_started') { open.clear(); return 'prompt'; }
    // A mid-turn user message (steering) is injected into the running turn —
    // keep the open calls. Paginated rollouts persist it as an item_completed
    // UserMessage instead of a user_message.
    if (t === 'user_message' || (t === 'item_completed' && p.item && p.item.type === 'UserMessage')) return 'prompt';
    if (t === 'task_complete' || t === 'turn_complete' || t === 'turn_aborted') { open.clear(); return 'reply'; }
    return null;
  }
  if (t === 'function_call' || t === 'custom_tool_call' || t === 'local_shell_call') {
    const id = p.call_id || p.id;
    // A foreign namespace stays in the stored name, so an MCP tool that
    // happens to be called request_user_input never reads as Codex's own
    // (namespace message_user on current builds, none on older ones).
    const ns = typeof p.namespace === 'string' && p.namespace && p.namespace !== 'message_user' ? p.namespace + '/' : '';
    if (typeof id === 'string') open.set(id, ns + String(p.name || t));
    return 'tool_use';
  }
  if (t === 'function_call_output' || t === 'custom_tool_call_output' || t === 'local_shell_call_output') {
    if (typeof p.call_id === 'string') open.delete(p.call_id);
    return open.size ? 'tool_use' : 'tool_result'; // other calls still running
  }
  return null;
}

// ---------------------------------------------------------------------------
// OTHER-AGENT PARSERS — Gemini CLI, Continue, Cline.
// Each returns the same shape as parseFile/parseCodexFile so parseAll() can
// treat them uniformly. Read-only; formats reverse-engineered from each tool's
// open-source logs. Entries carry provider/source so pricing + breakdowns route
// correctly; a synthetic per-agent fixture covers each in test/.
// ---------------------------------------------------------------------------

// Shared skeleton for an agent usage entry (fields every aggregation reads).
function agentEntry(fields) {
  const e = {
    speed: 'standard', serviceTier: 'standard',
    inputTokens: 0, outputTokens: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0,
    webSearches: 0, sessionId: '', project: '',
    ...fields,
  };
  // Same interning as normalize() — agent logs repeat these just as heavily.
  e.model = intern(e.model); e.source = intern(e.source);
  e.sessionId = intern(e.sessionId); e.project = intern(e.project);
  return e;
}

// Gemini CLI — one JSON object per line; usage records carry a `tokens` object
// ({input,output,cached,thoughts,tool,total} — no cache-write count) and a
// `model` (the id Gemini CLI REQUESTED, even when Google routed the call).
// `input` includes cached (Gemini usageMetadata semantics), so uncached input =
// input - cached, and the tool-use prompt is added to it; thoughts
// (reasoning) bill as output. Dedup within a file by message id, LAST write wins
// (an edited turn is rewritten in place).
function parseGeminiFile(filePath) {
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (_) { return null; }
  const byId = new Map();
  let idx = 0;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    if (!rec || typeof rec !== 'object') continue;
    const tk = rec.tokens;
    if (!tk || typeof tk !== 'object') continue; // not a usage record
    const ts = Date.parse(rec.timestamp || rec.time || rec.createdAt || rec.date || '');
    if (!isFinite(ts)) continue;
    const cached = num(tk.cached);
    const input = num(tk.input);
    const inputTokens = Math.max(0, input - cached) + num(tk.tool);
    const outputTokens = num(tk.output) + num(tk.thoughts);
    if (inputTokens + outputTokens + cached <= 0) continue;
    const sid = String(rec.sessionId || rec.session_id || path.basename(filePath, '.jsonl'));
    const id = String(rec.id || rec.messageId || (sid + ':' + ts + ':' + idx));
    idx++;
    const e = agentEntry({
      ts, provider: 'google', model: String(rec.model || 'gemini-unknown'), source: 'gemini',
      inputTokens, outputTokens, cacheRead: cached,
      sessionId: sid, project: String(rec.projectRoot || rec.cwd || ''),
      key: 'gm:' + id, // the id lives on in the key; a separate field was pure RSS
    });
    e.cost = costForEntry(e);
    byId.set(id, e); // last write wins
  }
  const entries = [...byId.values()];
  const sessionMeta = {};
  for (const e of entries) if (e.sessionId && !sessionMeta[e.sessionId]) sessionMeta[e.sessionId] = { firstUserText: '', project: e.project };
  return { entries, sessionMeta, ultracodeSessions: [], effortEvents: [] };
}

// Continue — dev_data/<ver>/tokensGenerated.jsonl. Records are camelCase
// (model/provider + promptTokens/generatedTokens), sometimes wrapped in a
// {name,timestamp,data} envelope. These are Continue's OWN local estimates (not
// provider-billed), so every entry is flagged `estimate`. No per-record id →
// dedup by file path + line index (stable across appends).
function parseContinueFile(filePath) {
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (_) { return null; }
  const entries = [];
  let i = -1;
  for (const line of raw.split('\n')) {
    i++;
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    if (!rec || typeof rec !== 'object') continue;
    const d = (rec.data && typeof rec.data === 'object') ? rec.data : rec;
    const model = String(d.model || rec.model || '');
    const promptTokens = num(d.promptTokens);
    const generatedTokens = num(d.generatedTokens);
    if (!model || promptTokens + generatedTokens <= 0) continue;
    const ts = Date.parse(rec.timestamp || d.timestamp || rec.eventTime || d.eventTime || '');
    if (!isFinite(ts)) continue;
    const prov = String(d.provider || rec.provider || '').toLowerCase();
    const m = model.toLowerCase();
    // Route to the right pricing table by model family (Continue's provider
    // label is a hint; the model string is authoritative).
    let provider = 'anthropic';
    if (/^(gpt|o[0-9]|codex|chatgpt)/.test(m) || prov.includes('openai')) provider = 'openai';
    else if (m.startsWith('gemini') || prov.includes('google') || prov.includes('gemini')) provider = 'google';
    const e = agentEntry({
      ts, provider, model, source: 'continue', estimate: true,
      inputTokens: promptTokens, outputTokens: generatedTokens,
      sessionId: 'continue', project: '',
      key: 'ct:' + filePath + ':' + i,
    });
    // ...EXCEPT a local / self-hosted provider (Ollama, LM Studio, llama.cpp…,
    // LOCAL_MODEL_PROVIDERS): the model runs on the user's own hardware, so
    // it costs $0 whatever its name looks like (an Ollama "gpt-oss:20b" is
    // not an OpenAI API call) and never reaches a price table.
    if (LOCAL_MODEL_PROVIDERS.has(prov)) { e.cost = 0; e.costFromSource = true; }
    else e.cost = costForEntry(e);
    entries.push(e);
  }
  const sessionMeta = entries.length ? { continue: { firstUserText: '', project: '' } } : {};
  return { entries, sessionMeta, ultracodeSessions: [], effortEvents: [] };
}

// Cline — VS Code extension. ui_messages.json is a JSON array of ClineMessage;
// usage lives on `api_req_started` "say" messages whose `text` is itself a
// JSON string ({tokensIn,tokensOut,cacheWrites,cacheReads,cost}). Cline records
// its OWN cost, so we use it directly. Model id comes from the sibling
// task_metadata.json `model_usage` (state-snapshot: latest entry ≤ req.ts).
// Roo Code (a Cline fork) writes the same task layout, so it parses through
// this same function with source 'roo'; if its api_req_started payload carries
// a modelId, that wins over the metadata timeline (Roo keeps precise model
// state in a SQLite DB Pulse deliberately does not read — zero-dep rule — so
// tasks without either fall back to the 'unknown' label).
function parseClineFile(filePath, source = 'cline') {
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (_) { return null; }
  let msgs;
  try { msgs = JSON.parse(raw); } catch (_) { return { entries: [], sessionMeta: {}, ultracodeSessions: [], effortEvents: [] }; }
  if (!Array.isArray(msgs)) return { entries: [], sessionMeta: {}, ultracodeSessions: [], effortEvents: [] };
  const taskDir = path.dirname(filePath);
  const taskId = path.basename(taskDir);
  // Model usage timeline from task_metadata.json (optional; older tasks lack it).
  let modelUsage = [];
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task_metadata.json'), 'utf8'));
    if (meta && Array.isArray(meta.model_usage)) {
      modelUsage = meta.model_usage
        .filter((u) => u && typeof u.ts === 'number' && u.model_id)
        .sort((a, b) => a.ts - b.ts);
    }
  } catch (_) { /* no metadata → model stays unknown */ }
  const modelAt = (ts) => {
    let m = null;
    for (const u of modelUsage) { if (u.ts <= ts) m = u.model_id; else break; }
    return m || (modelUsage.length ? modelUsage[0].model_id : 'unknown');
  };
  const entries = [];
  let i = -1;
  for (const msg of msgs) {
    i++;
    if (!msg || msg.type !== 'say' || msg.say !== 'api_req_started' || typeof msg.text !== 'string') continue;
    let info;
    try { info = JSON.parse(msg.text); } catch (_) { continue; }
    if (!info || typeof info !== 'object') continue;
    const ts = num(msg.ts);
    // ts is a raw numeric epoch here (not via Date.parse), so reject anything
    // outside JS's valid Date range — an out-of-range value from a corrupt file
    // would otherwise become NaN in `new Date(ts)` downstream (e.g. the heatmap).
    if (!ts || !isFinite(new Date(ts).getTime())) continue;
    const tokensIn = num(info.tokensIn), tokensOut = num(info.tokensOut);
    const cacheWrites = num(info.cacheWrites), cacheReads = num(info.cacheReads);
    if (tokensIn + tokensOut + cacheWrites + cacheReads <= 0) continue;
    // Roo can carry the model right on the request record; Cline relies on the
    // metadata timeline. The record-level probe is ROO-ONLY so a future Cline
    // that writes a modelId field with different semantics can't silently
    // override the metadata path for existing Cline users.
    const recModel = source === 'roo' && typeof info.modelId === 'string' && info.modelId ? info.modelId : null;
    const model = String(recModel || modelAt(ts));
    const mlow = model.toLowerCase();
    let provider = 'anthropic';
    if (/^(gpt|o[0-9]|codex|chatgpt)/.test(mlow)) provider = 'openai';
    else if (mlow.startsWith('gemini')) provider = 'google';
    const e = agentEntry({
      ts, provider, model, source,
      inputTokens: tokensIn, outputTokens: tokensOut, cacheWrite5m: cacheWrites, cacheRead: cacheReads,
      sessionId: taskId, project: '',
      key: source + ':' + taskId + ':' + ts + ':' + i,
    });
    // Cline records real per-request cost — trust it; fall back to our estimate
    // only if it's absent (very old tasks). When we take the source's own
    // number, flag it: anything that re-prices the entry from OUR table (cache
    // economics) would then be talking about a different cost than the one on
    // screen — the model here is often just 'unknown'.
    if (typeof info.cost === 'number' && isFinite(info.cost)) { e.cost = info.cost; e.costFromSource = true; }
    else e.cost = costForEntry(e);
    entries.push(e);
  }
  const sessionMeta = entries.length ? { [taskId]: { firstUserText: '', project: '' } } : {};
  return { entries, sessionMeta, ultracodeSessions: [], effortEvents: [] };
}

// ---- Antigravity (Google's agent IDE) --------------------------------------
// Antigravity keeps no JSON/JSONL usage log: each conversation is a SQLite
// database ~/.gemini/antigravity/conversations/<id>.db whose rows hold
// protobuf blobs. Both formats are hand-read below (Node ≥ 18 builtins only —
// no node:sqlite, which is 22.5+ and experimental), READ-ONLY: the files are
// opened with fs.readFileSync and never locked, written or checkpointed.
//
// Reverse-engineered layout (Antigravity 2026-11; field numbers are protobuf
// tags, verified against real data — output = thinking + visible on every call):
//   steps.metadata          1 = created {1: seconds, 2: nanos}
//                           9 = usage of the model call that produced the step
//   usage                   1 = model enum, 2 = uncached input, 3 = output
//                           (thinking included), 5 = cached input,
//                           9 = thinking, 10 = visible output, 11 = response id
//   gen_metadata.data       1.4 = the same usage, 1.19 = model name string
//   conversation_summaries  (../conversation_summaries.db) status
//                           CASCADE_RUN_STATUS_RUNNING / _IDLE, workspace_uris
// Steps carry the timestamp, gen_metadata the model name; they join on the
// response id (falling back to the model enum). Antigravity encodes the
// reasoning level as a model suffix (claude-opus-5-5-high, gemini-3.1-pro-low):
// it is split off into `effort` so the base model prices from its own row.
// Its own codenames (gemini-3.8-flash-n, gemini-4-argon-trial) have no public
// price and fall to the logged default, like any unknown model.
// The folder follows ANTIGRAVITY_DIR, else GEMINI_DIR (Nightglass's pin of the
// .gemini folder), else ~/.gemini — but NOT GEMINI_CLI_HOME: that is Gemini
// CLI's own variable, and nothing says Antigravity (a separate app) reads it.
function antigravityDir() {
  return process.env.ANTIGRAVITY_DIR
    || path.join(process.env.GEMINI_DIR || path.join(os.homedir(), '.gemini'), 'antigravity');
}
function antigravityConversationFiles() {
  const dir = path.join(antigravityDir(), 'conversations');
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names.filter((n) => /^[0-9a-f-]{8,64}\.db$/i.test(n)).map((n) => path.join(dir, n));
}
// The parse cache keys on mtime; a SQLite WAL database changes its -wal file
// first, so the newer of the two is the file's real modification time.
function antigravityMtimeMs(filePath, st) {
  try { return Math.max(st.mtimeMs, fs.statSync(filePath + '-wal').mtimeMs); } catch (_) { return st.mtimeMs; }
}

// ---- minimal read-only SQLite reader (file format: sqlite.org/fileformat.html)
// Supports what Antigravity's databases use: rowid tables, overflow pages and a
// WAL file (committed frames only, checksums verified). Throws on anything
// inconsistent; callers treat a throw as "unreadable this cycle" and retry.
const SQLITE_MAX_BYTES = 512 * 1024 * 1024;
function sqliteVarint(b, i) {
  let v = 0;
  for (let n = 0; n < 8; n++) {
    const x = b[i + n];
    if (x === undefined) throw new Error('sqlite: truncated varint');
    v = v * 128 + (x & 0x7f);
    if (x < 0x80) return [v, i + n + 1];
  }
  const x = b[i + 8];
  if (x === undefined) throw new Error('sqlite: truncated varint');
  return [v * 256 + x, i + 9];
}
function sqliteWalChecksum(buf, start, end, s1, s2, bigEndian) {
  for (let i = start; i < end; i += 8) {
    const a = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i);
    const b = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4);
    s1 = (s1 + a + s2) >>> 0;
    s2 = (s2 + b + s1) >>> 0;
  }
  return [s1, s2];
}
// Page number → Buffer of the newest COMMITTED version in the -wal, or null.
function sqliteWalPages(walPath, pageSize) {
  let wal;
  try { wal = fs.readFileSync(walPath); } catch (_) { return null; }
  if (wal.length < 32) return null;
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return null;
  const bigEndian = magic === 0x377f0683;
  if (wal.readUInt32BE(8) !== pageSize) return null;
  const salt1 = wal.readUInt32BE(16), salt2 = wal.readUInt32BE(20);
  let [s1, s2] = sqliteWalChecksum(wal, 0, 24, 0, 0, bigEndian);
  if (s1 !== wal.readUInt32BE(24) || s2 !== wal.readUInt32BE(28)) return null;
  const committed = new Map();
  const pending = new Map();
  for (let off = 32; off + 24 + pageSize <= wal.length; off += 24 + pageSize) {
    if (wal.readUInt32BE(off + 8) !== salt1 || wal.readUInt32BE(off + 12) !== salt2) break;
    [s1, s2] = sqliteWalChecksum(wal, off, off + 8, s1, s2, bigEndian);
    [s1, s2] = sqliteWalChecksum(wal, off + 24, off + 24 + pageSize, s1, s2, bigEndian);
    if (s1 !== wal.readUInt32BE(off + 16) || s2 !== wal.readUInt32BE(off + 20)) break;
    pending.set(wal.readUInt32BE(off), off + 24);
    if (wal.readUInt32BE(off + 4) !== 0) { // commit frame: everything so far is durable
      for (const [pg, at] of pending) committed.set(pg, wal.subarray(at, at + pageSize));
      pending.clear();
    }
  }
  return committed;
}
function sqliteOpen(dbPath) {
  const st = fs.statSync(dbPath);
  if (st.size > SQLITE_MAX_BYTES) throw new Error('sqlite: file too large');
  const db = fs.readFileSync(dbPath);
  if (db.length < 100 || db.toString('latin1', 0, 16) !== 'SQLite format 3\u0000') throw new Error('sqlite: not a database');
  let pageSize = db.readUInt16BE(16);
  if (pageSize === 1) pageSize = 65536;
  if (pageSize < 512 || (pageSize & (pageSize - 1))) throw new Error('sqlite: bad page size');
  if (db.readUInt32BE(56) !== 1) throw new Error('sqlite: only UTF-8 databases are supported');
  const usable = pageSize - db[20];
  const wal = sqliteWalPages(dbPath + '-wal', pageSize) || new Map();
  const page = (n) => {
    if (!Number.isInteger(n) || n < 1) throw new Error('sqlite: bad page number');
    const w = wal.get(n);
    if (w) return w;
    const at = (n - 1) * pageSize;
    if (at + pageSize > db.length) throw new Error('sqlite: page out of range');
    return db.subarray(at, at + pageSize);
  };
  return { page, usable };
}
// Reassemble a cell payload, following its overflow chain when it spills.
function sqlitePayload(sq, pg, at, size) {
  const X = sq.usable - 35;
  if (size <= X) return pg.subarray(at, at + size);
  const M = Math.floor(((sq.usable - 12) * 32) / 255) - 23;
  const K = M + ((size - M) % (sq.usable - 4));
  const local = K <= X ? K : M;
  const parts = [pg.subarray(at, at + local)];
  let got = local;
  let next = pg.readUInt32BE(at + local);
  const seen = new Set();
  while (got < size) {
    if (!next || seen.has(next)) throw new Error('sqlite: broken overflow chain');
    seen.add(next);
    const ov = sq.page(next);
    const take = Math.min(size - got, sq.usable - 4);
    parts.push(ov.subarray(4, 4 + take));
    got += take;
    next = ov.readUInt32BE(0);
  }
  return Buffer.concat(parts, size);
}
function sqliteRecord(buf) {
  let [hdrLen, i] = sqliteVarint(buf, 0);
  const types = [];
  while (i < hdrLen) { let t; [t, i] = sqliteVarint(buf, i); types.push(t); }
  const out = [];
  let p = hdrLen;
  for (const t of types) {
    if (t === 0) out.push(null);
    else if (t >= 1 && t <= 6) {
      const len = [0, 1, 2, 3, 4, 6, 8][t];
      let v = 0;
      for (let k = 0; k < len; k++) v = v * 256 + buf[p + k];
      if (buf[p] & 0x80) v -= 2 ** (8 * len); // two's complement
      out.push(v); p += len;
    } else if (t === 7) { out.push(buf.readDoubleBE(p)); p += 8; }
    else if (t === 8 || t === 9) out.push(t - 8);
    else if (t >= 12) {
      const len = t % 2 === 0 ? (t - 12) / 2 : (t - 13) / 2;
      const v = buf.subarray(p, p + len);
      out.push(t % 2 === 0 ? v : v.toString('utf8'));
      p += len;
    } else throw new Error('sqlite: reserved serial type');
  }
  return out;
}
// Every row of the rowid table rooted at `root`: [rowid, values[]].
function sqliteScan(sq, root) {
  const rows = [];
  const stack = [root];
  const seen = new Set();
  while (stack.length) {
    const n = stack.pop();
    if (seen.has(n)) throw new Error('sqlite: page cycle');
    seen.add(n);
    const pg = sq.page(n);
    const base = n === 1 ? 100 : 0;
    const kind = pg[base];
    const cells = pg.readUInt16BE(base + 3);
    const ptrs = base + (kind === 0x05 ? 12 : 8);
    if (kind === 0x05) {
      // Pushed right-to-left so rows come out in rowid order.
      stack.push(pg.readUInt32BE(base + 8)); // right-most child
      for (let c = cells - 1; c >= 0; c--) stack.push(pg.readUInt32BE(pg.readUInt16BE(ptrs + 2 * c)));
    } else if (kind === 0x0d) {
      for (let c = 0; c < cells; c++) {
        let at = pg.readUInt16BE(ptrs + 2 * c);
        let size, rowid;
        [size, at] = sqliteVarint(pg, at);
        [rowid, at] = sqliteVarint(pg, at);
        rows.push([rowid, sqliteRecord(sqlitePayload(sq, pg, at, size))]);
      }
    } else throw new Error('sqlite: not a table b-tree page');
  }
  return rows;
}
// Column names of a CREATE TABLE statement, and which one aliases the rowid.
function sqliteColumns(sql) {
  const body = String(sql || '').slice(String(sql || '').indexOf('(') + 1, String(sql || '').lastIndexOf(')'));
  const parts = [];
  let depth = 0, cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  const cols = [];
  let tablePk = null;
  for (const raw of parts) {
    const def = raw.trim();
    const pk = /^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(\s*[`"[]?(\w+)[`"\]]?\s*\)/i.exec(def);
    if (pk) { tablePk = pk[1]; continue; }
    if (/^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(def)) continue;
    const m = /^[`"[]?(\w+)[`"\]]?\s*(\w*)/.exec(def);
    if (m) cols.push({ name: m[1], type: m[2].toUpperCase(), pk: /\bPRIMARY\s+KEY\b/i.test(def) });
  }
  const alias = cols.find((c) => c.type === 'INTEGER' && (c.pk || c.name === tablePk));
  return { names: cols.map((c) => c.name), rowidAlias: alias ? alias.name : null };
}
// Rows of one table as objects (null when the table does not exist).
function sqliteTable(sq, name) {
  const master = sqliteScan(sq, 1);
  const hit = master.find(([, v]) => v[0] === 'table' && v[1] === name);
  if (!hit) return null;
  const { names, rowidAlias } = sqliteColumns(hit[1][4]);
  return sqliteScan(sq, hit[1][3]).map(([rowid, values]) => {
    const row = {};
    names.forEach((n, k) => { row[n] = k < values.length ? values[k] : null; });
    if (rowidAlias && row[rowidAlias] == null) row[rowidAlias] = rowid;
    return row;
  });
}

// ---- minimal protobuf wire-format reader ------------------------------------
// → Map(fieldNumber → [values]); varints as Numbers, length-delimited fields as
// Buffers (decode nested messages with another pbFields call). Throws on
// malformed input.
function pbFields(buf) {
  const out = new Map();
  let i = 0;
  const varint = () => {
    let v = 0, mul = 1;
    for (let n = 0; n < 10; n++) {
      const x = buf[i++];
      if (x === undefined) throw new Error('pb: truncated varint');
      v += (x & 0x7f) * mul;
      mul *= 128;
      if (x < 0x80) return v;
    }
    throw new Error('pb: varint too long');
  };
  while (i < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8), wire = key % 8;
    if (!field) throw new Error('pb: field 0');
    let v;
    if (wire === 0) v = varint();
    else if (wire === 2) {
      const len = varint();
      if (i + len > buf.length) throw new Error('pb: truncated field');
      v = buf.subarray(i, i + len); i += len;
    } else if (wire === 1) { v = buf.subarray(i, i + 8); i += 8; }
    else if (wire === 5) { v = buf.subarray(i, i + 4); i += 4; }
    else throw new Error('pb: unsupported wire type');
    if (i > buf.length) throw new Error('pb: truncated field');
    if (!out.has(field)) out.set(field, []);
    out.get(field).push(v);
  }
  return out;
}
function pbOne(fields, n) { const v = fields && fields.get(n); return v ? v[0] : undefined; }
function pbMsg(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  try { return pbFields(buf); } catch (_) { return null; }
}
function pbNum(fields, n) { const v = pbOne(fields, n); return typeof v === 'number' ? v : 0; }
function pbStr(fields, n) { const v = pbOne(fields, n); return Buffer.isBuffer(v) ? v.toString('utf8') : ''; }

// Antigravity's reasoning-level suffix → [base model, effort]. `xhigh` is the
// fourth thinking level Gemini 4 Hydrogen (2026-11-12) and Neon (2026-11-18)
// added; Antigravity CLI 1.5.8 lists "Hydrogen (Low, Medium, High, and XHigh)"
// and its ids carry the level as `<model>-<level>`. Anchored at the end, so
// "-xhigh" never matches as "-high".
const ANTIGRAVITY_EFFORT_SUFFIX = /-(low|medium|high|xhigh|thinking)$/;
function antigravityModel(name) {
  const m = ANTIGRAVITY_EFFORT_SUFFIX.exec(name);
  if (!m) return [name, null];
  return [name.slice(0, -m[0].length), m[1] === 'thinking' ? null : m[1]];
}

// conversation id → { status, ts, project } from conversation_summaries.db,
// re-read only when that file changes.
let antigravitySummaryMemo = { key: '', map: new Map() };
function antigravitySummaries() {
  const f = path.join(antigravityDir(), 'conversation_summaries.db');
  let key;
  try { const st = fs.statSync(f); key = st.size + ':' + antigravityMtimeMs(f, st); } catch (_) { return new Map(); }
  if (key === antigravitySummaryMemo.key) return antigravitySummaryMemo.map;
  const map = new Map();
  try {
    for (const r of sqliteTable(sqliteOpen(f), 'conversation_summaries') || []) {
      if (typeof r.conversation_id !== 'string') continue;
      const ws = String(r.workspace_uris || '').split(/[,\n]/)[0].trim();
      let project = '';
      try { project = ws ? decodeURIComponent(path.basename(new URL(ws).pathname)) : ''; } catch (_) { project = path.basename(ws); }
      map.set(r.conversation_id, {
        status: String(r.status || ''),
        ts: Date.parse(String(r.last_modified_time || '').replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')),
        project,
      });
    }
  } catch (_) { return antigravitySummaryMemo.map; } // mid-write: keep the last good read
  antigravitySummaryMemo = { key, map };
  return map;
}

function parseAntigravityFile(filePath) {
  let sq, steps, gens;
  try {
    sq = sqliteOpen(filePath);
    steps = sqliteTable(sq, 'steps') || [];
    gens = sqliteTable(sq, 'gen_metadata') || [];
  } catch (_) { return null; } // locked / mid-write / unexpected layout → retry next cycle
  const sid = path.basename(filePath, '.db');
  // Model names, by response id and (fallback) by model enum.
  const nameById = new Map(), nameByEnum = new Map();
  for (const g of gens) {
    const top = pbMsg(g.data);
    const call = top && pbMsg(pbOne(top, 1));
    const usage = call && pbMsg(pbOne(call, 4));
    const name = call && pbStr(call, 19);
    if (!usage || !name) continue;
    const rid = pbStr(usage, 11);
    if (rid) nameById.set(rid, name);
    nameByEnum.set(pbNum(usage, 1), name);
  }
  const summary = antigravitySummaries().get(sid);
  const project = summary ? summary.project : '';
  const entries = [];
  let lastTs = 0;
  for (const s of steps) {
    const meta = pbMsg(s.metadata);
    if (!meta) continue;
    const created = pbMsg(pbOne(meta, 1));
    const ts = created ? pbNum(created, 1) * 1000 + Math.floor(pbNum(created, 2) / 1e6) : 0;
    if (ts > lastTs) lastTs = ts;
    const usage = pbMsg(pbOne(meta, 9));
    if (!usage || !ts) continue;
    const inputTokens = pbNum(usage, 2);
    const cacheRead = pbNum(usage, 5);
    const outputTokens = pbNum(usage, 3); // already includes thinking (9)
    if (inputTokens + outputTokens + cacheRead <= 0) continue;
    const rid = pbStr(usage, 11);
    const raw = nameById.get(rid) || nameByEnum.get(pbNum(usage, 1)) || 'antigravity-unknown';
    const [model, effort] = antigravityModel(raw);
    const provider = model.startsWith('claude') ? 'anthropic'
      : /^(gpt|o[0-9])/.test(model) ? 'openai' : 'google';
    // Dedup key: the response id (usage 11) when present. Antigravity 2.39.0
    // (2026-12-08) forks a local conversation into a NEW <uuid>.db; if a fork
    // copies the parent's steps, copies that carry the response id share its
    // key and the global merge counts them once. A step WITHOUT one used to be
    // keyed by file + row index, so a copied one would count twice; it is
    // keyed by its content instead (created ms + model enum + the three token
    // counts), the same in every file, and two real calls never share all of
    // it. How a fork stores its history is undocumented: one that re-stamps
    // the copies AND drops the id defeats both keys (manual check on a real
    // install). Keys live in memory only, so the format can change freely.
    const e = agentEntry({
      ts, provider, model, source: 'antigravity',
      inputTokens, outputTokens, cacheRead,
      sessionId: sid, project,
      key: 'ag:' + (rid || 'c:' + ts + ':' + pbNum(usage, 1) + ':' + inputTokens + ':' + outputTokens + ':' + cacheRead),
      // The suffix level goes in parseEffort, like Codex's: annotateModes
      // rebuilds e.effort from it on every pass, so an e.effort set here was
      // wiped before any payload saw it (the suffix never showed as effort).
      parseEffort: effort,
    });
    e.cost = costForEntry(e);
    entries.push(e);
  }
  const sessionMeta = entries.length ? { [sid]: { firstUserText: '', project } } : {};
  // Live state for Discord: a RUNNING conversation is mid-turn ("working");
  // anything else is between turns. Timestamped by its newest step, so a
  // conversation left RUNNING by a crash still ages out (LIVE_STATE_MAX_AGE_MS).
  const running = !!summary && summary.status === 'CASCADE_RUN_STATUS_RUNNING';
  const conv = lastTs ? { provider: 'antigravity', sessionId: sid, kind: running ? 'tool_use' : 'reply',
    ts: Math.max(lastTs, summary && isFinite(summary.ts) ? summary.ts : 0),
    open: running ? ['antigravity'] : [], sideTs: 0 } : null;
  return { entries, sessionMeta, ultracodeSessions: [], effortEvents: [], conv };
}

// Parse one custom-source JSONL file (config `customSources`). Tolerant by
// design — the writer is the user's own tooling. Per line: `ts` (ISO string,
// epoch ms, or epoch seconds) is required; `input`/`output`/`cached` are token
// counts with `cached` a SUBSET of `input` (Gemini convention), so
// inputTokens = input − cached and cacheRead = cached — tokensOf() sums back
// to the harness's own total. Dedup: record `id` when present (id-keyed, LAST
// write wins — a replayed/rewritten request never double-counts), else file
// path + line index (Continue pattern). Cost: a finite record-level `cost` is
// trusted verbatim (Cline pattern), else $0 — custom models are typically
// local, and pricing an unknown model from our tables would invent spend.
// Either way costFromSource is set so nothing ever re-prices the entry.
// Malformed lines are skipped; only a failed READ returns null (parseAll
// keeps prior cached entries and retries next cycle).
const CUSTOM_SOURCE_MAX_BYTES = 50 * 1024 * 1024; // user logs have no rotation guarantee — cap the sync read
function parseCustomFile(filePath, src) {
  // Size guard BEFORE the read: an unbounded readFileSync of a user-pointed
  // file would block the event loop (or throw at >512MB) on every cycle.
  // Returning the empty shape (not null) caches the skip under the current
  // mtime, so an oversized file costs one statSync per change, not a re-read.
  try {
    if (fs.statSync(filePath).size > CUSTOM_SOURCE_MAX_BYTES) {
      if (!customSourceWarned.has(filePath)) {
        customSourceWarned.add(filePath);
        console.warn(`[nightglass] custom source "${src.name}": ${filePath} exceeds ${CUSTOM_SOURCE_MAX_BYTES / 1048576} MB — skipped (rotate the log into a directory of smaller files)`);
      }
      return { entries: [], sessionMeta: {}, ultracodeSessions: [], effortEvents: [] };
    }
  } catch (_) { return null; }
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch (_) { return null; }
  const byId = new Map();
  // Null-prototype: sid comes from the record ("__proto__" as a key on a plain
  // object literal would silently rewrite the prototype instead of storing).
  const sessionMeta = Object.create(null);
  const lines = text.split('\n');
  const num = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : 0);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    let ts;
    if (typeof rec.ts === 'number' && isFinite(rec.ts)) {
      // Numeric: epoch ms, or epoch seconds → ms. Unambiguous — an ms value
      // below 1e12 would be a pre-2001 date, impossible for real usage.
      ts = rec.ts < 1e12 ? rec.ts * 1000 : rec.ts;
    } else {
      ts = Date.parse(rec.ts);
    }
    if (!isFinite(ts) || ts <= 0) continue;
    const input = num(rec.input);
    const output = num(rec.output);
    const cached = Math.min(num(rec.cached), input);
    if (input + output === 0) continue; // nothing measured — not a usage record
    const id = typeof rec.id === 'string' && rec.id ? rec.id.slice(0, 200) : filePath + ':' + i;
    const sid = typeof rec.sessionId === 'string' && rec.sessionId
      ? rec.sessionId.replace(CONTROL_CHARS, '').slice(0, 120) : src.name;
    const e = agentEntry({
      ts,
      provider: 'custom',
      source: src.name,
      model: typeof rec.model === 'string' && rec.model
        ? rec.model.replace(CONTROL_CHARS, '').slice(0, 80) : src.name,
      inputTokens: input - cached,
      outputTokens: output,
      cacheRead: cached,
      sessionId: sid,
      project: typeof rec.project === 'string'
        ? rec.project.replace(CONTROL_CHARS, '').slice(0, 200) : '',
      key: 'cs:' + src.name + ':' + id,
    });
    if (rec.estimate === true) e.estimate = true;
    e.cost = typeof rec.cost === 'number' && isFinite(rec.cost) && rec.cost >= 0 ? rec.cost : 0;
    e.costFromSource = true;
    byId.set(id, e);
    if (!sessionMeta[sid]) sessionMeta[sid] = { firstUserText: '', project: e.project };
  }
  return { entries: Array.from(byId.values()), sessionMeta, ultracodeSessions: [], effortEvents: [] };
}

// Turn the merged Codex rate readings (mergeCodexRate: rollouts, plus the
// opt-in account reading) into display buckets. resets_at has been absolute
// (epoch seconds or ISO) in recent versions and resets_in_seconds (relative
// to the reading) in older ones — handle all three. used_percent is 0–100
// (Codex says it "can exceed 100"; the bar clamps).
// Each window keeps its OWN reading time (additive `asOf`): a turn that
// reported one window keeps the other from an earlier reading. A window of
// the NEWEST reading whose reset has passed is marked stale (it rolled over
// since; dimmed, never alerted). An OLDER carried-over window is dropped
// instead once its reset passed (or, without a reset time, once its own
// length since the reading did), and when a newer reading put a window of
// the same length in the other slot — slots are not kinds (the primary slot
// can hold the weekly window), which is also why the label, the additive
// `windowMinutes` and every consumer go by the window's LENGTH, never by the
// codex_primary / codex_secondary key.
const CODEX_REACHED_TYPES = new Set(['rate_limit_reached', 'workspace_owner_credits_depleted',
  'workspace_member_credits_depleted', 'workspace_owner_usage_limit_reached', 'workspace_member_usage_limit_reached']);
function codexWindowIsWeekly(b) {
  if (!b) return false;
  if (b.windowMinutes) return b.windowMinutes >= 8000 && b.windowMinutes <= 12000;
  return /weekly/i.test(typeof b.label === 'string' ? b.label : ''); // a pre-2.5 payload
}
function codexMetersFromSnapshot(snap, now = Date.now()) {
  if (!snap || !snap.windows) return null;
  const parsed = {};
  for (const slot of ['primary', 'secondary']) {
    const rw = snap.windows[slot];
    if (!rw || !rw.w || typeof rw.w !== 'object' || !isFinite(rw.ts)) continue;
    const w = rw.w;
    const pct = w.used_percent;
    if (typeof pct !== 'number' || !isFinite(pct)) continue;
    const mins = num(w.window_minutes || w.window_duration_mins);
    let resetsAt = null;
    const ra = w.resets_at;
    if (typeof ra === 'number' && isFinite(ra)) resetsAt = ra < 1e12 ? ra * 1000 : ra;
    else if (typeof ra === 'string') { const t = Date.parse(ra); if (isFinite(t)) resetsAt = t; }
    else if (typeof w.resets_in_seconds === 'number' && isFinite(w.resets_in_seconds)) {
      resetsAt = rw.ts + w.resets_in_seconds * 1000; // relative to THIS window's reading
    }
    parsed[slot] = { ts: rw.ts, pct, mins, resetsAt, src: rw.src === 'account' ? 'account' : 'rollout' };
  }
  const got = Object.values(parsed);
  // No usable window (a spend-controlled account's reply has none; an
  // at-limit snapshot can lack used_percent) still carries the plan, the
  // credits and the blocked reason: those come back with buckets: [] and the
  // newest of their own readings as asOf. Nothing at all → null.
  const extraTs = [snap.latest, snap.plan, snap.credits].filter((x) => x && isFinite(x.ts)).map((x) => x.ts);
  const newest = got.length ? Math.max(...got.map((x) => x.ts)) : extraTs.length ? Math.max(...extraTs) : 0;
  const buckets = [];
  let newestSrc = 'rollout';
  for (const slot of ['primary', 'secondary']) {
    const x = parsed[slot];
    if (!x) continue;
    if (x.ts < newest) {
      if (x.resetsAt != null ? x.resetsAt < now : (x.mins > 0 && x.ts + x.mins * 60e3 < now)) continue;
      const other = parsed[slot === 'primary' ? 'secondary' : 'primary'];
      if (other && other.ts > x.ts && x.mins > 0 && other.mins === x.mins) continue;
    } else newestSrc = x.src;
    const mins = x.mins;
    let label;
    if (mins && mins <= 360) label = 'Codex · session (5h)';
    else if (mins && mins >= 8000 && mins <= 12000) label = 'Codex · weekly';
    else if (mins) label = 'Codex · ' + (mins % 1440 === 0 ? (mins / 1440) + '-day' : mins + '-min');
    else label = slot === 'primary' ? 'Codex · session' : 'Codex · weekly';
    buckets.push({
      key: 'codex_' + slot,
      label,
      pct: Math.max(0, Math.min(100, x.pct)),
      resetsAt: x.resetsAt,
      stale: x.resetsAt != null && x.resetsAt < now,
      asOf: x.ts,
      windowMinutes: mins || null,
      source: x.src,
    });
  }
  if (got.length && !buckets.length) return null;
  // Without a window the source is the newest reading's own (an account
  // reading marks its latest: normalizeCodexLimits).
  if (!got.length) newestSrc = snap.latest && snap.latest.ts >= newest && snap.latest.src === 'account' ? 'account' : 'rollout';
  const out = { asOf: newest, buckets, source: newestSrc };
  // Quota extras (all additive). The plan and the credits are the newest
  // ones any reading carried; CREDITS ARE THEIR OWN UNIT (like Meshy's):
  // never a cost, never converted by the display currency.
  const pt = snap.plan && snap.plan.v;
  if (typeof pt === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(pt) && pt !== 'unknown' && !METER_KEY_RESERVED.has(pt)) out.planType = pt;
  const c = snap.credits && snap.credits.v;
  if (c && typeof c === 'object' && typeof c.has_credits === 'boolean' && typeof c.unlimited === 'boolean') {
    const b = typeof c.balance === 'string' ? c.balance.trim() : typeof c.balance === 'number' && isFinite(c.balance) ? String(c.balance) : '';
    out.credits = { hasCredits: c.has_credits, unlimited: c.unlimited, balance: /^\d{1,12}(\.\d{1,6})?$/.test(b) ? b : null };
  }
  // Why a meter is maxed ("workspace out of credits"…) — only from the NEWEST
  // reading: Codex writes it once, right after the 429, and the next reading
  // clears it. A plain rate_limit_reached over windows that all rolled since
  // is over.
  const lt = snap.latest;
  const rt = lt && lt.ts >= newest ? lt.reached : null;
  if (typeof rt === 'string' && CODEX_REACHED_TYPES.has(rt) && !(rt === 'rate_limit_reached' && buckets.every((x) => x.stale))) {
    out.reachedType = rt;
    out.reachedAt = lt.ts;
  }
  if (Array.isArray(snap.extra) && snap.extra.length) out.extra = snap.extra;
  if (!buckets.length && !out.planType && !out.credits && !out.reachedType && !out.extra) return null;
  return out;
}

// Walk all files; reuse cached parse when mtime is unchanged. Returns the merged
// (globally deduped) entry list plus a merged sessionId->meta map. Logs a
// one-line "parsed X, skipped Y (cached)" so the mtime cache is observable.
function parseAll() {
  const walkT0 = Date.now();
  const claudeFiles = walkJsonl(projectsRoot());
  // sessions/ + archived_sessions/, plain and compressed (codexRolloutFiles).
  const { files: codexFiles, archived: codexArchivedSet } = codexRolloutFiles();
  // Other agents — each discovered independently; absent dirs yield [] so the
  // source simply never appears. Continue's dev_data holds several .jsonl kinds;
  // only tokensGenerated.jsonl carries usage. Cline's are .json (not .jsonl).
  // Gemini CLI's two roots share one `seen` set, so a ~/.cache/.gemini that
  // links to ~/.gemini is walked once (and the 'gm:' id key dedups the rest).
  const geminiFiles = [];
  { const seen = new Set(); for (const r of geminiChatsRoots()) walkJsonl(r, geminiFiles, seen, 0); }
  const continueFiles = walkJsonl(continueDevDataRoot()).filter((f) => path.basename(f) === 'tokensGenerated.jsonl');
  const clineFiles = clineTaskFiles();
  const rooFiles = rooTaskFiles();
  // Antigravity keeps one SQLite database per conversation (read by the
  // hand-rolled reader above, WAL included).
  const antigravityFiles = antigravityConversationFiles();
  const codexSet = new Set(codexFiles);
  const geminiSet = new Set(geminiFiles);
  const continueSet = new Set(continueFiles);
  const clineSet = new Set(clineFiles);
  const rooSet = new Set(rooFiles);
  const antigravitySet = new Set(antigravityFiles);
  // Config-defined custom sources: map each file → its source descriptor. A
  // file already claimed by auto-discovery is NEVER re-claimed by a custom
  // source: the builtin identity is what past days were sealed under, so
  // re-sourcing it would double-count against the archive. Warn once so a
  // custom source that silently stays empty is diagnosable.
  // Compared by customPathKey, not raw string (see there: on Windows the same
  // file has many spellings). The key set is only built when custom sources
  // exist, so the common no-custom build pays nothing extra.
  const customSrcs = customSourcesConfig();
  const builtinClaimed = customSrcs.length
    ? new Set(claudeFiles.concat(codexFiles, geminiFiles, continueFiles, clineFiles, rooFiles, antigravityFiles).map(customPathKey))
    : new Set();
  const customByFile = new Map(); // resolved path → src (first source wins)
  const customClaimed = new Set(); // customPathKeys already taken by a custom source
  for (const src of customSrcs) {
    for (const f of customSourceFiles(src)) {
      const keys = customFileKeys(f);
      if (keys.some((k) => builtinClaimed.has(k))) {
        const k = 'overlap:' + src.name + ':' + keys[0]; // per row: each offender is diagnosable
        if (!customSourceWarned.has(k)) {
          customSourceWarned.add(k);
          console.warn(`[nightglass] customSources: "${src.name}" points at ${f}, which another source already ingests — ignored (custom sources must have their own log files)`);
        }
        continue;
      }
      // Two custom rows naming one file in different spellings must not parse
      // it twice (double count + two fileCache entries) — first row wins.
      if (keys.some((k) => customClaimed.has(k))) continue;
      for (const k of keys) customClaimed.add(k);
      customByFile.set(f, src);
    }
  }
  const customFiles = Array.from(customByFile.keys());
  const walkMs = Date.now() - walkT0;
  const files = claudeFiles.concat(codexFiles, geminiFiles, continueFiles, clineFiles, rooFiles, antigravityFiles, customFiles);
  const liveFiles = new Set(files);

  let parsed = 0, skipped = 0, failed = 0;
  for (const f of files) {
    let st;
    try { st = fs.statSync(f); } catch (_) { continue; }
    // The cached parse depends on WHICH parser/source claimed the file, not
    // just its content — a customSources config edit (rename/add/remove) must
    // invalidate it even when the file's mtime is unchanged. Labels don't
    // affect parse output (applied at payload time), so the name suffices.
    const customSrc = customByFile.get(f);
    const route = customSrc ? 'custom:' + customSrc.name
      : codexSet.has(f) ? 'codex'
      : geminiSet.has(f) ? 'gemini'
      : continueSet.has(f) ? 'continue'
      : clineSet.has(f) ? 'cline'
      : rooSet.has(f) ? 'roo'
      : antigravitySet.has(f) ? 'antigravity'
      : 'claude';
    // An Antigravity database is written through its -wal file, so the
    // cache key is the newer of the two mtimes.
    const mtimeMs = route === 'antigravity' ? antigravityMtimeMs(f, st) : st.mtimeMs;
    const cached = fileCache.get(f);
    if (cached && cached.mtimeMs === mtimeMs && cached.route === route) {
      skipped++;
      continue;
    }
    const result = customSrc ? parseCustomFile(f, customSrc)
      : codexSet.has(f) ? parseCodexFile(f)
      : geminiSet.has(f) ? parseGeminiFile(f)
      : continueSet.has(f) ? parseContinueFile(f)
      : clineSet.has(f) ? parseClineFile(f)
      : rooSet.has(f) ? parseClineFile(f, 'roo')
      : antigravitySet.has(f) ? parseAntigravityFile(f)
      : parseFile(f);
    if (result === null) {
      // Read failed this cycle (e.g. locked mid-write). Keep any prior cached
      // entries and retry next request — do NOT cache the failure.
      failed++;
      continue;
    }
    fileCache.set(f, {
      mtimeMs,
      route,
      entries: result.entries,
      sessionMeta: result.sessionMeta,
      ultracodeSessions: result.ultracodeSessions || [],
      effortEvents: result.effortEvents || [],
      codexRateSnapshot: result.codexRateSnapshot || null,
      desktopLogins: result.desktopLogins && result.desktopLogins.length ? result.desktopLogins : null,
      // Codex refuses to archive a thread that still has an active writer, so
      // an archived rollout is never live: one that ended mid-tool must not
      // show "working" for the next 15 minutes. (Its rate readings stay —
      // still real account readings.)
      conv: codexArchivedSet.has(f) ? null : (result.conv || null),
    });
    parsed++;
  }
  // Drop cache entries for files that have disappeared.
  for (const key of fileCache.keys()) {
    if (!liveFiles.has(key)) fileCache.delete(key);
  }

  // Merge all cached files → global dedup. First occurrence wins — EXCEPT for
  // custom-source keys, where the same record id legitimately reappears across
  // rotated files and the documented semantics are last-write-wins: the record
  // with the newer timestamp replaces the older one (>= so a same-ts rewrite in
  // a later file also wins). Builtin keys never collide across files except as
  // identical stream duplicates, where first-vs-last is equivalent.
  const merged = [];
  const globalSeen = new Map(); // key -> index in merged
  const sessionMeta = Object.create(null); // sids are record-supplied strings
  const ultracodeSessions = new Set();
  const effortEvents = [];
  let codexRateSnapshot = null;
  // Live conversation state per session: the newest main-thread end state
  // across that session's files, and the newest subagent activity.
  const conv = Object.create(null);
  const desktopLogins = [];
  for (const { entries, sessionMeta: sm, ultracodeSessions: us, effortEvents: ev, codexRateSnapshot: rs, conv: c, desktopLogins: dl } of fileCache.values()) {
    if (dl) for (const d of dl) desktopLogins.push(d);
    if (c && c.sessionId) {
      const cur = conv[c.sessionId] || (conv[c.sessionId] = { provider: c.provider, kind: null, ts: 0, open: [], sideTs: 0, sideFiles: [], subFiles: [] });
      if (c.kind && c.ts >= cur.ts) { cur.kind = c.kind; cur.ts = c.ts; cur.open = c.open; cur.provider = c.provider; }
      if (c.sideTs > cur.sideTs) cur.sideTs = c.sideTs;
      if (!c.kind && c.sideTs > 0) cur.sideFiles.push(c.sideTs);
      if (c.subActiveTs > 0) cur.subFiles.push(c.subActiveTs);
    }
    for (const e of entries) {
      const prevIdx = globalSeen.get(e.key);
      if (prevIdx !== undefined) {
        if (e.provider === 'custom' && e.ts >= merged[prevIdx].ts) merged[prevIdx] = e;
        // A guardian response recorded twice (the requesting session's
        // raw_response_completed + the reviewer's own token_usage_record):
        // keep the higher-priced copy, so the result never depends on which
        // file was parsed first.
        else if (e.key.startsWith('cxr:') && e.cost > merged[prevIdx].cost) merged[prevIdx] = e;
        continue;
      }
      globalSeen.set(e.key, merged.length);
      merged.push(e);
    }
    for (const sid of us || []) ultracodeSessions.add(sid);
    for (const e of ev || []) effortEvents.push(e);
    codexRateSnapshot = mergeCodexRate(codexRateSnapshot, rs); // newest reading per window
    for (const sid of Object.keys(sm)) {
      const cur = sessionMeta[sid];
      const inc = sm[sid];
      if (!cur) {
        sessionMeta[sid] = { firstUserText: inc.firstUserText || '', project: inc.project || '' };
      } else {
        if (!cur.firstUserText && inc.firstUserText) cur.firstUserText = inc.firstUserText;
        if (!cur.project && inc.project) cur.project = inc.project;
      }
    }
  }

  // Antigravity's run status lives in conversation_summaries.db, which changes
  // without the conversation's own database changing — so the cached parse's
  // status is refreshed here on every cycle (the summaries read is memoized
  // on that file's size + mtime).
  if (antigravityFiles.length) {
    const summaries = antigravitySummaries();
    for (const sid in conv) {
      const c = conv[sid];
      const sm = c.provider === 'antigravity' ? summaries.get(sid) : null;
      if (!sm) continue;
      const running = sm.status === 'CASCADE_RUN_STATUS_RUNNING';
      c.kind = running ? 'tool_use' : 'reply';
      c.open = running ? ['antigravity'] : [];
      if (Number.isFinite(sm.ts) && sm.ts > c.ts) c.ts = sm.ts;
    }
  }

  noteDesktopAccounts(desktopLogins, merged);

  // Anthropic API usage (opt-in): rows from <home>/anthropic-api.json, built
  // into entries (memoized on the store). Keys are 'aa:…', unique by
  // construction, so they never meet a log entry in the dedup above.
  try { for (const e of anthropicApiEntries()) merged.push(e); }
  catch (err) { console.warn('[nightglass] anthropic api: ' + err.message); }

  const agentBits = [];
  if (geminiFiles.length) agentBits.push(`${geminiFiles.length} gemini`);
  if (continueFiles.length) agentBits.push(`${continueFiles.length} continue`);
  if (clineFiles.length) agentBits.push(`${clineFiles.length} cline`);
  if (rooFiles.length) agentBits.push(`${rooFiles.length} roo`);
  if (antigravityFiles.length) agentBits.push(`${antigravityFiles.length} antigravity`);
  if (customFiles.length) agentBits.push(`${customFiles.length} custom`);
  const agentStr = agentBits.length ? ', ' + agentBits.join(', ') : '';
  console.log(`[nightglass] walked ${files.length} file(s) (${claudeFiles.length} claude, ${codexFiles.length} codex${agentStr}) in ${walkMs}ms; parsed ${parsed}, skipped ${skipped} (cached)${failed ? `, ${failed} unreadable (will retry)` : ''}; ${merged.length} unique usage records`);
  return {
    entries: merged, sessionMeta, ultracodeSessions, effortEvents,
    fileCount: files.length, codexFileCount: codexFiles.length,
    codexRateSnapshot, conv,
  };
}

// ---------------------------------------------------------------------------
// EFFORT / MODE SOURCES
//
// Two complementary sources reconstruct the reasoning effort level:
//   1. `/effort <level>` commands parsed straight out of the transcripts
//      (parseFile) — session-scoped changes, retroactive, zero setup.
//   2. An optional hook (see --effort-setup) that logs the level Claude Code
//      hands hooks ($CLAUDE_EFFORT; a pre-2.1.251 settings effortLevel as the
//      fallback) and ultracode (prompt keyword, or the `ultracode: true`
//      settings key a session starts with) to a sidecar JSONL. One line per
//      change: { ts, sessionId, event, effort, ultracode?, ultracodeSetting?, model? }
// Both are merged (mergeModes) into per-session state snapshots and
// time-joined onto entries (annotateModes). The sidecar is cached by mtime
// like transcript files, and lives outside ~/.claude on purpose.
// ---------------------------------------------------------------------------

function modesFilePath() {
  return envv('MODES_FILE') || path.join(appHome(), 'modes.jsonl');
}
// Read side: the home's sidecar plus, after the migration, the legacy
// ~/.pulse/modes.jsonl — a not-yet-updated exe registered as the Claude Code
// hook (its path is frozen in settings.json) keeps appending THERE, and a
// record written during the copy lands there too. Duplicates are harmless:
// annotateModes is a state-snapshot join.
function modesReadPaths() {
  const own = modesFilePath();
  if (envv('MODES_FILE')) return [own];
  const legacy = legacyCompatHome();
  return legacy ? [own, path.join(legacy, 'modes.jsonl')] : [own];
}

let modesCache = { sig: '', bySession: {} };
function readModes() {
  const files = [];
  let sig = '';
  for (const f of modesReadPaths()) {
    let st;
    try { st = fs.statSync(f); } catch (_) { continue; } // no log — hook not installed
    files.push(f);
    sig += f + ':' + st.mtimeMs + ':' + st.size + ';';
  }
  if (!files.length) return {};
  if (sig === modesCache.sig) return modesCache.bySession;
  const bySession = {};
  for (const f of files) {
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch (_) { continue; }
      if (!r || !r.sessionId) continue;
      const ts = typeof r.ts === 'number' && isFinite(r.ts) ? r.ts : 0;
      // A non-level ("auto" / "unset"…, written verbatim by an older hook) is
      // no level: it must never become a chip (NON_EFFORT_LEVELS).
      const ef = r.effort ? String(r.effort) : null;
      (bySession[r.sessionId] = bySession[r.sessionId] || []).push({
        ts,
        effort: ef && NON_EFFORT_LEVELS.has(ef.trim().toLowerCase()) ? null : ef,
        ultracode: !!r.ultracode,
        // ULTRA from the `ultracode: true` settings key at the session's start.
        setting: r.ultracodeSetting === true,
      });
    }
  }
  for (const k of Object.keys(bySession)) bySession[k].sort((a, b) => a.ts - b.ts);
  modesCache = { sig, bySession };
  return bySession;
}

// Merge the hook sidecar with transcript-parsed /effort events into one
// per-session, time-sorted list. Copies the cached sidecar arrays — never
// mutates them. A field left undefined means "unchanged" (toggle-era events,
// see parseEffortArgs). The hook only ever records ultracode TRUE (keyword, a
// persisted "ultracode" level, or the `ultracode: true` settings key at the
// session's start); in a session whose transcript is toggle-era, or that
// started ULTRA from the settings key, its `false` is an absence, not an
// "off" — the first UserPromptSubmit snapshot after a settings-started ULTRA
// would otherwise end it. Only transcript events (`/effort ultracode off`, a
// picker echo, an old-era explicit level) end it there.
function mergeModes(sidecarBySession, effortEvents) {
  const out = {};
  const toggleSids = new Set();
  for (const ev of effortEvents || []) if (ev.sessionId && ev.toggle) toggleSids.add(ev.sessionId);
  for (const sid of Object.keys(sidecarBySession || {})) {
    const recs = sidecarBySession[sid];
    out[sid] = toggleSids.has(sid) || recs.some((r) => r.setting)
      ? recs.map((r) => ({ ts: r.ts, effort: r.effort, ultracode: r.ultracode ? true : undefined }))
      : recs.slice();
  }
  for (const ev of effortEvents || []) {
    if (!ev.sessionId) continue;
    (out[ev.sessionId] = out[ev.sessionId] || []).push({
      ts: ev.ts,
      effort: ev.effort === undefined ? undefined : ev.effort || null,
      ultracode: ev.ultracode === undefined ? undefined : !!ev.ultracode,
    });
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.ts - b.ts);
  return out;
}

// Annotate entries in place with { effort, ultracode }. Mode records — hook
// sidecar lines and transcript /effort events — are state changes; each
// entry takes, per field, the latest record at or before it in its session
// that SETS that field (undefined = unchanged). Old-era records set both, so
// they act as full snapshots: an /effort mid-session applies from that point
// on, and switching (e.g. ultracode → max) turns the previous state off. A
// toggle-era level leaves ultracode alone and vice versa. The ultracode
// keyword in a real prompt still opts the whole session in.
function annotateModes(entriesAsc, modesBySession, ultracodeSessions) {
  for (const e of entriesAsc) {
    // Codex entries carry effort from their rollout's turn_context, stored in
    // the immutable parseEffort field. Seed from THAT (never from e.effort,
    // which is this function's own output — cached entries are re-annotated
    // every request and must not feed a prior pass back in as input).
    let effort = e.parseEffort || null;
    let ultra = ultracodeSessions.has(e.sessionId);
    const recs = modesBySession[e.sessionId];
    if (recs && recs.length) {
      let lvl, uc; // undefined until a record sets the field
      for (const r of recs) {
        if (r.ts > e.ts) break;
        if (r.effort !== undefined) lvl = r.effort;
        if (r.ultracode !== undefined) uc = r.ultracode;
      }
      // A parse-time recorded level (Codex turn_context, Claude Code ≥ 2.1.212
      // per-message `effort`) is authoritative for that entry; the sidecar /
      // echo events only fill the gaps. Ultracode is never recorded in a
      // transcript, so it always comes from the events and the hook sidecar
      // (keyword, or the settings key a session started with).
      if (!e.parseEffort && lvl !== undefined) effort = lvl;
      if (uc) ultra = true;
    }
    e.effort = effort;
    e.ultracode = ultra;
  }
}

// ---------------------------------------------------------------------------
// §4.1  5-HOUR BLOCKS — the second area that must be exactly right.
// Implemented precisely as the usage monitor does.
// ---------------------------------------------------------------------------

function floorToHour(ts) {
  const d = new Date(ts);
  d.setMinutes(0, 0, 0); // start of the local hour
  return d.getTime();
}

function computeBlocks(entriesAsc) {
  const blocks = [];
  let current = null;
  let lastTs = null;

  for (const e of entriesAsc) {
    if (current === null) {
      const start = floorToHour(e.ts);
      current = { start, end: start + BLOCK_MS, entries: [e] };
    } else {
      const newBlock = (e.ts - lastTs >= BLOCK_MS) || (e.ts >= current.end);
      if (newBlock) {
        blocks.push(current);
        const start = floorToHour(e.ts);
        current = { start, end: start + BLOCK_MS, entries: [e] };
      } else {
        current.entries.push(e);
      }
    }
    lastTs = e.ts;
  }
  if (current) blocks.push(current);
  return blocks;
}

function summarizeBlock(b) {
  let cost = 0, tokens = 0;
  for (const e of b.entries) {
    cost += e.cost;
    tokens += tokensOf(e);
  }
  return {
    start: b.start,
    end: b.end,
    cost,
    tokens,
    messages: b.entries.length,
  };
}

// Total billable tokens for an entry (input + output + all cache tokens).
function tokensOf(e) {
  return e.inputTokens + e.outputTokens + e.cacheWrite5m + e.cacheWrite1h + e.cacheRead;
}

// ---------------------------------------------------------------------------
// §4  AGGREGATIONS
// ---------------------------------------------------------------------------

function startOfLocalDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function aggregate(entries, sessionMeta, desktopTitles, now, modesBySession, ultracodeSessions, officialFiveHour, history) {
  const asc = entries.slice().sort((a, b) => a.ts - b.ts);
  annotateModes(asc, modesBySession || {}, ultracodeSessions || new Set());
  const modesLogged = Object.keys(modesBySession || {}).length > 0;
  // Days present in the live logs — the archive only fills days NOT here, so
  // live and archived data can never double-count.
  const hist = history && history.byDay ? history : EMPTY_HISTORY;
  const liveDays = new Set(asc.map((e) => localDateStr(e.ts)));

  // ---- 5-hour blocks + active block ----
  // Claude Code entries only: the 5h window is the Claude Code subscription's
  // rate-limit concept. Every other ingested agent (Codex, Gemini, Cline,
  // Continue, custom sources) has its own separate limits/billing and must not
  // distort the reset countdown — gate by SOURCE, not model provider (a Cline
  // turn on a Claude model is still not Claude Code usage).
  const claudeAsc = asc.filter((e) => !nonClaudeEntry(e));
  const rawBlocks = computeBlocks(claudeAsc);
  const blocks = rawBlocks.map(summarizeBlock);
  let activeBlock = null;
  for (const b of blocks) {
    if (b.start <= now && now < b.end) { activeBlock = b; break; }
  }
  const timeToReset = activeBlock ? (activeBlock.end - now) : null;

  // "vs your heaviest past block" — % of the max over all OTHER (completed)
  // blocks. Guard against a lone/first block (peak 0 → null).
  let currentBlock = null;
  // When the official account meter has a live five-hour reset time, IT is
  // the window — Anthropic's clock, not our reconstruction. The window spans
  // [reset - 5h, reset]; cost/tokens are this machine's contribution inside
  // it. Reconstruction remains the fallback (meters off, stale, or expired).
  const officialEnd = officialFiveHour && officialFiveHour.resetsAt;
  if (officialEnd && officialEnd > now && officialEnd - now <= BLOCK_MS + 5 * MINUTE_MS) {
    const start = officialEnd - BLOCK_MS;
    let cost = 0, tokens = 0, messages = 0;
    for (const e of claudeAsc) {
      if (e.ts >= start && e.ts <= now) { cost += e.cost; tokens += tokensOf(e); messages++; }
    }
    let peakCost = 0, peakTokens = 0;
    for (const b of blocks) {
      if (b.end > start) continue; // only fully-past reconstructed blocks compare fairly
      if (b.cost > peakCost) peakCost = b.cost;
      if (b.tokens > peakTokens) peakTokens = b.tokens;
    }
    currentBlock = {
      start,
      end: officialEnd,
      cost,
      tokens,
      messages,
      timeToReset: officialEnd - now,
      vsPeakCostPct: peakCost > 0 ? (cost / peakCost) * 100 : null,
      vsPeakTokensPct: peakTokens > 0 ? (tokens / peakTokens) * 100 : null,
      official: true,
    };
  } else if (activeBlock) {
    let peakCost = 0, peakTokens = 0;
    for (const b of blocks) {
      if (b === activeBlock) continue;
      if (b.cost > peakCost) peakCost = b.cost;
      if (b.tokens > peakTokens) peakTokens = b.tokens;
    }
    currentBlock = {
      start: activeBlock.start,
      end: activeBlock.end,
      cost: activeBlock.cost,
      tokens: activeBlock.tokens,
      messages: activeBlock.messages,
      timeToReset,
      vsPeakCostPct: peakCost > 0 ? (activeBlock.cost / peakCost) * 100 : null,
      vsPeakTokensPct: peakTokens > 0 ? (activeBlock.tokens / peakTokens) * 100 : null,
      official: false,
    };
  }

  // ---- §4.2 burn rate (trailing 60 minutes) ----
  const windowStart = now - 60 * MINUTE_MS;
  let brTokens = 0, brCost = 0, earliest = null;
  for (const e of asc) {
    // API rows are hour buckets that ended before now — not a live burn.
    if (e.source === API_SOURCE) continue;
    if (e.ts >= windowStart && e.ts <= now) {
      brTokens += tokensOf(e);
      brCost += e.cost;
      if (earliest === null) earliest = e.ts; // asc → first is earliest
    }
  }
  let burnRate = null;
  if (earliest !== null) {
    const spanMin = (now - earliest) / MINUTE_MS;
    // min(60, span) with a 1-minute floor so early-session data isn't a
    // divide-by-near-zero blowup.
    const elapsedMin = Math.max(1, Math.min(60, spanMin));
    burnRate = {
      tokensPerMin: brTokens / elapsedMin,
      dollarsPerHour: brCost / (elapsedMin / 60),
      windowTokens: brTokens,
      windowCost: brCost,
      elapsedMin,
    };
  }

  // ---- rollups ----
  // Today / last-7-days tiles are LIVE-only: with any normal retention setting
  // (cleanupPeriodDays >= 7, incl. the default 30) the last week is always fully
  // on disk, so the archive would add nothing. The archive backfills the longer
  // windows and all-time totals, where pruning actually bites.
  const midnight = startOfLocalDay(now);
  const sevenDaysAgo = now - 7 * 24 * HOUR_MS;

  const today = { cost: 0, tokens: 0, messages: 0 };
  const week  = { cost: 0, tokens: 0, messages: 0 };
  for (const e of asc) {
    const tk = tokensOf(e);
    const mc = msgsOf(e);
    if (e.ts >= midnight) { today.cost += e.cost; today.tokens += tk; today.messages += mc; }
    if (e.ts >= sevenDaysAgo) { week.cost += e.cost; week.tokens += tk; week.messages += mc; }
  }

  // ---- distinct sources / models across all time (stable color assignment) ----
  const allSourcesSet = new Set(), allModelsSet = new Set(), monthKeySet = new Set();
  // Sources whose numbers are self-reported estimates (e.g. Continue computes
  // its own token counts locally rather than reading provider billing). The UI
  // badges these so they aren't read as metered truth.
  const estimatedSourcesSet = new Set();
  for (const e of asc) {
    allSourcesSet.add(e.source);
    if (e.estimate) estimatedSourcesSet.add(e.source);
    if (!HIDDEN_MODELS.has(e.model)) allModelsSet.add(e.model);
    monthKeySet.add(localDateStr(e.ts).slice(0, 7)); // YYYY-MM
  }
  // Archived-only sources/models/months must appear too, so colors stay stable
  // and old months remain selectable after their logs are pruned.
  for (const s of hist.sources) allSourcesSet.add(s);
  for (const m of hist.models) allModelsSet.add(m);
  for (const ds of Object.keys(hist.byDay)) if (!liveDays.has(ds)) monthKeySet.add(ds.slice(0, 7));
  const allSources = Array.from(allSourcesSet).sort();
  const allModels = Array.from(allModelsSet).sort();

  // ---- §4.3 spend PERIODS: rolling windows + one entry per calendar month ----
  // Each period carries its own daily buckets (split by source), by-model and
  // by-source rollups, and totals — so the spend section can be re-scoped to a
  // rolling window or any past month. Day walks use setDate (DST-safe).
  // Note: Claude Code prunes transcripts after ~cleanupPeriodDays (30 by
  // default; Desktop/Cowork sessions are exempt since 2.1.248), so long
  // windows only show what is still on disk — documented.
  const periods = [];
  // Build a period's totals for an arbitrary window and return just the
  // {cost,tokens,messages} — reusing buildPeriod so the PREVIOUS window is
  // merged (live + archive, per cell) exactly like a period's OWN cost. This
  // keeps the delta chip apples-to-apples with the figure it's compared against.
  const windowTotals = (dayList) => {
    const set = new Set(dayList);
    const inWin = asc.filter((e) => set.has(localDateStr(e.ts)));
    const p = buildPeriod('_prev', '', inWin, dayList, allSources, hist, liveDays);
    return { cost: p.cost, tokens: p.tokens, messages: p.messages };
  };

  // Rolling windows, shortest first (the rail lists them in this order). Each
  // is N CALENDAR days ending today — Last 7 days is today plus the 6 days
  // before it, not the rolling 168 h of payload.week (the budget's week).
  for (const [key, label, nDays] of [
    ['last7', 'Last 7 days', 7],
    ['last14', 'Last 14 days', 14],
    ['last30', 'Last 30 days', 30],
    ['last90', 'Last 90 days', 90],
    ['last180', 'Last 180 days', 180],
  ]) {
    const days = localDayStartsBack(now, nDays);
    const daySet = new Set(days);
    const inWin = asc.filter((e) => daySet.has(localDateStr(e.ts)));
    const p = buildPeriod(key, label, inWin, days, allSources, hist, liveDays);
    // Previous equal-length window: the nDays immediately before this one.
    const prevAnchor = new Date(now); prevAnchor.setDate(prevAnchor.getDate() - nDays);
    p.prev = windowTotals(localDayStartsBack(prevAnchor.getTime(), nDays));
    periods.push(p);
  }
  // One period per calendar month present in the data (newest first, capped).
  const months = Array.from(monthKeySet).sort().reverse().slice(0, 24);
  for (const mk of months) {
    const [y, m] = mk.split('-').map(Number);
    const days = monthDayList(y, m - 1);
    const inMonth = asc.filter((e) => localDateStr(e.ts).slice(0, 7) === mk);
    periods.push(buildPeriod(mk, monthLabel(y, m), inMonth, days, allSources, hist, liveDays));
  }
  // Month-over-month prev: a month's previous window IS the prior calendar
  // month, already built above as its own period — reference it directly (same
  // merge, no recompute). Missing prior month (no data / beyond the cap) → zero.
  const periodByKey = {};
  for (const p of periods) periodByKey[p.key] = p;
  for (const mk of months) {
    const [y, m] = mk.split('-').map(Number);
    const pm = new Date(y, m - 2, 1);
    const pmk = pm.getFullYear() + '-' + String(pm.getMonth() + 1).padStart(2, '0');
    const prev = periodByKey[pmk];
    periodByKey[mk].prev = prev
      ? { cost: prev.cost, tokens: prev.tokens, messages: prev.messages }
      : { cost: 0, tokens: 0, messages: 0 };
  }

  // ---- recent sessions (newest first) ----
  // Null-prototype: keyed by record-supplied sessionIds ("__proto__" etc.).
  const sessMap = Object.create(null);
  for (const e of asc) {
    // API rows have no session — they must not make an "(unknown)" one.
    if (e.source === API_SOURCE) continue;
    const sid = e.sessionId || '(unknown)';
    let s = sessMap[sid];
    if (!s) {
      s = sessMap[sid] = {
        sessionId: sid, cost: 0, tokens: 0, messages: 0,
        models: new Set(), sources: new Set(), speeds: new Set(), efforts: new Set(),
        ultracode: false, lastTs: 0, firstTs: e.ts,
      };
    }
    s.cost += e.cost; s.tokens += tokensOf(e); s.messages++;
    if (!HIDDEN_MODELS.has(e.model)) s.models.add(e.model);
    s.sources.add(e.source); s.speeds.add(e.speed);
    if (e.effort) s.efforts.add(e.effort);
    if (e.ultracode) s.ultracode = true;
    if (e.ts > s.lastTs) s.lastTs = e.ts;
  }
  const recentSessions = Object.values(sessMap)
    .sort((a, b) => b.lastTs - a.lastTs)
    .slice(0, 20)
    .map((s) => ({
      sessionId: s.sessionId,
      title: sessionTitle(s.sessionId, sessionMeta, desktopTitles),
      source: s.sources.size === 1 ? Array.from(s.sources)[0] : 'mixed',
      models: Array.from(s.models),
      speeds: Array.from(s.speeds).sort(),
      efforts: Array.from(s.efforts).sort(),
      ultracode: s.ultracode,
      cost: s.cost,
      tokens: s.tokens,
      messages: s.messages,
      lastTs: s.lastTs,
    }));

  // All-time totals include archived days the live logs no longer hold, so the
  // totals tile (and Discord's all-time page) reflect true history, not just
  // the ~30 days still on disk. Merged per (day, source, model) cell — the
  // more-complete of live vs archive — so a partially-pruned day isn't
  // undercounted and nothing double-counts. Sessions stays live-only (archived
  // per-day counts can't be de-duplicated across days).
  const liveCellsByDay = {};
  for (const e of asc) {
    const ds = localDateStr(e.ts);
    const k = cellKey(e.source, e.model);
    const day = liveCellsByDay[ds] || (liveCellsByDay[ds] = Object.create(null));
    const cell = day[k] || (day[k] = { source: e.source, model: e.model, cost: 0, tokens: 0, messages: 0 });
    cell.cost += e.cost; cell.tokens += tokensOf(e); cell.messages += msgsOf(e);
    if (e.provider === 'custom') cell.c = 1;
    foldEntryAccount(cell, e);
  }
  const totals = { cost: 0, tokens: 0, messages: 0, sessions: Object.keys(sessMap).length, bySource: Object.create(null),
    byAccount: claudeAccountsKnown() ? Object.create(null) : null };
  const allDays = new Set(Object.keys(liveCellsByDay));
  for (const ds of Object.keys(hist.byDay)) allDays.add(ds);
  const totCustomNames = customSourceNames();
  const totApiCov = anthropicApiCoverage(now);
  for (const ds of allDays) {
    const lc = liveCellsByDay[ds] || {};
    const ac = indexCells(hist.byDay[ds] && hist.byDay[ds].rows);
    const keys = new Set(Object.keys(lc));
    for (const k of Object.keys(ac)) keys.add(k);
    // Same stale-custom-cell retirement as buildPeriod pass 2 — see there.
    const liveHasCustom = Object.keys(lc).some((k2) => lc[k2].c);
    for (const k of keys) {
      if (!lc[k] && ac[k] && ac[k].c && liveHasCustom && !totCustomNames.has(ac[k].source)) continue;
      // Same per-DAY Anthropic API authority as buildPeriod pass 2 — see there.
      if (!lc[k] && ac[k] && ac[k].source === API_SOURCE && aapiCovers(totApiCov, ds)) continue;
      const cell = pickCell(lc[k], ac[k]);
      totals.cost += cell.cost; totals.tokens += cell.tokens; totals.messages += cell.messages;
      // Same merged cell, split by source — so an archived-only source (its live
      // logs long pruned) still shows an all-time row, and nothing is counted twice.
      const bs = totals.bySource[cell.source] || (totals.bySource[cell.source] = { cost: 0, tokens: 0, messages: 0 });
      bs.cost += cell.cost; bs.tokens += cell.tokens; bs.messages += cell.messages;
      addAccountSplit(totals.byAccount, cell);
    }
  }

  // Which provider is in active use right now — the newest activity within the
  // last 15 minutes — for the Discord presence logo. null == idle.
  const ACTIVE_MS = 15 * 60 * 1000;
  // How far back activeNow looks for a live session's MAIN-thread entry when
  // only its subagents wrote inside ACTIVE_MS (a long-running workflow).
  const ACTIVE_MAIN_LOOKBACK_MS = 24 * 60 * 60 * 1000;
  let activeProvider = null;
  if (asc.length && now - asc[asc.length - 1].ts <= ACTIVE_MS) {
    // Only Claude Code / Codex / Antigravity have a Discord provider. The
    // other agents (custom sources included) map to null (Pulse art) rather
    // than falsely claiming "Using Claude Code".
    const last = asc[asc.length - 1];
    activeProvider = agentProvider(last);
  }
  // What you're doing right now, for the Discord line: the model + effort of
  // the newest MAIN-conversation entry of the active provider (never a
  // subagent's or an advisor call's — those would flicker the line to a Haiku
  // explorer or the advisor model), plus how many distinct sessions had any
  // activity inside the same window (subagents share their parent's id).
  let activeNow = null;
  if (activeProvider) {
    const cutoff = now - ACTIVE_MS;
    const provOf = agentProvider;
    // Helper calls are neither "what you're using" nor a session of yours:
    // advisor sub-inferences, the declined attempt of a refusal fallback (the
    // turn's serving model is the one in use), Codex's background auto-reviewer
    // (its own rollout — legacy Codex even gave it its own session id),
    // synthetic rows.
    const helper = (e) => e.advisor || e.declined || e.model === 'codex-auto-review' || HIDDEN_MODELS.has(e.model);
    const sessions = new Set();
    let main = null, fallback = null, i = asc.length - 1;
    for (; i >= 0 && asc[i].ts >= cutoff; i--) {
      const e = asc[i];
      if (helper(e)) continue;
      if (e.sessionId) sessions.add(e.sessionId);
      if (provOf(e) !== activeProvider) continue;
      if (!fallback) fallback = e;
      if (!main && !e.sidechain) main = e;
    }
    // A long workflow: the main thread dispatched it and waits while only
    // subagents write, so its newest entry is older than the window — but the
    // session is live. Keep showing the main model (bounded look-back) rather
    // than falling to a Haiku explorer.
    if (!main && fallback) {
      const floor = cutoff - ACTIVE_MAIN_LOOKBACK_MS;
      for (; i >= 0 && asc[i].ts >= floor; i--) {
        const e = asc[i];
        if (!e.sidechain && !helper(e) && provOf(e) === activeProvider && sessions.has(e.sessionId)) { main = e; break; }
      }
    }
    const pick = main || fallback;
    if (pick) {
      activeNow = { provider: activeProvider, model: pick.model, effort: pick.effort || null,
        ultracode: !!pick.ultracode, sessions: sessions.size };
    }
  }

  // Activity heatmap — cost/tokens/messages by local weekday (0=Sun … 6=Sat) ×
  // hour (0–23), over all live entries. Reveals when you actually work.
  const hmGrid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ cost: 0, tokens: 0, messages: 0 })));
  let hmMaxCost = 0, hmMaxMsgs = 0;
  for (const e of asc) {
    // This machine's activity: an org's API traffic (servers, apps) is not.
    if (e.source === API_SOURCE) continue;
    const d = new Date(e.ts);
    const dow = d.getDay(), hr = d.getHours();
    if (!(dow >= 0 && dow <= 6) || !(hr >= 0 && hr <= 23)) continue; // guard a bad ts (Invalid Date → NaN index)
    const cell = hmGrid[dow][hr];
    cell.cost += e.cost; cell.tokens += tokensOf(e); cell.messages++;
    if (cell.cost > hmMaxCost) hmMaxCost = cell.cost;
    if (cell.messages > hmMaxMsgs) hmMaxMsgs = cell.messages;
  }
  const heatmap = { grid: hmGrid, maxCost: hmMaxCost, maxMessages: hmMaxMsgs };

  const payload = {
    generatedAt: now,
    latestTs: asc.length ? asc[asc.length - 1].ts : null, // newest record on this machine
    activeProvider, // 'claude' | 'codex' | null (idle)
    activeNow, // { provider, model, effort, ultracode, sessions } | null (idle)
    totals,
    currentBlock,
    idle: activeBlock === null,
    burnRate,
    today,
    week,
    periods,
    budget: computeBudget(periods, week, now),
    // Account-level by definition (the subscription covers everything), so a
    // source-filtered build overwrites this with the unfiltered figure — see
    // buildSummary.
    planValue: computePlanValue(periods, now),
    allSources,
    allModels,
    // Display metadata for config-defined custom sources: { key: { label } }.
    // Keys everywhere else (filters, CSV columns, colors) stay the raw name;
    // config-derived, so identical in filtered and unfiltered builds.
    sourceMeta: sourceMetaForPayload(),
    // Union live-flagged estimate sources with the known set AND the archive's
    // persisted est marks, over allSources — so an estimated source (Continue,
    // or a flagged custom source) stays badged even after its live logs are
    // pruned and only the archive remains.
    estimatedSources: allSources.filter((s) => estimatedSourcesSet.has(s) || KNOWN_ESTIMATE_SOURCES.has(s) || (hist.estSources && hist.estSources.has(s))),
    recentSessions,
    heatmap,
    pricing: buildPricingView(now),
    hasData: entries.length > 0,
    // effort/mode sidecar status — lets the UI hint at setup when absent
    modesLogged,
    modesFile: modesFilePath(),
  };

  payload.selfCheck = selfCheck(payload, asc, rawBlocks);
  return payload;
}

// Build one spend period: daily buckets (split by source) + by-model/by-source
// rollups + totals, over the given entries and ordered day list.
function buildPeriod(key, label, entries, dayList, allSources, hist, liveDays) {
  const index = {};
  const daily = [];
  for (const ds of dayList) {
    const bucket = { date: ds, total: 0, tokens: 0, bySource: {} };
    for (const s of allSources) bucket.bySource[s] = 0;
    index[ds] = bucket;
    daily.push(bucket);
  }
  // Null-prototype accumulators: keys come from record-supplied strings (model,
  // project) — on a plain object literal a key like "__proto__" would rewrite
  // the prototype instead of storing a row. Object.keys/values/stringify are
  // unaffected by the null prototype.
  const byModel = Object.create(null), bySource = Object.create(null), srcSet = new Set(), sess = new Set();
  let cost = 0, tokens = 0, messages = 0;
  // Analytics breakdowns — live-only (the archive keeps day/source/model totals,
  // not per-entry effort or project), so these cover the sessions still in your
  // logs. Effort bucket = ultracode | <level> | default (no explicit level).
  const effortSpend = Object.create(null), byProject = Object.create(null);
  // Cache economics and fast-mode spend are per-ENTRY facts (token type, speed,
  // the model's price row at that timestamp) — the archive keeps none of that,
  // so both are LIVE-only, exactly like effortSpend/byProject above.
  const cacheSavings = { readTokens: 0, saved: 0, writePremium: 0, net: 0 };
  const speedSpend = {
    fast: { cost: 0, tokens: 0, messages: 0 },
    standard: { cost: 0, tokens: 0, messages: 0 },
    fastPremium: 0,
    // Additive: the CLAUDE part of `fast`. On every Claude subscription fast
    // mode is "available via usage credits only and not included in the
    // subscription rate limits" (code.claude.com/docs/en/fast-mode), billed at
    // API rates — so plan value shows it apart. Codex Fast / Ultrafast count
    // against the ChatGPT plan and stay out of it.
    fastAnthropic: { cost: 0, tokens: 0, messages: 0 },
  };

  // Pass 1: fold live entries into per-(day,source,model) cells, and accumulate
  // the decorative chips (speed/tier/effort/ultracode) + distinct sessions from
  // the live logs only.
  const liveCells = {};
  for (const e of entries) {
    const ds = localDateStr(e.ts);
    const k = cellKey(e.source, e.model);
    const day = liveCells[ds] || (liveCells[ds] = Object.create(null));
    const cell = day[k] || (day[k] = { source: e.source, model: e.model, cost: 0, tokens: 0, messages: 0 });
    cell.cost += e.cost; cell.tokens += tokensOf(e); cell.messages += msgsOf(e);
    if (e.provider === 'custom') cell.c = 1; // custom identity — see the archive-merge rule
    foldEntryAccount(cell, e); // which Claude account (2.7) — see CLAUDE ACCOUNTS
    if (e.sessionId) sess.add(e.sessionId);
    // Anthropic API rows: spend + the by-model / by-source rollups only. They
    // carry no session, project or effort, their cost is billed (or a list
    // estimate) with no per-token economics, and fast mode / usage credits are
    // a subscription concept — so every breakdown below covers the local logs.
    const apiRow = e.source === API_SOURCE;
    if (apiRow) {
      if (!HIDDEN_MODELS.has(e.model)) {
        const m = byModel[e.model] || (byModel[e.model] = { cost: 0, tokens: 0, messages: 0, speeds: {}, tiers: {} });
        m.speeds[e.speed] = (m.speeds[e.speed] || 0) + 1;
        m.tiers[e.serviceTier] = (m.tiers[e.serviceTier] || 0) + 1;
      }
      const s = bySource[e.source] || (bySource[e.source] = { cost: 0, tokens: 0, messages: 0, speeds: {}, tiers: {} });
      s.speeds[e.speed] = (s.speeds[e.speed] || 0) + 1;
      continue;
    }
    const ce = cacheEconomicsForEntry(e);
    cacheSavings.readTokens += ce.read;
    cacheSavings.saved += ce.saved;
    cacheSavings.writePremium += ce.writePremium;
    const sb = e.speed === 'fast' ? speedSpend.fast : speedSpend.standard;
    sb.cost += e.cost; sb.tokens += tokensOf(e); sb.messages++;
    if (e.provider === 'anthropic' && e.speed === 'fast') {
      const fa = speedSpend.fastAnthropic;
      fa.cost += e.cost; fa.tokens += tokensOf(e); fa.messages++;
    }
    // Only fast entries carry a premium — an entry whose model has no fast
    // price prices identically either way, so it contributes 0 rather than
    // being special-cased. The provider test keeps that invariant LOCAL:
    // standardCostForEntry prices ONLY Anthropic and OpenAI entries through
    // their own tables, so another parser emitting speed:'fast' can never
    // produce a premium computed at the wrong provider's list prices.
    if ((e.provider === 'anthropic' || e.provider === 'openai') && e.speed === 'fast') {
      speedSpend.fastPremium += e.cost - standardCostForEntry(e);
    }
    // Hidden placeholders (e.g. "<synthetic>") still count toward the daily/day
    // totals (they are $0 / 0-token) but never get a by-model row or chips.
    if (!HIDDEN_MODELS.has(e.model)) {
      const tk = tokensOf(e);
      const m = byModel[e.model] || (byModel[e.model] = { cost: 0, tokens: 0, messages: 0, speeds: {}, tiers: {} });
      m.speeds[e.speed] = (m.speeds[e.speed] || 0) + 1;
      m.tiers[e.serviceTier] = (m.tiers[e.serviceTier] || 0) + 1;
      if (e.effort) m.efforts = m.efforts || {}, m.efforts[e.effort] = (m.efforts[e.effort] || 0) + 1;
      if (e.ultracode) m.ultracode = (m.ultracode || 0) + 1;
      const eb = e.ultracode ? 'ultracode' : (e.effort || 'default');
      const es = effortSpend[eb] || (effortSpend[eb] = { cost: 0, tokens: 0, messages: 0 });
      es.cost += e.cost; es.tokens += tk; es.messages++;
      const proj = e.project || '(unknown)';
      const pb = byProject[proj] || (byProject[proj] = { cost: 0, tokens: 0, messages: 0, sessions: new Set() });
      pb.cost += e.cost; pb.tokens += tk; pb.messages++;
      if (e.sessionId) pb.sessions.add(e.sessionId);
    }
    const s = bySource[e.source] || (bySource[e.source] = { cost: 0, tokens: 0, messages: 0, speeds: {}, tiers: {} });
    s.speeds[e.speed] = (s.speeds[e.speed] || 0) + 1;
  }

  // Pass 2: for each day, take the MORE-COMPLETE observation of every cell —
  // live or archived — and fold it into the daily buckets and rollups. Merging
  // per cell (not all-or-nothing per day) recovers a provider/session pruned
  // from the live logs while another remains, and each cell contributes exactly
  // once, so nothing is double-counted.
  const customNames = customSourceNames();
  const apiCov = anthropicApiCoverage(Date.now());
  // Additive (2.7): Claude Code spend by Claude account — from the same merged
  // cells, so it follows the archive and the source filter and adds up to the
  // Claude Code part of `cost` exactly (see addAccountSplit).
  const byAccount = claudeAccountsKnown() ? Object.create(null) : null;
  for (const ds of dayList) {
    const lc = liveCells[ds] || {};
    const ac = hist ? indexCells(hist.byDay[ds] && hist.byDay[ds].rows) : {};
    const keys = new Set(Object.keys(lc));
    for (const k of Object.keys(ac)) keys.add(k);
    const b = index[ds];
    // Custom-source archive rows are keyed by a config-mutable name. When a
    // day still has LIVE custom coverage, an archived custom cell whose source
    // is no longer configured is the pre-rename duplicate of data now counted
    // under the new name — retire it. Days with no live custom entries keep
    // everything (a removed source's genuinely pruned history must survive).
    const liveHasCustom = Object.keys(lc).some((k2) => lc[k2].c);
    for (const k of keys) {
      if (!lc[k] && ac[k] && ac[k].c && liveHasCustom && !customNames.has(ac[k].source)) continue;
      // On a day the Anthropic API store holds completely billed, the store
      // is authoritative per DAY: an archived API cell with no live
      // counterpart is usage since excluded, a billed figure revised away or
      // another organization's (key change) — keeping it would double count.
      if (!lc[k] && ac[k] && ac[k].source === API_SOURCE && aapiCovers(apiCov, ds)) continue;
      const cell = pickCell(lc[k], ac[k]);
      if (b) { b.total += cell.cost; b.tokens += cell.tokens; b.bySource[cell.source] = (b.bySource[cell.source] || 0) + cell.cost; }
      cost += cell.cost; tokens += cell.tokens; messages += cell.messages; srcSet.add(cell.source);
      if (!HIDDEN_MODELS.has(cell.model)) {
        const m = byModel[cell.model] || (byModel[cell.model] = { cost: 0, tokens: 0, messages: 0, speeds: {}, tiers: {} });
        m.cost += cell.cost; m.tokens += cell.tokens; m.messages += cell.messages;
      }
      const s = bySource[cell.source] || (bySource[cell.source] = { cost: 0, tokens: 0, messages: 0, speeds: {}, tiers: {} });
      s.cost += cell.cost; s.tokens += cell.tokens; s.messages += cell.messages;
      addAccountSplit(byAccount, cell);
    }
  }
  const sources = Array.from(srcSet).sort();
  // Project breakdown: resolve session Sets to counts, keep the top 30 by cost
  // and fold the long tail into "(other)" so the payload stays small.
  const projEntries = Object.keys(byProject).map((p) => {
    const v = byProject[p];
    return { project: p, cost: v.cost, tokens: v.tokens, messages: v.messages, sessions: v.sessions.size };
  }).sort((a, b) => b.cost - a.cost);
  const TOP_PROJECTS = 30;
  const byProjectOut = projEntries.slice(0, TOP_PROJECTS);
  if (projEntries.length > TOP_PROJECTS) {
    const rest = projEntries.slice(TOP_PROJECTS).reduce((a, p) => {
      a.cost += p.cost; a.tokens += p.tokens; a.messages += p.messages; a.sessions += p.sessions; return a;
    }, { project: '(other)', cost: 0, tokens: 0, messages: 0, sessions: 0 });
    byProjectOut.push(rest);
  }
  // Live-only spend covered by the effort/project breakdowns (period cost also
  // includes archived days, which don't retain effort/project) — lets the UI
  // say what fraction the breakdowns account for.
  const liveCost = Object.values(effortSpend).reduce((a, b) => a + b.cost, 0);
  // Deliberately NOT clamped at 0: caching can be a net loss (lots of writes,
  // few reads), and that is exactly the case worth surfacing.
  cacheSavings.net = cacheSavings.saved - cacheSavings.writePremium;
  // sessions is live-only: archived per-day session counts can't be de-duplicated
  // across days or split by source, so they are not summed here.
  return {
    key, label, cost, tokens, messages, sessions: sess.size,
    daily, byModel, bySource, sources, singleSource: sources.length <= 1,
    effortSpend, byProject: byProjectOut, liveCost, cacheSavings, speedSpend, byAccount,
  };
}

// The periods planValue reads, rebuilt from the UNFILTERED entries + archive.
// Only used when the dashboard's source filter is active: what a subscription
// buys you is an account-level figure and must not shrink when a source is
// hidden. Builds just those windows instead of re-running the whole aggregation.
function planPeriods(entries, history, now) {
  const hist = history && history.byDay ? history : EMPTY_HISTORY;
  const monthKeys = new Set();
  for (const e of entries) monthKeys.add(localDateStr(e.ts).slice(0, 7));
  for (const ds of Object.keys(hist.byDay)) monthKeys.add(ds.slice(0, 7));
  // allSources only pre-seeds the daily bySource buckets, which planValue never
  // reads — an empty list keeps this build cheap.
  const d30 = localDayStartsBack(now, 30);
  const s30 = new Set(d30);
  const out = [buildPeriod('last30', 'Last 30 days',
    entries.filter((e) => s30.has(localDateStr(e.ts))), d30, [], hist, null)];
  for (const mk of Array.from(monthKeys).sort().slice(-PLAN_MONTHS)) {
    const [y, m] = mk.split('-').map(Number);
    out.push(buildPeriod(mk, mk,
      entries.filter((e) => localDateStr(e.ts).slice(0, 7) === mk), monthDayList(y, m - 1), [], hist, null));
  }
  return out;
}

// Ordered list of the last n local calendar dates ending today (oldest first),
// DST-safe via setDate.
function localDayStartsBack(now, n) {
  const out = [];
  const c = new Date(now);
  c.setHours(0, 0, 0, 0);
  c.setDate(c.getDate() - (n - 1));
  for (let i = 0; i < n; i++) {
    out.push(localDateStr(c.getTime()));
    c.setDate(c.getDate() + 1);
  }
  return out;
}

// Ordered list of every local calendar date in a given month (oldest first).
function monthDayList(year, monthIdx) {
  const out = [];
  const c = new Date(year, monthIdx, 1); // local midnight, day 1
  while (c.getMonth() === monthIdx) {
    out.push(localDateStr(c.getTime()));
    c.setDate(c.getDate() + 1);
  }
  return out;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monthLabel(year, month /* 1-based */) {
  return (MONTH_NAMES[month - 1] || '?') + ' ' + year;
}

// ---------------------------------------------------------------------------
// HISTORICAL RETENTION  (§5)
// Claude Code prunes transcripts after ~cleanupPeriodDays (30 by default; a
// session started or last continued in Claude Desktop / Cowork is kept at any
// age since 2.1.248 unless desktopSessionCleanupPeriodDays / a managed
// cleanupPeriodDays / HIPAA applies),
// which would blank the 90/180-day windows and understate all-time totals for
// older data. Pulse keeps a daily rollup — cost/tokens/messages per
// (day, source, model), plus a per-day session count — under ~/.burnglass/history,
// one JSON file per calendar month. Only SEALED (fully-past) days are written;
// today is always live. On read, a day is taken from the live logs if it has
// ANY entry, else from the archive — so live and archive never double-count.
// Writes ONLY to ~/.burnglass; sources stay read-only. On by default; disable with
// {"history": false}. Test override: PULSE_HISTORY_DIR.
// ---------------------------------------------------------------------------
function historyEnabled() { return readConfig().history !== false; }
function historyDir() {
  return envv('HISTORY_DIR') || path.join(appHome(), 'history');
}
// After the migration, a v1 process that still runs somewhere (a downgrade,
// an un-updated portable copy, a side-by-side port) keeps sealing into
// ~/.pulse/history — and a day it alone sealed is gone for good once Claude
// Code prunes the transcript. So the legacy archive is also READ (never
// written), merged per cell with the same pickCell rule as everything else,
// the new home's archive as argument `a` so it wins every tie.
function legacyHistoryDir() {
  if (envv('HISTORY_DIR')) return null;
  const legacy = legacyCompatHome();
  if (!legacy) return null;
  const d = path.join(legacy, 'history');
  return isDir(d) ? d : null;
}

const EMPTY_HISTORY = { byDay: {}, sources: new Set(), models: new Set(), months: new Set(), estSources: new Set() };
let historyCache = { sig: '', data: null };

function listHistoryMonths(dir) {
  try { return fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort(); }
  catch (_) { return null; }
}
// One month file → { 'YYYY-MM-DD': { rows, sessions } } with validated rows.
function readHistoryMonth(file) {
  let obj;
  try { obj = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  for (const ds of Object.keys(obj)) {
    const rec = obj[ds];
    if (!rec || !Array.isArray(rec.rows)) continue;
    const rows = [];
    for (const r of rec.rows) {
      if (!r || typeof r.source !== 'string' || typeof r.model !== 'string') continue;
      const row = { source: r.source, model: r.model, cost: +r.cost || 0, tokens: +r.tokens || 0, messages: +r.messages || 0 };
      // Identity marks written by sealHistory — est keeps the badge after
      // the live logs prune, c lets the merges retire renamed custom cells.
      if (r.est) row.est = 1;
      if (r.c) row.c = 1;
      // Additive (2.7): the cell's split by Claude account (sealed from the
      // live logs); pickCell takes whole cells, so it stays consistent.
      const acct = cleanCellAccounts(r.acct);
      if (acct) row.acct = acct;
      rows.push(row);
    }
    out[ds] = { rows, sessions: +rec.sessions || 0 };
  }
  return out;
}

// Read every archived month into { byDay, sources, models, months }. Cached by
// the set of month files and their mtimes, so we reparse only on change.
function readHistory() {
  if (!historyEnabled()) return EMPTY_HISTORY;
  const dirs = [];
  const own = listHistoryMonths(historyDir());
  if (own) dirs.push({ dir: historyDir(), files: own });
  const ld = legacyHistoryDir();
  const legacyFiles = ld ? listHistoryMonths(ld) : null;
  if (legacyFiles && legacyFiles.length) dirs.push({ dir: ld, files: legacyFiles });
  if (!dirs.length) return EMPTY_HISTORY;
  // The legacy merge below retires by the CONFIGURED custom names, so a
  // rename must invalidate the cache even though no month file changed.
  const customNames = dirs.length > 1 ? customSourceNames() : null;
  let sig = customNames ? Array.from(customNames).sort().join(',') + '#' : '';
  for (const { dir, files } of dirs) {
    sig += dir + '|';
    for (const f of files) {
      try { sig += f + ':' + fs.statSync(path.join(dir, f)).mtimeMs + ';'; } catch (_) {}
    }
  }
  if (historyCache.sig === sig && historyCache.data) return historyCache.data;
  const byDay = {}, sources = new Set(), models = new Set(), months = new Set(), estSources = new Set();
  dirs.forEach(({ dir, files }, i) => {
    for (const f of files) {
      const month = readHistoryMonth(path.join(dir, f));
      if (!month) continue;
      months.add(f.slice(0, 7));
      for (const ds of Object.keys(month)) {
        if (i === 0 || !byDay[ds]) { byDay[ds] = month[ds]; continue; }
        // Legacy day also present in the new archive: per-cell union, new
        // archive first (pickCell keeps `a` on an equal message count).
        const cells = indexCells(byDay[ds].rows);
        // The legacy archive is never healed by a re-seal, so the rename
        // retirement mergeDayRecord applies to the new home's file is applied
        // here: when the new archive's day carries custom cells under a
        // CONFIGURED name, a legacy custom cell under a name no longer
        // configured is that data's pre-rename identity — adding it would
        // count the day twice once its log lines roll off (the live-coverage
        // guard in buildPeriod/totals no longer fires then). A day with no
        // configured custom cells in the new archive keeps its legacy cells:
        // removing a source is not renaming it.
        const renamed = byDay[ds].rows.some((r) => r.c && customNames.has(r.source));
        for (const r of month[ds].rows) {
          const k = cellKey(r.source, r.model);
          if (renamed && r.c && !cells[k] && !customNames.has(r.source)) continue;
          cells[k] = pickCell(cells[k], r);
        }
        byDay[ds] = { rows: Object.values(cells), sessions: Math.max(byDay[ds].sessions, month[ds].sessions) };
      }
    }
  });
  for (const ds of Object.keys(byDay)) {
    for (const r of byDay[ds].rows) {
      sources.add(r.source);
      if (r.est) estSources.add(r.source);
      if (!HIDDEN_MODELS.has(r.model)) models.add(r.model);
    }
  }
  const data = { byDay, sources, models, months, estSources };
  historyCache = { sig, data };
  return data;
}

// Restrict an archive view to a set of sources (mirrors the dashboard's source
// filter). Session counts aren't source-split, so they carry over as-is.
function filterHistory(history, sourceSet) {
  const byDay = {}, sources = new Set(), models = new Set(), estSources = new Set();
  for (const ds of Object.keys(history.byDay)) {
    const rows = history.byDay[ds].rows.filter((r) => sourceSet.has(r.source));
    if (!rows.length) continue;
    byDay[ds] = { rows, sessions: history.byDay[ds].sessions };
    for (const r of rows) {
      sources.add(r.source);
      if (r.est) estSources.add(r.source);
      if (!HIDDEN_MODELS.has(r.model)) models.add(r.model);
    }
  }
  return { byDay, sources, models, months: history.months, estSources };
}

// Live logs for a single past day can SHRINK over time — ~/.claude and ~/.codex
// prune independently, and Claude prunes per session file by mtime — so a day
// can be partial in the logs while the archive still holds the pruned cells.
// Both the seal (mergeDayRecord) and the read (pickCell) therefore merge per
// (source,model) cell and keep the more-complete observation, so a re-seal
// never shrinks a day and reads never miss a pruned cell. Keys are in-memory
// only (never persisted — rows store source/model separately); a space
// separator is safe since source/model identifiers contain none.
const cellKey = (source, model) => source + ' ' + model;
function indexCells(rows) {
  const o = {};
  if (Array.isArray(rows)) for (const r of rows) {
    if (r && typeof r.source === 'string' && typeof r.model === 'string') o[cellKey(r.source, r.model)] = r;
  }
  return o;
}
// Pruning only ever removes messages, so the observation with MORE messages is
// the more complete one and wins. On an EQUAL count the two describe the same
// requests, and `a` — the LIVE (read paths) or freshly-sealed (mergeDayRecord)
// side at EVERY call site — wins: its cost was just computed from the current
// price table, while the archived copy carries whatever price was in force the
// day it was sealed. The old tie-break kept the DEARER row, so a price cut
// (Sonnet 5, the GPT-5.6 family) could never reach an already-sealed day and
// the non-shrinking re-seal made the stale figure permanent. A day whose live
// logs have already pruned keeps its sealed cost — the archive stores no token
// breakdown to re-price from.
// The est/c marks are facts about the cell's IDENTITY (estimated counts /
// custom source), not its completeness — never lose them to whichever
// observation happened to be fuller.
function pickCell(a, b) {
  if (!a) return b;
  if (!b) return a;
  // Anthropic API cells are rebuilt from the API store (whole local days, the
  // current exclusion rules, revised billed figures): wherever the store
  // still has the day, it is authoritative — a message-count contest could
  // keep an archived figure that the user has since excluded, or a revised one.
  if (a.source === API_SOURCE) return a;
  const win = b.messages > a.messages ? b : a;
  if ((a.est || b.est) && !win.est) win.est = 1;
  if ((a.c || b.c) && !win.c) win.c = 1;
  return win;
}
// Non-shrinking union of an archived day and a freshly-sealed one: keep the
// more-complete observation of every cell, so a cell since pruned from the live
// logs is preserved rather than overwritten with the now-partial value.
// `apiCovered`: the Anthropic API store holds this day completely billed, so
// its fresh API rows REPLACE every archived API row of the day (an absent one
// is usage since excluded, revised away, or another organization's).
function mergeDayRecord(existing, fresh, customNames, apiCovered) {
  if (!existing || !Array.isArray(existing.rows)) return fresh.rows.length ? fresh : null;
  if (apiCovered) existing = { ...existing, rows: existing.rows.filter((r) => !r || r.source !== API_SOURCE) };
  const cells = indexCells(existing.rows);
  // Fresh first: pickCell's tie-break keeps argument `a`, so a re-seal at
  // today's prices overwrites a stale-priced archived row of the same size.
  for (const r of fresh.rows) { const k = cellKey(r.source, r.model); cells[k] = pickCell(r, cells[k]); }
  let rows = Object.values(cells);
  // A custom-flagged cell whose source is no longer configured is the
  // pre-rename identity of data the fresh seal carries under the new name —
  // retiring it here heals an already-poisoned month file. Only applied when
  // the fresh seal itself has custom rows (a rename, not a removal: a source
  // deleted from config seals no custom rows, and its history is preserved).
  if (customNames && fresh.rows.some((r) => r.c)) {
    rows = rows.filter((r) => !r.c || customNames.has(r.source));
  }
  return { rows, sessions: Math.max(+existing.sessions || 0, fresh.sessions || 0) };
}

// Fold live entries into per-(day,source,model) rollups for SEALED days only,
// then write the month files that changed. Gated so summary builds don't churn
// the disk; a still-present day is re-sealed (kept fresh) until it's pruned.
let lastSealAt = 0;
function sealHistory(entries) {
  if (!historyEnabled()) return;
  const now = Date.now();
  if (lastSealAt && now - lastSealAt < 5 * 60 * 1000) return; // at most every 5 min
  lastSealAt = now;
  const today = localDateStr(now);
  const byDay = {}, sessByDay = {};
  // Anthropic API rows are sealed only for local days the BILLED figure covers
  // completely: an hourly estimate never reaches the archive.
  const apiThrough = anthropicApiBilledThrough();
  const apiCov = anthropicApiCoverage(now);
  const apiSealable = Object.create(null);
  for (const e of entries) {
    const ds = localDateStr(e.ts);
    if (ds >= today) continue; // never seal today (still accumulating)
    if (e.source === API_SOURCE) {
      if (e.estimate || apiThrough == null) continue;
      if (apiSealable[ds] === undefined) {
        const [y, m, d] = ds.split('-').map(Number);
        apiSealable[ds] = new Date(y, m - 1, d + 1).getTime() <= apiThrough;
      }
      if (!apiSealable[ds]) continue;
    }
    const key = cellKey(e.source, e.model);
    const d = byDay[ds] || (byDay[ds] = Object.create(null));
    const cell = d[key] || (d[key] = { source: e.source, model: e.model, cost: 0, tokens: 0, messages: 0 });
    cell.cost += e.cost; cell.tokens += tokensOf(e); cell.messages += msgsOf(e);
    // Persist identity marks: est so the badge survives archive-only retention,
    // c so the merge paths can retire renamed-away custom identities.
    if (e.estimate) cell.est = 1;
    if (e.provider === 'custom') cell.c = 1;
    foldEntryAccount(cell, e); // the account split survives the logs' pruning
    if (e.sessionId) (sessByDay[ds] || (sessByDay[ds] = new Set())).add(e.sessionId);
  }
  // Every past day the API store covers is re-sealed, even with no entry left
  // on it, so an archived API row the store no longer has is retired there.
  if (apiCov) {
    const [y, m, d] = apiCov.first.split('-').map(Number);
    for (let t = new Date(y, m - 1, d); ; t = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
      const ds = localDateStr(t.getTime());
      if (ds > apiCov.last || ds >= today) break;
      if (!byDay[ds]) byDay[ds] = Object.create(null);
    }
  }
  const months = {};
  for (const ds of Object.keys(byDay)) {
    (months[ds.slice(0, 7)] || (months[ds.slice(0, 7)] = {}))[ds] = {
      rows: Object.values(byDay[ds]),
      sessions: sessByDay[ds] ? sessByDay[ds].size : 0,
    };
  }
  let wrote = false;
  for (const mk of Object.keys(months)) {
    const file = path.join(historyDir(), mk + '.json');
    let existing = {};
    try { existing = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) {}
    // Re-seal keeps the more-complete cell for each recomputed day (never
    // shrinks); days not recomputed (already pruned) are preserved untouched.
    const sealCustomNames = customSourceNames();
    const merged = { ...existing };
    for (const ds of Object.keys(months[mk])) {
      const rec = mergeDayRecord(existing[ds], months[mk][ds], sealCustomNames, aapiCovers(apiCov, ds));
      if (rec) merged[ds] = rec;
    }
    const ordered = {};
    for (const k of Object.keys(merged).sort()) ordered[k] = merged[k];
    const next = JSON.stringify(ordered);
    let prev = null;
    try { prev = fs.readFileSync(file, 'utf8'); } catch (_) {}
    if (prev === next) continue;
    try {
      fs.mkdirSync(historyDir(), { recursive: true });
      // Atomic write: a crash mid-write must never truncate the file and lose
      // already-pruned days. Write a temp, then rename over the target.
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, next);
      fs.renameSync(tmp, file);
      wrote = true;
    } catch (err) { console.warn('[nightglass] history write failed: ' + err.message); }
  }
  if (wrote) historyCache = { sig: '', data: null }; // force reload on next read
}

// A compact view of the active price table, for the UI "estimates" note.
function buildPricingView(now) {
  const out = {};
  for (const model of Object.keys(PRICING)) {
    if (model === '__default__' || HIDDEN_MODELS.has(model)) continue;
    const p = priceFor(model, now, 'standard', true); // list (peak) price
    out[model] = { input: p.input, output: p.output };
  }
  return out;
}

// Resolve a human-readable session title, degrading gracefully:
//   desktop store title  ->  derived "<project> · <first prompt> · <short id>"
function sessionTitle(sessionId, sessionMeta, desktopTitles) {
  if (desktopTitles && desktopTitles[sessionId]) return desktopTitles[sessionId];
  const meta = sessionMeta[sessionId] || {};
  const proj = meta.project ? path.basename(meta.project) : '';
  let prompt = (meta.firstUserText || '').replace(/\s+/g, ' ').trim();
  if (prompt.length > 60) prompt = prompt.slice(0, 57) + '…';
  const shortId = sessionId ? sessionId.slice(0, 8) : '';
  const parts = [];
  if (proj) parts.push(proj);
  if (prompt) parts.push(prompt);
  if (shortId) parts.push(shortId);
  return parts.length ? parts.join(' · ') : (sessionId || 'session');
}

// §4 internal-consistency invariants. Logs warnings; returns a summary the UI
// can surface. Never throws.
function selfCheck(payload, asc, rawBlocks) {
  const issues = [];
  const EPS = 1e-6;

  // For each spend period, the daily buckets must sum to the period total.
  for (const p of payload.periods) {
    const dailySum = p.daily.reduce((a, b) => a + b.total, 0);
    if (Math.abs(dailySum - p.cost) > 1e-4) {
      issues.push(`period ${p.key}: daily sum ${dailySum.toFixed(6)} != total ${p.cost.toFixed(6)}`);
    }
  }

  // today ⊆ 7-day (cost & messages)
  if (payload.today.cost - payload.week.cost > EPS || payload.today.messages > payload.week.messages) {
    issues.push('today is not a subset of the 7-day window');
  }

  // every block's entries ⊆ Claude entries (blocks are Claude-only; Codex has
  // its own limit windows and is excluded from block reconstruction)
  const blockEntryCount = rawBlocks.reduce((a, b) => a + b.entries.length, 0);
  const claudeCount = asc.reduce((a, e) => a + (nonClaudeEntry(e) ? 0 : 1), 0);
  if (blockEntryCount !== claudeCount) {
    issues.push(`block entries (${blockEntryCount}) != claude entries (${claudeCount})`);
  }

  // no duplicate dedup keys remain
  const keys = new Set();
  let dups = 0;
  for (const e of asc) { if (keys.has(e.key)) dups++; else keys.add(e.key); }
  if (dups > 0) issues.push(`${dups} duplicate dedup key(s) survived`);

  if (issues.length) {
    for (const i of issues) console.warn('[nightglass] self-check: ' + i);
  }
  return { ok: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// §3.5  SESSION TITLES from the desktop store (cross-platform, optional).
// Attempt to read sessionId->title. Absent store or unrecognized format => {}.
// Purely additive; never blocks or throws.
// ---------------------------------------------------------------------------

function desktopStoreDir() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude-code-sessions');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
  }
  return path.join(home, '.config', 'Claude', 'claude-code-sessions');
}

// Best-effort extraction of a sessionId->title map from an unknown-format store.
// We look for JSON files and pull common title-ish keys. READ-ONLY.
function readDesktopTitles() {
  const dir = desktopStoreDir();
  const map = {};
  let files;
  try {
    files = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return map; // no store (headless server) — expected
  }
  for (const ent of files) {
    if (!ent.isFile()) continue;
    const full = path.join(dir, ent.name);
    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch (_) { continue; }

    // Try whole-file JSON first, then line-delimited JSON.
    const candidates = [];
    try { candidates.push(JSON.parse(text)); }
    catch (_) {
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { candidates.push(JSON.parse(line)); } catch (_) {}
      }
    }
    for (const obj of candidates) collectTitles(obj, ent.name, map);
  }
  return map;
}

// Pull {sessionId -> title} out of an arbitrary parsed object. Handles a map
// keyed by session id, an array of records, or a single record.
function collectTitles(obj, fileName, map) {
  if (!obj || typeof obj !== 'object') return;

  const titleOf = (r) => (r && typeof r === 'object')
    ? (r.title || r.name || r.summary || r.displayName || null) : null;
  const idOf = (r, fallbackKey) => (r && typeof r === 'object')
    ? (r.sessionId || r.session_id || r.id || r.uuid || fallbackKey) : fallbackKey;

  if (Array.isArray(obj)) {
    for (const r of obj) {
      const id = idOf(r, null);
      const t = titleOf(r);
      if (id && t) map[id] = String(t);
    }
    return;
  }

  // A single record that looks like a session?
  const directTitle = titleOf(obj);
  const directId = obj.sessionId || obj.session_id || obj.id || obj.uuid ||
    (fileName.endsWith('.json') ? fileName.slice(0, -5) : null);
  if (directTitle && directId) {
    map[directId] = String(directTitle);
  }

  // Or a map keyed by session id -> record/string.
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'string') {
      // heuristically only treat as title if key looks like a session id
      if (/^[0-9a-f-]{8,}$/i.test(k)) map[k] = v;
    } else if (v && typeof v === 'object') {
      const t = titleOf(v);
      if (t) map[k] = String(t);
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP SERVER  (§6)
// ---------------------------------------------------------------------------

// sourceFilter: optional Set of source names — the dashboard's source filter.
// The WHOLE payload (blocks, burn, periods, sessions) reflects the filtered
// view, while allSources/allModels stay unfiltered so the filter UI can list
// every option and colors stay stable across filter changes.
// opts.background — true when a background consumer (status line, Discord)
// drives the build rather than the dashboard. Background builds only TRICKLE
// the account-meter refresh (see metersForPayload); the dashboard drives it at
// the normal cadence. This keeps Pulse from polling the shared, rate-limited
// usage endpoint every couple of minutes around the clock.
// Unfiltered payloads are shared this long. PULSE_SUMMARY_MEMO_MS is a test
// hook (0 disables) — timing-sensitive suites assert the METERS trickle
// discipline and must not race the memo window.
const _smm = parseInt(envv('SUMMARY_MEMO_MS') || '', 10);
const SUMMARY_MEMO_MS = isFinite(_smm) && _smm >= 0 ? _smm : 2500;
let summaryMemo = { at: 0, payload: null };
function buildSummary(sourceFilter, opts) {
  const background = !!(opts && opts.background);
  // Unfiltered builds share a short-lived memo: the dashboard poll (10s), the
  // Discord tick (15s), and the statusline feed (3s memo of its own) all want
  // the same payload, and with several consumers active the full aggregation
  // used to run back-to-back — pure allocation churn for identical output.
  // Busted by writeConfig() so a settings change is never masked.
  if (!sourceFilter && summaryMemo.payload && Date.now() - summaryMemo.at < SUMMARY_MEMO_MS) {
    return summaryMemo.payload;
  }
  const buildT0 = Date.now();
  // Which Claude account is signed in — before the aggregation, which splits
  // Claude Code spend by the account timeline.
  pollClaudeAccount(false);
  const { entries, sessionMeta, ultracodeSessions, effortEvents, fileCount, codexFileCount, codexRateSnapshot, conv } = parseAll();
  const desktopTitles = readDesktopTitles();
  const now = Date.now();
  const history = readHistory();
  sealHistory(entries); // gated internally; archives sealed days to <home>/history
  let scoped = entries;
  let scopedHistory = history;
  let appliedFilter = null;
  if (sourceFilter && sourceFilter.size) {
    scoped = entries.filter((e) => sourceFilter.has(e.source));
    scopedHistory = filterHistory(history, sourceFilter);
    appliedFilter = Array.from(sourceFilter).sort();
  }
  const payload = aggregate(scoped, sessionMeta, desktopTitles, now,
    mergeModes(readModes(), effortEvents), ultracodeSessions, officialFiveHourBucket(), scopedHistory);
  if (appliedFilter) {
    // Recompute the all-time lists from UNFILTERED entries + archive: the filter
    // chips must keep showing every source (live or archived-only), and color
    // assignment must not reshuffle.
    const srcSet = new Set(history.sources), modelSet = new Set(history.models);
    for (const e of entries) {
      srcSet.add(e.source);
      if (!HIDDEN_MODELS.has(e.model)) modelSet.add(e.model);
    }
    payload.allSources = Array.from(srcSet).sort();
    payload.allModels = Array.from(modelSet).sort();
    // Plan value answers "is the subscription worth it" — an account-level
    // question. Recompute it from the unfiltered entries so hiding a source
    // can't make the plan look worse than it is.
    payload.planValue = computePlanValue(planPeriods(entries, history, now), now);
  }
  payload.sourceFilter = appliedFilter;
  // What the agent is doing right now (not source-scoped: it's live state).
  payload.agentState = computeAgentState(conv, now);
  if (payload.activeNow) {
    const byP = payload.agentState && payload.agentState.subagentsByProvider;
    payload.activeNow.subagents = (byP && byP[payload.activeNow.provider]) || 0;
  }
  // Surface what Pulse is actually reading, so a wrong-directory setup (e.g.
  // Claude Code under WSL while Pulse runs in native Windows) is diagnosable.
  payload.claudeDir = claudeDir();
  payload.fileCount = fileCount;
  payload.codexDir = codexDir();
  payload.codexFileCount = codexFileCount || 0;
  payload.hasCodex = (codexFileCount || 0) > 0;
  // Retention status: how many past days Pulse has archived beyond the logs.
  payload.history = { enabled: historyEnabled(), archivedDays: Object.keys(history.byDay).length };
  // Server panel: identity + update state.
  payload.version = PULSE_VERSION;
  payload.serverStartTs = SERVER_START;
  payload.pid = process.pid;
  payload.daemon = IS_DAEMON_CHILD;
  payload.packaged = !!seaApi;
  // Rename support (all additive): the product name, the REAL home folder
  // (the UI must never hard-code ~/.pulse or ~/.burnglass — a pinned or
  // degraded home differs), the running executable's own filename (a
  // self-updated v1 install is still called pulse.exe; null from source),
  // the one-time ~/.pulse → ~/.burnglass move, and the read-only Claude Code
  // settings.json check (status line / effort hook pointing at a deleted exe).
  payload.brand = BRAND;
  payload.formerBrands = FORMER_BRANDS;
  // One-time "Burnglass is now Nightglass" notice: {from, at} while ≤ 14 days
  // old, else null (see RENAME NOTICE). Phones get null (/api/summary).
  payload.rename = renameForPayload();
  payload.home = appHome();
  payload.exeName = seaApi ? path.basename(process.execPath) : null;
  payload.homeMigration = homeMigration;
  // Public view only: the raw command line stays out of the payload (users
  // put env assignments in front of commands; nothing needs them here).
  try {
    payload.integrations = claudeIntegrations().map((i) => (
      { kind: i.kind, event: i.event, target: i.target, exists: i.exists, legacyName: i.legacyName }));
  } catch (_) { payload.integrations = []; }
  payload.update = updateState;
  // Community reach (public GitHub counters) — present only once fetched; the
  // fetch itself is scheduled alongside the update check and shares its opt-out.
  payload.reach = reachForPayload();
  // Display currency (additive; every cost above and below stays USD). Keeps
  // the ECB table fresh while a non-USD currency is in use.
  maybeRefreshFx();
  payload.currency = currencyForPayload();
  payload.meters = metersForPayload(background);
  // Additive (2.7): the Claude accounts seen on this machine, each with its
  // last good limits reading; payload.meters stays the signed-in account's.
  payload.accounts = claudeAccountsForPayload();
  // An account with no 5-hour limit (verified Ultra) has no official window:
  // the block is then only this machine's activity grouped into 5 hours, never
  // a limit — additive currentBlock.noLimit says so (tile, status line).
  if (payload.currentBlock && !payload.currentBlock.official && payload.meters.noFiveHour) payload.currentBlock.noLimit = true;
  // Codex official meters come from rate_limits snapshots already present in
  // the local rollout logs — no opt-in needed, nothing leaves the machine.
  // With the Codex account opt-in on, the account-wide reading from
  // chatgpt.com (wham/usage) is laid over them: each window comes from
  // whichever reading is fresher. Account-level, so computed from the
  // unfiltered parse.
  payload.codexMeters = codexMetersFromSnapshot(mergeCodexRate(codexRateSnapshot, codexLimitsForPayload(background)));
  // Codex account TOKEN totals (all devices) — opt-in, ChatGPT endpoint.
  payload.codexUsage = codexUsageForPayload(background);
  if (payload.codexUsage.enabled) payload.codexUsage.limits = codexLimitsStatus();
  // Meshy 3D credits — opt-in, api.meshy.ai, API-key authenticated. CREDITS
  // ARE NOT DOLLARS: this block is deliberately self-contained and is never
  // folded into totals/periods/planValue/budget, because Meshy publishes no
  // credit→dollar rate. Account-level like the meters, so it is NOT rescoped
  // by ?sources= — it has no per-source detail to filter.
  payload.meshy = meshyForPayload(background);
  // Anthropic API usage (opt-in, Admin key): its rows are already in the
  // periods as source 'anthropic-api'; this block is the integration's state —
  // billed-through time, estimate window and what was left out to avoid
  // counting Claude Code twice. Never the key (`hasKey` only).
  payload.anthropicApi = anthropicApiForPayload(background);
  // Limit alerts: which windows are at/above a warning threshold right now.
  // Stateless — the dashboard de-dups notifications per reset cycle client-side.
  payload.alerts = computeAlerts(payload.meters, payload.codexMeters);
  // The configured thresholds themselves, so the dashboard's meter ticks and
  // warn/crit colouring use the same numbers the alerts fire on.
  payload.alertThresholds = alertThresholds();
  // Spend anomaly (opt-in) leads the list — a runaway day outranks a window
  // that is merely approaching its limit. Computed ONLY on the unfiltered
  // view: like the meter alerts it is an account-level signal, and a
  // source-filtered baseline would fire spurious "unusual spend"
  // notifications (and burn the once-per-day dedup) off a scope the wording
  // never mentions.
  if (!appliedFilter) {
    const anomaly = computeSpendAnomaly(payload.periods, Date.now(), payload.currency);
    if (anomaly) payload.alerts.unshift(anomaly);
  }
  // Discord Rich Presence status (opt-in) — state only, no work done here.
  payload.discord = discordForPayload();
  // Windows tray state — the Server panel shows the toggle only where the
  // feature exists.
  // (+ additive running/starting/alive/spawnedAt/lastSeen/lastError: the
  // tray diagnoses itself — see trayForPayload).
  payload.tray = trayForPayload();
  // refresh: the post-update strip refresh's outcome on this start (additive;
  // a failure also carries attempts / retriesLeft / retryAt / checking).
  payload.strip = { supported: process.platform === 'win32', enabled: readConfig().strip === true, path: findPulseStrip(), refresh: stripRefreshForPayload() };
  // Run at startup: registry-backed (not config), memoized so this costs
  // nothing per build.
  payload.startup = startupForPayload();
  // Phone access (opt-in LAN viewer): state + the addresses to open. Never
  // the pairing code — that only comes from POST /api/phone/pairing.
  payload.phone = phoneForPayload();
  // Server-panel visibility into the process footprint (RSS + JS heap).
  try {
    const mu = process.memoryUsage();
    payload.memory = { rss: mu.rss, heapUsed: mu.heapUsed };
  } catch (_) { /* never let a stats call break the payload */ }
  // Stamped BEFORE the memo store so memo hits carry the timing of the build
  // they actually serve — request handlers must never mutate a shared payload.
  payload.buildMs = Date.now() - buildT0;
  if (!sourceFilter) summaryMemo = { at: Date.now(), payload };
  return payload;
}

// ---------------------------------------------------------------------------
// LIMIT ALERTS
// Flag any usage window (Claude 5h/weekly/model-scoped, Codex session/weekly)
// that has crossed a warning threshold, so the dashboard can warn you before
// you hit a cap. Thresholds are configurable; on by default (disable with
// {"alerts": false}). This is purely a projection of the meters Pulse already
// has — account meters are account-wide, so alerts cover EVERY surface
// (Claude Code, claude.ai, Cowork, other devices), not just this machine.
// ---------------------------------------------------------------------------
function alertsEnabled() { return readConfig().alerts !== false; }
function alertThresholds() {
  const c = readConfig().alertThresholds;
  const list = Array.isArray(c) ? c.filter((n) => typeof n === 'number' && n > 0 && n <= 100) : [];
  return (list.length ? list : [80, 95]).slice().sort((a, b) => a - b);
}
function computeAlerts(meters, codexMeters) {
  if (!alertsEnabled()) return [];
  const thresholds = alertThresholds();
  const lowest = thresholds[0];
  const out = [];
  const consider = (b, provider) => {
    if (!b || typeof b.pct !== 'number' || b.stale) return;
    // A window that's already maxed out isn't one you're *approaching* — you've
    // hit it. Drop it from the warning banner (and its notifications) so a
    // reached limit doesn't sit stacked next to genuinely-approaching windows.
    // Keyed off the rounded pct so it matches the number the UI shows.
    if (Math.round(b.pct) >= 100) return;
    if (b.pct < lowest) return;
    // Highest threshold this window has reached.
    let hit = null;
    for (const t of thresholds) if (b.pct >= t) hit = t;
    if (hit == null) return;
    out.push({ key: (provider === 'codex' ? 'codex:' : 'claude:') + b.key, label: b.label, pct: b.pct, threshold: hit, resetsAt: b.resetsAt || null, provider });
  };
  if (meters && meters.enabled && Array.isArray(meters.buckets)) for (const b of meters.buckets) consider(b, 'claude');
  if (codexMeters && Array.isArray(codexMeters.buckets)) for (const b of codexMeters.buckets) consider(b, 'codex');
  // Most urgent first.
  out.sort((a, b) => b.pct - a.pct);
  return out;
}

// ---------------------------------------------------------------------------
// SPEND-ANOMALY ALERT (opt-in) — flags a day whose spend is far above the
// user's own recent baseline (a runaway loop, an accidental ultracode
// marathon). Baseline = mean of ACTIVE days (spend > 0) in the trailing-30d
// window, excluding today — quiet weekends must not drag the average down and
// cause false alarms. Requires a real history and real money before it will
// ever fire; off unless {"anomalyAlerts": true} ({"anomalyMultiplier": N}
// tunes the trigger ratio, default 3, floor 1.5). Rides the master `alerts`
// switch and the same banner/notification plumbing as the limit alerts.
// ---------------------------------------------------------------------------
const ANOMALY_MIN_ACTIVE_DAYS = 5; // baseline needs at least this many active days
const ANOMALY_MIN_TODAY_USD = 5;   // never flag pocket change
function anomalyConfig() {
  const c = readConfig();
  // Coerce (a hand-edited "25" means 25) then CLAMP to the 1.5 floor — a user
  // asking for 1.2 gets the most sensitive supported setting, not a silent
  // reset to the default. Only non-numeric/absent falls back to 3.
  const n = Number(c.anomalyMultiplier);
  const m = isFinite(n) && n > 0 ? Math.max(1.5, n) : 3;
  return { enabled: c.anomalyAlerts === true, multiplier: m };
}
function computeSpendAnomaly(periods, now, cur) {
  const { enabled, multiplier } = anomalyConfig();
  if (!enabled || !alertsEnabled()) return null;
  const p = (periods || []).find((x) => x.key === 'last30');
  if (!p || !Array.isArray(p.daily)) return null;
  const todayStr = localDateStr(now);
  let today = 0;
  const prior = [];
  for (const d of p.daily) {
    if (d.date === todayStr) today = d.total;
    else if (d.date < todayStr && d.total > 0) prior.push(d.total);
  }
  if (prior.length < ANOMALY_MIN_ACTIVE_DAYS || today < ANOMALY_MIN_TODAY_USD) return null;
  const baseline = prior.reduce((a, b) => a + b, 0) / prior.length;
  if (!(baseline > 0) || today < baseline * multiplier) return null;
  const ratio = today / baseline;
  return {
    // Date in the key → the client's notification dedup fires once per day.
    key: 'pulse:anomaly:' + todayStr,
    kind: 'anomaly',
    provider: 'pulse',
    label: "Today's spend",
    detail: 'today ' + money2(today, cur) + ' — ' + ratio.toFixed(1) + '× your recent daily average (' + money2(baseline, cur) + ')',
    ratio, todayCost: today, baseline,
    threshold: multiplier,
    pct: null,
    resetsAt: null,
  };
}

// ---------------------------------------------------------------------------
// BUDGET GOAL — an optional self-set spend target (`budget` USD +
// `budgetPeriod` month|week in ~/.burnglass/config.json, set via the dashboard).
// Reports progress against the CURRENT period's spend across all sources.
// month = current calendar month (resets on the 1st); week = trailing 7 days
// (payload.week, rolling — no hard reset). Returns null when unset.
// ---------------------------------------------------------------------------
// A budget entered in another currency (budgetCurrency + budgetAmount) is
// compared in USD at today's rate; `budget` keeps the USD value from when it
// was set (the fallback without a rate, and what older versions read).
function budgetConfig() {
  const c = readConfig();
  const b = storedUsd(c, 'budget', 'budgetCurrency', 'budgetAmount');
  const period = c.budgetPeriod === 'week' ? 'week' : 'month';
  return { target: b.usd, period, currency: b.currency, amount: b.amount };
}
function computeBudget(periods, week, now) {
  const { target, period, currency, amount } = budgetConfig();
  if (!target) return null;
  let spent = 0, resetsAt = null, label, projected = null;
  if (period === 'week') {
    spent = (week && week.cost) || 0; // trailing 7 days
    label = 'last 7 days';
    // No projection for the rolling week: a trailing window has no fixed end
    // to project to (its "pace" IS its spend), so `projected` stays null.
  } else {
    const mk = localDateStr(now).slice(0, 7);
    const p = (periods || []).find((x) => x.key === mk);
    spent = p ? p.cost : 0;
    const d = new Date(now);
    const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    resetsAt = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(); // start of next month
    label = 'this month';
    // Straight-line month-end projection: spent scaled by the fraction of the
    // month elapsed. Suppressed for the first ~half day of a month, where the
    // tiny denominator would turn one morning session into an absurd figure.
    const elapsed = (now - monthStart) / (resetsAt - monthStart);
    if (elapsed > 0.017) projected = spent / elapsed;
  }
  const pct = (spent / target) * 100;
  const state = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : 'ok';
  // currency + amount (additive) = the target as the user entered it.
  return { target, period, label, spent, pct, remaining: Math.max(0, target - spent), resetsAt, state, projected, currency, amount };
}

// ---------------------------------------------------------------------------
// PLAN VALUE — "is the subscription paying for itself?". `planCost` (USD/month
// the user actually pays) + optional `planLabel` in ~/.burnglass/config.json, set
// via /api/plan/set. Compares that outlay against the API list-price value of
// the usage Pulse observed. Always present in the payload (configured:false
// when unset) so the UI can offer the setup card without a second shape.
// ---------------------------------------------------------------------------
// C0 + C1 control characters. The plan label is user text that ends up printed
// to a terminal by --summary and appended to ~/.burnglass/burnglass.log, where an ESC
// byte is an executable ANSI command rather than a character — strip on the way
// in (the route) AND on the way out (rendering), so a label stored by an older
// version can't still hijack the terminal.
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/g;
const stripControl = (s) => String(s).replace(CONTROL_CHARS, '');
// Exact money in the display currency ("€12.40", "¥1,860"-style digits, no
// grouping) for server-written text such as the spend-anomaly alert.
function money2(v, cur) {
  const c = usableCurrency(cur);
  return (c ? c.prefix : '$') + (c ? v * c.rate : v).toFixed(c ? c.digits : 2);
}
// Plausible range for a monthly subscription. Guards against denormals at the
// bottom (Infinity multipliers) and nonsense at the top.
const PLAN_COST_MIN = 0.01, PLAN_COST_MAX = 1e6;
function planConfig() {
  const c = readConfig();
  // Same storage as the budget: planCost = USD, planCurrency + planAmount =
  // the price as entered (a plan billed in euros follows the euro).
  const p = storedUsd(c, 'planCost', 'planCurrency', 'planAmount');
  const cost = p.usd;
  const label = cost && typeof c.planLabel === 'string' && c.planLabel ? c.planLabel : null;
  return { cost, label, currency: p.currency, amount: p.amount };
}
const PLAN_MONTHS = 6;
// periods must be the SAME period objects the dashboard shows (live + archive
// already merged per cell) — the multiplier has to agree with the spend figures
// on screen, and archive-backed months must count.
function computePlanValue(periods, now) {
  const { cost, label, currency, amount } = planConfig();
  const list = periods || [];
  const last30 = list.find((p) => p.key === 'last30');
  // Anthropic API usage is billed to the Console organization, not paid by
  // the subscription — it stays out of "is the plan paying for itself".
  const apiOf = (p) => (p && p.bySource && p.bySource[API_SOURCE] ? p.bySource[API_SOURCE].cost : 0);
  const spend30 = last30 ? last30.cost - apiOf(last30) : 0;
  // The CURRENT calendar month is only partly spent, but it is divided by a
  // FULL month of plan cost — so on the 2nd of the month a perfectly healthy
  // month reads as "the plan isn't paying for itself". Flag it (and say how far
  // through the month we are) so the UI can render it as in-progress instead of
  // as a failure. Same local-time elapsed fraction computeBudget projects with.
  const nowMs = now == null ? Date.now() : now;
  const d = new Date(nowMs);
  const curKey = localDateStr(nowMs).slice(0, 7);
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const monthEnd = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  const elapsedFraction = Math.min(1, Math.max(0, (nowMs - monthStart) / (monthEnd - monthStart)));
  // Claude fast mode inside these figures: a Claude subscription pays it from
  // usage credits, not the plan. Shown, NOT subtracted — the multiplier stays
  // in step with the spend on screen, the plan value already folds in tools
  // the plan never paid for, and Codex Fast does count against the ChatGPT
  // plan. LIVE-only like every speedSpend figure (the archive keeps no speed
  // split), so a month whose logs are pruned reports 0.
  const fastOf = (p) => (p && p.speedSpend && p.speedSpend.fastAnthropic ? p.speedSpend.fastAnthropic.cost : 0);
  const months = list
    .filter((p) => /^\d{4}-\d{2}$/.test(p.key))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) // periods are newest-first; the chart wants oldest-first
    .slice(-PLAN_MONTHS)
    .map((p) => {
      const spend = p.cost - apiOf(p);
      const m = { key: p.key, spend, multiplier: cost ? spend / cost : null, fastCredits: fastOf(p) };
      if (p.key === curKey) { m.partial = true; m.elapsedFraction = elapsedFraction; }
      return m;
    });
  return {
    configured: !!cost,
    cost,
    label,
    spend30,
    multiplier: cost ? spend30 / cost : null,
    months,
    // Additive (USD, live days): the Claude fast-mode part of spend30.
    fastCredits30: fastOf(last30),
    // Additive (USD): the Anthropic API spend left out of spend30.
    apiExcluded30: apiOf(last30),
    // Additive: the price as the user entered it (cost stays USD).
    currency: cost ? currency : null,
    amount: cost ? amount : null,
    // Additive (2.7.1): one row per known Claude account (see accountPlanValues).
    accounts: accountPlanValues(last30, list, curKey, elapsedFraction),
  };
}
// Per-account plan value (2.7.1). An account's spend = its share of the
// Claude Code split (period.byAccount, list prices — Claude Desktop included
// where its sessions recorded the account) plus, for the ONE account the user
// picked, the Claude Desktop usage with no recorded account
// (byAccount._desktop; the setting applies to every day shown, not from when
// it was set). Unattributed / cloud / other-model rows count toward no account.
// Account-level like the global plan: computed from the unfiltered periods.
function accountPlanOf(r) {
  return storedUsd(r || {}, 'planCost', 'planCurrency', 'planAmount');
}
function accountPlanValues(last30, list, curKey, elapsedFraction) {
  if (!accountTrackingEnabled()) return [];
  const desk = accountsState.desktopAccount;
  const spendOf = (p, k) => {
    const b = p && p.byAccount;
    if (!b) return 0;
    return (b[k] ? b[k].cost : 0) + (k === desk && b._desktop ? b._desktop.cost : 0);
  };
  const monthPeriods = list
    .filter((p) => /^\d{4}-\d{2}$/.test(p.key))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(-PLAN_MONTHS);
  return Object.keys(accountsState.accounts).map((k) => {
    const p = accountPlanOf(accountsState.accounts[k]);
    const cost = p.usd;
    const spend30 = spendOf(last30, k);
    return {
      key: k,
      configured: !!cost,
      cost,
      currency: cost ? p.currency : null,
      amount: cost ? p.amount : null,
      desktop: k === desk,
      desktopSeen: accountsState.desktopTimeline.some((t) => t.key === k), // additive (3.0.5)
      spend30,
      multiplier: cost ? spend30 / cost : null,
      months: monthPeriods.map((mp) => {
        const spend = spendOf(mp, k);
        const m = { key: mp.key, spend, multiplier: cost ? spend / cost : null };
        if (mp.key === curKey) { m.partial = true; m.elapsedFraction = elapsedFraction; }
        return m;
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// CSV EXPORT (GET /api/export) — serializes aggregations the dashboard already
// computes; no data is computed here, so an export always matches the screen.
// Hand-rolled CSV: RFC-4180 quoting, CRLF rows, cost rounded to 4 decimals so
// spreadsheets don't inherit float noise.
// ---------------------------------------------------------------------------
function csvCell(v) {
  let s = v == null ? '' : String(v);
  // Formula-injection defusal (OWASP): a TEXT cell starting with = + - @ would
  // execute as a formula when the CSV is opened in Excel/Sheets — prefix it
  // with a quote. Only strings: numeric cells (costs, tokens) must stay
  // numeric, and a number can legitimately start with "-".
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvTable(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
const csvMoney = (n) => Number((n || 0).toFixed(4));
function exportCsv(payload, period, data) {
  if (data === 'daily') {
    const srcs = period.sources || [];
    const rows = [['date', 'cost_usd', 'tokens', ...srcs.map((s) => 'cost_' + s)]];
    for (const d of period.daily || []) {
      rows.push([d.date, csvMoney(d.total), d.tokens, ...srcs.map((s) => csvMoney(d.bySource[s]))]);
    }
    return csvTable(rows);
  }
  if (data === 'models' || data === 'sources') {
    const map = (data === 'models' ? period.byModel : period.bySource) || {};
    const keys = Object.keys(map).sort((a, b) => map[b].cost - map[a].cost);
    const rows = [[data === 'models' ? 'model' : 'source', 'cost_usd', 'tokens', 'messages']];
    for (const k of keys) rows.push([k, csvMoney(map[k].cost), map[k].tokens, map[k].messages]);
    return csvTable(rows);
  }
  if (data === 'projects') {
    const rows = [['project', 'cost_usd', 'tokens', 'messages', 'sessions']];
    for (const p of period.byProject || []) rows.push([p.project, csvMoney(p.cost), p.tokens, p.messages, p.sessions]);
    return csvTable(rows);
  }
  if (data === 'sessions') {
    // Whole-session totals (the Recent-sessions table) — not period-scoped.
    const rows = [['title', 'source', 'models', 'effort', 'cost_usd', 'tokens', 'messages', 'last_activity']];
    for (const s of payload.recentSessions || []) {
      rows.push([s.title, s.source, (s.models || []).join('|'),
        (s.ultracode ? ['ultracode'] : []).concat(s.efforts || []).join('|'),
        csvMoney(s.cost), s.tokens, s.messages, new Date(s.lastTs).toISOString()]);
    }
    return csvTable(rows);
  }
  return null;
}

// ---------------------------------------------------------------------------
// SINGLE-EXECUTABLE (SEA) SUPPORT
// When packaged as nightglass.exe / nightglass-linux / nightglass-macos (aliases
// burnglass-*, pulse-*; see build/make-exe.mjs), the
// frontend is embedded as SEA assets keyed "web/dist/<relpath>" and read via
// node:sea instead of the filesystem. In a normal checkout seaApi is null and
// everything reads from disk as before.
// ---------------------------------------------------------------------------
let seaApi = null;
try {
  const sea = require('node:sea');
  if (sea.isSea && sea.isSea()) seaApi = sea;
} catch (_) { /* Node 18 has no node:sea — repo mode only */ }

function seaAsset(key) {
  if (!seaApi) return null;
  try { return Buffer.from(seaApi.getRawAsset(key)); } catch (_) { return null; }
}

// ---------------------------------------------------------------------------
// UPDATES
// Nightglass's only DEFAULT-ON network calls (the opt-in ones — account
// meters, Codex usage, Meshy — live in their own sections; see CLAUDE.md),
// and only when enabled (default on; --no-update-check /
// BURNGLASS_NO_UPDATE_CHECK (PULSE_NO_UPDATE_CHECK) / {"updateCheck":false}
// in <home>/config.json disable it):
//   - check: GET the GitHub Releases API for the latest version tag
//   - install (packaged builds, user-clicked): download the platform asset,
//     verify its sha256 digest from the API, swap executables via rename
//     (a running exe can be renamed, just not deleted), relaunch, exit.
//   - after that relaunch (--after-update, packaged Windows only): the SAME
//     release's strip asset, when a managed Nightglass Strip is out of date
//     (see refreshStripAfterUpdate beside the strip code).
// Any failure leaves the current install untouched and points at the
// releases page instead. No usage data is ever transmitted.
//
// REPO RENAMES: the repo was claudeusage → Pulse-Usage-Monitor → Burnglass →
// Nightglass. GitHub 301-redirects every old name (API and web) as long as
// nobody re-creates a repo under an old name — NEVER reuse `claudeusage`,
// `Pulse-Usage-Monitor` or `Burnglass` under ReFxFrank, or every v1.x / v2.x
// updater (which still calls its old slug) loses its update path. fetchUrl
// follows the 301. Ship this slug only in a release built AFTER the GitHub
// rename (before it, the new slug 404s every update check).
// ---------------------------------------------------------------------------
const UPDATE_REPO = 'ReFxFrank/Nightglass';
const REPO_URL = 'https://github.com/' + UPDATE_REPO;
const RELEASES_PAGE = 'https://github.com/' + UPDATE_REPO + '/releases';
const UPDATE_API_URL = envv('UPDATE_API') ||
  'https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest';

const updateState = {
  status: 'idle', // idle | checking | uptodate | available | downloading | installing | error
  current: PULSE_VERSION,
  latest: null,
  error: null,
  checkedAt: null,
  installSupported: false, // packaged build with a downloadable asset
  releasesUrl: RELEASES_PAGE,
  assetName: null, // which release asset this build would install
};
let updateAsset = null; // { url, digest, size, name } for this platform

// Comparable number for a version tag. A pre-release ("2.0.0-rc.1") ranks
// BELOW its release ("2.0.0"), so an RC tester is still offered the final
// build (v1's parser read "0-rc" as 0 and treated the two as equal). Build
// metadata ("+sha") is ignored. Within one base version: alpha < beta < rc,
// each ordered by its trailing number.
function versionNum(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v || '').trim());
  if (!m) {
    const p = String(v || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
    return ((p[0] || 0) * 1e6 + (p[1] || 0) * 1e3 + (p[2] || 0)) * 1000 + 999;
  }
  const base = (+m[1] || 0) * 1e6 + (+m[2] || 0) * 1e3 + (+m[3] || 0);
  if (!m[4]) return base * 1000 + 999;
  const pre = m[4].toLowerCase().slice(0, 64);
  const kind = /^rc/.test(pre) ? 600 : /^beta/.test(pre) ? 300 : 0;
  const n = /(\d+)(?!.*\d)/.exec(pre);
  return base * 1000 + kind + Math.min(299, n ? parseInt(n[1], 10) : 0);
}

// The rate-limit headers of a reply (names + short values only; Retry-After,
// ratelimit-*, x-ratelimit-*, anthropic-ratelimit-*, x-should-retry), for the
// usage-check journal. Never anything else — no cookies, no auth echoes.
function rateLimitHeaders(h) {
  const out = {};
  if (!h || typeof h !== 'object') return out;
  let n = 0;
  for (const k of Object.keys(h)) {
    if (!/^(retry-after|ratelimit|x-ratelimit-|anthropic-ratelimit-|x-should-retry)/i.test(k)) continue;
    const v = Array.isArray(h[k]) ? h[k].join(', ') : String(h[k]);
    out[k.toLowerCase()] = v.replace(CONTROL_CHARS, '').slice(0, 100);
    if (++n >= 16) break;
  }
  return out;
}

// Minimal GET with redirect-following (release assets 302 to a CDN). http is
// accepted only for the PULSE_UPDATE_API test override; production URLs are
// https.
function fetchUrl(u, opts, cb) {
  cb = once(cb); // error + end / timeout can otherwise both fire it
  const { asStream = false, timeoutMs = 20000, redirects = 5, headers = null } = opts || {};
  let mod;
  try { mod = u.startsWith('https:') ? require('https') : http; } catch (e) { return cb(e); }
  // mod.get can throw SYNCHRONOUSLY (bad URL, header values with invalid
  // characters → ERR_INVALID_CHAR). Route that to the callback like any other
  // fetch error — a corrupt credentials file must never 500 the caller or
  // strand its in-flight flag.
  let req;
  try {
  req = mod.get(u, {
    headers: {
      'User-Agent': BRAND_SLUG + '/' + PULSE_VERSION,
      'Accept': 'application/vnd.github+json, application/octet-stream, */*',
      ...(headers || {}),
    },
    timeout: timeoutMs,
  }, (res) => {
    const sc = res.statusCode || 0;
    if (sc >= 300 && sc < 400 && res.headers.location && redirects > 0) {
      res.resume();
      let next;
      try { next = new URL(res.headers.location, u).toString(); } catch (e) { return cb(e); }
      return fetchUrl(next, { asStream, timeoutMs, redirects: redirects - 1 }, cb);
    }
    if (sc !== 200) {
      res.resume();
      const e = new Error('HTTP ' + sc);
      e.status = sc;
      if (res.headers && res.headers['retry-after']) e.retryAfter = res.headers['retry-after'];
      e.limitHeaders = rateLimitHeaders(res.headers);
      return cb(e);
    }
    if (asStream) return cb(null, res);
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { body += d; if (body.length > 4e6) req.destroy(new Error('response too large')); });
    res.on('end', () => cb(null, body, res.headers));
    res.on('error', (e) => cb(e));
  });
  } catch (e) { return cb(e); }
  req.on('timeout', () => req.destroy(new Error('timed out')));
  req.on('error', (e) => cb(e));
}

// Release asset names. A release publishes nightglass-* AND byte-identical
// burnglass-* (v2.x updaters) and pulse-* (v1.x updaters) copies — those
// match the exact names. The updater picks the asset matching its OWN
// filename first, so a self-updated burnglass.exe / pulse.exe keeps pulling
// its own name; then the new name, then the older ones — robust to a release
// that is missing a spelling. BURNGLASS_SELF_EXE_NAME is a test hook (the
// suites run under plain `node`).
function platformAssetNames() {
  const suffix = process.platform === 'win32' ? '.exe' : process.platform === 'darwin' ? '-macos' : '-linux';
  const names = EXE_BASES.map((b) => b + suffix);
  const me = String(envv('SELF_EXE_NAME') || path.basename(process.execPath)).toLowerCase();
  const own = names.find((n) => n === me);
  return own ? [own, ...names.filter((n) => n !== own)] : names;
}

function checkForUpdate(done) {
  if (['checking', 'downloading', 'installing'].includes(updateState.status)) {
    return done && done(updateState);
  }
  updateState.status = 'checking';
  updateState.error = null;
  fetchUrl(UPDATE_API_URL, {}, (err, body) => {
    updateState.checkedAt = Date.now();
    if (err) {
      updateState.status = 'error';
      updateState.error = 'update check failed: ' + err.message;
      console.warn('[nightglass] ' + updateState.error);
      return done && done(updateState);
    }
    let rel = null;
    try { rel = JSON.parse(body); } catch (_) {}
    const tag = rel && (rel.tag_name || rel.name);
    if (!tag) {
      updateState.status = 'error';
      updateState.error = 'update check failed: unexpected API response';
      return done && done(updateState);
    }
    updateState.latest = String(tag).replace(/^v/i, '');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const a = platformAssetNames().map((n) => assets.find((x) => x && x.name === n)).find(Boolean);
    updateAsset = a ? {
      url: a.browser_download_url || a.url,
      digest: typeof a.digest === 'string' ? a.digest.replace(/^sha256:/, '') : null,
      size: a.size || 0,
      name: a.name,
    } : null;
    updateState.assetName = updateAsset ? updateAsset.name : null;
    if (versionNum(updateState.latest) > versionNum(PULSE_VERSION)) {
      updateState.status = 'available';
      // One-click install requires a verifiable download: no published sha256
      // digest → the UI offers the releases page instead (fail closed).
      updateState.installSupported = !!(seaApi && updateAsset && updateAsset.url && updateAsset.digest);
      console.log(`[nightglass] update available: v${updateState.latest} (running v${PULSE_VERSION}) — ${RELEASES_PAGE}`);
    } else {
      updateState.status = 'uptodate';
      console.log(`[nightglass] up to date (v${PULSE_VERSION})`);
    }
    done && done(updateState);
  });
}

function installUpdate(done) {
  done = once(done);
  if (updateState.status !== 'available') return done(new Error('no update staged — run a check first'));
  if (!seaApi) return done(new Error('running from source — update with git pull'));
  if (!updateAsset || !updateAsset.url) return done(new Error('no downloadable asset for this platform'));
  // Integrity is not optional: without a published digest there is nothing to
  // verify the download against, so refuse and point at the releases page.
  if (!updateAsset.digest) return done(new Error('release asset has no sha256 digest — download manually: ' + RELEASES_PAGE));

  const exePath = process.execPath;
  const downloadPath = exePath + '.download';
  const oldPath = exePath + '.old';
  updateState.status = 'downloading';
  updateState.error = null;
  console.log(`[nightglass] downloading v${updateState.latest} (${updateAsset.name})…`);

  fetchUrl(updateAsset.url, { asStream: true, timeoutMs: 300000 }, (err, res) => {
    if (err) return failInstall('download failed: ' + err.message, done);
    let out;
    try { out = fs.createWriteStream(downloadPath); } catch (e) {
      return failInstall('cannot write next to the exe: ' + e.message, done);
    }
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    res.on('data', (d) => { hash.update(d); bytes += d.length; });
    res.on('error', (e) => { try { out.destroy(); } catch (_) {} failInstall('download failed: ' + e.message, done); });
    out.on('error', (e) => failInstall('write failed: ' + e.message, done));
    res.pipe(out);
    out.on('finish', () => {
      try {
        const digest = hash.digest('hex');
        if (bytes < 5 * 1024 * 1024) return failInstall(`download too small (${bytes} bytes)`, done);
        if (updateAsset.size > 0 && bytes !== updateAsset.size) {
          return failInstall(`size mismatch (got ${bytes}, expected ${updateAsset.size})`, done);
        }
        if (digest !== updateAsset.digest) { // digest presence enforced above
          return failInstall('sha256 mismatch — refusing to install', done);
        }
        updateState.status = 'installing';
        console.log(`[nightglass] verified download (${(bytes / 1048576).toFixed(1)} MB, sha256 ok) — swapping executables`);
        try { fs.unlinkSync(oldPath); } catch (_) {}
        fs.renameSync(exePath, oldPath);
        try {
          fs.renameSync(downloadPath, exePath);
        } catch (e) {
          try { fs.renameSync(oldPath, exePath); } catch (_) {} // roll back
          throw e;
        }
        if (process.platform !== 'win32') { try { fs.chmodSync(exePath, 0o755); } catch (_) {} }
        refreshCompatTwins(exePath);
        done && done(null); // answer the HTTP request before the process exits
        if (envv('UPDATE_NO_RELAUNCH')) {
          console.log('[nightglass] UPDATE_NO_RELAUNCH set — staying on the old process');
          return;
        }
        relaunchAfterUpdate(exePath);
      } catch (e) {
        try { fs.unlinkSync(downloadPath); } catch (_) {}
        failInstall('swap failed: ' + ((e && e.message) || e), done);
      }
    });
  });
}

// An installer-upgraded folder holds nightglass.exe AND compat burnglass.exe /
// pulse.exe twins (Claude Code hooks, pinned taskbar items and old Run values
// point at the old names). Whichever of the three is running, every OTHER one
// that already exists is refreshed (never created). After a verified swap, refresh the twin from the new bytes
// the same rename-aside way — a running `--statusline` copy can be renamed,
// not overwritten. Never fatal: a stale twin still works (/api changes are
// additive) and the next update retries it.
function compatTwins(exePath) {
  if (process.platform !== 'win32') return [];
  const dir = path.dirname(exePath), me = path.basename(exePath).toLowerCase();
  return EXE_BASES.map((b) => b + '.exe').filter((n) => n !== me)
    .map((n) => path.join(dir, n)).filter(isFileAt);
}
function refreshCompatTwins(exePath) {
  for (const twin of compatTwins(exePath)) {
    try {
      fs.copyFileSync(exePath, twin + '.download');
      try { fs.unlinkSync(twin + '.old'); } catch (_) {}
      fs.renameSync(twin, twin + '.old');
      try { fs.renameSync(twin + '.download', twin); } catch (e) {
        try { fs.renameSync(twin + '.old', twin); } catch (_) {}
        throw e;
      }
      console.log('[nightglass] refreshed ' + path.basename(twin) + ' (same folder, same version)');
    } catch (e) {
      try { fs.unlinkSync(twin + '.download'); } catch (_) {}
      console.warn('[nightglass] could not refresh ' + path.basename(twin) + ': ' + ((e && e.message) || e));
    }
  }
}

function failInstall(msg, done) {
  updateState.status = 'error';
  updateState.error = msg + ' — download manually: ' + RELEASES_PAGE;
  console.error('[nightglass] ' + updateState.error);
  try { fs.unlinkSync(process.execPath + '.download'); } catch (_) {}
  done && done(new Error(msg));
}

function relaunchAfterUpdate(exePath) {
  const passthrough = process.argv.slice(2).filter((a) => a !== '--after-update');
  // Respect an explicit console run: --no-daemon relaunches into a fresh
  // visible console window instead of silently going hidden.
  const wantConsole = passthrough.includes('--no-daemon');
  if (process.platform === 'win32' && !wantConsole && !passthrough.includes('--daemon-child')) {
    passthrough.push('--daemon-child');
  }
  console.log(`[nightglass] restarting as v${updateState.latest}…`);
  if (wantConsole && process.platform === 'win32') {
    console.log('[nightglass] (' + BRAND + ' reopens in a new console window)');
  }
  const relaunchFailed = (e) => {
    updateState.status = 'error';
    updateState.error = 'relaunch failed: ' + ((e && e.message) || e) +
      ` — the new version is installed at ${exePath}; start it manually.`;
    console.error('[nightglass] ' + updateState.error);
  };
  setTimeout(() => {
    let child;
    try {
      child = require('child_process').spawn(exePath, [...passthrough, '--after-update'],
        { detached: true, stdio: 'ignore', windowsHide: !wantConsole });
      child.unref();
    } catch (e) {
      relaunchFailed(e); // keep serving on the old process instead of dying
      return;
    }
    let failed = false;
    child.once('error', (e) => { failed = true; relaunchFailed(e); });
    // Exit only if the spawn didn't error out (ENOENT etc. fire quickly).
    setTimeout(() => { if (!failed) process.exit(0); }, 700);
  }, 300);
}

// After an update the previous exe sits renamed aside — remove it once it is
// no longer locked (called at startup; failures are retried on the next run).
function cleanupOldExecutable() {
  // The strip's aside copies from refreshStripAfterUpdate (own gate).
  try { cleanupStripLeftovers(); } catch (_) { /* never fatal */ }
  if (!seaApi) return;
  const oldPath = process.execPath + '.old';
  try {
    if (fs.existsSync(oldPath)) {
      fs.unlinkSync(oldPath);
      console.log('[nightglass] removed previous version (' + path.basename(oldPath) + ')');
    }
  } catch (_) { /* still locked — next start */ }
  // A crash mid-download can strand a partial .download file too.
  try {
    const dl = process.execPath + '.download';
    if (fs.existsSync(dl)) fs.unlinkSync(dl);
  } catch (_) { /* next start */ }
  // …and the compat twin's aside copies (see refreshCompatTwins).
  for (const twin of compatTwins(process.execPath)) {
    for (const ext of ['.old', '.download']) {
      try { if (fs.existsSync(twin + ext)) fs.unlinkSync(twin + ext); } catch (_) { /* still locked */ }
    }
  }
}

// ---------------------------------------------------------------------------
// COMMUNITY REACH — how many people use Pulse, from PUBLIC GitHub data only.
// A live "who's online" counter would mean every install phoning home; Pulse
// promises the opposite ("usage data never leaves the machine"). So instead we
// read two PUBLIC, already-there numbers off the same GitHub API the update
// check uses: total release-asset download_count (the best proxy for "people
// using Pulse") and the repo star count. NOTHING about the user is sent — it's
// an outbound GET for public counters, gated by the SAME opt-out as the update
// check (--no-update-check / {"updateCheck":false}). Cached for hours so it
// never approaches GitHub's unauthenticated rate limit.
// ---------------------------------------------------------------------------
const REACH_RELEASES_API = envv('REACH_API') ||
  'https://api.github.com/repos/' + UPDATE_REPO + '/releases?per_page=100';
const REACH_REPO_API = envv('REACH_REPO_API') ||
  'https://api.github.com/repos/' + UPDATE_REPO;
const REACH_CACHE_MS = Number(envv('REACH_CACHE_MS')) || 6 * 3600 * 1000;
const reachState = { downloads: null, stars: null, fetchedAt: 0, status: 'idle' };
let reachInFlight = false;

// Fetch the public counters. Downloads (sum over every release's assets) and
// stars come from two GETs; each independently retains its last-good value on
// error, exactly like the account meters, so a rate-limit blip never blanks the
// badge. Cheap and self-throttled via REACH_CACHE_MS.
function refreshReach(done) {
  if (reachInFlight) return done && done(reachState);
  if (reachState.fetchedAt && Date.now() - reachState.fetchedAt < REACH_CACHE_MS) {
    return done && done(reachState);
  }
  reachInFlight = true;
  fetchUrl(REACH_RELEASES_API, {}, (err, body) => {
    let downloads = null;
    if (!err) {
      try {
        const rels = JSON.parse(body);
        if (Array.isArray(rels)) {
          downloads = 0;
          for (const r of rels) for (const a of (Array.isArray(r.assets) ? r.assets : [])) {
            downloads += num(a.download_count);
          }
        }
      } catch (_) { /* leave null → keep last-good */ }
    }
    fetchUrl(REACH_REPO_API, {}, (err2, body2) => {
      let stars = null;
      if (!err2) {
        try {
          const repo = JSON.parse(body2);
          if (repo && typeof repo.stargazers_count === 'number') stars = repo.stargazers_count;
        } catch (_) { /* leave null → keep last-good */ }
      }
      reachInFlight = false;
      reachState.fetchedAt = Date.now();
      if (downloads != null) reachState.downloads = downloads;
      if (stars != null) reachState.stars = stars;
      reachState.status = (reachState.downloads != null || reachState.stars != null) ? 'ok' : 'error';
      if (downloads != null || stars != null) {
        console.log(`[nightglass] community reach: ${reachState.downloads != null ? reachState.downloads : '?'} downloads, ${reachState.stars != null ? reachState.stars : '?'} stars`);
      }
      done && done(reachState);
    });
  });
}

// Payload view: expose the counters only once at least one has been fetched
// (so a disabled/never-fetched reach simply omits the badge).
function reachForPayload() {
  if (reachState.downloads == null && reachState.stars == null) return null;
  return {
    downloads: reachState.downloads,
    stars: reachState.stars,
    fetchedAt: reachState.fetchedAt,
    repo: UPDATE_REPO,
  };
}

// ---------------------------------------------------------------------------
// DISPLAY CURRENCY — every cost Nightglass computes stays in US dollars, the
// providers' list-price unit: every payload number, the history archive and
// the CSV / JSON exports are USD, and the API shapes are frozen. A chosen
// currency only changes how money is SHOWN: payload.currency (additive, in
// /api/summary and slimmed in /api/statusline) tells every client — the
// dashboard, the status line, --summary, Discord, the tray and the strip —
// the code, the rate (display units per 1 USD), the text to put before a
// number and how many decimals to use.
//
// Rates are the European Central Bank's public daily reference rates
// (eurofxref-daily.xml, ~30 currencies, published each working day around
// 16:00 CET). They are fetched ONLY while a non-USD currency is in use — for
// display, or for a budget / plan entered in it — that a typed rate doesn't
// cover, so a USD user never makes the call. A plain GET of a public file:
// nothing about the user is sent. Only the server that owns its port fetches
// (fxOwner) and keeps the last-good table in <home>/fx-rates.json (tmp +
// rename), so a restart or an offline day keeps working; short-lived commands
// only read that file. A typed rate (config currencyRate, for the display
// currency only) needs no network at all and is the only way to show a
// currency the ECB doesn't publish.
// ---------------------------------------------------------------------------
const FX_API_URL = envv('FX_API') || 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const FX_OK_MS = Number(envv('FX_CACHE_MS')) || 12 * 3600 * 1000;
const FX_ERR_MS = Math.min(FX_OK_MS, 3600 * 1000);
const FX_FILE_MAX = 64 * 1024;
const FX_RATE_MIN = 1e-6, FX_RATE_MAX = 1e7;
const CURRENCY_CODE = /^[A-Z]{3}$/;
// The ECB's reference currencies (BGN left in 2026 when Bulgaria adopted the
// euro). The picker offers these plus USD; any other ISO code needs a typed rate.
const ECB_CURRENCIES = ['AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS',
  'INR', 'ISK', 'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'ZAR'];
const fxState = { rates: null, date: null, fetchedAt: 0, status: 'idle', error: null, nextAttemptAt: 0, loaded: false };
let fxInFlight = false;
let fxOwner = false; // the port owner (set in the listen callback) fetches + writes; others only read
const fxWaiters = [];

function fxCachePath() { return path.join(appHome(), 'fx-rates.json'); }
function validFxRate(x) { return typeof x === 'number' && isFinite(x) && x >= FX_RATE_MIN && x <= FX_RATE_MAX; }
function currencyCode(v) {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return CURRENCY_CODE.test(s) ? s : null;
}
// The configured display currency (USD when unset or malformed).
function configCurrency(c) { return currencyCode(c && c.currency) || 'USD'; }

// eurofxref-daily.xml → { date, rates } with rates per 1 EUR (EUR itself = 1).
// Hand-parsed (zero dependencies): only three-letter codes and plain decimals
// are accepted, and USD must be there — without it nothing converts.
function parseEcbXml(xml) {
  if (typeof xml !== 'string' || xml.length > 4 * FX_FILE_MAX) return null;
  const t = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml);
  const rates = { EUR: 1 };
  const re = /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"](\d+(?:\.\d+)?)['"]\s*\/>/g;
  let m, n = 0;
  while ((m = re.exec(xml)) && n < 64) {
    const r = parseFloat(m[2]);
    if (validFxRate(r)) { rates[m[1]] = r; n++; }
  }
  if (!t || !rates.USD) return null;
  return { date: t[1], rates };
}
// A cached table from disk: re-validated field by field (it is only a cache —
// anything odd is ignored and the rates are fetched again).
function validFxTable(j) {
  if (!j || j.v !== 1 || typeof j.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j.date)) return null;
  if (!j.rates || typeof j.rates !== 'object' || Array.isArray(j.rates)) return null;
  const rates = {};
  let n = 0;
  for (const k of Object.keys(j.rates)) {
    if (!CURRENCY_CODE.test(k) || !validFxRate(j.rates[k]) || ++n > 64) return null;
    rates[k] = j.rates[k];
  }
  if (!rates.USD || rates.EUR !== 1) return null;
  const fetchedAt = typeof j.fetchedAt === 'number' && isFinite(j.fetchedAt) ? j.fetchedAt : 0;
  return { date: j.date, rates, fetchedAt };
}
function loadFxCache() {
  if (fxState.loaded) return;
  fxState.loaded = true;
  try {
    const f = fxCachePath();
    if (fs.statSync(f).size > FX_FILE_MAX) return;
    const t = validFxTable(JSON.parse(fs.readFileSync(f, 'utf8')));
    if (!t) return;
    fxState.rates = t.rates;
    fxState.date = t.date;
    fxState.fetchedAt = t.fetchedAt;
    fxState.status = 'ok';
  } catch (_) { /* no cache yet */ }
}
function persistFxCache() {
  const f = fxCachePath();
  const tmp = f + '.tmp';
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, source: 'ecb', date: fxState.date, fetchedAt: fxState.fetchedAt, rates: fxState.rates }) + '\n');
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    console.warn('[nightglass] could not save exchange rates: ' + e.message);
  }
}

// Units of `code` per 1 USD, or null when there is no rate for it. A typed
// rate applies to the display currency only (it names that currency's rate).
function fxRateFor(code, cfg) {
  if (code === 'USD') return { rate: 1, source: 'usd', asOf: null };
  const c = cfg || readConfig();
  if (code === configCurrency(c) && validFxRate(c.currencyRate)) return { rate: c.currencyRate, source: 'manual', asOf: null };
  loadFxCache();
  const r = fxState.rates;
  if (r && r[code] > 0 && r.USD > 0) return { rate: r[code] / r.USD, source: 'ecb', asOf: fxState.date };
  return null;
}
// The ECB currencies something configured needs a fetched rate for.
function fxNeededCodes(cfg) {
  const c = cfg || readConfig();
  const display = configCurrency(c);
  const out = new Set();
  for (const code of [display, currencyCode(c.budgetCurrency), currencyCode(c.planCurrency)]) {
    if (!code || code === 'USD' || !ECB_CURRENCIES.includes(code)) continue;
    if (code === display && validFxRate(c.currencyRate)) continue;
    out.add(code);
  }
  return out;
}
// Lazily keep the table fresh (payload builds call this; cheap when nothing
// is needed or the table is recent). Never fetches outside the port owner.
function maybeRefreshFx(cfg) {
  if (!fxOwner) return;
  loadFxCache();
  if (!fxNeededCodes(cfg).size || fxInFlight) return;
  const now = Date.now();
  if (now < fxState.nextAttemptAt) return;
  if (fxState.status === 'ok' && fxState.fetchedAt && now - fxState.fetchedAt < FX_OK_MS) return;
  refreshFx();
}
function refreshFx(done) {
  if (done) fxWaiters.push(done);
  if (fxInFlight) return;
  fxInFlight = true;
  fetchUrl(FX_API_URL, { timeoutMs: 15000, headers: { Accept: 'application/xml, text/xml;q=0.9, */*;q=0.1' } }, (err, body) => {
    fxInFlight = false;
    const now = Date.now();
    const t = err ? null : parseEcbXml(body);
    if (t) {
      fxState.rates = t.rates;
      fxState.date = t.date;
      fxState.fetchedAt = now;
      fxState.status = 'ok';
      fxState.error = null;
      fxState.nextAttemptAt = now + FX_OK_MS;
      persistFxCache();
      console.log('[nightglass] exchange rates: ECB reference rates of ' + t.date + ' (' + Object.keys(t.rates).length + ' currencies)');
    } else {
      fxState.error = err ? err.message : 'unexpected response';
      fxState.status = fxState.rates ? 'stale' : 'error';
      fxState.nextAttemptAt = now + FX_ERR_MS;
      console.warn('[nightglass] exchange rates: fetch failed (' + fxState.error + ')' +
        (fxState.rates ? ' — keeping the ECB rates of ' + fxState.date : ''));
    }
    // New rates change every displayed amount — no memoized payload may outlive them.
    summaryMemo = { at: 0, payload: null };
    statuslineMemo = { at: 0, data: null };
    for (const w of fxWaiters.splice(0)) { try { w(fxState); } catch (_) {} }
  });
}

// How a currency is written: the symbol en-US uses ("€", "£", "¥", "CA$",
// "CHF"), the text to put before a number (a letter symbol gets a space:
// "CHF 12.00") and its usual decimals (JPY / KRW / ISK: 0).
const _currencyInfo = new Map();
function currencyInfo(code) {
  if (_currencyInfo.has(code)) return _currencyInfo.get(code);
  let symbol = code, digits = 2;
  try {
    const nf = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    const part = nf.formatToParts(1).find((p) => p.type === 'currency');
    if (part && part.value) symbol = part.value;
    const d = nf.resolvedOptions().maximumFractionDigits;
    if (Number.isInteger(d) && d >= 0 && d <= 4) digits = d;
  } catch (_) { /* unknown to ICU: the code itself, 2 decimals */ }
  if (code === 'USD') { symbol = '$'; digits = 2; }
  const info = { symbol, prefix: /[A-Za-z]$/.test(symbol) ? symbol + ' ' : symbol, digits };
  if (_currencyInfo.size < 512) _currencyInfo.set(code, info);
  return info;
}
// Every ISO code this Node knows (for validating a typed-rate currency).
function knownCurrency(code) {
  if (code === 'USD' || ECB_CURRENCIES.includes(code)) return true;
  try { return Intl.supportedValuesOf('currency').includes(code); } catch (_) { return CURRENCY_CODE.test(code); }
}

// payload.currency. `code` is what amounts are SHOWN in: the configured
// currency once it has a rate, else USD (status pending = the first ECB fetch
// is still to come; unavailable = no rate: a fetch failed with nothing cached,
// or a currency the ECB doesn't publish without a typed rate).
function currencyForPayload(cfg) {
  const c = cfg || readConfig();
  const requested = configCurrency(c);
  const fx = fxRateFor(requested, c);
  const code = fx ? requested : 'USD';
  const info = currencyInfo(code);
  let status = 'ok';
  if (!fx) {
    const fetchable = ECB_CURRENCIES.includes(requested) && fxOwner;
    status = fetchable && (fxInFlight || !fxState.error) ? 'pending' : 'unavailable';
  }
  const out = {
    code, rate: fx ? fx.rate : 1, symbol: info.symbol, prefix: info.prefix, digits: info.digits,
    source: fx ? fx.source : 'usd', asOf: fx ? fx.asOf : null, status, requested,
    supported: ['USD', ...ECB_CURRENCIES],
  };
  if (fxState.date || fxState.error) {
    out.ecb = { date: fxState.date, fetchedAt: fxState.fetchedAt || null, status: fxState.status, error: fxState.error };
  }
  if (validFxRate(c.currencyRate) && requested !== 'USD') out.typedRate = c.currencyRate;
  return out;
}
// The fields a formatter needs (the status line / tray feed and --summary).
function slimCurrency(cur) {
  if (!cur || cur.code === 'USD') return null;
  return { code: cur.code, rate: cur.rate, prefix: cur.prefix, digits: cur.digits };
}
// A currency block as received (from a server over HTTP, or a cached file) →
// something safe to format with, else null (= USD).
function usableCurrency(cur) {
  if (!cur || typeof cur !== 'object' || !validFxRate(cur.rate) || typeof cur.prefix !== 'string') return null;
  const prefix = cur.prefix.replace(CONTROL_CHARS, '').slice(0, 8);
  if (!prefix) return null;
  const digits = Number.isInteger(cur.digits) && cur.digits >= 0 && cur.digits <= 4 ? cur.digits : 2;
  return { rate: cur.rate, prefix, digits };
}
// A stored amount entered in some currency (budget / plan): its USD value at
// today's rate, else the USD snapshot taken when it was set.
function storedUsd(c, usdKey, curKey, amountKey) {
  const usd = typeof c[usdKey] === 'number' && isFinite(c[usdKey]) && c[usdKey] > 0 ? c[usdKey] : null;
  const code = currencyCode(c[curKey]);
  const amount = typeof c[amountKey] === 'number' && isFinite(c[amountKey]) && c[amountKey] > 0 ? c[amountKey] : null;
  if (!usd) return { usd: null, currency: 'USD', amount: null };
  if (!code || code === 'USD' || !amount) return { usd, currency: 'USD', amount: usd };
  const fx = fxRateFor(code, c);
  return { usd: fx ? amount / fx.rate : usd, currency: code, amount };
}
// A budget / plan amount the dashboard sent in `code` → the config patch that
// stores it (USD snapshot + the amount as entered), or an error string.
function amountPatch(amount, code, usdKey, curKey, amountKey) {
  if (!amount) return { patch: { [usdKey]: null, [curKey]: null, [amountKey]: null } };
  if (code === 'USD') return { patch: { [usdKey]: amount, [curKey]: null, [amountKey]: null }, usd: amount };
  const fx = fxRateFor(code);
  if (!fx) return { error: 'no exchange rate for ' + code + ' yet' };
  const usd = amount / fx.rate;
  if (!(usd > 0 && isFinite(usd))) return { error: 'amount out of range' };
  return { patch: { [usdKey]: usd, [curKey]: code, [amountKey]: amount }, usd };
}

// ---------------------------------------------------------------------------
// ACCOUNT METERS (opt-in) — Anthropic's OFFICIAL usage gauges.
// Claude Pro/Max/Ultra limits are unified: claude.ai chats, Claude Code, cloud
// sessions and other machines all drain the same 5-hour and weekly windows —
// except that a VERIFIED Ultra account (the renamed Max 20x, 2026-10-30) has
// no 5-hour window at all, only the weekly ones (support.claude.com/en/
// articles/17728952: "Verified accounts don't have a five-hour limit"; an
// unverified one keeps a temporary limit). See metersState.noFiveHour.
// The same endpoint Claude Code's /usage command reads —
// GET api.anthropic.com/api/oauth/usage — reports that account-wide
// utilization with TRUE reset times, covering usage no local log ever sees.
//
// Privacy contract (documented in README, enforced here):
//   - OFF by default; enabled only via the dashboard toggle
//     ({"accountMeters": true} in ~/.burnglass/config.json).
//   - The OAuth token is read from ~/.claude/.credentials.json READ-ONLY,
//     never logged, never included in any payload, and sent ONLY to the
//     meters endpoint. Pulse never refreshes tokens (that would mean writing
//     credentials): an expired login shows "open Claude Code to re-login".
//   - PULSE_METERS_API overrides the endpoint for tests (mock server).
// The endpoint is internal/undocumented — parse defensively, degrade quietly.
// ---------------------------------------------------------------------------
const METERS_API_URL = envv('METERS_API') || 'https://api.anthropic.com/api/oauth/usage';
// Base cadence 120s; 429s back off (Retry-After honored, else 10m doubling to
// 1h) and other errors wait 5m — the endpoint is shared with Claude Code
// itself, so Pulse must be a polite citizen. Env override is a test hook.
const METERS_OK_MS = parseInt(envv('METERS_CACHE_MS'), 10) || 120 * 1000;
const METERS_ERR_MS = Math.min(METERS_OK_MS * 2, 5 * 60 * 1000);
const METERS_429_BASE_MS = Math.min(METERS_OK_MS * 5, 10 * 60 * 1000);
const METERS_429_MAX_MS = 60 * 60 * 1000;

const metersState = {
  status: 'off',   // off | ok | no-login | expired | error | rate-limited
  buckets: [],     // [{ key, label, pct, resetsAt }] — kept through errors
  fetchedAt: null,
  lastGoodAt: null,
  nextAttemptAt: 0,
  error: null,
  // The last good FETCH reported a weekly window and no 5-hour one (absent,
  // null, and no limits[] "session" row): a verified Ultra account, which has
  // no 5-hour limit. Decided ONLY from a raw endpoint response — never from
  // restored or rolled rows (a Pro account's rolled five_hour row is dropped
  // by restoreMetersCache / dropRolledMeterBuckets, which would read as "no
  // 5-hour window") — and carried over a restart in meters-cache.json.
  // noFiveHourLimit() is the reader.
  noFiveHour: false,
};
let metersInFlight = false;
let meters429Streak = 0;

function metersEnabled() {
  return readConfig().accountMeters === true;
}

// Parse a credentials JSON blob (file or Keychain item — same shape) into
// { token, expiresAt } or null. NEVER log or transmit the token anywhere
// except the meters endpoint.
function parseCredentials(raw) {
  try {
    const j = JSON.parse(String(raw).trim());
    const o = (j && j.claudeAiOauth) || j || {};
    const token = o.accessToken;
    if (typeof token !== 'string' || !token) return null;
    let expiresAt = typeof o.expiresAt === 'number' && isFinite(o.expiresAt) ? o.expiresAt : null;
    if (expiresAt && expiresAt < 1e12) expiresAt *= 1000; // tolerate seconds-unit stamps
    // The plan word ("max", "pro"…) only labels the account in the accounts
    // list (2.7) — it is not secret and nothing is derived from the token.
    const plan = typeof o.subscriptionType === 'string' && /^[a-z0-9_ -]{1,24}$/i.test(o.subscriptionType) ? o.subscriptionType : null;
    return { token, expiresAt, plan };
  } catch (_) {
    return null;
  }
}

// Async token lookup: ~/.claude/.credentials.json first (Windows/Linux), then
// the macOS login Keychain, where Claude Code stores credentials by default on
// Macs. The Keychain read shells out to /usr/bin/security ASYNCHRONOUSLY — it
// can pop a one-time permission dialog, and that must never block the server.
// Results (including misses) are cached briefly so the dialog can't nag.
const IS_MAC = process.platform === 'darwin' || envv('FAKE_DARWIN') === '1'; // env: test hook
const SECURITY_BIN = envv('SECURITY_BIN') || '/usr/bin/security';
const KEYCHAIN_SERVICES = ['Claude Code-credentials', 'Claude Code'];
let credCache = { at: 0, cred: null, sig: null };
const CRED_CACHE_MS = 5 * 60 * 1000;

// ---- Login-rejection latch (2.7.5) ------------------------------------------
// Nightglass never refreshes a token (that would mean writing credentials), so
// after a 401/403 every further check with the SAME saved login is a certain
// rejection — and each one still counts against the account's limit on the
// usage endpoint, which Claude Code itself shares (a night of 401s every few
// minutes earned hour-long 429s). A rejection therefore LATCHES on a
// fingerprint of where the token came from — the credentials file's mtime +
// size: no further request until that changes (a Claude Code session that
// refreshes its login rewrites the file; checked with an fs.stat on each
// payload build, never a request) or the user asks (Recheck now, meters off →
// on, a Claude account switch). The hard latch is for a token whose saved
// expiresAt has passed (or is unknown) — the case that ran all night. A token
// that is NOT past its expiresAt yet (a 401 from a proxy, an auth incident, a
// one-off rejection) and a token with no file to watch (the macOS Keychain)
// back off instead: 5 min, doubling to an hour — and a changed file still
// releases them at once. The same hard latch guards each of the two
// chatgpt.com calls, keyed on ~/.codex/auth.json.
const LOGIN_LATCH_BASE_MS = 5 * 60 * 1000;
const LOGIN_LATCH_MAX_MS = 60 * 60 * 1000;
// 'mtimeMs:size' of a regular file, or null (missing / not a file).
function credFileSig(file) {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st.mtimeMs + ':' + st.size : null;
  } catch (_) { return null; }
}
// A latch: { kind, sig, fileSig, code, at, until, streak }. kind 'file' = a
// hard latch: sig = the watched file's fingerprint, held until it changes.
// kind 'valid' (a file token not past its expiresAt) / 'keychain' (nothing to
// watch): sig null, held until `until` or until the file (fileSig, as it was
// then — absent for the Keychain) changes.
function newLoginLatch(prev, sig, fileSig, code, now, kind) {
  if (sig) return { kind: 'file', sig, fileSig: sig, code, at: now, until: null, streak: 1 };
  const streak = prev && !prev.sig ? Math.min((prev.streak || 1) + 1, 16) : 1;
  const wait = Math.min(LOGIN_LATCH_BASE_MS * Math.pow(2, streak - 1), LOGIN_LATCH_MAX_MS);
  return { kind: kind === 'valid' ? 'valid' : 'keychain', sig: null, fileSig: fileSig || null, code, at: now, until: now + wait, streak };
}
function loginLatchHolds(l, curSig, now) {
  if (!l) return false;
  if (l.sig) return curSig === l.sig;
  return curSig === l.fileSig && now < l.until;
}
// "401" / "403" from a fetchUrl error (its message is "HTTP <code>").
function loginRejectCode(err) {
  return err && (err.status === 403 || /HTTP 403/.test(err.message || '')) ? 403 : 401;
}

// The Claude meters' latch (null = not latched). metersLoginReleased: the
// watched login just changed, so the next check may skip the background
// trickle's wait (one request per credentials change).
let metersLoginLatch = null;
let metersLoginReleased = false;
function claudeCredsSig() { return credFileSig(path.join(claudeDir(), '.credentials.json')); }
function clearMetersLoginLatch() { metersLoginLatch = null; metersLoginReleased = false; }
// Is the Claude usage check latched right now? Releases (and makes the next
// check due) when the watched login changed.
function metersLoginLatched(now) {
  const l = metersLoginLatch;
  if (!l) return false;
  const cur = claudeCredsSig();
  if (loginLatchHolds(l, cur, now)) return true;
  if (l.sig || cur !== l.fileSig) {
    metersLoginLatch = null;
    metersLoginReleased = true;
    credCache = { at: 0, cred: null, sig: null };
    metersState.nextAttemptAt = 0;
    console.log('[nightglass] account meters: the Claude Code login changed — checking again');
  }
  // A Keychain backoff that ran out keeps its latch (the next rejection
  // doubles the wait); nextAttemptAt already points at its end.
  return false;
}
function metersLoginRejectedMessage(l, now) {
  const head = 'Claude rejected the saved Claude Code login (HTTP ' + (l && l.code === 403 ? 403 : 401) + ') — it has most likely expired. ' +
    BRAND + ' never refreshes or writes credentials, ';
  if (!l || l.sig) {
    return head + 'so it won\'t keep asking: it checks again by itself as soon as Claude Code refreshes its login on this ' +
      'machine — any Claude Code session that talks to Claude can do that (a session in a terminal always rewrites ' +
      '~/.claude/.credentials.json; the desktop app may keep its own login). Recheck now tries at once.';
  }
  if (l.kind === 'valid') {
    return 'Claude rejected the saved Claude Code login (HTTP ' + (l.code === 403 ? 403 : 401) + ') although it has not ' +
      'expired yet — possibly a passing problem on Claude\'s side or a proxy. ' + BRAND + ' won\'t keep asking: next check ' +
      retryInText(l.until - now) + ', then less often (up to hourly), and at once as soon as Claude Code refreshes its ' +
      'login on this machine (any Claude Code session, terminal or desktop app). Recheck now tries at once.';
  }
  return head + 'and it can\'t see when the Keychain login changes, so it waits instead of asking again — next check ' +
    retryInText(l.until - now) + ', then less often (up to hourly). Starting a Claude Code session refreshes the login; ' +
    'Recheck now tries at once.';
}

function readOauthTokenAsync(cb) {
  cb = once(cb);
  // Keyed on the credentials file's change time + size too (2.7): after a
  // /login the next check must use the NEW login's token, not one cached for
  // up to five minutes — the reading would be filed under the wrong account.
  let sig = null;
  try { const st = fs.statSync(path.join(claudeDir(), '.credentials.json')); sig = st.mtimeMs + ':' + st.size; } catch (_) {}
  if (Date.now() - credCache.at < CRED_CACHE_MS && credCache.sig === sig) return cb(credCache.cred);
  const remember = (cred) => { credCache = { at: Date.now(), cred, sig }; cb(cred); };

  try {
    const raw = fs.readFileSync(path.join(claudeDir(), '.credentials.json'), 'utf8');
    const cred = parseCredentials(raw);
    // Where the token came from (2.7.5): a rejection latches on this file's
    // fingerprint (see the login-rejection latch above).
    if (cred) { cred.src = 'file'; cred.sig = sig; return remember(cred); }
  } catch (_) { /* no file — fall through */ }

  if (!IS_MAC) return remember(null);

  // Try each known Keychain service name in turn.
  const tryService = (i) => {
    if (i >= KEYCHAIN_SERVICES.length) return remember(null);
    let fired = false;
    const child = require('child_process').execFile(
      SECURITY_BIN, ['find-generic-password', '-s', KEYCHAIN_SERVICES[i], '-w'],
      { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 }, // generous: a permission dialog may be up
      (err, stdout) => {
        if (fired) return;
        fired = true;
        const cred = !err && stdout ? parseCredentials(stdout) : null;
        if (cred) { cred.src = 'keychain'; cred.sig = null; cred.fileSig = sig; return remember(cred); }
        tryService(i + 1);
      }
    );
    child.on('error', () => { if (!fired) { fired = true; tryService(i + 1); } });
  };
  tryService(0);
}

// Two providers share the Account-limits card — every row names its provider.
const METER_LABELS = {
  five_hour: 'Claude · 5-hour session',
  seven_day: 'Claude · weekly (all models)',
  seven_day_overall: 'Claude · weekly (all models)',
  seven_day_opus: 'Claude · weekly · Opus',
  seven_day_sonnet: 'Claude · weekly · Sonnet',
  seven_day_oauth_apps: 'Claude · weekly · apps',
  seven_day_cowork: 'Claude · weekly · Cowork',
};
// Bucket keys are data (the API's top-level keys, a cache file's rows), so a
// label is looked up as an OWN string only: `METER_LABELS['__proto__']` is
// Object.prototype and `['constructor']` the Object function — truthy
// non-strings that made such a row a "known key" with an object label, which
// the dashboard cannot render (React error #31 blanked the whole page).
// Those names are never meter keys and are refused outright.
const METER_KEY_RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
// Top-level keys that carry a `utilization` but are NOT a rate-limit window.
// `extra_usage` = usage credits (pay-as-you-go once the plan limits are used,
// and what Claude fast mode always bills to on a subscription):
// {is_enabled, monthly_limit, used_credits, utilization, currency}, amounts in
// MINOR units of `currency` (cents for USD), a monthly SPEND cap (null = no cap
// of the account's own) and no resets_at (Agent SDK SDKUsageReport
// rate_limits.extra_usage, code.claude.com/docs/en/agent-sdk/typescript).
// Treated as a window it read "Claude · extra usage", never went stale, fired
// the 80/95% "approaching limit" alerts and became a weekly line in the strip.
// Refused here and in cachedMeterBucket (a cache written by an older build may
// still hold the row).
const METER_NON_WINDOW_KEYS = new Set(['extra_usage']);
// limits[] kinds that stand for a top-level window when that key is missing.
const LIMIT_KIND_WINDOW = { session: 'five_hour', weekly_all: 'seven_day' };
// Server text that becomes part of a label (limits[] scope names): control,
// bidi and zero-width characters are dropped (cachedMeterBucket refuses a
// label carrying control characters on restore anyway).
const METER_NAME_JUNK = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
function meterLabelFor(key) {
  return Object.prototype.hasOwnProperty.call(METER_LABELS, key) ? METER_LABELS[key] : null;
}

// Normalize one usage bucket from the API response. utilization is a 0–100
// percentage — Claude Code's own schema: "Percentage of the window used,
// 0-100". (The 0–1 FRACTIONS some tools report come from the
// anthropic-ratelimit-unified-*-utilization response HEADERS, not this
// endpoint.) The old "≤ 1 means a fraction" rule rendered a real 0.9% as 90%
// at the start of every window — and could fire a false 80% alert.
function parseMeterBucket(key, v) {
  if (typeof key !== 'string' || METER_KEY_RESERVED.has(key) || METER_NON_WINDOW_KEYS.has(key)) return null;
  if (!v || typeof v !== 'object') return null;
  let u = v.utilization;
  if (typeof u !== 'number' || !isFinite(u)) return null;
  const pct = u;
  const known = meterLabelFor(key);
  // Undisclosed top-level keys — rotating codenames (`nimbus_quill`,
  // `cinder_cove`, `omelette_promotional`…) Anthropic has never documented,
  // usually at 0 with no reset — stay hidden until they carry real usage, so
  // the card doesn't fill with meaningless 0% rows. Known keys always render.
  if (!known && !(pct > 0)) return null;
  let resetsAt = null;
  if (v.resets_at) {
    const t = typeof v.resets_at === 'number' ? v.resets_at * (v.resets_at < 1e12 ? 1000 : 1) : Date.parse(v.resets_at);
    if (isFinite(t)) resetsAt = t;
  }
  return { key, label: known || 'Claude · ' + key.replace(/_/g, ' '), pct: Math.max(0, Math.min(100, pct)), resetsAt };
}

function refreshAccountMeters(done, trigger) {
  if (!metersEnabled()) { metersState.status = 'off'; return done && done(metersState); }
  if (metersInFlight) return done && done(metersState);
  // The saved login was rejected and has not changed since: asking again is a
  // certain 401 that only uses up the account's limit (login-rejection latch).
  if (metersLoginLatched(Date.now())) { metersState.status = 'expired'; return done && done(metersState); }
  metersLoginReleased = false;
  metersInFlight = true; // guards the credential lookup too (Keychain dialogs)
  const schedule = (ms) => { metersState.nextAttemptAt = Date.now() + ms; };
  // Which Claude account this check is for (2.7): a switch while it runs
  // makes the answer nobody's — dropped, and the new login is asked at once.
  const acctTrack = claudeAccountFetchStart();
  readOauthTokenAsync((cred) => {
  if (!cred) {
    metersInFlight = false;
    schedule(METERS_OK_MS);
    metersState.status = 'no-login';
    dropRolledMeterBuckets();
    metersState.error = IS_MAC
      ? 'No Claude Code login found — ' + BRAND + ' checked ~/.claude/.credentials.json and the macOS Keychain. ' +
        'If a Keychain permission dialog appeared, choose "Always Allow"; if you have never used Claude Code ' +
        'on this Mac, run `claude` in Terminal once.'
      : 'No Claude Code login found on this machine — run `claude` in a terminal once to log in.';
    return done && done(metersState);
  }
  // NOTE: even if the stored expiresAt looks past, ATTEMPT the request — the
  // API is the source of truth for token validity. A local timestamp (odd
  // units, clock skew, refreshed-out-of-band tokens) must never brick the
  // card; only a real 401/403 means expired (and latches until the login
  // changes — see the login-rejection latch).
  fetchUrl(METERS_API_URL, {
    timeoutMs: 8000,
    headers: {
      'Authorization': 'Bearer ' + cred.token,
      'Content-Type': 'application/json',
      'anthropic-beta': 'oauth-2025-04-20',
    },
  }, (err, body, hdrs) => {
    metersInFlight = false;
    noteMeterLimitHeaders(err ? err.limitHeaders : rateLimitHeaders(hdrs));
    // Disabled while the request was in flight: don't resurrect cleared state.
    if (!metersEnabled()) { metersState.status = 'off'; return done && done(metersState); }
    // The Claude login changed while the request ran: the answer (a reading,
    // a 429, a rejection) belongs to the previous account — not shown as the
    // new one's. onClaudeAccountSwitched already reset the state.
    if (claudeAccountFetchMoved(acctTrack)) {
      if (!(metersState.status === 'rate-limited' && metersState.nextAttemptAt > Date.now())) metersState.nextAttemptAt = 0;
      return done && done(metersState);
    }
    metersState.fetchedAt = Date.now();
    if (err) {
      if (err.status === 429) {
        // Rate-limited: honor Retry-After when given, else exponential backoff.
        // Last good buckets stay on screen — being throttled is not data loss.
        meters429Streak++;
        let waitMs = null;
        const ra = err.retryAfter;
        if (ra != null) {
          const sec = parseInt(ra, 10);
          if (isFinite(sec) && sec > 0) waitMs = sec * 1000;
          else { const t = Date.parse(ra); if (isFinite(t)) waitMs = t - Date.now(); }
        }
        if (waitMs == null || !isFinite(waitMs) || waitMs <= 0) {
          waitMs = Math.min(METERS_429_BASE_MS * Math.pow(2, meters429Streak - 1), METERS_429_MAX_MS);
        }
        waitMs = Math.max(5000, Math.min(waitMs, METERS_429_MAX_MS));
        noteMeterCheck('limited', trigger, ra != null ? Math.round(waitMs / 1000) : null);
        schedule(waitMs);
        metersState.status = 'rate-limited';
        metersState.error = metersRateLimitMessage(waitMs);
        console.warn('[nightglass] account meters: ' + metersState.error);
        // The backoff survives a restart: a relaunch must not ask again at once.
        persistMetersCache();
        return done && done(metersState);
      }
      schedule(METERS_ERR_MS);
      metersState.status = /HTTP 401|HTTP 403/.test(err.message) ? 'expired' : 'error';
      noteMeterCheck(metersState.status === 'expired' ? 'login' : 'error', trigger, null);
      if (metersState.status === 'expired') {
        dropRolledMeterBuckets();
        // Latch: no further request until this login changes (or the user
        // asks). A Keychain token has no file to watch — it backs off.
        // A file token that is not past its saved expiresAt yet (a proxy,
        // an auth incident, a one-off rejection) backs off instead of the
        // hard latch, so it recovers without waiting for a refresh that
        // Claude Code only does near expiry.
        const now = Date.now();
        const fromFile = cred.src === 'file';
        const notExpired = cred.expiresAt != null && cred.expiresAt > now;
        metersLoginLatch = newLoginLatch(metersLoginLatch, fromFile && !notExpired ? cred.sig : null,
          fromFile ? cred.sig : cred.fileSig, loginRejectCode(err), now, fromFile ? 'valid' : 'keychain');
        if (!metersLoginLatch.sig) metersState.nextAttemptAt = metersLoginLatch.until;
        metersState.error = metersLoginRejectedMessage(metersLoginLatch, now);
        persistMetersCache(); // a restart with the same stale file must not ask again
        // Opt-in (3.0.1): ask Claude Code to renew its own login (once per
        // rejected login; a no-op while a renewal runs — its own check ends here).
        maybeRenewClaudeLogin('rejected');
      } else {
        metersState.error = 'meters fetch failed: ' + err.message;
      }
      console.warn('[nightglass] account meters: ' + metersState.error);
      return done && done(metersState);
    }
    meters429Streak = 0;
    metersLoginLatch = null; // the login works
    renewOnLoginOk(); // so its next rejection may be renewed again (3.0.1)
    noteMeterCheck('ok', trigger, null);
    schedule(METERS_OK_MS);
    let j = null;
    try { j = JSON.parse(body); } catch (_) {}
    if (!j || typeof j !== 'object') {
      schedule(METERS_ERR_MS);
      metersState.status = 'error';
      metersState.error = 'unexpected meters response';
      return done && done(metersState);
    }
    const buckets = [];
    for (const key of Object.keys(j)) {
      const b = parseMeterBucket(key, j[key]);
      if (b) buckets.push(b);
    }
    // Newer accounts report per-model weekly windows (the /usage panel's
    // "Weekly · Fable" row) in a limits[] array — kind "weekly_scoped" with
    // scope.model.display_name — not as dedicated seven_day_* keys. The same
    // array can scope a window to a product SURFACE instead
    // (scope.surface.display_name — e.g. "apps", or a Claude Duet allowance);
    // those render the same way, keyed surface_scoped:*. Claude Duet has no
    // local log and no API, so a surface row is the only Duet-specific number
    // Nightglass can ever show; otherwise its usage lives inside the shared
    // windows: its chats in the 5-hour and weekly ones, its background work
    // (morning brief, check-ins) in the weekly one only (support article
    // 17631495). A surface row that duplicates a legacy key
    // ("apps" vs seven_day_oauth_apps) is deduped by label like a model row.
    // Claude Code renders limits[] VERBATIM and classifies on `kind` (Agent SDK
    // SDKUsageReport: "such as session, weekly_all, or weekly_scoped" —
    // examples, not a closed list; `percent` 0-100, `resets_at` ISO or null):
    //   - an unscoped "session" / "weekly_all" row stands in for a MISSING
    //     top-level five_hour / seven_day (never beside one: the top-level
    //     reading wins, so there is no duplicate row). The kind → window
    //     mapping is inferred from the names, which is why it is a fallback;
    //   - any other kind renders as its own row (`limit:<kind>[:<scope>]`),
    //     hidden at 0% with no reset like an undisclosed top-level key, so a
    //     new meter Anthropic adds shows up instead of vanishing.
    // severity / is_active / group are ignored: tones and alerts stay on the
    // user's own alertThresholds.
    if (Array.isArray(j.limits)) {
      const scopeName = (s) => (s && typeof s.display_name === 'string'
        ? s.display_name.replace(METER_NAME_JUNK, '').trim().slice(0, 40) : '');
      const has = (k) => buckets.some((b) => b.key === k || (k === 'seven_day' && b.key === 'seven_day_overall'));
      for (const lim of j.limits) {
        if (!lim || typeof lim !== 'object' || typeof lim.kind !== 'string' || !/^[a-z0-9_]{1,40}$/.test(lim.kind)) continue;
        if (typeof lim.percent !== 'number' || !isFinite(lim.percent)) continue;
        const pct = Math.max(0, Math.min(100, lim.percent)); // "Share of the window used, 0-100" — same scale as utilization
        let resetsAt = null;
        if (lim.resets_at) {
          const t = typeof lim.resets_at === 'number'
            ? lim.resets_at * (lim.resets_at < 1e12 ? 1000 : 1) : Date.parse(lim.resets_at);
          if (isFinite(t)) resetsAt = t;
        }
        const modelName = scopeName(lim.scope && lim.scope.model);
        const name = modelName || scopeName(lim.scope && lim.scope.surface);
        if (lim.kind === 'weekly_scoped') {
          if (!name) continue;
          const label = 'Claude · weekly · ' + name;
          // Skip if a legacy key already produced this row (e.g. seven_day_opus).
          if (buckets.some((b) => b.label.toLowerCase() === label.toLowerCase())) continue;
          // A surface window at 0% with no reset is an allowance that is not in
          // use (the same rule that hides undisclosed top-level keys): rendering
          // it would pin an empty, never-resetting bar on the card. It appears
          // as soon as it carries usage or a reset time.
          if (!modelName && pct <= 0 && resetsAt == null) continue;
          const kind = modelName ? 'model_scoped:' : 'surface_scoped:';
          buckets.push({ key: kind + name.toLowerCase(), label, pct, resetsAt });
          continue;
        }
        const win = !name && Object.prototype.hasOwnProperty.call(LIMIT_KIND_WINDOW, lim.kind) ? LIMIT_KIND_WINDOW[lim.kind] : null;
        if (win) {
          if (!has(win)) buckets.push({ key: win, label: METER_LABELS[win], pct, resetsAt });
          continue;
        }
        const word = lim.kind.startsWith('weekly') ? 'weekly' : lim.kind === 'session' ? '5-hour' : lim.kind.replace(/_/g, ' ');
        const label = 'Claude · ' + word + (name ? ' · ' + name : '');
        const key = 'limit:' + lim.kind + (name ? ':' + name.toLowerCase() : '');
        if (buckets.some((b) => b.key === key || b.label.toLowerCase() === label.toLowerCase())) continue;
        if (pct <= 0 && resetsAt == null) continue;
        buckets.push({ key, label, pct, resetsAt });
      }
    }
    // Stable, meaningful order: 5h, then overall weekly, then scoped windows.
    const rank = (k) => (k === 'five_hour' ? 0 : k === 'seven_day' || k === 'seven_day_overall' ? 1 : 2);
    buckets.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
    // No 5-hour window on this account (verified Ultra, see metersState): a
    // weekly window came back and no 5-hour one did — top-level five_hour
    // absent or null (parseMeterBucket drops both), no "session" row. A
    // five_hour at 0% with no reset is still a window (an idle Pro/Max one).
    metersState.noFiveHour = buckets.some((b) => b.key === 'seven_day' || b.key === 'seven_day_overall')
      && !buckets.some((b) => b.key === 'five_hour' || b.key.startsWith('limit:session'));
    recordMeterSamples(buckets);
    metersState.buckets = buckets;
    metersState.status = 'ok';
    metersState.lastGoodAt = Date.now();
    metersState.error = buckets.length ? null : 'no usage buckets in response';
    console.log(`[nightglass] account meters refreshed (${buckets.length} bucket(s))`);
    persistMetersCache(!!acctTrack && claudeCredsMtime() !== acctTrack.creds);
    // This account's last good reading, kept for when another one is signed in.
    fileClaudeAccountReading(acctTrack, buckets, metersState.noFiveHour, cred.plan);
    done && done(metersState);
  });
  }); // readOauthTokenAsync
}

// A check that cannot succeed until the user signs in again (no login found,
// or the login was rejected): last-good windows that have already rolled over
// are dropped. Nothing will refresh them, and a dead row would stand in for
// the no-bars state — the dashboard's Connect card, the strip's sign-in card —
// that rc.1 showed after such a restart. Windows still open keep their last
// good value; with none left there is no last-good reading any more.
function dropRolledMeterBuckets() {
  const now = Date.now();
  const all = metersState.buckets || [];
  const kept = all.filter((b) => !(b.resetsAt != null && b.resetsAt <= now));
  if (kept.length === all.length) return;
  metersState.buckets = kept;
  if (!kept.length) metersState.lastGoodAt = null;
}

// ---- usage-check journal + status-line observations -------------------------
// Anthropic rate-limits the usage endpoint PER ACCOUNT, and Claude Code itself,
// status-line tools and usage widgets all call it with the same login — so a
// 429 here rarely means Nightglass alone asked too often. Two things help:
//   1. A journal of every check Nightglass made (time, Anthropic's answer, the
//      wait it asked for, what triggered it, any rate-limit headers it sent),
//      so the dashboard can show how often WE asked, plus hints about other
//      pollers (a non-Nightglass Claude Code status line; an OpenUsage tray,
//      which polls the same endpoint, still running). In memory only.
//   2. Claude Code hands its status line the 5-hour and weekly limits on every
//      redraw (stdin `rate_limits.five_hour` / `.seven_day`: used_percentage +
//      resets_at, read from its own API response headers — no extra request).
//      Nightglass's --statusline forwards them (POST /api/meters/observe), so
//      those two meters stay live without the endpoint, even through a 429
//      backoff, and while they are fresh the endpoint is asked only every
//      METERS_OBS_MS (for the per-model rows). "Fresh" = every window the
//      account HAS: a verified Ultra account has no 5-hour limit, so Claude
//      Code never sends rate_limits.five_hour and the weekly reading alone is
//      enough once the endpoint has shown there is no five_hour bucket
//      (metersState.noFiveHour). A reading of an OLDER window is ignored.
//      Within one window, usage only goes down when Anthropic refills it — a
//      limit reset ("goes back to full right away"; the weekly resets_at stays
//      put, support.claude.com/en/articles/17007452), an early reset, a plan
//      change — while an idle Claude Code session keeps REDRAWING the reading
//      its last reply carried (its status line re-runs every refreshInterval)
//      for as long as that window is open. The status line therefore tags each
//      POST with a hash of the session id (`sid`) and Claude Code's
//      cost.total_api_duration_ms (`api`), which grows with every API reply:
//        - `api` moved since that session's last POST = a NEW reading, straight
//          from Anthropic's latest response headers: it replaces the window's
//          value even when lower (the refill shows on the next reply);
//        - `api` unchanged = a redraw: it refreshes freshness, never the value;
//        - a session seen for the first time, or a POST without the tags (an
//          older status line), can only RAISE a value that came from a new
//          reading; with no new reading yet, recent readings merge by maximum
//          as before (and one more than METER_OBS_FRESH_MS older than a new one
//          doesn't hold it up).
//      `readAt` = when the value in use was actually reported; a fetch newer
//      than it is authoritative (mergeMeterObservations), `at` = when any
//      reading last arrived (freshness and the endpoint cadence).
const METER_CHECKS_MAX = 300;
const METER_CHECKS_WINDOW_MS = 24 * 3600 * 1000;
const meterChecks = []; // { at, result: ok|limited|login|error, retryAfterSec, trigger }
let meterLimitHeaders = null; // { at, headers } from the latest reply that carried any
const METER_OBS_FRESH_MS = parseInt(envv('METER_OBS_FRESH_MS'), 10) || 10 * 60 * 1000;
const METERS_OBS_MS = parseInt(envv('METERS_OBS_MS'), 10) || 15 * 60 * 1000;
const METER_WINDOW_SLACK_MS = 2 * 60 * 1000; // same window if resets_at agree within this
const meterObs = Object.create(null); // five_hour | seven_day → { pct, resetsAt, at, readAt, genuine }
// Status-line session tag (sid) → its last cost.total_api_duration_ms, so a
// POST can be told apart as a new reading or a redraw. In memory, bounded.
const meterObsApi = new Map();
const METER_OBS_API_MAX = 64;

function noteMeterCheck(result, trigger, retryAfterSec) {
  const now = Date.now();
  meterChecks.push({ at: now, result, retryAfterSec: retryAfterSec == null ? null : retryAfterSec, trigger: trigger || 'poll' });
  while (meterChecks.length && (meterChecks.length > METER_CHECKS_MAX || now - meterChecks[0].at > METER_CHECKS_WINDOW_MS)) meterChecks.shift();
}
function noteMeterLimitHeaders(h) {
  if (h && Object.keys(h).length) meterLimitHeaders = { at: Date.now(), headers: h };
}
function meterChecksForPayload(now) {
  const count = (since) => {
    const c = { total: 0, ok: 0, limited: 0, other: 0 };
    for (const k of meterChecks) {
      if (k.at < since) continue;
      c.total++;
      if (k.result === 'ok') c.ok++; else if (k.result === 'limited') c.limited++; else c.other++;
    }
    return c;
  };
  return {
    lastHour: count(now - 3600 * 1000),
    day: count(now - METER_CHECKS_WINDOW_MS),
    since: meterChecks.length ? meterChecks[0].at : null,
    trackedSince: SERVER_START, // the journal is in memory: it starts with this server
    recent: meterChecks.slice(-12).reverse(),
    cadenceMs: { dashboard: METERS_OK_MS, background: BACKGROUND_METERS_MS, withStatusLine: METERS_OBS_MS },
    limitHeaders: meterLimitHeaders,
  };
}

// One reading from a Claude Code status line → meterObs. Returns true if used.
function sameMeterWindow(a, b) {
  return a == null || b == null || Math.abs(a - b) <= METER_WINDOW_SLACK_MS;
}
// What one status-line POST is, from its optional {sid, api} tags (see the
// section comment): 'new' (api moved: Anthropic just answered that session),
// 'redraw' (api unchanged), 'first' (a session not seen before) or 'legacy'
// (no tags: an older status line). One counter covers both windows of a POST,
// so this runs once per POST, before the per-window notes.
function meterObservationKind(body) {
  const sid = body && body.sid, api = body && body.api;
  if (typeof sid !== 'string' || !/^[0-9a-f]{16}$/.test(sid) || typeof api !== 'number' || !isFinite(api) || api < 0) return 'legacy';
  const had = meterObsApi.has(sid), last = meterObsApi.get(sid);
  meterObsApi.delete(sid); // re-insert = most recently used last
  meterObsApi.set(sid, api);
  while (meterObsApi.size > METER_OBS_API_MAX) meterObsApi.delete(meterObsApi.keys().next().value);
  return !had ? 'first' : last !== api ? 'new' : 'redraw';
}
function noteMeterObservation(key, raw, now, kind) {
  if (!raw || typeof raw !== 'object') return false;
  const pct = Number(raw.used_percentage);
  if (!isFinite(pct) || pct < 0 || pct > 1000) return false;
  let resetsAt = null;
  const r = Number(raw.resets_at);
  if (isFinite(r) && r > 0) {
    const ms = r < 1e12 ? r * 1000 : r;
    // A sane window end: not long past, at most a little over a week ahead.
    if (ms > now - 3600 * 1000 && ms < now + 8 * 24 * 3600 * 1000) resetsAt = ms;
  }
  if (resetsAt != null && resetsAt <= now) return false; // that window already rolled over
  const cur = meterObs[key];
  const p = Math.min(100, pct);
  const isNew = kind === 'new';
  if (cur && cur.resetsAt != null && resetsAt != null && resetsAt < cur.resetsAt - METER_WINDOW_SLACK_MS) return false; // an older window
  if (cur && sameMeterWindow(cur.resetsAt, resetsAt) && !(cur.resetsAt != null && cur.resetsAt <= now)) {
    const rs = resetsAt != null ? resetsAt : cur.resetsAt;
    if (isNew) {
      // Straight from Anthropic's newest reply: it IS the window now, lower or not.
      meterObs[key] = { pct: p, resetsAt: rs, at: now, readAt: now, genuine: true };
    } else if (cur.genuine) {
      // A redraw never moves a reading we already took; a first-seen session
      // or an untagged status line may only raise it (it can't prove a drop).
      meterObs[key] = kind !== 'redraw' && p > cur.pct
        ? { pct: p, resetsAt: rs, at: now, readAt: now, genuine: true }
        : { ...cur, at: now };
    } else if (now - cur.at < METER_OBS_FRESH_MS) {
      meterObs[key] = { pct: Math.max(cur.pct, p), resetsAt: rs, at: now, readAt: p > cur.pct ? now : cur.readAt, genuine: false };
    } else {
      meterObs[key] = { pct: p, resetsAt, at: now, readAt: now, genuine: false };
    }
  } else {
    meterObs[key] = { pct: p, resetsAt, at: now, readAt: now, genuine: isNew };
  }
  return true;
}
// Every status-line window this account HAS is fresh → the endpoint is only
// needed for the rest. A verified Ultra account has no 5-hour limit: Claude
// Code never sends rate_limits.five_hour and the usage endpoint has no
// five_hour bucket (metersState.noFiveHour), so the weekly reading is enough.
// A Pro/Max status line that briefly lacks five_hour (Claude Code drops a
// window once its resets_at passes, until the next reply) is not that case.
function meterObsFresh(now) {
  const fresh = (o) => !!(o && now - o.at < METER_OBS_FRESH_MS);
  if (!fresh(meterObs.seven_day)) return false;
  return fresh(meterObs.five_hour) || metersState.noFiveHour === true;
}
// Fetched buckets + status-line readings (fresh objects; metersState untouched).
// fetchedAt = when `buckets` came from the endpoint: the newer of the fetch and
// the moment a reading's value was REPORTED (readAt, not a later redraw) wins.
function mergeMeterObservations(buckets, now, fetchedAt) {
  const out = buckets.map((b) => ({ ...b }));
  for (const key of ['five_hour', 'seven_day']) {
    const o = meterObs[key];
    if (!o || (o.resetsAt != null && o.resetsAt <= now)) continue;
    const readAt = o.readAt != null ? o.readAt : o.at;
    if (fetchedAt && fetchedAt > readAt) continue; // the endpoint answered after this reading
    const i = out.findIndex((b) => b.key === key || (key === 'seven_day' && b.key === 'seven_day_overall'));
    if (i < 0) {
      out.push({ key, label: METER_LABELS[key], pct: o.pct, resetsAt: o.resetsAt, source: 'statusline', observedAt: readAt });
      continue;
    }
    const b = out[i];
    if (b.resetsAt != null && o.resetsAt != null && o.resetsAt < b.resetsAt - METER_WINDOW_SLACK_MS) continue; // older window
    const newerWindow = b.resetsAt != null && o.resetsAt != null && o.resetsAt > b.resetsAt + METER_WINDOW_SLACK_MS;
    const rolled = b.resetsAt != null && b.resetsAt <= now;
    // A fetch long before this reading doesn't hold it up (an early reset).
    const outdated = !fetchedAt || readAt - fetchedAt > METER_OBS_FRESH_MS;
    // A new reading (Anthropic answered a session after this fetch) is the
    // newest word on the window, a refill included.
    const newer = o.genuine === true;
    if (newerWindow || rolled || outdated || newer || o.pct >= b.pct) {
      out[i] = { ...b, pct: newerWindow || rolled || outdated || newer ? o.pct : Math.max(b.pct, o.pct),
        resetsAt: o.resetsAt != null ? o.resetsAt : b.resetsAt, source: 'statusline', observedAt: readAt };
    }
  }
  const rank = (k) => (k === 'five_hour' ? 0 : k === 'seven_day' || k === 'seven_day_overall' ? 1 : 2);
  out.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
  return out;
}
// freshKeys (additive) = the windows whose readings are fresh right now, so the
// dashboard names only those ("Weekly live from Claude Code" on an account
// with no 5-hour window).
function meterObservedForPayload(now) {
  const keys = Object.keys(meterObs).filter((k) => meterObs[k] && !(meterObs[k].resetsAt != null && meterObs[k].resetsAt <= now));
  if (!keys.length) return null;
  return {
    at: Math.max(...keys.map((k) => meterObs[k].at)),
    keys,
    fresh: meterObsFresh(now),
    freshKeys: keys.filter((k) => now - meterObs[k].at < METER_OBS_FRESH_MS),
  };
}
// No 5-hour window on this account right now (verified Ultra): the last good
// fetch said so (metersState.noFiveHour) and nothing since shows one — a fresh
// status-line five_hour reading (an unverified Ultra account's temporary
// limit) or a five_hour row wins. Needs a last-good reading to stand on.
function noFiveHourLimit(merged) {
  if (!metersEnabled() || metersState.noFiveHour !== true || metersState.lastGoodAt == null) return false;
  return !(merged || metersState.buckets || []).some((b) => b.key === 'five_hour');
}

// Other pollers on this machine (hints only, read-only, refreshed at most every
// 5 minutes and only after Anthropic has rate-limited a check): a Claude Code
// status line that isn't Nightglass's (many status-line tools call the same
// endpoint) and a running OpenUsage tray (the companion Nightglass used to
// launch; it polls the endpoint itself).
let meterHints = { at: 0, statusLine: null, otherApps: [], checking: false };
// When the last POST /api/meters/observe arrived (any session): a Nightglass
// status line forwarded something, so it is the status line (2.7.5).
let meterObsPostAt = 0;
const METER_OBS_POST_HINT_MS = 24 * 3600 * 1000;
function statusLineToolName(command) {
  if (typeof command !== 'string' || !command.trim() || command.includes('--statusline')) return null;
  const toks = command.trim().split(/\s+/).map((t) => t.replace(/^["']+|["']+$/g, ''));
  let i = 0;
  while (i < toks.length && (toks[i] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i]))) i++;
  const runner = /^(npx|bunx|pnpx|pnpm|yarn|bun|x|dlx|exec|node|deno|python3?|py|uv|uvx|run|sh|bash|zsh|cmd|powershell|pwsh|start)$/i;
  const base = (t) => String(t).split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '');
  while (i < toks.length - 1 && (runner.test(base(toks[i])) || /^[-/][\w-]+$/.test(toks[i]))) i++;
  const name = base(toks[i] || toks[0]).replace(/\.(ps1|sh|js|mjs|cjs|py|ts)$/i, '').replace(/@[^@]*$/, '')
    .replace(CONTROL_CHARS, '').slice(0, 40);
  return name || null;
}
// The script a status-line command runs (`bash ~/.claude/statusline-command.sh`,
// `node C:\\…\\line.js`, a bare `~/bin/line.sh`): the first token after env /
// NAME=value assignments, runners and their flags. '' when there is none.
function statusLineScriptToken(command) {
  const toks = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(command || ''))) && toks.length < 16) toks.push(m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]);
  let i = 0;
  while (i < toks.length && (toks[i] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i]))) i++;
  const runner = /^(node|deno|bun|python3?|py|sh|bash|zsh|dash|ksh|fish|pwsh|powershell)$/i;
  const base = (t) => String(t).split(/[\\/]/).pop().replace(/\.exe$/i, '');
  while (i < toks.length - 1 && (runner.test(base(toks[i])) || /^-{1,2}[A-Za-z][\w-]*$/.test(toks[i]))) i++;
  return toks[i] || '';
}
// Does the status line's script forward to our own --statusline (a wrapper
// that pipes Claude Code's stdin to `nightglass.exe --statusline` — or an older
// `burnglass.exe` / `pulse.exe` — and then
// prints something else)? Then it is not "another tool polling the endpoint".
// READ-ONLY, only a regular file under the user's profile, ≤ 64 KB; the
// content is matched here and never logged, stored or sent anywhere.
const STATUSLINE_SCRIPT_MAX = 64 * 1024;
// An exe-like mention only, never the word in prose: a path ending in the name
// (…/nightglass.exe, ~/burnglass-linux), a bare name with a suffix (pulse.exe,
// nightglass.cmd), or a bare name run with --statusline (on PATH). Every exe
// base name we ever shipped counts (EXE_BASES: nightglass, burnglass, pulse).
const OUR_EXE_NAMES = '(?:' + EXE_BASES.join('|') + ')';
const OUR_EXE_IN_SCRIPT = new RegExp([
  /[\\/]/.source + OUR_EXE_NAMES + /(?:-linux|-macos)?(?:\.exe|\.cmd|\.sh)?(?=$|[\s"';|&)])/.source,
  /(?:^|[\s"'=(|])/.source + OUR_EXE_NAMES + /(?:-linux|-macos|\.exe|\.cmd|\.sh)(?=$|[\s"';|&)])/.source,
  /(?:^|[\s"'=(|])/.source + OUR_EXE_NAMES + /["']?[ \t]+--statusline/.source,
].join('|'), 'im');
function statusLineForwardsToUs(command, opts) {
  const o = opts || {};
  const home = o.home || os.homedir();
  const platform = o.platform || process.platform;
  let t = statusLineScriptToken(command);
  if (!t) return false;
  if (isTildePath(t)) t = path.join(home, t.slice(1));
  else if (platform === 'win32') {
    const m = /^\/(?:cygdrive\/)?([a-zA-Z])(?:\/(.*))?$/.exec(t); // Git Bash spelling of C:\…
    if (m) t = m[1].toUpperCase() + ':\\' + (m[2] || '').replace(/\//g, '\\');
  }
  if (!path.isAbsolute(t)) return false;
  try {
    const real = fs.realpathSync(t);
    let homeReal = home;
    try { homeReal = fs.realpathSync(home); } catch (_) {}
    const rel = path.relative(homeReal, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > STATUSLINE_SCRIPT_MAX) return false;
    const text = fs.readFileSync(real, 'utf8');
    return text.includes('--statusline') && OUR_EXE_IN_SCRIPT.test(text);
  } catch (_) { return false; }
}
function refreshMeterHints() {
  const now = Date.now();
  if (meterHints.checking || now - meterHints.at < 5 * 60 * 1000) return;
  meterHints.checking = true;
  let statusLine = null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(claudeDir(), 'settings.json'), 'utf8'));
    if (j && j.statusLine && typeof j.statusLine === 'object') {
      statusLine = statusLineToolName(j.statusLine.command);
      // A wrapper script around our own --statusline is not a culprit.
      if (statusLine && statusLineForwardsToUs(j.statusLine.command)) statusLine = null;
    }
  } catch (_) { /* no settings — nothing to say */ }
  const done = (apps) => { meterHints = { at: Date.now(), statusLine, otherApps: apps, checking: false }; };
  if (process.platform === 'win32') {
    return imagesRunning(['OpenUsageTray.exe', 'OpenUsage.exe'], (on) => done(on ? ['OpenUsage'] : []));
  }
  if (process.platform === 'darwin') {
    try {
      return require('child_process').execFile('/bin/ps', ['-A', '-o', 'comm='], { maxBuffer: 4 * 1024 * 1024 },
        (err, out) => done(!err && /(^|\/)OpenUsage(\.app)?(\/|$)/m.test(String(out || '')) ? ['OpenUsage'] : []));
    } catch (_) { /* fall through */ }
  }
  done([]);
}
function meterHintsForPayload() {
  const limited = metersState.status === 'rate-limited' || meterChecks.some((k) => k.result === 'limited');
  if (!limited) return null;
  refreshMeterHints(); // async; the next payload carries the result
  if (!meterHints.at) return null;
  // Readings arrived from a Nightglass status line in the last day: whatever
  // the command looks like, it is ours — never named as another poller.
  const ours = meterObsPostAt && Date.now() - meterObsPostAt < METER_OBS_POST_HINT_MS;
  return { statusLine: ours ? null : meterHints.statusLine, otherApps: meterHints.otherApps, checkedAt: meterHints.at };
}

// "in ~Nm" / "now" for a 429 retry. The payload builders re-render the
// rate-limit message from nextAttemptAt on every build, so the dashboard counts
// down instead of repeating the wait computed when the 429 arrived.
function retryInText(waitMs) {
  return waitMs > 30000 ? 'in ~' + Math.max(1, Math.round(waitMs / 60000)) + 'm' : 'now';
}
function metersRateLimitMessage(waitMs) {
  // The limit is per ACCOUNT: Claude Code itself and every tool signed in to
  // the same Claude login count against it (the dashboard's "Why?" shows how
  // often Nightglass asked and what else may be asking).
  return 'Anthropic rate-limited the usage check (HTTP 429) — retrying ' + retryInText(waitMs) +
    '. The limit is per account: Claude Code and other tools signed in to it count too.';
}
function codexUsageRateLimitMessage(waitMs) {
  return 'ChatGPT rate-limited the usage check (HTTP 429) — retrying ' + retryInText(waitMs) + '.';
}

// ---- Last good reading across restarts ---------------------------------------
// <home>/meters-cache.json carries the last GOOD snapshot (and an active 429
// backoff) over a restart or an update relaunch. Without it the new process
// started blank and asked the endpoint at once — moments after the old
// process had, while Claude Code polls the same endpoint — and the 429 that
// earned left the card empty for up to an hour.
//   - Contents: {v:1, fetchedAt, buckets:[{key,label,pct,resetsAt}]} plus
//     {nextAttemptAt, streak} while a 429 backoff is active. Percentages,
//     labels and times only — never the token or anything derived from it.
//   - Written (tmp + rename, 0600 on POSIX) only while accountMeters is on,
//     and only by the process that owns the port (restoreMetersCache, from
//     the listen callback — a short-lived --summary never writes it);
//     deleted when the user turns the meters off.
//   - Restored buckets are the same last-good data an in-memory error keeps:
//     lastGoodAt/fetchedAt carry their real age, windows whose resetsAt has
//     passed are dropped, and they are NOT fed to recordMeterSamples (a
//     replayed reading would bend the projection slope).
// 2.7: the file names the Claude account (accounts.json key) it belongs to; a
// different login at the next start does not restore it (a cache written
// before 2.7 carries no account and is restored as before).
const METERS_CACHE_FILE = 'meters-cache.json';
const METERS_CACHE_MAX_AGE_MS = 12 * 3600e3; // older than this is not "last good", it's history
const METERS_CACHE_MAX_BYTES = 256 * 1024;
const METERS_CACHE_MAX_BUCKETS = 64;
const HAS_CONTROL = /[\x00-\x1f\x7f-\x9f]/; // no /g: .test() must not carry lastIndex
let metersCacheOwner = false;
let metersCacheWarned = false;

function metersCachePath() {
  const home = appHome();
  // Hard rule 3(b): nothing under ~/.pulse is ever deleted, and this file is
  // deleted when the meters go off — so a run whose home IS the legacy folder
  // (a degraded migration, a pin or link onto it) keeps the reading in memory
  // only, as before.
  if (sameEntry(home, legacyHomePath())) return null;
  return path.join(home, METERS_CACHE_FILE);
}

function removeMetersCache() {
  if (!metersCacheOwner) return;
  const f = metersCachePath();
  if (!f) return;
  try { fs.unlinkSync(f); console.log('[nightglass] account meters off — removed ' + homeLabel(METERS_CACHE_FILE)); } catch (_) { /* none */ }
}

function persistMetersCache(unowned) {
  if (!metersCacheOwner || !metersEnabled()) return;
  const f = metersCachePath();
  if (!f) return;
  const now = Date.now();
  const throttled = metersState.status === 'rate-limited' && metersState.nextAttemptAt > now;
  const good = metersState.lastGoodAt != null;
  const ml = metersLoginLatch;
  const latched = !!ml && (ml.sig ? true : ml.until > now);
  if (!good && !throttled && !latched) { // e.g. a cleared backoff with no reading yet: nothing to carry over
    try { fs.unlinkSync(f); } catch (_) {}
    return;
  }
  const snap = {
    v: 1,
    fetchedAt: good ? metersState.lastGoodAt : null,
    buckets: good ? (metersState.buckets || []).map((b) => ({ key: b.key, label: b.label, pct: b.pct, resetsAt: b.resetsAt })) : [],
  };
  if (throttled) { snap.nextAttemptAt = metersState.nextAttemptAt; snap.streak = meters429Streak; }
  // Additive (2.7.5): the login-rejection latch — the rejected credentials
  // file's mtime + size (never its content), or a Keychain backoff's end. A
  // restart with the SAME file stays quiet; one after a refresh asks again.
  if (latched) {
    if (ml.sig) {
      const [mt, sz] = ml.sig.split(':');
      snap.expiredCreds = { mtime: Number(mt), size: Number(sz), code: ml.code };
    } else {
      snap.expiredCreds = { until: ml.until, streak: ml.streak, code: ml.code, kind: ml.kind };
      // A backoff on a file token: which file it was, so a restart after a
      // refresh asks at once.
      if (ml.fileSig) {
        const [mt, sz] = ml.fileSig.split(':');
        snap.expiredCreds.mtime = Number(mt); snap.expiredCreds.size = Number(sz);
      }
    }
  }
  // The good fetch's "no 5-hour window" verdict (a verified Ultra account):
  // a restart can't re-derive it, the restore drops rolled rows.
  if (good && metersState.noFiveHour) snap.noFiveHour = true;
  // Additive (2.7): which Claude account (the opaque accounts.json key, never
  // anything from the token) the reading belongs to, so a restart after a
  // /login never shows it as the new account's. Older readers ignore it.
  // A pending identity does not change the owner: pending means the
  // credentials did NOT move, so the token behind the reading is still the
  // current account's. When the credentials moved while the fetch ran
  // (`unowned`), the reading has no known owner: '-' (never restored while
  // account tracking is on).
  if (unowned) snap.account = '-';
  else if (accountsState.current) snap.account = accountsState.current;
  // Per-process temp name: an old process finishing a fetch while its
  // successor starts must not interleave into one temp file.
  const tmp = f + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(snap), { mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    if (!metersCacheWarned) {
      metersCacheWarned = true;
      console.warn('[nightglass] account meters: could not save ' + homeLabel(METERS_CACHE_FILE) + ' (' + e.message +
        ') — the last reading will not survive a restart');
    }
  }
}

// One bucket from the file, re-validated (it is only data on disk).
function cachedMeterBucket(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const key = b.key;
  if (typeof key !== 'string' || !key || key.length > 160 || HAS_CONTROL.test(key) || METER_KEY_RESERVED.has(key)
      || METER_NON_WINDOW_KEYS.has(key)) return null;
  if (typeof b.pct !== 'number' || !isFinite(b.pct)) return null;
  let resetsAt = null;
  if (b.resetsAt != null) {
    if (typeof b.resetsAt !== 'number' || !isFinite(b.resetsAt) || b.resetsAt <= 0) return null;
    resetsAt = b.resetsAt;
  }
  // Known keys take today's label; others keep the one they were fetched with.
  let label = meterLabelFor(key);
  if (!label) {
    label = typeof b.label === 'string' && b.label.length <= 200 && !HAS_CONTROL.test(b.label) && /^Claude · /.test(b.label)
      ? b.label : 'Claude · ' + key.replace(/_/g, ' ');
  }
  if (typeof label !== 'string') return null;
  return { key, label, pct: Math.max(0, Math.min(100, b.pct)), resetsAt };
}

// Startup (listen callback, after the home migration): load the last good
// snapshot + any live backoff, or remove the file when the meters are off.
function restoreMetersCache() {
  metersCacheOwner = true;
  restoreRenewState(); // the login renewal's tried logins + caps (3.0.1)
  if (!metersEnabled()) { removeMetersCache(); return; }
  const f = metersCachePath();
  if (!f) return;
  let raw;
  try {
    const st = fs.statSync(f);
    if (!st.isFile()) return;
    if (st.size > METERS_CACHE_MAX_BYTES) throw new Error('too large');
    raw = fs.readFileSync(f, 'utf8');
  } catch (e) {
    if (e && e.code !== 'ENOENT') console.warn('[nightglass] account meters: ignoring ' + homeLabel(METERS_CACHE_FILE) + ' (' + e.message + ')');
    return;
  }
  let j = null;
  try { j = JSON.parse(raw); } catch (_) {}
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1) {
    console.warn('[nightglass] account meters: ignoring an unrecognised ' + homeLabel(METERS_CACHE_FILE));
    return;
  }
  const now = Date.now();
  // Another Claude account is signed in now than the one this reading (and
  // its backoff) belongs to: it stays that account's (accounts.json keeps its
  // snapshot) and is not shown as this one's.
  // Signed out counts too (current null after the first observation), and a
  // reading tagged with no known owner ('-') is never shown as anyone's. An
  // untagged file is a pre-2.7 cache and is restored as before.
  const cacheAcct = typeof j.account === 'string' && ACCOUNT_KEY_RE.test(j.account) ? j.account : null;
  const foreign = j.account !== undefined && (cacheAcct
    ? (accountsState.started || accountsState.current) && cacheAcct !== accountsState.current
    : accountTrackingEnabled());
  if (foreign) {
    // Its 429 backoff stays that account's, so switching back to it later
    // does not ask again inside Anthropic's backoff.
    const na0 = j.nextAttemptAt;
    const r = cacheAcct && accountsState.accounts[cacheAcct];
    if (r && typeof na0 === 'number' && isFinite(na0) && na0 > now) {
      if (!r.meters) r.meters = { fetchedAt: now, buckets: [], noFiveHour: false };
      r.meters.backoffUntil = Math.min(na0, now + METERS_429_MAX_MS);
      r.meters.streak = Number.isInteger(j.streak) && j.streak > 0 ? Math.min(j.streak, 16) : 1;
      accountsState.dirty = true;
      persistAccounts(true);
    }
    console.log('[nightglass] account meters: the saved reading belongs to ' +
      (cacheAcct ? 'another Claude account' : 'no known Claude account') + ' — waiting for this login\'s first check');
    return;
  }

  // The snapshot: recent enough to still be "last good", windows still open.
  let buckets = null, fetchedAt = null, rolled = 0;
  const fa = j.fetchedAt;
  if (typeof fa === 'number' && isFinite(fa) && fa > 0 && fa <= now + 60e3 &&
      now - fa <= METERS_CACHE_MAX_AGE_MS && Array.isArray(j.buckets)) {
    const seen = new Set();
    buckets = [];
    for (const rb of j.buckets.slice(0, METERS_CACHE_MAX_BUCKETS)) {
      const b = cachedMeterBucket(rb);
      if (!b || seen.has(b.key)) continue;
      seen.add(b.key);
      // The window rolled since: its old value says nothing about the new one.
      if (b.resetsAt != null && b.resetsAt <= now) { rolled++; continue; }
      buckets.push(b);
    }
    fetchedAt = Math.min(fa, now);
    if (!buckets.length && rolled) buckets = null; // every window rolled — nothing left to show
  }

  // The backoff: honored while still in the future (capped like a live one).
  // A streak whose backoff ended within the last cap window carries on, so
  // the next 429 keeps doubling instead of starting over.
  const na = j.nextAttemptAt;
  const hasBackoff = typeof na === 'number' && isFinite(na);
  if (hasBackoff && na > now - METERS_429_MAX_MS) {
    meters429Streak = Number.isInteger(j.streak) && j.streak > 0 ? Math.min(j.streak, 16) : 1;
  }
  const throttled = hasBackoff && na > now;

  // The login-rejection latch (additive, 2.7.5): still held only while the
  // credentials file is the one that was rejected (a Keychain backoff: until
  // its end). A refreshed file means "ask again" — nothing is restored for it.
  let latch = null, credsMoved = false;
  const ec = j.expiredCreds;
  if (ec && typeof ec === 'object' && !Array.isArray(ec)) {
    const code = ec.code === 403 ? 403 : 401;
    const sig = typeof ec.mtime === 'number' && isFinite(ec.mtime) && ec.mtime > 0 && Number.isInteger(ec.size) && ec.size >= 0
      ? ec.mtime + ':' + ec.size : null;
    const cur = claudeCredsSig();
    if (ec.until == null) { // the hard latch: held while the rejected file is unchanged
      if (sig && cur === sig) latch = { kind: 'file', sig, fileSig: sig, code, at: now, until: null, streak: 1 };
      else if (sig) credsMoved = true;
    } else if (typeof ec.until === 'number' && isFinite(ec.until) && ec.until > now) { // a backoff
      if (sig && cur !== sig) credsMoved = true;
      else {
        const streak = Number.isInteger(ec.streak) && ec.streak > 0 ? Math.min(ec.streak, 16) : 1;
        latch = { kind: ec.kind === 'keychain' || !sig ? 'keychain' : 'valid', sig: null, fileSig: sig || cur, code, at: now,
          until: Math.min(ec.until, now + LOGIN_LATCH_MAX_MS), streak };
      }
    }
  }
  if (credsMoved) console.log('[nightglass] account meters: the Claude Code login changed since it was rejected — checking again');
  if (!buckets && !throttled && !latch) return;

  if (buckets) {
    metersState.buckets = buckets;
    metersState.fetchedAt = fetchedAt;
    metersState.lastGoodAt = fetchedAt;
    metersState.noFiveHour = j.noFiveHour === true; // strictly a boolean true; anything else = has / unknown
    metersState.status = 'ok';
    metersState.error = buckets.length ? null : 'no usage buckets in response';
    // Next check at the normal cadence from when the reading was taken — or
    // right away when a window rolled (its new value is unknown).
    metersState.nextAttemptAt = rolled ? 0 : fetchedAt + METERS_OK_MS;
  }
  if (throttled) {
    const at = Math.min(na, now + METERS_429_MAX_MS);
    metersState.nextAttemptAt = at;
    metersState.status = 'rate-limited';
    metersState.error = metersRateLimitMessage(at - now);
  } else if (latch) {
    metersLoginLatch = latch;
    metersState.status = 'expired';
    // Opt-in login renewal (3.0.1): a latch restored at start-up counts as a
    // rejected check. Shortly after the start, so the server is up first.
    const t = setTimeout(() => maybeRenewClaudeLogin('startup'), 500);
    if (t.unref) t.unref();
    metersState.error = metersLoginRejectedMessage(latch, now);
    metersState.nextAttemptAt = latch.sig ? 0 : latch.until;
  }
  const parts = [];
  if (buckets) {
    parts.push(`restored ${buckets.length} bucket(s) from ${Math.max(0, Math.round((now - fetchedAt) / 60000))}m ago` +
      (rolled ? ` (${rolled} rolled-over window(s) dropped)` : ''));
  }
  if (throttled) parts.push('still rate-limited — next check in ~' + Math.max(1, Math.round((metersState.nextAttemptAt - now) / 60000)) + 'm');
  else if (latch) parts.push(latch.sig ? 'the saved login is still the rejected one — waiting for Claude Code to refresh it'
    : 'the ' + (latch.kind === 'valid' ? 'saved' : 'Keychain') + ' login was rejected — next check in ~' +
      Math.max(1, Math.round((latch.until - now) / 60000)) + 'm');
  else if (metersState.nextAttemptAt > now) parts.push('next check in ~' + Math.max(1, Math.round((metersState.nextAttemptAt - now) / 1000)) + 's');
  console.log('[nightglass] account meters: ' + parts.join('; '));
}

// The freshest official five-hour bucket, if usable: its resets_at is an
// absolute timestamp, so even a snapshot fetched a while ago (or during a
// rate-limit backoff) keeps telling the exact true reset time.
function officialFiveHourBucket() {
  if (!metersEnabled()) return null;
  const b = (metersState.buckets || []).find((x) => x.key === 'five_hour');
  return b && b.resetsAt ? b : null;
}

// ---------------------------------------------------------------------------
// CLAUDE LOGIN RENEWAL (3.0.1, opt-in `claudeLoginRenew: true`)
// The saved Claude Code login expires; Claude Code renews it itself the next
// time one of ITS sessions talks to Claude, but the Claude desktop app's Code
// tab keeps its own login and does not rewrite ~/.claude/.credentials.json, so
// the account meters can sit on a rejected login for days. Nightglass never
// refreshes a token itself (refresh tokens rotate: a refresh behind Claude
// Code's back would sign ITS sessions out) and never writes ~/.claude. With
// this switch on it asks CLAUDE CODE to renew its own login instead, by
// running Claude Code's own CLI — once per rejected login, never proactively:
//   A. `claude auth status` (no model call). Renewed = the credentials file's
//      mtime + size changed (stat only, never read here); one meters check.
//   B. only if A did not renew it: one tiny print-mode request on Haiku
//      (`-p "Reply with the single word OK." --model haiku --max-turns 1` +
//      the minimal-mode flags the installed CLI lists in --help), then one
//      meters check. Still rejected → failed: the refresh token itself is
//      probably dead and only a sign-in (`claude`, /login) helps.
// Nightglass makes no network call of its own here: the CLI's requests are
// Claude Code's. The output of `auth status` and of the request is never read
// (auth status prints the account's email) — only the exit code; the one
// output read is `claude --help`, scanned in memory for flag names only.
// Port owner only, one run at a time, ≤ 6 runs (≤ 4 of them reaching step B)
// per rolling 24 h, never while the meters are rate-limited. The tried logins
// and the run times survive a restart (<home>/claude-renew.json).
const RENEW_STATUS_MS = parseInt(envv('CLAUDE_RENEW_STATUS_MS'), 10) || 60 * 1000; // test hook
const RENEW_REQUEST_MS = 120 * 1000;
const RENEW_HELP_MS = 15 * 1000;
const RENEW_MAX_RUNS = 6;
const RENEW_MAX_REQUESTS = 4;
const RENEW_WINDOW_MS = 24 * 3600 * 1000;
const RENEW_PROMPT = 'Reply with the single word OK.';
// Optional flags that keep step B minimal, passed only when `claude --help`
// lists them (never guessed): no MCP servers, no saved session (so the
// request is not a transcript Nightglass would count), no skills / commands,
// no user customizations (hooks, plugins, CLAUDE.md — auth works normally).
const RENEW_OPTIONAL_FLAGS = ['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--safe-mode'];
// Not passed to the CLI: Claude Code reads the first three to tell it runs
// INSIDE another Claude Code session (the renewal is a session of its own);
// the rest would make it authenticate or route with something OTHER than the
// saved claude.ai login — an API key or token (a billed API request that
// renews nothing), a proxy / partner cloud (Z.ai, DeepSeek, Kimi, Bedrock,
// Vertex, Foundry) or a remapped model. The renewal exists only to exercise
// the saved login. (A settings.json `apiKeyHelper` or `env` block can still
// redirect it — that is the user's own Claude Code configuration.)
const RENEW_ENV_DROP = new Set(['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']);
const RENEW_ENV_DROP_PREFIX = /^ANTHROPIC_DEFAULT_[A-Z0-9_]*_MODEL$/;
const RENEW_STATE_FILE = 'claude-renew.json';

const renewState = {
  status: 'idle',   // idle | running | renewed | failed | unavailable (off = the switch)
  at: null,         // when the status last changed
  method: null,     // 'auth-status' | 'request' | null — the step that renewed / ran last
  cli: null,        // the CLI's file name (basename only)
  error: null,      // short text, never CLI output
  running: false,
  gen: 0,           // bumped by every disable / reset: a stale run's callbacks stop
  child: null,
  live: new Set(),  // CLI children not yet closed (a killed one may still be ending)
  want: null,       // a run asked for while a killed child was still ending
  runs: [],         // start times of full runs (rolling 24 h)
  requests: [],     // start times of step-B requests (rolling 24 h)
  tried: new Set(), // fingerprints a run was already made for (that did not renew)
  help: null,       // { key, flags: Set } — the last good --help scan
  stopped: false,   // /api/shutdown: this copy is exiting
};

function claudeRenewEnabled() { return readConfig().claudeLoginRenew === true; }
function renewPrune(now) {
  renewState.runs = renewState.runs.filter((t) => now - t < RENEW_WINDOW_MS);
  renewState.requests = renewState.requests.filter((t) => now - t < RENEW_WINDOW_MS);
}

// <home>/claude-renew.json = { v:1, tried:[fingerprint], runs:[ms], requests:[ms] }
// — the tried logins (credentials-file mtime:size strings or 'keychain', never
// anything from the file) and the run times, so a restart neither retries a
// login that already failed nor resets the daily caps. Port owner only; never
// under ~/.pulse (rule 3b: memory only then).
function renewStatePath() {
  const home = appHome();
  if (sameEntry(home, legacyHomePath())) return null;
  return path.join(home, RENEW_STATE_FILE);
}
function persistRenewState() {
  if (!metersCacheOwner || renewState.stopped) return;
  const f = renewStatePath();
  if (!f) return;
  renewPrune(Date.now());
  const snap = { v: 1, tried: [...renewState.tried], runs: renewState.runs, requests: renewState.requests };
  const tmp = f + '.' + process.pid + '.tmp';
  try {
    if (!snap.tried.length && !snap.runs.length && !snap.requests.length) { try { fs.unlinkSync(f); } catch (_) {} return; }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(snap), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    if (!renewState.saveWarned) {
      renewState.saveWarned = true;
      console.warn('[nightglass] Claude login renewal: could not save ' + homeLabel(RENEW_STATE_FILE) + ' (' + e.message + ')');
    }
  }
}
// Listen callback (via restoreMetersCache), before a restored latch can start a run.
function restoreRenewState() {
  const f = renewStatePath();
  if (!f) return;
  let j = null;
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > 64 * 1024) throw new Error('not a small file');
    j = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    if (e && e.code !== 'ENOENT') console.warn('[nightglass] Claude login renewal: ignoring ' + homeLabel(RENEW_STATE_FILE));
    return;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1) return;
  const now = Date.now();
  const times = (a) => (Array.isArray(a) ? a.filter((t) => typeof t === 'number' && isFinite(t) && t <= now + 60e3 && now - t < RENEW_WINDOW_MS)
    .map((t) => Math.min(t, now)).slice(-32) : []);
  renewState.runs = times(j.runs);
  renewState.requests = times(j.requests);
  renewState.tried = new Set(Array.isArray(j.tried)
    ? j.tried.filter((s) => typeof s === 'string' && (s === 'keychain' || /^\d+(\.\d+)?:\d+$/.test(s))).slice(-32) : []);
}
// A meters check just succeeded: the login works, so the next rejection is a
// new one (the same file fingerprint included — a renewed token expires again
// hours later without the file changing), and an old failure is history.
function renewOnLoginOk() {
  if (renewState.tried.size) { renewState.tried.clear(); persistRenewState(); }
  if (!renewState.running && (renewState.status === 'failed' || renewState.status === 'unavailable')) {
    renewSet('idle', { method: null, error: null });
  }
}
function renewSet(status, extra) {
  renewState.status = status;
  renewState.at = Date.now();
  if (extra) Object.assign(renewState, extra);
}
// The login a run is made for: the credentials file's fingerprint, or the
// Keychain (no file to watch — one run until a reset).
function renewFingerprint() { return claudeCredsSig() || 'keychain'; }

// The CLI's working folder: a dedicated dir, so no project CLAUDE.md, settings
// or MCP config is picked up. → { dir, temp } (throws when unusable).
// Normally <home>/claude-renew (the home is the user's own folder); it must be
// a real directory, not a link. Never inside ~/.pulse (rule 3b): a run whose
// home IS the legacy folder gets a PRIVATE temp dir per spawn instead —
// mkdtemp (random name, 0700 on POSIX), removed again when the CLI ends — never
// a fixed name in a shared /tmp that another local user could pre-create with
// their own .claude/settings.json hooks.
function claudeRenewDir() {
  const home = appHome();
  if (sameEntry(home, legacyHomePath())) {
    return { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'burnglass-claude-renew-')), temp: true };
  }
  const dir = path.join(home, 'claude-renew');
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (_) { /* checked below */ }
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
  return { dir, temp: false };
}

// A .cmd / .bat shim can't be spawned without a shell on Windows (Node
// CVE-2024-27980: EINVAL). npm's global install only HAS such a shim, so it
// runs through %SystemRoot%\System32\cmd.exe /d /s /c with a command line
// built from the shim's path and CONSTANT arguments only — nothing the user,
// a file or a server supplies ever reaches it. The path is refused unless it
// is a plain drive path without the characters cmd.exe treats specially
// (% ! ^ & | < > ", control characters), so it can't expand or chain
// anything inside its quotes. claude.exe (the native installer) is always
// preferred and spawned directly.
const CMD_SAFE_PATH = /^[A-Za-z]:\\[^%!^&|<>"\x00-\x1f\x7f]*$/;
const CMD_CONST_ARG = /^[A-Za-z0-9 ._:=-]+$/;
function cliKindFor(p) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(p)) return CMD_SAFE_PATH.test(p) ? 'cmd' : null;
  return 'exe';
}
function isRunnableFile(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch (_) { return false; }
}
// → { kind: 'exe'|'cmd'|'test', path, name } or { error }.
function resolveClaudeCli() {
  // Test hook: a node script stands in for the CLI (`node <script> <args…>`).
  const test = envv('CLAUDE_CLI_TEST_SCRIPT');
  if (test) {
    let isFile = false;
    try { isFile = fs.statSync(test).isFile(); } catch (_) {}
    return isFile ? { kind: 'test', path: test, name: 'claude' } : { error: 'Claude Code CLI not found' };
  }
  const set = readConfig().claudeCliPath;
  if (typeof set === 'string' && set) {
    // Verbatim, and no fallback: an explicit path that is wrong is reported.
    if (!path.isAbsolute(set)) return { error: 'claudeCliPath must be an absolute path' };
    if (!isRunnableFile(set)) return { error: 'claudeCliPath: file not found' };
    const kind = cliKindFor(set);
    if (!kind) return { error: 'claudeCliPath: this .cmd path cannot be run safely' };
    return { kind, path: set, name: path.basename(set) };
  }
  const dirs = [];
  const add = (d) => {
    // Only absolute PATH entries: a relative one ("." or empty) would make the
    // lookup depend on the server's working folder.
    if (typeof d !== 'string' || !d || !path.isAbsolute(d)) return;
    const k = process.platform === 'win32' ? path.resolve(d).toLowerCase() : path.resolve(d);
    if (!dirs.some((x) => x.k === k)) dirs.push({ k, d });
  };
  for (const d of String(process.env.PATH || '').split(path.delimiter)) add(d.replace(/^"(.*)"$/, '$1'));
  add(path.join(os.homedir(), '.local', 'bin'));
  if (process.platform === 'win32') {
    if (process.env.USERPROFILE) add(path.join(process.env.USERPROFILE, '.local', 'bin'));
    if (process.env.APPDATA) add(path.join(process.env.APPDATA, 'npm'));
    for (const name of ['claude.exe', 'claude.cmd', 'claude.bat']) { // .exe anywhere beats a shim
      for (const { d } of dirs) {
        const p = path.join(d, name);
        if (!isRunnableFile(p)) continue;
        const kind = cliKindFor(p);
        if (kind) return { kind, path: p, name };
      }
    }
    return { error: 'Claude Code CLI not found' };
  }
  for (const { d } of dirs) {
    const p = path.join(d, 'claude');
    if (isRunnableFile(p)) return { kind: 'exe', path: p, name: 'claude' };
  }
  return { error: 'Claude Code CLI not found' };
}

function renewChildEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    const K = process.platform === 'win32' ? k.toUpperCase() : k;
    if (RENEW_ENV_DROP.has(K) || RENEW_ENV_DROP_PREFIX.test(K)) continue;
    env[k] = v;
  }
  // The CLI must renew the login Nightglass WATCHES: with Nightglass's own
  // CLAUDE_DIR override pointing somewhere other than the default ~/.claude,
  // that folder is Claude Code's CLAUDE_CONFIG_DIR. (Not for the default
  // folder: a CLAUDE_CONFIG_DIR makes Claude Code look for its global config
  // inside it instead of ~/.claude.json.)
  if (process.env.CLAUDE_DIR) {
    const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    if (norm(process.env.CLAUDE_DIR) !== norm(path.join(os.homedir(), '.claude'))) {
      for (const k of Object.keys(env)) if (k.toUpperCase() === 'CLAUDE_CONFIG_DIR') delete env[k];
      env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_DIR;
    }
  }
  return env;
}

// Spawn the CLI with `args` (constants only). stdout is discarded unless
// `wantOut` (the --help scan: kept in memory, ≤ 512 KB, never logged); stderr
// always. cb(code | null, errKind | null, out). A timed-out child is killed
// and cb waits (≤ 5 s) for it to end, so the next step never runs beside it.
function spawnClaudeCli(cli, args, timeoutMs, wantOut, cb) {
  cb = once(cb);
  let file, argv, extra = {};
  if (cli.kind === 'test') { file = process.execPath; argv = [cli.path, ...args]; }
  else if (cli.kind === 'cmd') {
    for (const a of args) if (!CMD_CONST_ARG.test(a)) return cb(null, 'EINVAL', '');
    const q = (a) => (/[ ]/.test(a) ? '"' + a + '"' : a);
    file = system32Exe('cmd.exe');
    argv = ['/d', '/s', '/c', '""' + cli.path + '" ' + args.map(q).join(' ') + '"'];
    extra = { windowsVerbatimArguments: true };
  } else { file = cli.path; argv = args; }
  let child, cwd;
  let out = '';
  try {
    cwd = claudeRenewDir();
  } catch (e) {
    return cb(null, 'workdir', '');
  }
  const dropCwd = () => { if (cwd.temp) { try { fs.rmSync(cwd.dir, { recursive: true, force: true }); } catch (_) {} } };
  try {
    child = require('child_process').spawn(file, argv, {
      cwd: cwd.dir, env: renewChildEnv(), shell: false, windowsHide: true,
      stdio: ['ignore', wantOut ? 'pipe' : 'ignore', 'ignore'], ...extra,
    });
  } catch (e) {
    dropCwd();
    return cb(null, (e && e.code) || 'spawn', '');
  }
  renewState.child = child;
  renewState.live.add(child);
  if (wantOut && child.stdout) {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { if (out.length < 512 * 1024) out += d; });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killRenewChild(child);
    const t2 = setTimeout(() => cb(null, 'timeout', ''), 5000);
    if (t2.unref) t2.unref();
  }, timeoutMs);
  if (timer.unref) timer.unref();
  const ended = () => {
    clearTimeout(timer);
    if (renewState.child === child) renewState.child = null;
    renewState.live.delete(child);
    dropCwd();
    // A run asked for while this (killed) child was still ending starts now.
    if (!renewState.live.size && renewState.want) {
      const why = renewState.want;
      renewState.want = null;
      setImmediate(() => maybeRenewClaudeLogin(why));
    }
  };
  child.on('error', (e) => { ended(); cb(null, timedOut ? 'timeout' : (e && e.code) || 'spawn', ''); });
  child.on('close', (code) => { ended(); cb(timedOut ? null : code, timedOut ? 'timeout' : null, timedOut ? '' : out); });
}
function killRenewChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    // The whole tree (cmd.exe → node, claude.exe → its helpers), ours only.
    try {
      require('child_process').execFile(system32Exe('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true }, () => {});
      return;
    } catch (_) { /* fall back */ }
  }
  try { child.kill('SIGKILL'); } catch (_) {}
}

// The optional flags the installed CLI lists in its --help (memo per file).
function claudeCliFlags(cli, cb) {
  let key = cli.kind + '|' + cli.path;
  try { const st = fs.statSync(cli.path); key += '|' + st.mtimeMs + ':' + st.size; } catch (_) {}
  if (renewState.help && renewState.help.key === key) return cb(renewState.help.flags);
  spawnClaudeCli(cli, ['--help'], RENEW_HELP_MS, true, (code, errKind, out) => {
    const flags = new Set();
    const good = code === 0 && typeof out === 'string' && out.trim().length > 0;
    if (good) {
      for (const f of RENEW_OPTIONAL_FLAGS) {
        if (new RegExp('(^|[\\s,])' + f.replace(/-/g, '\\-') + '(?![\\w-])', 'm').test(out)) flags.add(f);
      }
      // Memoized only when the scan worked: a slow cold start or an error must
      // not pin "no optional flags" on this CLI until it is updated.
      renewState.help = { key, flags };
    }
    cb(flags);
  });
}

// Wait until no meters check is in flight (a dashboard poll may have started
// one the moment the credentials file changed). ≤ 75 s: a check holds the
// flag for up to two 30 s Keychain lookups plus its 8 s request.
function whenMetersIdle(cb) {
  const until = Date.now() + 75000;
  const tick = () => {
    if (!metersInFlight || Date.now() > until) return cb();
    const t = setTimeout(tick, 200);
    if (t.unref) t.unref();
  };
  tick();
}
// One meters check after a step that may have renewed the login.
// cb(status): 'ok' | 'expired' (still rejected) | anything else = no verdict
// ('rate-limited', 'error', 'busy', …) — the regular cadence checks later.
function renewCheck(stepStart, gen, cb) {
  whenMetersIdle(() => {
    if (gen !== renewState.gen) return;
    if (metersInFlight) return cb('busy'); // never read a check that is still running as its answer
    const now = Date.now();
    const fresh = metersState.fetchedAt != null && metersState.fetchedAt >= stepStart;
    // A dashboard poll already checked the renewed login since the step began.
    if (fresh && !metersLoginLatch && metersState.status === 'ok') return cb('ok');
    // ...or found it still rejected (the latch is on the file as it is now).
    if (fresh && metersState.status === 'expired' && metersLoginLatched(now)) return cb('expired');
    // A 429 backoff is honoured: no request inside it.
    if (metersState.status === 'rate-limited' && (metersState.nextAttemptAt || 0) > now) return cb('rate-limited');
    clearMetersLoginLatch();
    credCache = { at: 0, cred: null, sig: null };
    metersState.nextAttemptAt = 0;
    refreshAccountMeters((st) => cb(st && st.status), 'renew');
  });
}

function renewAbort(status) {
  renewState.gen++;
  const c = renewState.child;
  renewState.child = null;
  renewState.running = false;
  if (c) killRenewChild(c);
  if (status) renewSet(status, { error: null });
}
// A deliberate fresh start (the switch, Recheck now, meters on/off): every
// login may be tried again. The daily caps stay.
function renewReset() {
  if (!renewState.tried.size) return;
  renewState.tried.clear();
  persistRenewState();
}
function renewMarkTried(fp) {
  renewState.tried.delete(fp); // re-added last = newest
  renewState.tried.add(fp);
  while (renewState.tried.size > 32) renewState.tried.delete(renewState.tried.values().next().value);
}

// Called whenever a Claude meters check ends with a rejected login (and after
// a start-up restored such a latch, and when the switch is turned on).
function maybeRenewClaudeLogin(why) {
  if (!metersCacheOwner || renewState.stopped || !metersEnabled() || !claudeRenewEnabled()) return false;
  if (renewState.running || !metersLoginLatch) return false;
  // A CLI that was stopped (switch off, a timeout) may still be ending: never
  // two at once — this run starts when it is gone.
  if (renewState.live.size) { renewState.want = why; return false; }
  const now = Date.now();
  if (metersState.status === 'rate-limited' && (metersState.nextAttemptAt || 0) > now) return false;
  const fp = renewFingerprint();
  if (renewState.tried.has(fp)) return false;
  renewPrune(now);
  if (renewState.runs.length >= RENEW_MAX_RUNS) {
    if (renewState.status !== 'failed' || renewState.method !== null) {
      renewSet('failed', { method: null, error: 'renewal limit reached (' + RENEW_MAX_RUNS + ' a day) — run `claude` in a terminal to sign in' });
    }
    return false;
  }
  const cli = resolveClaudeCli();
  renewMarkTried(fp);
  if (cli.error) {
    persistRenewState();
    renewSet('unavailable', { method: null, cli: null, error: cli.error });
    console.log('[nightglass] Claude login renewal: ' + cli.error);
    return false;
  }
  renewState.runs.push(now);
  persistRenewState();
  renewState.running = true;
  const gen = ++renewState.gen;
  renewSet('running', { method: 'auth-status', cli: cli.name, error: null });
  console.log('[nightglass] Claude login renewal (' + why + '): asking Claude Code to renew its login (' + cli.name + ' auth status)');
  const finish = (status, method, error) => {
    if (gen !== renewState.gen) return;
    renewState.running = false;
    renewSet(status, { method, error: error || null });
    console.log('[nightglass] Claude login renewal: ' + status + (error ? ' — ' + error : ''));
    // A run that did NOT renew: the login as it is now (the run's own
    // rejected checks latch on the maybe rewritten file) counts as tried too.
    // A renewed login is never marked: when ITS token expires hours later
    // (same file, no change) that is a new rejection and gets its own run
    // (the successful check already cleared the list — renewOnLoginOk).
    if (status === 'failed' || status === 'unavailable') renewMarkTried(renewFingerprint());
    persistRenewState();
  };
  // No verdict (the check after renewing was rate-limited, failed or still
  // running): not a failure and nothing marked tried — the credentials moved,
  // and the meters' regular cadence checks them (a rejection then starts a
  // new run for that login).
  const undecided = (method, st) => {
    if (gen !== renewState.gen) return;
    console.log('[nightglass] Claude login renewal: the check after renewing ended ' + (st || 'without an answer') +
      ' — the meters check again by themselves');
    finish('idle', method, null);
  };
  const exitText = (code, errKind) => (errKind ? errKind === 'timeout' ? 'timed out' : 'could not start (' + errKind + ')'
    : 'exited with code ' + code);
  const stepB = () => {
    if (gen !== renewState.gen) return;
    renewPrune(Date.now());
    if (renewState.requests.length >= RENEW_MAX_REQUESTS) {
      return finish('failed', 'auth-status', 'Claude Code did not renew its login, and the daily limit of ' + RENEW_MAX_REQUESTS +
        ' renewal requests is used up — run `claude` in a terminal to sign in');
    }
    claudeCliFlags(cli, (flags) => {
      if (gen !== renewState.gen) return;
      if (!metersEnabled() || !claudeRenewEnabled()) return finish('idle', null, null);
      renewState.requests.push(Date.now());
      persistRenewState();
      renewSet('running', { method: 'request' });
      const args = ['-p', RENEW_PROMPT, '--model', 'haiku', '--max-turns', '1', ...RENEW_OPTIONAL_FLAGS.filter((f) => flags.has(f))];
      const before = claudeCredsSig();
      const start = Date.now();
      console.log('[nightglass] Claude login renewal: one short request through Claude Code (Haiku)');
      spawnClaudeCli(cli, args, RENEW_REQUEST_MS, false, (code, errKind) => {
        if (gen !== renewState.gen) return;
        const after = claudeCredsSig();
        const moved = after !== before;
        const maybe = !before && !after && code === 0; // the Keychain: nothing to watch
        const dead = 'Claude Code could not renew its login (the saved sign-in has probably expired for good) — run `claude` in a terminal and sign in';
        if (!moved && !maybe) {
          // A request that ended in an error is not proof of a dead login (an
          // unknown option, a crash, no network): said as what it is.
          return finish('failed', 'request', errKind || code !== 0
            ? 'Claude Code\'s renewal request ' + exitText(code, errKind) + ' and its login did not change — run `claude` in a terminal to check the sign-in'
            : dead);
        }
        renewCheck(start, gen, (st) => {
          if (st === 'ok') return finish('renewed', 'request', null);
          if (st === 'expired') return finish('failed', 'request', dead);
          undecided('request', st);
        });
      });
    });
  };
  const before = claudeCredsSig();
  const start = Date.now();
  spawnClaudeCli(cli, ['auth', 'status'], RENEW_STATUS_MS, false, (code, errKind) => {
    if (gen !== renewState.gen) return;
    if (errKind && errKind !== 'timeout') {
      return finish('unavailable', 'auth-status', 'Claude Code CLI ' + exitText(code, errKind));
    }
    const after = claudeCredsSig();
    const moved = after !== before;
    const maybe = !before && !after && code === 0;
    if (!moved && !maybe) return stepB();
    renewCheck(start, gen, (st) => {
      if (st === 'ok') return finish('renewed', 'auth-status', null);
      if (st === 'expired') return stepB();
      undecided('auth-status', st);
    });
  });
  return true;
}

function claudeRenewForPayload() {
  const enabled = claudeRenewEnabled();
  const now = Date.now();
  renewPrune(now);
  return {
    enabled,
    supported: metersCacheOwner && !renewState.stopped,
    status: !enabled ? 'off' : renewState.status,
    at: renewState.at,
    method: renewState.method,
    cli: renewState.cli,
    error: renewState.error,
    runs24h: renewState.runs.length,
  };
}

// ---------------------------------------------------------------------------
// CLAUDE ACCOUNTS (2.7.0) — which Claude login was signed in, and when
// One Claude Code config folder holds ONE login at a time; switching with
// /logout + /login replaces it. Nightglass learns the switches by watching,
// READ-ONLY, the `oauthAccount` block of Claude Code's global config file
// (`~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`) next to the
// change time of `.credentials.json`, and keeps a timeline in
// <home>/accounts.json. That timeline splits Claude Code spend BY ACCOUNT
// (by timestamp) and keeps each account's last good limits reading.
//   - Only an opaque key (first 16 hex of sha256 of the account UUID, else of
//     org UUID + email), display fields for a default label (display name,
//     MASKED email, org name with any email masked, plan word), a user label,
//     first/last seen, the switch timeline and percentage snapshots are ever
//     stored. Never a token, nothing derived from one, never the raw email.
//   - `oauthAccount` is a last-writer-wins cache: the Claude desktop app's
//     Code tab and SSH workers can rewrite it with ANOTHER account while the
//     CLI's .credentials.json stays put (anthropics/claude-code #102201,
//     #85294). So an identity change counts as a switch only when the
//     credentials file changed within ACCOUNT_SWITCH_WINDOW_MS of it (or
//     there is no credentials file — macOS Keychain); otherwise it is
//     `pending` and the current account stays.
//   - Time Nightglass was not running is attributed to the account seen on
//     both sides when it is the same; when it changed, the gap is
//     Unattributed (never guessed). Usage before the first observation is
//     Unattributed too.
//   - Written only by the port owner; a home that IS ~/.pulse keeps all of
//     it in memory (hard rule 3b). `accountTracking: false` turns it off.
// ---------------------------------------------------------------------------
const ACCOUNTS_FILE = 'accounts.json';
const ACCOUNTS_MAX_BYTES = 512 * 1024;
const ACCOUNTS_MAX = 16;
const ACCOUNTS_TIMELINE_MAX = 1000;
const ACCOUNT_SWITCH_WINDOW_MS = parseInt(envv('ACCOUNT_SWITCH_WINDOW_MS'), 10) || 2 * 60 * 1000;
const ACCOUNT_POLL_MIN_MS = (() => { const v = parseInt(envv('ACCOUNT_POLL_MS'), 10); return isFinite(v) && v >= 0 ? v : 2000; })();
const ACCOUNT_TIMER_MS = 30 * 1000;
const ACCOUNT_SNAPSHOT_MAX_AGE_MS = 8 * 24 * 3600e3; // about a weekly window plus slack
const ACCOUNT_IDENTITY_MAX_BYTES = 64 * 1024 * 1024; // .claude.json carries project history too
const ACCOUNT_KEY_RE = /^[0-9a-f]{16}$/;
const ACCOUNT_LABEL_MAX = 32;
const ACCOUNT_WRITE_EVERY_MS = 60 * 1000;

const accountsState = {
  home: null,                      // appHome() the state was loaded for
  accounts: Object.create(null),   // key → record (see claudeAccountRecord)
  timeline: [],                    // [{at, key|null}] ascending; null = no known account
  checkedAt: null,                 // last time an identity was observed (persisted)
  credsMtime: null,                // .credentials.json mtime at checkedAt (persisted)
  current: null,                   // accepted signed-in key
  pending: null,                   // {key, since}: oauthAccount names another account, credentials unchanged
  started: false,                  // first readable observation of this process done
  lastPollAt: 0,
  credsSig: undefined,
  credsChangedAt: 0,
  credsExplainedAt: 0,             // an accepted switch explains every credentials change before it
  gen: 0,                          // bumps on every accepted switch
  identSig: null,
  ident: null,
  identWrite: null,                // {key, at}: the last REWRITE of Claude Code's account file seen (its mtime) and who it named
  desktopAccount: null,            // key the user says Claude Desktop signs in with (plan value only; persisted)
  desktopTimeline: [],             // [{at, key}] ascending: the account Claude Desktop's own sessions recorded (persisted)
  lastUse: { code: 0, desktop: 0 }, // newest Claude usage per sign-in: which of the two is in use now
  dirty: false,
  lastWriteAt: 0,
};
let accountsOwner = false;
let accountsWarned = false;
let accountsTimer = null;
// Status-line sessions known when the account switched → their api counter
// then. Until Anthropic answers such a session again its readings belong to
// the OLD login and are ignored (see /api/meters/observe).
let meterObsSwitchSids = new Map();
let meterObsSwitchAt = 0;

// Memoized for a second: buildPeriod asks once per period, dozens per payload.
let accountTrackingMemo = { at: 0, on: true };
function accountTrackingEnabled() {
  const now = Date.now();
  if (now - accountTrackingMemo.at > 1000) accountTrackingMemo = { at: now, on: readConfig().accountTracking !== false };
  return accountTrackingMemo.on;
}

// Where Claude Code keeps its global config (read-only). CLAUDE_DIR is
// Nightglass's own override: the file is looked for inside it (a
// CLAUDE_CONFIG_DIR-style folder) and beside it (the default ~/.claude layout),
// never in the OS home — so a suite that points CLAUDE_DIR at a temp folder
// never reads the real one. BURNGLASS_CLAUDE_JSON pins the file (test hook).
function claudeGlobalConfigPaths() {
  const pin = envv('CLAUDE_JSON');
  if (pin) return [pin];
  if (process.env.CLAUDE_DIR) {
    const d = path.resolve(process.env.CLAUDE_DIR);
    return [path.join(d, '.claude.json'), path.join(path.dirname(d), '.claude.json')];
  }
  if (process.env.CLAUDE_CONFIG_DIR) {
    const d = path.resolve(process.env.CLAUDE_CONFIG_DIR);
    return [path.join(d, '.claude.json'), path.join(d, '.config.json')];
  }
  return [path.join(os.homedir(), '.claude.json'), path.join(claudeDir(), '.config.json')];
}

const EMAIL_RE = /([^\s@<>()"',;:]+)@([^\s@<>()"',;:]+\.[^\s@<>()"',;:]+)/g;
function maskEmail(s) {
  if (typeof s !== 'string') return null;
  const m = /^([^\s@]+)@([^\s@]+\.[^\s@]+)$/.exec(s.trim());
  if (!m) return null;
  const masked = m[1].charAt(0) + '***@' + m[2];
  return masked.replace(METER_NAME_JUNK, '').slice(0, 80);
}
function cleanAccountText(s, max) {
  if (typeof s !== 'string') return null;
  const t = s.replace(METER_NAME_JUNK, '').replace(EMAIL_RE, (all, user, dom) => user.charAt(0) + '***@' + dom).trim();
  return t ? t.slice(0, max || 40) : null;
}
function planWord(s) {
  if (typeof s !== 'string') return null;
  const t = s.toLowerCase().replace(/^claude_/, '').replace(/^default_claude_/, '').trim();
  if (!/^[a-z0-9_ -]{1,24}$/.test(t)) return null;
  return t.split(/[_ ]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || null;
}
// The plan's name from Claude Code's own account profile (oauthAccount), which
// belongs to exactly this account and which Claude Code keeps refreshing:
// planDisplayName ("Ultra") when it is there, else the tier — organizationType
// is claude_max for BOTH Max and Ultra (the former Max 20x), so only the
// rate-limit tier tells them apart — else organizationType itself.
function profilePlan(o) {
  const named = planWord(typeof o.planDisplayName === 'string' ? o.planDisplayName.trim().replace(/^claude[ _-]+/i, '') : null);
  if (named) return named;
  const type = planWord(o.organizationType);
  if (type === 'Max' && /_max_20x$/i.test(String(o.organizationRateLimitTier || ''))) return 'Ultra';
  return type;
}
function claudeAccountKey(o) {
  const uuid = typeof o.accountUuid === 'string' ? o.accountUuid.trim().toLowerCase() : '';
  if (uuid && uuid.length <= 200 && !HAS_CONTROL.test(uuid)) {
    return crypto.createHash('sha256').update('claude-account:' + uuid).digest('hex').slice(0, 16);
  }
  const org = typeof o.organizationUuid === 'string' ? o.organizationUuid.trim().toLowerCase() : '';
  const email = typeof o.emailAddress === 'string' ? o.emailAddress.trim().toLowerCase() : '';
  if (org && email && org.length <= 200 && email.length <= 320) {
    return crypto.createHash('sha256').update('claude-org:' + org + '|' + email).digest('hex').slice(0, 16);
  }
  return null;
}
// oauthAccount → {state: signed-in|signed-out|unreadable, key, display…}.
// Exported for the unit part of the suite.
function identityFromOauthAccount(o) {
  if (o == null) return { state: 'signed-out' };
  if (typeof o !== 'object' || Array.isArray(o)) return { state: 'unreadable' };
  const key = claudeAccountKey(o);
  if (!key) return { state: 'unreadable' };
  return {
    state: 'signed-in',
    key,
    name: cleanAccountText(o.displayName, 40),
    email: maskEmail(o.emailAddress),
    org: cleanAccountText(o.organizationName, 40),
    plan: profilePlan(o),
  };
}
// Read-only, memoized by path + mtime + size. Only the extracted fields above
// outlive this call — the rest of the file (project history, MCP config…) is
// dropped with the parsed object.
function readClaudeIdentity() {
  for (const f of claudeGlobalConfigPaths()) {
    let st;
    try { st = fs.statSync(f); } catch (_) { continue; }
    if (!st.isFile()) continue;
    const sig = f + ':' + st.mtimeMs + ':' + st.size;
    if (accountsState.identSig === sig && accountsState.ident) return accountsState.ident;
    let res;
    if (st.size > ACCOUNT_IDENTITY_MAX_BYTES) res = { state: 'unreadable' };
    else {
      let j = null;
      try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) {}
      res = !j || typeof j !== 'object' || Array.isArray(j)
        ? { state: 'unreadable' } // mid-write or foreign: not a sign-out
        : identityFromOauthAccount(j.oauthAccount);
    }
    if (res.state !== 'unreadable') {
      accountsState.identSig = sig; accountsState.ident = res;
      // When the file was last written and which account it named: a /login
      // rewrites it together with .credentials.json, a token refresh does not.
      if (res.state === 'signed-in') accountsState.identWrite = { key: res.key, at: Math.min(st.mtimeMs, Date.now()) };
    }
    return res;
  }
  return { state: 'none' };
}
function claudeCredsMtime() {
  try {
    const st = fs.statSync(path.join(claudeDir(), '.credentials.json'));
    return st.isFile() ? st.mtimeMs : null;
  } catch (_) { return null; }
}

function accountsFilePath() {
  const home = appHome();
  if (sameEntry(home, legacyHomePath())) return null; // hard rule 3b: memory only
  return path.join(home, ACCOUNTS_FILE);
}
function validTime(v, now) {
  return typeof v === 'number' && isFinite(v) && v > 0 && v <= now + 60e3;
}
function cleanAccountSnapshot(m, now) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || !validTime(m.fetchedAt, now)) return null;
  if (now - m.fetchedAt > ACCOUNT_SNAPSHOT_MAX_AGE_MS || !Array.isArray(m.buckets)) return null;
  const seen = new Set(), buckets = [];
  for (const rb of m.buckets.slice(0, METERS_CACHE_MAX_BUCKETS)) {
    const b = cachedMeterBucket(rb);
    if (!b || seen.has(b.key)) continue;
    seen.add(b.key);
    buckets.push(b);
  }
  const out = { fetchedAt: Math.min(m.fetchedAt, now), buckets, noFiveHour: m.noFiveHour === true };
  if (typeof m.backoffUntil === 'number' && isFinite(m.backoffUntil) && m.backoffUntil > now) {
    out.backoffUntil = Math.min(m.backoffUntil, now + METERS_429_MAX_MS);
    out.streak = Number.isInteger(m.streak) && m.streak > 0 ? Math.min(m.streak, 16) : 1;
  }
  return out;
}
function cleanAccountRecord(r, now) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const out = {
    firstSeen: validTime(r.firstSeen, now) ? r.firstSeen : now,
    lastSeen: validTime(r.lastSeen, now) ? r.lastSeen : null,
  };
  if (typeof r.label === 'string') { const l = cleanAccountLabel(r.label); if (l) out.label = l; }
  const n = cleanAccountText(r.name, 40); if (n) out.name = n;
  const e = typeof r.email === 'string' && /^[^\s@]\*\*\*@[^\s@]+$/.test(r.email) && r.email.length <= 80 && !HAS_CONTROL.test(r.email) ? r.email : null;
  if (e) out.email = e;
  const o = cleanAccountText(r.org, 40); if (o) out.org = o;
  // A plan name without planSrc was filed by 2.7–3.0.4 from the login's
  // subscriptionType: "Max" for an Ultra account, and whatever the plan was at
  // sign-in time after an upgrade. Dropped; the account's next sign-in names it.
  const p = typeof r.plan === 'string' ? planWord(r.plan) : null;
  if (p && (r.planSrc === 'profile' || r.planSrc === 'login')) { out.plan = p; out.planSrc = r.planSrc; }
  const m = cleanAccountSnapshot(r.meters, now); if (m) out.meters = m;
  // Per-account plan cost (2.7.1): same storage as the global plan — USD
  // snapshot + the amount as entered (storedUsd re-converts it).
  if (typeof r.planCost === 'number' && isFinite(r.planCost) && r.planCost >= PLAN_COST_MIN && r.planCost <= PLAN_COST_MAX * 10) {
    out.planCost = r.planCost;
    const code = currencyCode(r.planCurrency);
    if (code && code !== 'USD' && typeof r.planAmount === 'number' && isFinite(r.planAmount)
      && r.planAmount >= PLAN_COST_MIN && r.planAmount <= PLAN_COST_MAX * 1e4) {
      out.planCurrency = code; out.planAmount = r.planAmount;
    }
  }
  return out;
}
function cleanAccountLabel(s) {
  if (typeof s !== 'string') return '';
  return s.replace(CONTROL_CHARS, '').replace(METER_NAME_JUNK, '').trim().slice(0, ACCOUNT_LABEL_MAX).trim();
}

// (Re)load accounts.json when the home changes (the migration settles it in
// the listen callback). Re-validated field by field — it is data on disk.
function loadAccountsIfNeeded() {
  const home = appHome();
  if (accountsState.home === home) return;
  accountsState.home = home;
  accountsState.accounts = Object.create(null);
  accountsState.timeline = [];
  accountsState.checkedAt = null;
  accountsState.credsMtime = null;
  accountsState.current = null;
  accountsState.pending = null;
  accountsState.started = false;
  accountsState.lastPollAt = 0;
  accountsState.credsSig = undefined;
  accountsState.credsChangedAt = 0;
  accountsState.desktopAccount = null;
  accountsState.desktopTimeline = [];
  accountsState.lastUse = { code: 0, desktop: 0 };
  accountsState.dirty = false;
  const f = accountsFilePath();
  if (!f) return;
  let j = null;
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > ACCOUNTS_MAX_BYTES) throw new Error('too large');
    j = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    if (e && e.code !== 'ENOENT') console.warn('[nightglass] Claude accounts: ignoring ' + homeLabel(ACCOUNTS_FILE) + ' (' + e.message + ')');
    return;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1) {
    console.warn('[nightglass] Claude accounts: ignoring an unrecognised ' + homeLabel(ACCOUNTS_FILE));
    return;
  }
  const now = Date.now();
  if (j.accounts && typeof j.accounts === 'object' && !Array.isArray(j.accounts)) {
    for (const k of Object.keys(j.accounts).slice(0, ACCOUNTS_MAX * 2)) {
      if (!ACCOUNT_KEY_RE.test(k) || Object.keys(accountsState.accounts).length >= ACCOUNTS_MAX) continue;
      const r = cleanAccountRecord(j.accounts[k], now);
      if (r) accountsState.accounts[k] = r;
    }
  }
  if (Array.isArray(j.timeline)) {
    let last = 0;
    for (const t of j.timeline.slice(-ACCOUNTS_TIMELINE_MAX)) {
      if (!t || typeof t !== 'object' || !validTime(t.at, now) || t.at <= last) continue;
      // A key with no account record (hand edit, a record that failed
      // validation) becomes "no known account" — dropping the entry would let
      // the previous account's segment silently take that period's spend
      // (same rule as the live eviction in touchClaudeAccount).
      const key = typeof t.key === 'string' && accountsState.accounts[t.key] ? t.key : null;
      const prev = accountsState.timeline[accountsState.timeline.length - 1];
      if (prev && prev.key === key) continue;
      accountsState.timeline.push({ at: t.at, key });
      last = t.at;
    }
  }
  if (validTime(j.checkedAt, now)) accountsState.checkedAt = j.checkedAt;
  if (typeof j.credsMtime === 'number' && isFinite(j.credsMtime)) accountsState.credsMtime = j.credsMtime;
  if (typeof j.desktopAccount === 'string' && accountsState.accounts[j.desktopAccount]) accountsState.desktopAccount = j.desktopAccount;
  if (Array.isArray(j.desktopTimeline)) {
    accountsState.desktopTimeline = cleanDesktopTimeline(j.desktopTimeline.slice(-ACCOUNTS_TIMELINE_MAX), now);
  }
}

// Claude Desktop (its Code tab, Cowork) signs in on its own: switching there
// touches neither .credentials.json nor — since at least 2.1.352 — the shared
// oauthAccount block. Its sessions do record the account they run with, in a
// `credential_org` line at every start and resume, so that is where Desktop's
// account is learned, live. Only for claude-desktop sessions, and only as
// Desktop's account: the Claude Code login keeps its own timeline (a CLI
// session copies the shared block into the same line, which says nothing new).
function cleanDesktopTimeline(list, now) {
  const pts = list.filter((t) => t && typeof t === 'object' && validTime(t.at, now) && typeof t.key === 'string' && ACCOUNT_KEY_RE.test(t.key))
    .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const out = [];
  for (const t of pts) if (!out.length || out[out.length - 1].key !== t.key) out.push({ at: t.at, key: t.key });
  return out.slice(-ACCOUNTS_TIMELINE_MAX);
}
// Every parse: union of the saved changes (their transcripts may be pruned by
// now) and the ones in the live transcripts.
function noteDesktopAccounts(logins, entries) {
  if (!accountTrackingEnabled()) return;
  loadAccountsIfNeeded();
  const old = accountsState.desktopTimeline;
  if (logins.length) {
    const next = cleanDesktopTimeline(old.concat(logins), Date.now());
    if (next.length !== old.length || next.some((t, i) => t.at !== old[i].at || t.key !== old[i].key)) {
      accountsState.desktopTimeline = next;
      accountsState.dirty = true;
    }
  }
  // An account only ever used in Claude Desktop gets its own record too. Its
  // sessions carry no name or email, so it is "Account N" until it is labelled
  // or signs in to Claude Code. Never evicts another account to make room.
  for (const t of accountsState.desktopTimeline) {
    if (accountsState.accounts[t.key] || Object.keys(accountsState.accounts).length >= ACCOUNTS_MAX) continue;
    accountsState.accounts[t.key] = { firstSeen: t.at, lastSeen: t.at };
    accountsState.dirty = true;
  }
  const use = { code: 0, desktop: 0 };
  for (const e of entries) {
    if (e.ts <= use.code && e.ts <= use.desktop) continue;
    const which = e.source === 'claude-desktop' ? 'desktop'
      : accountSplitBucket(e.source, e.model, e.provider === 'custom') === 'acct' ? 'code' : null;
    if (which && e.ts > use[which]) use[which] = e.ts;
  }
  accountsState.lastUse = use;
}
// The account Claude Desktop ran with at `ts`; null = not recorded (or an
// account with no record because the list is full).
function desktopAccountAt(ts) {
  const k = timelineKeyAt(accountsState.desktopTimeline, ts);
  return k && accountsState.accounts[k] ? k : null;
}
// The account in use now: Desktop's while the newest Claude usage is Desktop's.
function activeClaudeAccount() {
  const desk = desktopAccountAt(Infinity);
  const u = accountsState.lastUse;
  return desk && (!accountsState.current || u.desktop > u.code) ? desk : accountsState.current;
}

function persistAccounts(force) {
  if (!accountsOwner) return;
  const now = Date.now();
  if (!force && !accountsState.dirty && now - accountsState.lastWriteAt < ACCOUNT_WRITE_EVERY_MS) return;
  if (!accountsState.timeline.length && !Object.keys(accountsState.accounts).length) return;
  const f = accountsFilePath();
  if (!f) { accountsState.dirty = false; return; }
  const accounts = {};
  for (const k of Object.keys(accountsState.accounts)) {
    const r = accountsState.accounts[k];
    const o = { firstSeen: r.firstSeen, lastSeen: r.lastSeen };
    for (const fld of ['label', 'name', 'email', 'org', 'plan', 'planSrc', 'planCost', 'planCurrency', 'planAmount']) if (r[fld]) o[fld] = r[fld];
    if (r.meters) {
      o.meters = {
        fetchedAt: r.meters.fetchedAt,
        buckets: r.meters.buckets.map((b) => ({ key: b.key, label: b.label, pct: b.pct, resetsAt: b.resetsAt })),
      };
      if (r.meters.noFiveHour) o.meters.noFiveHour = true;
      if (r.meters.backoffUntil) { o.meters.backoffUntil = r.meters.backoffUntil; o.meters.streak = r.meters.streak || 1; }
    }
    accounts[k] = o;
  }
  const snap = { v: 1, checkedAt: accountsState.checkedAt, credsMtime: accountsState.credsMtime, accounts, timeline: accountsState.timeline };
  if (accountsState.desktopAccount && accounts[accountsState.desktopAccount]) snap.desktopAccount = accountsState.desktopAccount;
  if (accountsState.desktopTimeline.length) snap.desktopTimeline = accountsState.desktopTimeline;
  const tmp = f + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(snap), { mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, f);
    accountsState.dirty = false;
    accountsState.lastWriteAt = now;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    accountsState.lastWriteAt = now; // don't retry on every poll
    if (!accountsWarned) {
      accountsWarned = true;
      console.warn('[nightglass] Claude accounts: could not save ' + homeLabel(ACCOUNTS_FILE) + ' (' + e.message + ')');
    }
  }
}

function touchClaudeAccount(id, now) {
  let r = accountsState.accounts[id.key];
  if (!r) {
    if (Object.keys(accountsState.accounts).length >= ACCOUNTS_MAX) {
      // Make room: the least recently seen account that is not in use.
      const keys = Object.keys(accountsState.accounts).filter((k) => k !== accountsState.current);
      keys.sort((a, b) => (accountsState.accounts[a].lastSeen || 0) - (accountsState.accounts[b].lastSeen || 0));
      if (keys.length) {
        const drop = keys[0];
        delete accountsState.accounts[drop];
        for (const t of accountsState.timeline) if (t.key === drop) t.key = null;
        if (accountsState.desktopAccount === drop) accountsState.desktopAccount = null;
      }
    }
    r = accountsState.accounts[id.key] = { firstSeen: now, lastSeen: now };
    accountsState.dirty = true;
  }
  for (const fld of ['name', 'email', 'org']) {
    if (id[fld] && r[fld] !== id[fld]) { r[fld] = id[fld]; accountsState.dirty = true; }
  }
  // The account profile always wins over the login's subscriptionType.
  if (id.plan && (r.plan !== id.plan || r.planSrc !== 'profile')) { r.plan = id.plan; r.planSrc = 'profile'; accountsState.dirty = true; }
  return r;
}

function pushAccountTimeline(at, key) {
  const tl = accountsState.timeline;
  const last = tl[tl.length - 1];
  if (last && last.key === key) return;
  if (last && at <= last.at) at = last.at + 1;
  tl.push({ at, key });
  if (tl.length > ACCOUNTS_TIMELINE_MAX) tl.splice(0, tl.length - ACCOUNTS_TIMELINE_MAX);
  accountsState.dirty = true;
}

// quiet: the very first observation ever — nothing to switch away from, so
// the meters (maybe already showing this login's reading) are left alone.
function acceptClaudeAccount(key, at, now, quiet) {
  const prev = accountsState.current;
  pushAccountTimeline(Math.min(at, now), key);
  accountsState.current = key;
  accountsState.pending = null;
  accountsState.credsExplainedAt = now;
  if (prev !== key) {
    accountsState.gen++;
    if (!quiet) onClaudeAccountSwitched(prev, key, now);
  }
}

// Read the signed-in identity and advance the timeline. Cheap (two stats; a
// re-parse only when .claude.json changed); throttled. Called from payload
// builds, the meters refresh, status-line observations and a 30 s timer.
function pollClaudeAccount(force) {
  if (!accountTrackingEnabled()) return;
  loadAccountsIfNeeded();
  const now = Date.now();
  if (!force && now - accountsState.lastPollAt < ACCOUNT_POLL_MIN_MS) return;
  const prevPoll = accountsState.lastPollAt;
  accountsState.lastPollAt = now;
  const cm = claudeCredsMtime();
  if (accountsState.credsSig !== undefined && cm !== accountsState.credsSig) {
    accountsState.credsChangedAt = typeof cm === 'number' && cm <= now && cm > (prevPoll || now) - 60e3 ? cm : now;
  }
  accountsState.credsSig = cm;
  const id = readClaudeIdentity();
  if (id.state !== 'signed-in' && id.state !== 'signed-out') return; // no file, or mid-write: learn nothing
  const key = id.state === 'signed-in' ? id.key : null;
  if (key) {
    const r = touchClaudeAccount(id, now);
    if (key === accountsState.current || !accountsState.started) r.lastSeen = now;
  }
  const tl = accountsState.timeline;
  const lastKey = tl.length ? tl[tl.length - 1].key : undefined;
  if (!accountsState.started) {
    accountsState.started = true;
    if (!tl.length) {
      if (key) acceptClaudeAccount(key, now, now, true);
    } else if (lastKey === key) {
      // Same account on both sides of the downtime: the gap is that account's.
      accountsState.current = key;
    } else {
      const downSince = Math.max(accountsState.checkedAt || 0, tl[tl.length - 1].at);
      const credsMoved = cm == null || accountsState.credsMtime == null || cm !== accountsState.credsMtime;
      if (credsMoved || key == null || lastKey == null) {
        // Changed while Nightglass was not running: the gap belongs to no one.
        if (downSince < now - 1) pushAccountTimeline(downSince + 1, null);
        accountsState.current = null;
        if (key) acceptClaudeAccount(key, now, now);
        else onClaudeAccountSwitched(lastKey, null, now);
      } else {
        accountsState.current = lastKey;
        accountsState.pending = { key, since: now };
      }
    }
  } else if (key === accountsState.current) {
    accountsState.pending = null;
  } else {
    if (!accountsState.pending || accountsState.pending.key !== key) accountsState.pending = { key, since: now };
    const p = accountsState.pending;
    const cc = accountsState.credsChangedAt;
    const credsNear = cc && Math.abs(cc - p.since) <= ACCOUNT_SWITCH_WINDOW_MS;
    // A /login to the account that was ALREADY pending (e.g. the desktop app
    // rewrote oauthAccount minutes earlier): `since` is stale, but the login
    // rewrites the account file again next to the credentials. A token
    // refresh rewrites only the credentials, so it never confirms.
    const iw = accountsState.identWrite;
    const loginNear = !credsNear && cc && cc > p.since && iw && iw.key === key && iw.at >= p.since - ACCOUNT_SWITCH_WINDOW_MS
      && Math.abs(cc - iw.at) <= ACCOUNT_SWITCH_WINDOW_MS;
    if (cm == null || key == null || accountsState.current == null || credsNear || loginNear) {
      let at = p.since;
      if (credsNear) at = Math.min(at, cc);
      if (loginNear) at = Math.max(p.since, Math.min(cc, iw.at));
      if (prevPoll) at = Math.max(at, prevPoll + 1);
      acceptClaudeAccount(key, at, now);
    }
  }
  accountsState.checkedAt = now;
  accountsState.credsMtime = cm;
  persistAccounts(false);
}

// An accepted switch: the old account keeps its last good reading (already
// filed at its last good fetch) and its 429 backoff; the meters, status-line
// readings and projection samples start over for the new one — showing its
// OWN last good reading (≤ 12 h old) when one exists, never the old account's.
function onClaudeAccountSwitched(prev, next, now) {
  summaryMemo.at = 0;
  credCache = { at: 0, cred: null, sig: null };
  clearMetersLoginLatch(); // another login: its own first check decides
  if (prev && accountsState.accounts[prev]) {
    const r = accountsState.accounts[prev];
    if (metersState.status === 'rate-limited' && metersState.nextAttemptAt > now) {
      if (!r.meters) r.meters = { fetchedAt: now, buckets: [], noFiveHour: false };
      r.meters.backoffUntil = metersState.nextAttemptAt;
      r.meters.streak = meters429Streak || 1;
    }
    r.lastSeen = now;
  }
  const snap = next && accountsState.accounts[next] ? accountsState.accounts[next].meters : null;
  const buckets = snap && now - snap.fetchedAt <= METERS_CACHE_MAX_AGE_MS
    ? snap.buckets.filter((b) => !(b.resetsAt != null && b.resetsAt <= now)).map((b) => ({ ...b })) : [];
  metersState.buckets = buckets;
  metersState.fetchedAt = buckets.length ? snap.fetchedAt : null;
  metersState.lastGoodAt = buckets.length ? snap.fetchedAt : null;
  metersState.noFiveHour = !!(buckets.length && snap.noFiveHour);
  metersState.error = null;
  metersState.status = metersEnabled() ? (buckets.length ? 'ok' : 'off') : 'off';
  metersState.nextAttemptAt = 0;
  meters429Streak = 0;
  if (snap && snap.backoffUntil && snap.backoffUntil > now) {
    metersState.nextAttemptAt = snap.backoffUntil;
    meters429Streak = snap.streak || 1;
    metersState.status = 'rate-limited';
    metersState.error = metersRateLimitMessage(snap.backoffUntil - now);
  }
  for (const k of Object.keys(meterObs)) delete meterObs[k];
  meterObsSwitchSids = new Map(meterObsApi);
  meterObsSwitchAt = now;
  _meterSamples.clear();
  if (metersEnabled()) persistMetersCache();
  if (accountsOwner && accountsState.started) {
    console.log('[nightglass] Claude login changed — account meters now follow the signed-in account' +
      (next ? '' : ' (no account signed in)'));
  }
}

// A good fetch is filed under the account only when nothing moved while it
// ran: same switch generation, same credentials file, no pending identity and
// no credentials change in the last switch window (a /login writes the token
// before or after oauthAccount — until both agree the reading has no owner).
function claudeAccountFetchStart() {
  if (!accountTrackingEnabled()) return null;
  pollClaudeAccount(true);
  return { gen: accountsState.gen, key: accountsState.current, creds: claudeCredsMtime() };
}
function claudeAccountFetchMoved(t) {
  if (!t) return false;
  pollClaudeAccount(true);
  return accountsState.gen !== t.gen;
}
function fileClaudeAccountReading(t, buckets, noFiveHour, plan) {
  if (!t || !t.key || accountsState.current !== t.key || accountsState.pending) return;
  const now = Date.now();
  if (claudeCredsMtime() !== t.creds) return;
  // A credentials change no switch explains yet (a /login whose oauthAccount
  // write has not landed, or a token refresh): wait out the switch window.
  if (accountsState.credsChangedAt > accountsState.credsExplainedAt &&
      now - accountsState.credsChangedAt <= ACCOUNT_SWITCH_WINDOW_MS) return;
  const r = accountsState.accounts[t.key];
  if (!r) return;
  r.meters = { fetchedAt: now, buckets: buckets.map((b) => ({ key: b.key, label: b.label, pct: b.pct, resetsAt: b.resetsAt })), noFiveHour: !!noFiveHour };
  const pw = planWord(plan);
  // subscriptionType is stamped at sign-in (stale after an upgrade) and says
  // "max" for Ultra too: only for an account whose profile names no plan.
  if (pw && r.planSrc !== 'profile') { r.plan = pw; r.planSrc = 'login'; }
  r.lastSeen = now;
  accountsState.dirty = true;
  persistAccounts(true);
}
function clearClaudeAccountBackoff() {
  const r = accountsState.current && accountsState.accounts[accountsState.current];
  if (r && r.meters && r.meters.backoffUntil) { delete r.meters.backoffUntil; delete r.meters.streak; accountsState.dirty = true; }
}

// Status-line readings that arrived for a session known before the switch,
// before Anthropic answered it again (its api counter is unchanged): the old
// login's numbers — ignored. Untagged (older) status lines can't be told
// apart, so their readings are ignored for a freshness window after a switch.
function meterObsFromOldLogin(body, now) {
  if (!meterObsSwitchAt) return false;
  const sid = body && body.sid, api = body && body.api;
  const tagged = typeof sid === 'string' && /^[0-9a-f]{16}$/.test(sid) && typeof api === 'number' && isFinite(api);
  if (!tagged) return now - meterObsSwitchAt < METER_OBS_FRESH_MS;
  if (!meterObsSwitchSids.has(sid)) return false;
  if (meterObsSwitchSids.get(sid) === api) return true;
  meterObsSwitchSids.delete(sid);
  return false;
}

// The account active at `ts` per the timeline (null = Unattributed).
function claudeAccountAt(ts) { return timelineKeyAt(accountsState.timeline, ts); }
function timelineKeyAt(tl, ts) {
  if (!tl.length || ts < tl[0].at) return null;
  let lo = 0, hi = tl.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tl[mid].at <= ts) lo = mid; else hi = mid - 1;
  }
  return tl[lo].key;
}
function claudeAccountsKnown() {
  return accountTrackingEnabled() && Object.keys(accountsState.accounts).length > 0;
}
// Which split bucket a (source, model) cell belongs to: 'acct' = Claude Code
// usage on a Claude model, split by account; '_desktop' = Claude Desktop /
// Cowork (its own sign-in, not the CLI's: split by the account its sessions
// recorded, and left as '_desktop' where none is known); '_other' =
// another vendor's model through Claude Code (an Anthropic-compatible proxy:
// no Claude login involved); '_cloud' = a Claude model under a partner-cloud
// id (Bedrock `[geo.]anthropic.…`, Vertex `…@YYYYMMDD`, Foundry `-fast`):
// billed by that cloud, not the claude.ai login. Bedrock / Vertex runs logged
// under the CANONICAL id, and API-key runs, can't be told apart and stay in
// 'acct'; null = not Claude Code usage at all.
function accountSplitBucket(source, model, custom) {
  if (custom || AGENT_SOURCES.has(source) || source === API_SOURCE) return null;
  if (source === 'claude-desktop') return '_desktop';
  if (!HIDDEN_MODELS.has(model) && !/claude/i.test(model)) return '_other';
  if (typeof model === 'string' && (CLAUDE_PARTNER_PREFIX_RE.test(model) || /@\d{8}$/.test(model) || CLAUDE_FAST_IDS.has(model))) return '_cloud';
  return 'acct';
}
// Live entry → its cell's per-account map (cells are tiny; `acct` is set once).
function foldEntryAccount(cell, e) {
  let k;
  if (e.source === 'claude-desktop') {
    if (!accountsState.desktopTimeline.length) return;
    k = desktopAccountAt(e.ts);
    if (!k || !(HIDDEN_MODELS.has(e.model) || /claude/i.test(e.model))) return; // stays '_desktop'
  } else {
    if (!accountsState.timeline.length) return;
    if (accountSplitBucket(e.source, e.model, e.provider === 'custom') !== 'acct') return;
    k = claudeAccountAt(e.ts) || '_u';
  }
  const a = cell.acct || (cell.acct = Object.create(null));
  const r = a[k] || (a[k] = { cost: 0, tokens: 0, messages: 0 });
  r.cost += e.cost; r.tokens += tokensOf(e); r.messages += msgsOf(e);
}
// A merged cell (live or archived) → byAccount. Whatever the cell's own map
// does not cover goes to Unattributed ('_desktop' for a Desktop cell), so the
// split always adds up to the Claude Code total exactly.
function addAccountSplit(out, cell) {
  if (!out) return;
  const b = accountSplitBucket(cell.source, cell.model, !!cell.c);
  if (!b) return;
  const add = (k, c, t, m) => {
    const r = out[k] || (out[k] = { cost: 0, tokens: 0, messages: 0 });
    r.cost += c; r.tokens += t; r.messages += m;
  };
  if (b !== 'acct' && b !== '_desktop') { add(b, cell.cost, cell.tokens, cell.messages); return; }
  let rc = cell.cost, rt = cell.tokens, rm = cell.messages;
  if (cell.acct) {
    for (const k of Object.keys(cell.acct)) {
      const v = cell.acct[k];
      add(k, v.cost, v.tokens, v.messages);
      rc -= v.cost; rt -= v.tokens; rm -= v.messages;
    }
  }
  if (Math.abs(rc) > 1e-9 || rt !== 0 || rm !== 0) add(b === 'acct' ? '_u' : b, rc, rt, rm);
}
// Archived cell `acct` map → validated copy (null when absent / malformed).
function cleanCellAccounts(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const out = Object.create(null);
  let n = 0;
  for (const k of Object.keys(a)) {
    if (!(ACCOUNT_KEY_RE.test(k) || k === '_u') || ++n > ACCOUNTS_MAX + 1) continue;
    const v = a[k];
    if (!v || typeof v !== 'object') continue;
    out[k] = { cost: +v.cost || 0, tokens: +v.tokens || 0, messages: +v.messages || 0 };
  }
  return Object.keys(out).length ? out : null;
}

function claudeAccountDefaultLabel(r, index) {
  return r.name || r.email || r.org || 'Account ' + (index + 1);
}
// payload.accounts (additive). Email addresses appear only masked, so the
// same block is safe for a paired phone.
function claudeAccountsForPayload() {
  if (!accountTrackingEnabled()) return { enabled: false, current: null, list: [] };
  const now = Date.now();
  const keys = Object.keys(accountsState.accounts)
    .sort((a, b) => accountsState.accounts[a].firstSeen - accountsState.accounts[b].firstSeen || a.localeCompare(b));
  const meters = metersEnabled();
  const desk = desktopAccountAt(Infinity);
  const dtl = accountsState.desktopTimeline;
  const list = keys.map((k, i) => {
    const r = accountsState.accounts[k];
    const current = k === accountsState.current;
    // When Claude Desktop last ran with it (0 = never recorded).
    let deskSeen = 0;
    for (let j = dtl.length - 1; j >= 0 && !deskSeen; j--) if (dtl[j].key === k) deskSeen = dtl[j + 1] ? dtl[j + 1].at : accountsState.lastUse.desktop || dtl[j].at;
    const defaultLabel = claudeAccountDefaultLabel(r, i);
    let m = null;
    if (!current && meters && r.meters && now - r.meters.fetchedAt <= ACCOUNT_SNAPSHOT_MAX_AGE_MS) {
      m = {
        fetchedAt: r.meters.fetchedAt,
        noFiveHour: !!r.meters.noFiveHour,
        // Same rule as payload.meters: a window whose reset passed rolled over
        // since this reading — its % says nothing about the window now.
        buckets: r.meters.buckets.map((b) => ({ ...b, stale: b.resetsAt != null && b.resetsAt <= now })),
        rateLimitedUntil: r.meters.backoffUntil && r.meters.backoffUntil > now ? r.meters.backoffUntil : null,
      };
    }
    // When did it stop being the signed-in account?
    let signedOutAt = null;
    if (!current) {
      const tl = accountsState.timeline;
      for (let j = tl.length - 1; j > 0; j--) if (tl[j - 1].key === k && tl[j].key !== k) { signedOutAt = tl[j].at; break; }
    }
    return {
      key: k, label: r.label || defaultLabel, defaultLabel, labelSet: !!r.label,
      name: r.name || null, email: r.email || null, org: r.org || null, plan: r.plan || null,
      current, firstSeen: r.firstSeen, lastSeen: current ? now : Math.max(signedOutAt || r.lastSeen || 0, deskSeen) || null, meters: m,
      // Additive (2.7.1): the plan cost set for this account (USD, null = unset)
      // and whether Claude Desktop's spend counts toward it.
      planCost: accountPlanOf(r).usd, desktop: accountsState.desktopAccount === k,
      // Additive (3.0.5): Claude Desktop's own sign-in is on this account now.
      desktopCurrent: k === desk,
    };
  });
  return {
    enabled: true,
    current: accountsState.current,
    pending: accountsState.pending ? { since: accountsState.pending.since } : null,
    timelineSince: accountsState.timeline.length ? accountsState.timeline[0].at : null,
    desktopAccount: accountsState.desktopAccount,
    // Additive (3.0.5): the account Claude Desktop's sessions record (null =
    // unknown), since when, and the one in use now (`current` stays Claude
    // Code's own login, the only one whose limits Nightglass can read).
    desktopCurrent: desk,
    desktopSince: desk ? dtl[dtl.length - 1].at : null,
    active: activeClaudeAccount(),
    count: list.length,
    list,
  };
}

// ---------------------------------------------------------------------------
// CODEX ACCOUNT TOKEN USAGE (opt-in — same switch as the account meters)
// GET chatgpt.com/backend-api/wham/profiles/me — the endpoint behind the
// Codex TUI's own token chart (TokenUsageProfile in openai/codex). Unlike
// Anthropic's usage endpoint (percentages only), this returns REAL token
// counts, account-wide across every device: lifetime, peak day, streaks and
// per-day buckets. The ChatGPT OAuth token is read from ~/.codex/auth.json
// READ-ONLY, never logged, and sent only to this endpoint. Polled gently —
// the numbers move at day granularity.
// ---------------------------------------------------------------------------
const CODEX_USAGE_API_URL = envv('CODEX_USAGE_API') ||
  'https://chatgpt.com/backend-api/wham/profiles/me';
const CODEX_USAGE_OK_MS = parseInt(envv('CODEX_USAGE_CACHE_MS'), 10) || 10 * 60 * 1000;
const CODEX_USAGE_ERR_MS = Math.min(CODEX_USAGE_OK_MS * 2, 20 * 60 * 1000);
const CODEX_USAGE_429_MAX_MS = 60 * 60 * 1000;

const codexUsageState = {
  status: 'off',   // off | ok | no-login | expired | error | rate-limited
  stats: null,     // normalized token totals — kept through errors
  fetchedAt: null,
  lastGoodAt: null,
  nextAttemptAt: 0,
  error: null,
};
let codexUsageInFlight = false;
let codexUsage429Streak = 0;

// ~/.codex/auth.json → { token, accountId } or null. An API-key-only login
// (no ChatGPT tokens) can't call the account endpoint — treated as no-login.
// Values go into HTTP headers, so anything with header-invalid characters
// (a corrupt or hand-edited file) is rejected here rather than allowed to
// blow up the request.
const HEADER_SAFE = /^[\x21-\x7e]+$/; // printable ASCII, no whitespace/CTLs
function readCodexAuth() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(codexDir(), 'auth.json'), 'utf8'));
    const t = j && j.tokens;
    if (t && typeof t.access_token === 'string' && HEADER_SAFE.test(t.access_token)) {
      return {
        token: t.access_token,
        accountId: typeof t.account_id === 'string' && HEADER_SAFE.test(t.account_id) ? t.account_id : null,
      };
    }
  } catch (_) { /* missing/unreadable → no-login */ }
  return null;
}

// Normalize TokenUsageProfile.stats. All fields are optional server-side;
// aggregates (today / last 7 / last 30 days) are computed here so the UI
// stays dumb. Bucket dates are YYYY-MM-DD (UTC day keys).
// The reply's `metadata` (2026-09-15 in Codex's client) adds stats_as_of —
// shown as "as of", never used as the window end: Codex's own chart anchors
// on the UTC wall clock too, and re-anchoring would relabel yesterday as
// "Today" — and stats_error, which only flips a `partial` flag (Codex treats
// the text as sensitive: it is never copied, returned or logged). The
// `profile` block (display name, username) is never read.
function normalizeCodexUsage(j) {
  if (!j || typeof j !== 'object') return null;
  const hasStats = j.stats && typeof j.stats === 'object';
  const s = hasStats ? j.stats : j;
  const n = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const pct = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 100 ? v : null);
  const meta = hasStats && j.metadata && typeof j.metadata === 'object' ? j.metadata : null;
  let statsAsOf = null;
  if (meta && typeof meta.stats_as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(meta.stats_as_of)) {
    const t = Date.parse(meta.stats_as_of + 'T00:00:00Z');
    if (isFinite(t) && new Date(t).toISOString().slice(0, 10) === meta.stats_as_of) statsAsOf = meta.stats_as_of;
  }
  const partial = !!(meta && typeof meta.stats_error === 'string' && meta.stats_error.trim() !== '');
  const effortRaw = typeof s.most_used_reasoning_effort === 'string' ? s.most_used_reasoning_effort.trim() : '';
  const buckets = [];
  // No bucket list at all = Codex's "token activity history unavailable": the
  // day aggregates are unknown (null), not zero. An explicit [] keeps zeros.
  const hasBuckets = Array.isArray(s.daily_usage_buckets);
  if (hasBuckets) {
    for (const b of s.daily_usage_buckets) {
      if (!b || typeof b.start_date !== 'string' || typeof b.tokens !== 'number' || !isFinite(b.tokens)) continue;
      const date = b.start_date.slice(0, 10);
      // Aggregates compare dates lexicographically — a malformed string
      // (e.g. "N/A") would sort past every cutoff and pollute the sums.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      buckets.push({ date, tokens: b.tokens });
    }
    buckets.sort((a, b) => a.date.localeCompare(b.date));
  }
  const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
  const today = dayKey(Date.now());
  const cutoff7 = dayKey(Date.now() - 6 * 24 * 3600 * 1000);
  const cutoff30 = dayKey(Date.now() - 29 * 24 * 3600 * 1000);
  let todayTokens = 0, last7 = 0, last30 = 0;
  for (const b of buckets) {
    if (b.date === today) todayTokens += b.tokens;
    if (b.date >= cutoff7) last7 += b.tokens;
    if (b.date >= cutoff30) last30 += b.tokens;
  }
  // A response with a stats object is valid even when every field is absent
  // or zero (brand-new account) — that's "ok, zero usage", not an error.
  // Only a shape with no stats object AND no recognizable fields at the root
  // is genuinely unexpected.
  const hasSignal = buckets.length > 0 || n(s.lifetime_tokens) != null || n(s.peak_daily_tokens) != null;
  if (!hasStats && !hasSignal) return null;
  return {
    lifetimeTokens: n(s.lifetime_tokens),
    peakDailyTokens: n(s.peak_daily_tokens),
    currentStreakDays: n(s.current_streak_days),
    todayTokens: hasBuckets ? todayTokens : null,
    last7Tokens: hasBuckets ? last7 : null,
    last30Tokens: hasBuckets ? last30 : null,
    buckets: buckets.slice(-30), // enough for the daily mini-chart
    // Additive (Codex's own profile card shows these too).
    longestStreakDays: n(s.longest_streak_days),
    longestRunningTurnSec: n(s.longest_running_turn_sec),
    totalThreads: n(s.total_threads),
    fastModePct: pct(s.fast_mode_usage_percentage),
    mostUsedEffort: /^[a-z][a-z_-]{0,15}$/i.test(effortRaw) ? effortRaw.toLowerCase() : null,
    mostUsedEffortPct: pct(s.most_used_reasoning_effort_percentage),
    statsAsOf,
    partial,
  };
}

// Separate consent from the Claude meters: users who opted in before v1.6.0
// consented to api.anthropic.com only. The dashboard's enable button (a fresh
// gesture, with copy naming both endpoints) sets BOTH keys; a pre-existing
// {accountMeters: true} alone keeps the ChatGPT call off until re-toggled.
function codexUsageEnabled() {
  return readConfig().codexAccountUsage === true;
}

// The login-rejection latches of the two chatgpt.com calls (see the latch
// above readOauthTokenAsync): after a 401/403 that call does not ask again
// until ~/.codex/auth.json changes (Codex refreshed or replaced its login) or
// the user rechecks / re-enables the meters. ONE LATCH PER CALL: a rejection
// from wham/usage must not silence a wham/profiles/me that still answers (and
// a success of one must not release the other's latch). In memory only.
const codexLoginLatches = { usage: null, limits: null };
function codexAuthSig() { return credFileSig(path.join(codexDir(), 'auth.json')); }
function clearCodexLoginLatches() { codexLoginLatches.usage = null; codexLoginLatches.limits = null; }
function codexLoginLatched(which, now) {
  const l = codexLoginLatches[which];
  if (!l) return false;
  if (loginLatchHolds(l, codexAuthSig(), now)) return true;
  codexLoginLatches[which] = null;
  (which === 'usage' ? codexUsageState : codexLimitsState).nextAttemptAt = 0;
  console.log('[nightglass] codex ' + (which === 'usage' ? 'account usage' : 'plan limits') + ': the Codex login changed — checking again');
  return false;
}
function codexLoginRejectedMessage(code) {
  return 'ChatGPT rejected the Codex login (HTTP ' + (code === 403 ? 403 : 401) + ') — run `codex` in a terminal once to ' +
    'refresh ~/.codex/auth.json. ' + BRAND + ' never writes credentials, so it won\'t keep asking: it checks again by itself ' +
    'as soon as that file changes.';
}
function latchCodexLogin(which, sig, err) {
  if (!sig) return; // nothing to watch (the file vanished mid-call): the plain error wait applies
  codexLoginLatches[which] = newLoginLatch(null, sig, sig, loginRejectCode(err), Date.now(), 'file');
}

function refreshCodexUsage(done) {
  if (!codexUsageEnabled()) { codexUsageState.status = 'off'; return done && done(codexUsageState); }
  if (codexUsageInFlight) return done && done(codexUsageState);
  if (codexLoginLatched('usage', Date.now())) {
    codexUsageState.status = 'expired';
    codexUsageState.error = codexLoginRejectedMessage(codexLoginLatches.usage.code);
    return done && done(codexUsageState);
  }
  codexUsageInFlight = true;
  const schedule = (ms) => { codexUsageState.nextAttemptAt = Date.now() + ms; };
  const authSig = codexAuthSig();
  const auth = readCodexAuth();
  if (!auth) {
    codexUsageInFlight = false;
    schedule(CODEX_USAGE_OK_MS);
    codexUsageState.status = 'no-login';
    codexUsageState.error = 'No ChatGPT login found in ~/.codex/auth.json — run `codex` once to sign in. ' +
      '(API-key-only logins have no account usage endpoint.)';
    return done && done(codexUsageState);
  }
  const headers = {
    'Authorization': 'Bearer ' + auth.token,
    'Content-Type': 'application/json',
    'User-Agent': BRAND_SLUG + '/' + PULSE_VERSION,
  };
  if (auth.accountId) headers['ChatGPT-Account-Id'] = auth.accountId;
  fetchUrl(CODEX_USAGE_API_URL, { timeoutMs: 8000, headers }, (err, body) => {
    codexUsageInFlight = false;
    // Disabled while the request was in flight: the off-handler already
    // cleared the state — don't resurrect it with a stale write.
    if (!codexUsageEnabled()) { codexUsageState.status = 'off'; return done && done(codexUsageState); }
    codexUsageState.fetchedAt = Date.now();
    if (err) {
      if (err.status === 429) {
        codexUsage429Streak++;
        let waitMs = null;
        const ra = err.retryAfter;
        if (ra != null) {
          const sec = parseInt(ra, 10);
          if (isFinite(sec) && sec > 0) waitMs = sec * 1000;
          else { const t = Date.parse(ra); if (isFinite(t)) waitMs = t - Date.now(); }
        }
        if (waitMs == null || !isFinite(waitMs) || waitMs <= 0) {
          waitMs = Math.min(CODEX_USAGE_OK_MS * Math.pow(2, codexUsage429Streak - 1), CODEX_USAGE_429_MAX_MS);
        }
        waitMs = Math.max(5000, Math.min(waitMs, CODEX_USAGE_429_MAX_MS));
        schedule(waitMs);
        codexUsageState.status = 'rate-limited';
        codexUsageState.error = codexUsageRateLimitMessage(waitMs);
        console.warn('[nightglass] codex account usage: ' + codexUsageState.error);
        return done && done(codexUsageState);
      }
      schedule(CODEX_USAGE_ERR_MS);
      codexUsageState.status = /HTTP 401|HTTP 403/.test(err.message) ? 'expired' : 'error';
      if (codexUsageState.status === 'expired') latchCodexLogin('usage', authSig, err);
      codexUsageState.error = codexUsageState.status === 'expired'
        ? codexLoginRejectedMessage(loginRejectCode(err))
        : 'codex usage fetch failed: ' + err.message;
      console.warn('[nightglass] codex account usage: ' + codexUsageState.error);
      return done && done(codexUsageState);
    }
    codexUsage429Streak = 0;
    codexLoginLatches.usage = null; // the login works (for this call)
    schedule(CODEX_USAGE_OK_MS);
    let j = null;
    try { j = JSON.parse(body); } catch (_) {}
    const stats = normalizeCodexUsage(j);
    if (!stats) {
      schedule(CODEX_USAGE_ERR_MS);
      codexUsageState.status = 'error';
      codexUsageState.error = 'unexpected codex usage response';
      return done && done(codexUsageState);
    }
    codexUsageState.stats = stats;
    codexUsageState.status = 'ok';
    codexUsageState.lastGoodAt = Date.now();
    codexUsageState.error = null;
    // A partial reply stays 'ok' (a new status would read as "stale" in the
    // UI); the flag rides on the stats, and the error text is never logged.
    console.log('[nightglass] codex account usage refreshed (' + stats.buckets.length + ' day bucket(s))' + (stats.partial ? ' (partial)' : ''));
    done && done(codexUsageState);
  });
}

// ---- Codex plan limits (same opt-in) ---------------------------------------
// GET chatgpt.com/backend-api/wham/usage — the account read behind Codex's own
// /status (backend-client get_rate_limits): the plan's 5-hour / weekly
// windows account-wide, current even when no local Codex turn ran lately
// (a rollout snapshot is only as fresh as this device's last turn).
// SAME consent (codexAccountUsage), token, headers and host as wham/profiles/me
// above; plain GET, no query, and NOT the x-openai-codex-luna-reserve header
// (Codex sends it only from clients that can apply Reserve, "not for passive
// account usage readers"). The token is never logged. Only the windows, the
// plan, the credits, the limit-reached reason and the other named limits
// are kept — never account_id / user_id / rate_limit_reset_credits /
// rate_limit_upsell. It SUPPLEMENTS the rollout snapshot: per window the
// fresher reading wins (mergeCodexRate), and a reply without windows (a
// spend-controlled account) leaves the rollouts in charge.
// A test or proxy that redirects the profiles endpoint (BURNGLASS_CODEX_USAGE_API)
// without naming a limits URL (BURNGLASS_CODEX_LIMITS_API) skips this call:
// the token must not go to the real host behind that redirect's back.
const CODEX_LIMITS_API_URL = envv('CODEX_LIMITS_API') ||
  (envv('CODEX_USAGE_API') ? '' : 'https://chatgpt.com/backend-api/wham/usage');
const CODEX_LIMITS_OK_MS = parseInt(envv('CODEX_LIMITS_CACHE_MS'), 10) || 5 * 60 * 1000;
const CODEX_LIMITS_ERR_MS = Math.min(CODEX_LIMITS_OK_MS * 2, 20 * 60 * 1000);
const codexLimitsState = {
  status: 'off',  // off | ok | no-login | expired | error | rate-limited | skipped
  reading: null,  // normalizeCodexLimits() — last good, kept through errors
  fetchedAt: null,
  lastGoodAt: null,
  nextAttemptAt: 0,
  error: null,
};
let codexLimitsInFlight = false;
let codexLimits429Streak = 0;
let codexLimitsOwner = false; // the port owner (set in the listen callback) is the only one that asks

// wham/usage reply → a reading in parseCodexFile's codexRateSnapshot shape
// (windows / latest / plan / credits, + extra), so mergeCodexRate and
// codexMetersFromSnapshot treat it like a rollout reading. Window fields are
// integers here (used_percent, limit_window_seconds, reset_at in unix
// SECONDS); Codex converts the length to minutes rounding up.
function normalizeCodexLimits(j, now = Date.now()) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const rl = j.rate_limit && typeof j.rate_limit === 'object' ? j.rate_limit : null;
  if (!rl && typeof j.plan_type !== 'string') return null; // not this endpoint's shape
  const win = (x) => {
    if (!x || typeof x !== 'object') return null;
    const used = x.used_percent;
    const secs = x.limit_window_seconds;
    const reset = x.reset_at;
    if (typeof used !== 'number' || !isFinite(used) || typeof reset !== 'number' || !isFinite(reset) || reset <= 0) return null;
    return {
      used_percent: used,
      window_minutes: typeof secs === 'number' && isFinite(secs) && secs > 0 ? Math.ceil(secs / 60) : 0,
      resets_at: reset,
    };
  };
  const windows = {};
  const p = rl && win(rl.primary_window);
  const s = rl && win(rl.secondary_window);
  if (p) windows.primary = { ts: now, w: p, src: 'account' };
  if (s) windows.secondary = { ts: now, w: s, src: 'account' };
  const clean = (v, max) => (typeof v === 'string' ? v.replace(CONTROL_CHARS, '').replace(/[​-‏‪-‮⁦-⁩﻿]/g, '').trim().slice(0, max) : '');
  const plan = clean(j.plan_type, 40).toLowerCase();
  const rt = j.rate_limit_reached_type && typeof j.rate_limit_reached_type === 'object' ? j.rate_limit_reached_type.type : null;
  const c = j.credits && typeof j.credits === 'object' ? j.credits : null;
  const extra = [];
  if (Array.isArray(j.additional_rate_limits)) {
    for (const a of j.additional_rate_limits) {
      if (extra.length >= 8) break;
      if (!a || typeof a !== 'object') continue;
      const name = clean(a.limit_name, 40);
      const feature = clean(a.metered_feature, 40);
      if (!name || METER_KEY_RESERVED.has(name) || METER_KEY_RESERVED.has(feature)) continue;
      const ar = a.rate_limit && typeof a.rate_limit === 'object' ? a.rate_limit : null;
      const fmt = (w) => {
        const x = w && win(w);
        return x ? { pct: Math.max(0, Math.min(100, x.used_percent)), windowMinutes: x.window_minutes || null, resetsAt: x.resets_at * 1000 } : null;
      };
      extra.push({ name, feature: feature || null, primary: fmt(ar && ar.primary_window), secondary: fmt(ar && ar.secondary_window) });
    }
  }
  return {
    ts: now,
    windows,
    latest: { ts: now, reached: typeof rt === 'string' ? rt : null, src: 'account' },
    plan: plan ? { ts: now, v: plan } : null,
    credits: c ? { ts: now, v: { has_credits: c.has_credits, unlimited: c.unlimited, balance: c.balance } } : null,
    extra,
  };
}

function refreshCodexLimits(done) {
  if (!codexLimitsOwner) return done && done(codexLimitsState);
  if (!codexUsageEnabled()) { codexLimitsState.status = 'off'; return done && done(codexLimitsState); }
  if (!CODEX_LIMITS_API_URL) { codexLimitsState.status = 'skipped'; return done && done(codexLimitsState); }
  if (codexLimitsInFlight) return done && done(codexLimitsState);
  if (codexLoginLatched('limits', Date.now())) {
    codexLimitsState.status = 'expired';
    codexLimitsState.error = 'codex plan limits: waiting for a fresh Codex login (HTTP ' + codexLoginLatches.limits.code + ')';
    return done && done(codexLimitsState);
  }
  codexLimitsInFlight = true;
  const schedule = (ms) => { codexLimitsState.nextAttemptAt = Date.now() + ms; };
  const authSig = codexAuthSig();
  const auth = readCodexAuth();
  if (!auth) {
    codexLimitsInFlight = false;
    schedule(CODEX_LIMITS_OK_MS);
    codexLimitsState.status = 'no-login';
    codexLimitsState.error = null; // codexUsage already explains the missing login
    return done && done(codexLimitsState);
  }
  const headers = {
    'Authorization': 'Bearer ' + auth.token,
    'Content-Type': 'application/json',
    'User-Agent': BRAND_SLUG + '/' + PULSE_VERSION,
  };
  if (auth.accountId) headers['ChatGPT-Account-Id'] = auth.accountId;
  fetchUrl(CODEX_LIMITS_API_URL, { timeoutMs: 8000, headers }, (err, body) => {
    codexLimitsInFlight = false;
    if (!codexUsageEnabled()) { codexLimitsState.status = 'off'; return done && done(codexLimitsState); }
    codexLimitsState.fetchedAt = Date.now();
    if (err) {
      if (err.status === 429) {
        codexLimits429Streak++;
        let waitMs = null;
        const ra = err.retryAfter;
        if (ra != null) {
          const sec = parseInt(ra, 10);
          if (isFinite(sec) && sec > 0) waitMs = sec * 1000;
          else { const t = Date.parse(ra); if (isFinite(t)) waitMs = t - Date.now(); }
        }
        if (waitMs == null || !isFinite(waitMs) || waitMs <= 0) {
          waitMs = Math.min(CODEX_LIMITS_OK_MS * Math.pow(2, codexLimits429Streak - 1), CODEX_USAGE_429_MAX_MS);
        }
        waitMs = Math.max(5000, Math.min(waitMs, CODEX_USAGE_429_MAX_MS));
        schedule(waitMs);
        codexLimitsState.status = 'rate-limited';
        codexLimitsState.error = codexUsageRateLimitMessage(waitMs);
        console.warn('[nightglass] codex plan limits: ' + codexLimitsState.error);
        return done && done(codexLimitsState);
      }
      schedule(CODEX_LIMITS_ERR_MS);
      codexLimitsState.status = /HTTP 401|HTTP 403/.test(err.message) ? 'expired' : 'error';
      if (codexLimitsState.status === 'expired') latchCodexLogin('limits', authSig, err);
      codexLimitsState.error = 'codex plan limits fetch failed: ' + err.message;
      console.warn('[nightglass] ' + codexLimitsState.error);
      return done && done(codexLimitsState);
    }
    codexLimits429Streak = 0;
    codexLoginLatches.limits = null; // the login works (for this call)
    let j = null;
    try { j = JSON.parse(body); } catch (_) {}
    const reading = normalizeCodexLimits(j);
    if (!reading) {
      schedule(CODEX_LIMITS_ERR_MS);
      codexLimitsState.status = 'error';
      codexLimitsState.error = 'unexpected codex plan limits response';
      return done && done(codexLimitsState);
    }
    schedule(CODEX_LIMITS_OK_MS);
    codexLimitsState.reading = reading;
    codexLimitsState.status = 'ok';
    codexLimitsState.lastGoodAt = Date.now();
    codexLimitsState.error = null;
    console.log('[nightglass] codex plan limits refreshed (' + Object.keys(reading.windows).length + ' window(s))');
    done && done(codexLimitsState);
  });
}

// Lazily refresh on summary builds (same trickle as the token totals) and
// hand the last good reading to the payload merge; null while off.
function codexLimitsForPayload(background) {
  if (!codexLimitsOwner || !codexUsageEnabled() || !CODEX_LIMITS_API_URL) return null;
  const due = !codexLoginLatched('limits', Date.now()) && Date.now() >= (codexLimitsState.nextAttemptAt || 0);
  const bgOk = !background || (Date.now() - (codexLimitsState.fetchedAt || 0) >= BACKGROUND_METERS_MS);
  if (due && bgOk) refreshCodexLimits(); // async; the next poll picks it up
  return codexLimitsState.reading;
}
// The call's own state for payload.codexUsage.limits (additive; no data).
function codexLimitsStatus() {
  return {
    status: !CODEX_LIMITS_API_URL ? 'skipped' : codexLimitsState.status === 'off' ? 'loading' : codexLimitsState.status,
    fetchedAt: codexLimitsState.fetchedAt,
    lastGoodAt: codexLimitsState.lastGoodAt,
    error: codexLimitsState.status === 'rate-limited'
      ? codexUsageRateLimitMessage((codexLimitsState.nextAttemptAt || 0) - Date.now())
      : codexLimitsState.error,
  };
}
function resetCodexLimits(clear) {
  codexLimits429Streak = 0;
  codexLimitsState.nextAttemptAt = 0;
  if (clear) {
    codexLimitsState.status = 'off';
    codexLimitsState.reading = null;
    codexLimitsState.error = null;
    codexLimitsState.fetchedAt = null;
    codexLimitsState.lastGoodAt = null;
  }
}

// Lazily refresh on summary builds; serve the cached state immediately.
// Same background trickle as the Claude meters — a status line / Discord build
// only pokes chatgpt.com when the token totals are already stale.
function codexUsageForPayload(background) {
  if (!codexUsageEnabled()) return { enabled: false };
  const due = !codexLoginLatched('usage', Date.now()) && Date.now() >= (codexUsageState.nextAttemptAt || 0);
  const bgOk = !background || (Date.now() - (codexUsageState.fetchedAt || 0) >= BACKGROUND_METERS_MS);
  if (due && bgOk) {
    refreshCodexUsage(); // async; next poll picks it up
  }
  return {
    enabled: true,
    status: codexUsageState.status === 'off' ? 'loading' : codexUsageState.status,
    stats: codexUsageState.stats,
    fetchedAt: codexUsageState.fetchedAt,
    lastGoodAt: codexUsageState.lastGoodAt,
    error: codexUsageState.status === 'rate-limited'
      ? codexUsageRateLimitMessage((codexUsageState.nextAttemptAt || 0) - Date.now())
      : codexUsageState.error,
  };
}

// ---------------------------------------------------------------------------
// MESHY 3D CREDITS (opt-in, API-key authenticated)
//
// Meshy generates 3D assets and is the first source Pulse reads that has NO
// local log — there is nothing on disk to parse, so this is an authenticated
// API integration modelled on the account meters above, NOT on the transcript
// parsers. Two consents are required before a single byte leaves the machine:
// `meshy: true` in ~/.burnglass/config.json AND a stored `meshyApiKey`.
//
// CREDITS ARE THEIR OWN UNIT. Meshy bills in credits and publishes no
// credit→dollar rate, so credits NEVER enter totals.cost, any period cost,
// planValue, or any other dollar figure in the payload. Inventing a rate would
// produce exactly the kind of confidently-wrong number this project exists to
// remove. payload.meshy is a self-contained block with its own unit.
//
// THE KEY IS A SECRET, AND IT IS THE FIRST CREDENTIAL PULSE STORES (every
// other one is read read-only from a file some other tool wrote). Therefore:
// never logged (not even truncated), never in a payload (`hasKey` is a
// boolean), never in a URL or query string (it travels in an Authorization
// header, and is SET through a POST body for the same reason), and sent to no
// host but Meshy's. fetchUrl deliberately drops custom headers when it
// follows a redirect, so a redirected request can never carry the key
// somewhere else.
//
// Fetching is deliberately gentle — this is a shared third-party API. One
// refresh every ~15 minutes at most; task pages are persisted to
// ~/.burnglass/meshy.json so a restart doesn't re-page the world; paging stops as
// soon as it reaches tasks already known or older than the window; 401 stops
// retrying until the configured key changes; 429/5xx back off and keep the
// last-good numbers on screen.
// ---------------------------------------------------------------------------
const MESHY_API_BASE = String(envv('MESHY_API') || 'https://api.meshy.ai').replace(/\/+$/, '');
// Explicit 0 is honored (timing-sensitive suites disable the cache) — hence
// the isFinite check rather than the usual `|| default`.
const MESHY_OK_MS = (() => {
  const v = parseInt(envv('MESHY_CACHE_MS'), 10);
  return isFinite(v) && v >= 0 ? v : 15 * 60 * 1000;
})();
const MESHY_ERR_MS = Math.min(Math.max(MESHY_OK_MS, 60 * 1000) * 2, 30 * 60 * 1000);
const MESHY_429_MAX_MS = 60 * 60 * 1000;
const MESHY_PAGE_SIZE = 50;   // the API maximum
const MESHY_MAX_PAGES = 6;    // per family per refresh — a hard ceiling on politeness
const MESHY_WINDOW_DAYS = 30; // what `daily` / `month` report
const MESHY_RETAIN_DAYS = 45; // what the sidecar keeps (slack so the window is always full)

// Task families. ONLY text-to-3d is confirmed against the published docs; the
// rest are probed defensively — a 404/405/anything on an unconfirmed family is
// skipped silently and must never fail the refresh. `families` in the payload
// reports which ones actually answered, so the UI can be honest about coverage
// instead of implying a total it cannot see.
const MESHY_FAMILIES = [
  { type: 'text-to-3d', path: '/openapi/v2/text-to-3d', confirmed: true },
  { type: 'image-to-3d', path: '/openapi/v1/image-to-3d' },
  { type: 'multi-image-to-3d', path: '/openapi/v1/multi-image-to-3d' },
  { type: 'text-to-texture', path: '/openapi/v1/text-to-texture' },
  { type: 'retexture', path: '/openapi/v1/retexture' },
  { type: 'remesh', path: '/openapi/v1/remesh' },
  { type: 'rigging', path: '/openapi/v1/rigging' },
  { type: 'animation', path: '/openapi/v1/animation' },
];

const meshyState = {
  status: 'idle',    // idle | ok | stale | error | no-key | disabled
  balance: null,     // credits remaining — kept through errors (last good)
  families: [],      // families that answered on the last successful refresh
  fetchedAt: null,   // when the DATA being served was fetched (last GOOD fetch)
  nextAttemptAt: 0,
  error: null,
  badKeyHash: null,  // fingerprint of the key the API rejected — NEVER the key
};
let meshyInFlight = false;
let meshy429Streak = 0;

function meshyEnabled() { return readConfig().meshy === true; }

// The configured key, if any (presence only — used for `hasKey`).
function meshyConfiguredKey() {
  const k = readConfig().meshyApiKey;
  return typeof k === 'string' && k.trim() ? k.trim() : null;
}
// The key in usable form. It goes straight into an Authorization header, so
// anything with header-invalid characters (a paste that dragged in a newline)
// is rejected here rather than allowed to throw inside http.get.
function meshyApiKey() {
  const k = meshyConfiguredKey();
  return k && HEADER_SAFE.test(k) ? k : null;
}
// Identity of a key WITHOUT the key: lets the 401 latch tell "same bad key
// still configured" from "user changed it" without ever holding the secret in
// a comparable field that could be logged or serialized by accident.
function meshyKeyHash(key) {
  try { return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 16); }
  catch (_) { return null; }
}

// ~/.burnglass/meshy.json — the incremental task cache. Meshy tasks are immutable
// once finished, so remembering them means a restart re-reads one page per
// family instead of the whole account history.
function meshyStorePath() { return path.join(appHome(), 'meshy.json'); }
function emptyMeshyStore() {
  return { version: 1, tasks: {}, pruned: { credits: 0, tasks: 0, byType: {} } };
}
let meshyStore = null;
function readMeshyStore() {
  if (meshyStore) return meshyStore;
  let j = null;
  try { j = JSON.parse(fs.readFileSync(meshyStorePath(), 'utf8')); } catch (_) { /* first run */ }
  const store = emptyMeshyStore();
  if (j && typeof j === 'object') {
    if (j.tasks && typeof j.tasks === 'object') {
      for (const id of Object.keys(j.tasks)) {
        const t = j.tasks[id];
        if (!t || typeof t !== 'object') continue;
        if (typeof t.ts !== 'number' || !isFinite(t.ts)) continue;
        store.tasks[id] = {
          t: typeof t.t === 'string' && t.t ? t.t : 'unknown',
          c: typeof t.c === 'number' && isFinite(t.c) ? t.c : 0,
          ts: t.ts,
          s: typeof t.s === 'string' ? t.s : '',
        };
      }
    }
    const p = j.pruned;
    if (p && typeof p === 'object') {
      if (typeof p.credits === 'number' && isFinite(p.credits)) store.pruned.credits = p.credits;
      if (typeof p.tasks === 'number' && isFinite(p.tasks)) store.pruned.tasks = p.tasks;
      if (p.byType && typeof p.byType === 'object') {
        for (const k of Object.keys(p.byType)) {
          const b = p.byType[k];
          if (!b || typeof b !== 'object') continue;
          store.pruned.byType[k] = {
            credits: typeof b.credits === 'number' && isFinite(b.credits) ? b.credits : 0,
            tasks: typeof b.tasks === 'number' && isFinite(b.tasks) ? b.tasks : 0,
          };
        }
      }
    }
  }
  meshyStore = store;
  return meshyStore;
}
function writeMeshyStore(store) {
  try {
    fs.mkdirSync(appHome(), { recursive: true });
    fs.writeFileSync(meshyStorePath(), JSON.stringify(store));
  } catch (e) {
    // ~/.burnglass unwritable → Nightglass just re-pages next start. Never fatal.
    console.warn('[nightglass] meshy: could not write task cache: ' + e.message);
  }
}

// Drop detail older than the retention window. The task's credits are folded
// into the `pruned` accumulators FIRST, so `allTime` never shrinks merely
// because Pulse stopped keeping the per-task detail.
function pruneMeshyStore(store, now) {
  const cutoff = now - MESHY_RETAIN_DAYS * 86400000;
  for (const id of Object.keys(store.tasks)) {
    const t = store.tasks[id];
    if (t && t.ts >= cutoff) continue;
    if (t) {
      const c = typeof t.c === 'number' && isFinite(t.c) ? t.c : 0;
      store.pruned.credits += c;
      store.pruned.tasks += 1;
      const b = store.pruned.byType[t.t] || (store.pruned.byType[t.t] = { credits: 0, tasks: 0 });
      b.credits += c;
      b.tasks += 1;
    }
    delete store.tasks[id];
  }
}

// Meshy timestamps are documented as epoch MILLISECONDS. Tolerate a seconds
// stamp and an ISO string anyway — a misread timestamp silently moves credits
// into the wrong day.
function meshyTs(v) {
  if (typeof v === 'number' && isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v) { const t = Date.parse(v); if (isFinite(t)) return t; }
  return null;
}

// A list response, whatever envelope it arrives in. The confirmed endpoint
// returns a bare array; the unconfirmed families are probed, so accept the
// common wrappers rather than mis-reporting a real answer as "no such family".
function meshyTaskList(body) {
  let j = null;
  try { j = JSON.parse(body); } catch (_) { return null; }
  if (Array.isArray(j)) return j;
  if (j && typeof j === 'object') {
    for (const k of ['result', 'data', 'tasks', 'items']) {
      if (Array.isArray(j[k])) return j[k];
    }
  }
  return null;
}

// Roll the stored tasks into the payload shape. Day bucketing uses
// localDateStr / localDayStartsBack — the same helpers every other Pulse
// period uses — so a Meshy day lines up exactly with a Pulse day.
function meshyAggregate(store, now) {
  const days = localDayStartsBack(now, MESHY_WINDOW_DAYS);
  const idx = new Map();
  days.forEach((d, i) => idx.set(d, i));
  const daily = days.map((date) => ({ date, credits: 0, tasks: 0 }));
  const todayStr = days[days.length - 1];
  const weekSet = new Set(days.slice(-7));
  const byType = {};
  let today = 0, week = 0, month = 0;
  // allTime starts from the pruned accumulator so it survives retention.
  let allTime = store.pruned.credits || 0;
  for (const id of Object.keys(store.tasks)) {
    const t = store.tasks[id];
    const c = typeof t.c === 'number' && isFinite(t.c) ? t.c : 0;
    allTime += c;
    const b = byType[t.t] || (byType[t.t] = { credits: 0, tasks: 0 });
    b.credits += c;
    b.tasks += 1;
    const ds = localDateStr(t.ts);
    const i = idx.get(ds);
    if (i === undefined) continue; // outside the reported window
    daily[i].credits += c;
    daily[i].tasks += 1;
    // `month` is the trailing 30 local days — the SAME window `daily` covers,
    // so the chart always sums to the headline figure.
    month += c;
    if (weekSet.has(ds)) week += c;
    if (ds === todayStr) today += c;
  }
  // byType is all-time, matching `allTime`, so it folds in the pruned totals.
  for (const k of Object.keys(store.pruned.byType || {})) {
    const p = store.pruned.byType[k];
    const b = byType[k] || (byType[k] = { credits: 0, tasks: 0 });
    b.credits += p.credits || 0;
    b.tasks += p.tasks || 0;
  }
  // Credits are usually whole numbers; round anyway so a fractional plan can
  // never surface float noise like 0.30000000000000004.
  const r = (n) => Math.round(n * 1000) / 1000;
  for (const k of Object.keys(byType)) byType[k].credits = r(byType[k].credits);
  for (const d of daily) d.credits = r(d.credits);
  return {
    credits: { today: r(today), week: r(week), month: r(month), allTime: r(allTime) },
    byType,
    daily,
  };
}

// One authenticated GET. The key rides in a header — NEVER a query string,
// which would land in URLs, logs and Referer headers.
function meshyFetch(pathname, key, cb) {
  fetchUrl(MESHY_API_BASE + pathname, {
    timeoutMs: 10000,
    headers: { 'Authorization': 'Bearer ' + key, 'Accept': 'application/json' },
  }, cb);
}

// Retry-After (seconds or HTTP-date), else exponential backoff — same shape as
// the meters code, which is the established polite-citizen pattern here.
function meshyBackoffMs(err, streak) {
  let waitMs = null;
  const ra = err && err.retryAfter;
  if (ra != null) {
    const sec = parseInt(ra, 10);
    if (isFinite(sec) && sec > 0) waitMs = sec * 1000;
    else { const t = Date.parse(ra); if (isFinite(t)) waitMs = t - Date.now(); }
  }
  if (waitMs == null || !isFinite(waitMs) || waitMs <= 0) {
    waitMs = Math.min(Math.max(MESHY_OK_MS, 60 * 1000) * Math.pow(2, Math.max(0, streak - 1)), MESHY_429_MAX_MS);
  }
  return Math.max(5000, Math.min(waitMs, MESHY_429_MAX_MS));
}

function refreshMeshy(done) {
  const finish = (st) => { done && done(st); };
  if (!meshyEnabled()) { meshyState.status = 'disabled'; return finish(meshyState); }
  const key = meshyApiKey();
  if (!key) {
    meshyState.status = 'no-key';
    meshyState.error = meshyConfiguredKey()
      ? 'The stored Meshy API key has characters that cannot go in an HTTP header — re-paste it.'
      : 'No Meshy API key stored — add one from the dashboard (or set "meshyApiKey" in ' + homeLabel('config.json') + ').';
    return finish(meshyState);
  }
  const keyHash = meshyKeyHash(key);
  if (meshyState.badKeyHash) {
    // A 401 means the key is wrong, not that the network hiccuped. Retrying on
    // a timer would hammer someone else's API forever, so the latch only opens
    // when the CONFIGURED key actually changes.
    if (meshyState.badKeyHash === keyHash) return finish(meshyState);
    meshyState.badKeyHash = null;
    meshyState.error = null;
  }
  if (meshyInFlight) return finish(meshyState);
  meshyInFlight = true;
  const schedule = (ms) => { meshyState.nextAttemptAt = Date.now() + ms; };
  const startedAt = Date.now();
  const cutoffMs = startedAt - MESHY_RETAIN_DAYS * 86400000;
  const store = readMeshyStore();
  const families = [];
  let added = 0, updated = 0;
  let throttled = null;

  const fail = (status, message, backoffMs) => {
    meshyInFlight = false;
    schedule(backoffMs);
    // Keep the last-good balance and the stored tasks on screen: being
    // throttled or offline is not data loss. Only a never-succeeded state is
    // a hard 'error'.
    meshyState.status = status;
    meshyState.error = message;
    console.warn('[nightglass] meshy: ' + message);
    return finish(meshyState);
  };
  const softStatus = () => (meshyState.fetchedAt ? 'stale' : 'error');

  // 1) Balance — the confirmed endpoint, and the auth canary. If this fails
  //    there is no point probing eight list endpoints behind the same key.
  meshyFetch('/openapi/v1/balance', key, (err, body) => {
    if (!meshyEnabled()) { // disabled mid-flight: don't resurrect cleared state
      meshyInFlight = false;
      meshyState.status = 'disabled';
      return finish(meshyState);
    }
    if (err) {
      if (err.status === 401 || err.status === 403) {
        meshyState.badKeyHash = keyHash;
        meshyInFlight = false;
        schedule(MESHY_ERR_MS);
        meshyState.status = 'error';
        meshyState.error = 'Meshy rejected the API key (' + err.message + ') — check the key in the ' +
          'dashboard or ' + homeLabel('config.json') + '. ' + BRAND + ' will not retry until it changes.';
        console.warn('[nightglass] meshy: ' + meshyState.error);
        return finish(meshyState);
      }
      if (err.status === 429) {
        meshy429Streak++;
        const waitMs = meshyBackoffMs(err, meshy429Streak);
        return fail(softStatus(), 'Meshy rate-limited the usage check (HTTP 429) — retrying in ~' +
          Math.max(1, Math.round(waitMs / 60000)) + 'm.', waitMs);
      }
      return fail(softStatus(), 'meshy balance fetch failed: ' + err.message, MESHY_ERR_MS);
    }
    meshy429Streak = 0;
    let balance = null;
    try {
      const j = JSON.parse(body);
      if (j && typeof j.balance === 'number' && isFinite(j.balance)) balance = j.balance;
    } catch (_) { /* handled below */ }
    if (balance == null) {
      return fail(softStatus(), 'unexpected meshy balance response', MESHY_ERR_MS);
    }

    // 2) Task families, SEQUENTIALLY (never eight parallel requests at a
    //    third-party API), each paged only as far as it needs to be.
    const walkFamily = (fi) => {
      if (throttled || fi >= MESHY_FAMILIES.length) return finishRefresh();
      const fam = MESHY_FAMILIES[fi];
      let answered = false;
      const page = (pageNum) => {
        if (pageNum > MESHY_MAX_PAGES) return walkFamily(fi + 1);
        const q = '?page_num=' + pageNum + '&page_size=' + MESHY_PAGE_SIZE + '&sort_by=-created_at';
        meshyFetch(fam.path + q, key, (err2, body2) => {
          if (err2) {
            if (err2.status === 429) { throttled = err2; return finishRefresh(); }
            // Anything else on an UNCONFIRMED family (404/405/500/parse) just
            // means this account or API version has no such list endpoint.
            // Skip it silently — one missing family must never fail the run.
            return walkFamily(fi + 1);
          }
          const list = meshyTaskList(body2);
          if (!Array.isArray(list)) return walkFamily(fi + 1);
          if (!answered) { answered = true; families.push(fam.type); }
          let changed = 0, reachedOld = false;
          for (const raw of list) {
            if (!raw || typeof raw !== 'object') continue;
            const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
            if (!id) continue;
            const ts = meshyTs(raw.created_at);
            if (ts == null) continue;
            // Sorted newest-first, so an old task means the rest of this
            // family is older still.
            if (ts < cutoffMs) { reachedOld = true; continue; }
            const credits = typeof raw.consumed_credits === 'number' && isFinite(raw.consumed_credits)
              ? raw.consumed_credits : 0;
            // Prefer the task's OWN type when it reports one — a family
            // endpoint can return more than one task type.
            const type = typeof raw.type === 'string' && raw.type ? raw.type.toLowerCase() : fam.type;
            const status = typeof raw.status === 'string' ? raw.status : '';
            const prev = store.tasks[id];
            // Already known AND unchanged → nothing to record. (A running task
            // whose credits or status moved still counts as changed, so an
            // in-progress task is not frozen at its first-seen value.)
            if (prev && prev.c === credits && prev.s === status && prev.t === type) continue;
            store.tasks[id] = { t: type, c: credits, ts, s: status };
            if (prev) updated++; else added++;
            changed++;
          }
          // Stop paging this family when the page told us nothing new, when it
          // ran past the retention window, or when it was the last page.
          if (changed === 0 || reachedOld || list.length < MESHY_PAGE_SIZE) return walkFamily(fi + 1);
          page(pageNum + 1);
        });
      };
      page(1);
    };

    const finishRefresh = () => {
      meshyInFlight = false;
      if (!meshyEnabled()) { meshyState.status = 'disabled'; return finish(meshyState); }
      pruneMeshyStore(store, Date.now());
      writeMeshyStore(store);
      meshyState.balance = balance;
      if (throttled) {
        // A throttled walk stopped early, so `families` is a partial list —
        // publishing it would understate coverage. Keep the last complete one.
        meshy429Streak++;
        const waitMs = meshyBackoffMs(throttled, meshy429Streak);
        schedule(waitMs);
        // Partial data was still merged and the balance is fresh — 'stale'
        // says "some of this may be behind", which is the honest word.
        meshyState.status = 'stale';
        meshyState.error = 'Meshy rate-limited the task listing (HTTP 429) — retrying in ~' +
          Math.max(1, Math.round(waitMs / 60000)) + 'm.';
        console.warn('[nightglass] meshy: ' + meshyState.error);
        return finish(meshyState);
      }
      // A complete walk: report exactly what answered THIS time, even if that
      // is nothing — a stale coverage list would imply totals Pulse can't see.
      meshyState.families = families;
      schedule(MESHY_OK_MS);
      meshyState.status = 'ok';
      meshyState.fetchedAt = Date.now();
      meshyState.error = families.length ? null : 'no Meshy task endpoints answered — credits shown are balance only';
      // NOTE: nothing here logs the key, the balance aside. Task prompts are
      // never stored or logged either.
      console.log('[nightglass] meshy refreshed (' + balance + ' credits left, ' +
        families.length + ' family/families, +' + added + ' new / ' + updated + ' updated task(s), ' +
        (Date.now() - startedAt) + 'ms)');
      return finish(meshyState);
    };

    walkFamily(0);
  });
}

// Lazily refresh on summary builds and serve the cached aggregate immediately —
// same trickle discipline as the meters: a status line / Discord build only
// pokes Meshy when the numbers are already well out of date.
function meshyForPayload(background) {
  const enabled = meshyEnabled();
  const hasKey = !!meshyConfiguredKey();
  const blank = () => ({ credits: { today: 0, week: 0, month: 0, allTime: 0 }, byType: {}, daily: [] });
  if (!enabled) {
    // No consent → nothing fetched, nothing read, nothing reported.
    return { enabled: false, hasKey, status: 'disabled', balance: null, ...blank(), families: [], fetchedAt: null, error: null };
  }
  if (!hasKey) {
    return {
      enabled: true, hasKey: false, status: 'no-key', balance: null, ...blank(), families: [], fetchedAt: null,
      error: 'No Meshy API key stored — add one from the dashboard (or set "meshyApiKey" in ' + homeLabel('config.json') + ').',
    };
  }
  const due = Date.now() >= (meshyState.nextAttemptAt || 0);
  const bgOk = !background || (Date.now() - (meshyState.fetchedAt || 0) >= BACKGROUND_METERS_MS);
  if (due && bgOk) refreshMeshy(); // async; the next poll picks it up
  const agg = meshyAggregate(readMeshyStore(), Date.now());
  return {
    enabled: true,
    hasKey: true, // the boolean is the ONLY thing about the key that ever ships
    // 'idle' means the first fetch hasn't landed yet: the stored numbers are
    // real but unconfirmed, which is exactly what 'stale' says.
    status: meshyState.status === 'idle' || meshyState.status === 'disabled' ? 'stale' : meshyState.status,
    balance: meshyState.balance,
    credits: agg.credits,
    byType: agg.byType,
    daily: agg.daily,
    families: (meshyState.families || []).slice(),
    fetchedAt: meshyState.fetchedAt,
    error: meshyState.error,
  };
}

// ---------------------------------------------------------------------------
// ANTHROPIC API USAGE (opt-in, Admin-key authenticated)
//
// Usage of a Claude Console ORGANIZATION (API keys, Workbench, batches, managed
// agents…) as one more spend source, 'anthropic-api'. Nothing on disk logs it,
// so — like Meshy — it is read from an authenticated API, with TWO consents:
// `anthropicApi: true` AND a stored `anthropicAdminKey` (an Admin API key,
// sk-ant-admin01-…, that only an org admin can create; individual Console
// accounts must set up an organization first, and Team-plan orgs have none).
//
// TWO FEEDS, NEVER BOTH FOR ONE HOUR:
//   billed   — GET /v1/organizations/analytics/usage + /cost (beta header
//              analytics-usage-cost-2026-08-24), hourly buckets grouped by
//              product × model × api_key_id. `cost.amount` (post-discount,
//              pre-credit, CENTS as a decimal string) is taken verbatim → USD.
//              Complete only up to `data_refreshed_at` (4–24 h behind); later
//              hours are dropped and fetched again next time.
//   estimate — the hours AFTER that from the legacy hourly token report
//              GET /v1/organizations/usage_report/messages (~30 min lag,
//              tokens only), priced at LIST price through priceFor and flagged
//              `estimate`. A billed refresh that covers an hour deletes its
//              estimate rows, so an hour is billed or estimated, never both.
//
// NO DOUBLE COUNTING WITH CLAUDE CODE. Claude Code on this PC is already
// counted from its local transcripts, and the org report contains the same
// calls when Claude Code runs on this org. Billed rows carry a `product`:
// claude_code / cowork / chat_cowork_unified (and cc_*) are left out, and so
// is every row Nightglass can't attribute (no product label with a model,
// "other", a value it doesn't know) — the user chose "err toward not counting".
// The legacy report has NO product, so an estimate row counts only when its
// API key is PROVEN clean by the billed data (the key had API-product usage
// and never any Claude Code or unattributed usage); keyless rows (Console
// sign-in, Workbench) and keys the billed data hasn't seen yet are withheld
// until the billed figure covers them. Everything left out is reported in
// payload.anthropicApi.excluded so the UI can say so. Config
// `anthropicApiIncludeClaudeCode: true` (Claude Code on this org runs only on
// OTHER machines) turns every Claude Code exclusion off. OTHER local agents
// (Cline, Roo Code, Continue, custom sources) calling the API with a key of
// this org are counted twice unless their keys are listed in
// `anthropicApiExcludeKeys` (docs + UI say so).
//
// THE ARCHIVE: fully billed days are sealed like every source; on a day the
// store still holds completely billed (anthropicApiCoverage) the store wins
// per DAY, so an archived API row it no longer has (excluded since, revised
// away, another organization after a key change) is skipped and retired.
//
// THE KEY: set through a POST body, stored in config.json (user-only 0600
// on POSIX, tightened when the file already existed), never logged, never in a payload (`hasKey` only), never in a
// URL, sent in `x-api-key` ONLY to the Anthropic API base, and requests here
// never follow a redirect (redirects: 0). Only the port owner fetches and
// writes <home>/anthropic-api.json (rows only — no key, nothing derived from
// it). Refused while the live home IS the legacy ~/.pulse (rule 3b: the key
// would be copied by the next migration and could never be scrubbed there).
// ---------------------------------------------------------------------------
const ANTHROPIC_ADMIN_BASE = String(envv('ANTHROPIC_ADMIN_API') || 'https://api.anthropic.com').replace(/\/+$/, '');
const ANTHROPIC_API_VERSION = '2026-10-21';
const ANTHROPIC_ANALYTICS_BETA = 'analytics-usage-cost-2026-08-24';
function aapiEnvMs(name, dflt) {
  const v = parseInt(envv(name), 10);
  return isFinite(v) && v >= 0 ? v : dflt; // explicit 0 honoured (test hook)
}
// Billed data refreshes about every 4 h upstream: polling hourly gains
// nothing faster. The estimate feed lags ~30 min.
const AAPI_BILLED_MS = aapiEnvMs('ANTHROPIC_ADMIN_BILLED_MS', 60 * 60 * 1000);
const AAPI_ESTIMATE_MS = aapiEnvMs('ANTHROPIC_ADMIN_ESTIMATE_MS', 15 * 60 * 1000);
const AAPI_ERR_MS = 10 * 60 * 1000;
const AAPI_429_MAX_MS = 60 * 60 * 1000;
// Pause between two requests of one refresh (the analytics API's documented
// default is 60 requests per minute per ORGANIZATION, shared with whatever
// else reads it). Test hook: 0.
const AAPI_PACE_MS = aapiEnvMs('ANTHROPIC_ADMIN_PACE_MS', 1100);
const AAPI_BACKFILL_DAYS = 90;   // first enable reads this far back
const AAPI_RETAIN_DAYS = 100;    // the store keeps this many local days; the archive keeps older ones
const AAPI_REVISE_MS = 24 * 60 * 60 * 1000; // re-read the current month this often (values are revised)
const AAPI_RECENT_MS = 48 * HOUR_MS;        // every billed refresh re-reads this much before the last cutoff
const AAPI_SPAN_MS = 30 * 24 * HOUR_MS;     // per request (the API caps a range at 31 days)
const AAPI_EST_MAX_HOURS = 168;             // estimate window cap (one legacy page of 1h buckets)
const AAPI_MAX_PAGES = 60;                  // per request series — a hard politeness ceiling
const AAPI_STORE_MAX_BYTES = 16 * 1024 * 1024;
const AAPI_ANALYTICS_FLOOR = Date.UTC(2026, 0, 1); // starting_at may not be earlier
const AAPI_USER_AGENT = BRAND + '/' + PULSE_VERSION + ' (' + REPO_URL + ')';
// Products that may also be in THIS PC's local logs (Claude Code transcripts,
// incl. Desktop / Cowork sessions) — left out unless the user opts in.
const AAPI_LOCAL_PRODUCTS = new Set(['claude_code', 'cowork', 'chat_cowork_unified']);
// Products no Claude Code transcript holds — counted. NOTE: a plain Messages
// API call made by ANOTHER locally-logged agent (Cline, Roo Code, Continue, a
// custom source) with a key of this org is in that agent's own source too —
// `anthropicApiExcludeKeys` leaves such keys out (docs say so).
// `cc_security_autopatch` is Claude Security's own cloud work: no local log.
const AAPI_API_PRODUCTS = new Set(['messages_api', 'message_batches_api', 'claude_console', 'managed_agents_api',
  'chat', 'office_agent', 'claude_in_chrome', 'claude_design', 'claude_tag', 'cc_security_autopatch']);
// Labels for rows that carry no model (cost_type of a model-less cost row).
const AAPI_NOMODEL_LABELS = { code_execution: 'code-execution', web_search: 'web-search', session_usage: 'agent-sessions' };
const AAPI_ID_RE = /^[A-Za-z0-9._:@/[\]+-]{1,100}$/;
const AAPI_PRODUCT_RE = /^[a-z0-9_]{1,48}$/;

const aapiState = {
  status: 'idle',      // idle | ok | stale | error | expired | disabled | missing-key | unavailable
  fetchedAt: null,     // last refresh attempt that answered
  lastGoodAt: null,    // last fully successful billed refresh
  error: null,
  estimateError: null, // the estimate feed's own trouble (billed may still be fine)
  nextBilledAt: 0,
  nextEstimateAt: 0,
  badKeyHash: null,    // fingerprint of a rejected key — NEVER the key
  billedLimited: false,   // the last billed failure was a 429: `error` is re-rendered from nextBilledAt
  estimateLimited: false, // same for the estimate feed (nextEstimateAt)
  billedUnavailable: false, // the analytics endpoints answered 400 (e.g. HIPAA readiness): no billed data will come
};
let aapiInFlight = false;
let aapi429Streak = 0;
let aapiErrStreak = 0;          // non-429 billed failures in a row (doubling retry)
let aapiSpanMs = null;          // per-request span; halved after a "too many pages" (busy orgs)
let aapiGoodKeyHash = null;     // fingerprint of the key the last billed read succeeded with — NEVER the key
let aapiLastKeyHash = null;     // fingerprint of the key the last refresh used (a locked config.json can't be read)
// Set when a dashboard "off" could not be saved to config.json: the source is
// off for THIS session anyway (no requests, no figures) — the user asked.
let aapiSessionOff = false;
// Only the process that owns the port fetches and writes the store (set in
// the listen callback); short-lived commands (--summary) only read it.
let anthropicApiOwner = false;

function anthropicApiEnabled() { return !aapiSessionOff && readConfig().anthropicApi === true; }
function anthropicApiConfiguredKey() {
  const k = readConfig().anthropicAdminKey;
  return typeof k === 'string' && k.trim() ? k.trim() : null;
}
function anthropicApiKey() {
  const k = anthropicApiConfiguredKey();
  return k && HEADER_SAFE.test(k) ? k : null;
}
function anthropicApiIncludeClaudeCode() { return readConfig().anthropicApiIncludeClaudeCode === true; }
// API key ids (apikey_…) the user leaves out: keys another locally-logged
// agent (Cline, Roo Code, Continue, a custom source) uses, whose calls that
// agent's own source already counts. Billed AND estimated rows of these keys
// are left out (reported as excluded.*.excludedKeys) — even with
// anthropicApiIncludeClaudeCode, which is about Claude Code only.
function anthropicApiExcludedKeys() {
  const v = readConfig().anthropicApiExcludeKeys;
  const out = new Set();
  if (Array.isArray(v)) for (const k of v.slice(0, 100)) { const id = aapiId(typeof k === 'string' ? k.trim() : null); if (id) out.add(id); }
  return out;
}
// The same three reasons as phone access: a live home that IS ~/.pulse.
function anthropicApiLegacyHomeReason() {
  if (!sameEntry(appHome(), legacyHomePath())) return null;
  const head = BRAND + ' is using its old Pulse data folder (' + homeLabel() + '), where Anthropic API usage never stores an Admin key. ';
  if (explicitHome()) return head + 'Point NIGHTGLASS_HOME at another folder to use it.';
  if ((homeMigration && homeMigration.status === 'failed') || homeMigrationPending()) {
    return head + 'It becomes available once the move to ~/.burnglass succeeds (' + BRAND + ' retries it at its next start).';
  }
  return BRAND + '’s data folder ~/.burnglass and the old Pulse folder ~/.pulse are the same folder here (one is a link ' +
    'to the other), and Anthropic API usage never stores an Admin key in the old folder. Make ~/.burnglass a separate folder to use it.';
}

// ---- the store (<home>/anthropic-api.json) ----
// { v:1, billedFrom, billedThrough, dataRefreshedAt, revisedAt, estFrom, estTo,
//   billed: [{h,p,m,nm?,k,i,o,cr,w5,w1,ws,rq,c}], est: [{h,m,k,t,s,g,x,i,o,cr,w5,w1,ws}] }
// h = UTC hour start (ms), p = product, m = model (or a label when nm = 1),
// k = api_key_id, c = billed USD, rq = requests. No key, nothing derived from one.
function anthropicApiStorePath() {
  return sameEntry(appHome(), legacyHomePath()) ? null : path.join(appHome(), 'anthropic-api.json');
}
function emptyAapiStore() {
  return { v: 1, billedFrom: null, billedThrough: null, dataRefreshedAt: null, revisedAt: 0, estFrom: null, estTo: null, keptFrom: null, billed: [], est: [] };
}
let aapiStoreMemo = { sig: '', store: null, ver: 0 };
const aapiNum = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && isFinite(n) && n >= 0 ? n : 0; };
const aapiTs = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);
function aapiId(v) { return typeof v === 'string' && AAPI_ID_RE.test(v) ? v : null; }
function aapiProduct(v) {
  if (v === null || v === undefined) return null;
  return typeof v === 'string' && AAPI_PRODUCT_RE.test(v) ? v : 'invalid';
}
function aapiTokens(r) {
  return { i: aapiNum(r.i), o: aapiNum(r.o), cr: aapiNum(r.cr), w5: aapiNum(r.w5), w1: aapiNum(r.w1), ws: aapiNum(r.ws) };
}
// Re-validates every field: the file is ours, but a hand edit or a torn
// write must never put a non-number into a cost total.
function validAapiStore(j) {
  const s = emptyAapiStore();
  if (!j || typeof j !== 'object' || j.v !== 1) return s;
  s.billedFrom = aapiTs(j.billedFrom); s.billedThrough = aapiTs(j.billedThrough);
  // A cutoff in the future (a clock that was behind, a broken reply) would
  // mark unread hours billed for good (it only ever grows): drop it.
  if (s.billedThrough != null && s.billedThrough > Date.now() + HOUR_MS) s.billedThrough = null;
  s.dataRefreshedAt = aapiTs(j.dataRefreshedAt); s.revisedAt = aapiTs(j.revisedAt) || 0;
  s.estFrom = aapiTs(j.estFrom); s.estTo = aapiTs(j.estTo); s.keptFrom = aapiTs(j.keptFrom);
  if (Array.isArray(j.billed)) for (const r of j.billed) {
    if (!r || typeof r !== 'object' || !aapiTs(r.h)) continue;
    const m = aapiId(r.m);
    if (!m) continue;
    const c = typeof r.c === 'number' && isFinite(r.c) ? r.c : 0;
    s.billed.push({ h: r.h, p: aapiProduct(r.p), m, nm: r.nm === 1 ? 1 : 0, k: aapiId(r.k), ...aapiTokens(r),
      rq: aapiNum(r.rq), c });
  }
  if (Array.isArray(j.est)) for (const r of j.est) {
    if (!r || typeof r !== 'object' || !aapiTs(r.h)) continue;
    const m = aapiId(r.m);
    if (!m) continue;
    s.est.push({ h: r.h, m, k: aapiId(r.k), t: aapiId(r.t) || 'standard', s: r.s === 'fast' ? 'fast' : 'standard',
      g: r.g === 'us' ? 'us' : '', x: r.x === 1 ? 1 : 0, ...aapiTokens(r) });
  }
  return s;
}
function readAapiStore() {
  const p = anthropicApiStorePath();
  if (!p) return emptyAapiStore();
  let st = null;
  try { st = fs.statSync(p); } catch (_) { /* none yet */ }
  const sig = st ? st.mtimeMs + ':' + st.size : 'none';
  if (aapiStoreMemo.store && aapiStoreMemo.sig === sig) return aapiStoreMemo.store;
  let store = emptyAapiStore();
  if (st && st.size <= AAPI_STORE_MAX_BYTES) {
    try { store = validAapiStore(JSON.parse(fs.readFileSync(p, 'utf8'))); }
    catch (_) { console.warn('[nightglass] anthropic api: ignoring an unreadable ' + homeLabel('anthropic-api.json')); }
  } else if (st) console.warn('[nightglass] anthropic api: ignoring an oversized ' + homeLabel('anthropic-api.json'));
  aapiStoreMemo = { sig, store, ver: aapiStoreMemo.ver + 1 };
  return store;
}
// The store was changed in place: readers of the memo (the entries memo keys
// on `ver`) must see it at once, even before — or without — a write.
function aapiStoreTouched(store) {
  if (aapiStoreMemo.store === store) aapiStoreMemo = { sig: aapiStoreMemo.sig, store, ver: aapiStoreMemo.ver + 1 };
}
// Keeps the WRITTEN store under the read cap: a store the next start refuses
// would re-run the whole backfill on every restart (and --summary would show
// nothing). First, billed rows older than 7 days lose their api_key_id (only
// recent keys classify estimates; a key in anthropicApiExcludeKeys keeps it)
// and merge per (hour, product, model). Still too big: the oldest local days
// go, and `keptFrom` records where the rows now start (the archive keeps
// sealed days; coverage never claims a day the store no longer holds).
let aapiTrimLogged = false;
function compactAapiStore(store, maxBytes, now) {
  let json = JSON.stringify(store);
  if (Buffer.byteLength(json) <= maxBytes) return json;
  const edge = now - 7 * 24 * HOUR_MS;
  const keepKeys = anthropicApiExcludedKeys();
  const map = new Map(), keep = [];
  for (const r of store.billed) {
    if (r.h >= edge || (r.k && keepKeys.has(r.k))) { keep.push(r); continue; }
    const id = r.h + '|' + r.p + '|' + r.m + '|' + r.nm;
    const a = map.get(id);
    if (!a) { map.set(id, { ...r, k: null }); continue; }
    a.i += r.i; a.o += r.o; a.cr += r.cr; a.w5 += r.w5; a.w1 += r.w1; a.ws += r.ws; a.rq += r.rq; a.c += r.c;
  }
  store.billed = Array.from(map.values()).concat(keep).sort((a, b) => a.h - b.h);
  json = JSON.stringify(store);
  let trimmed = false;
  while (Buffer.byteLength(json) > maxBytes && store.billed.length) {
    const d = new Date(startOfLocalDay(store.billed[0].h));
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    store.billed = store.billed.filter((r) => r.h >= next);
    store.keptFrom = Math.max(store.keptFrom || 0, next);
    json = JSON.stringify(store);
    trimmed = true;
  }
  if (trimmed && !aapiTrimLogged) {
    aapiTrimLogged = true;
    console.warn('[nightglass] anthropic api: the organization’s usage is too large to keep ' + AAPI_RETAIN_DAYS +
      ' days in ' + homeLabel('anthropic-api.json') + '; it now starts ' + localDateStr(store.keptFrom) + ' (sealed days stay in the archive)');
  }
  return json;
}
function writeAapiStore(store) {
  const p = anthropicApiStorePath();
  if (!p || !anthropicApiOwner) return;
  const tmp = p + '.tmp';
  try {
    fs.mkdirSync(appHome(), { recursive: true });
    fs.writeFileSync(tmp, compactAapiStore(store, AAPI_STORE_MAX_BYTES, Date.now()));
    fs.renameSync(tmp, p);
    let sig = 'none';
    try { const st = fs.statSync(p); sig = st.mtimeMs + ':' + st.size; } catch (_) {}
    aapiStoreMemo = { sig, store, ver: aapiStoreMemo.ver + 1 };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    // The in-memory store was already changed: keep serving it, consistently.
    aapiStoreTouched(store);
    console.warn('[nightglass] anthropic api: could not write ' + homeLabel('anthropic-api.json') + ': ' + e.message);
  }
}
function removeAapiStore() {
  const p = anthropicApiStorePath();
  if (p) { try { fs.unlinkSync(p); } catch (_) {} }
  aapiStoreMemo = { sig: '', store: null, ver: aapiStoreMemo.ver + 1 };
}
function aapiRetainCutoff(now) { return localDateStr(startOfLocalDay(now) - (AAPI_RETAIN_DAYS - 1) * 24 * HOUR_MS); }
function pruneAapiStore(store, now) {
  const cutoff = aapiRetainCutoff(now);
  store.billed = store.billed.filter((r) => localDateStr(r.h) >= cutoff);
  store.est = store.est.filter((r) => store.billedThrough == null || r.h >= store.billedThrough);
}
// The local days the store holds COMPLETELY billed — [first, last] as
// YYYY-MM-DD, or null. On those days the store is authoritative over the
// archive per DAY, not per cell: an archived API cell with no live
// counterpart is usage the user has since excluded, a billed figure revised
// away, or another organization's (a key change) — counting it would double
// count. Off, no store or nothing billed yet → null (the archive counts as is).
function anthropicApiCoverage(now) {
  if (!anthropicApiEnabled()) return null;
  const store = readAapiStore();
  if (store.billedFrom == null || store.billedThrough == null) return null;
  let from = Math.max(store.billedFrom, store.keptFrom || 0);
  const s = startOfLocalDay(from);
  if (s !== from) { const d = new Date(s); from = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); }
  let first = localDateStr(from);
  const cutoff = aapiRetainCutoff(now);
  if (first < cutoff) first = cutoff;
  const last = localDateStr(startOfLocalDay(store.billedThrough) - 1);
  return first <= last ? { first, last } : null;
}
const aapiCovers = (cov, ds) => !!cov && ds >= cov.first && ds <= cov.last;

// ---- requests ----
const floorUtcHour = (ts) => Math.floor(ts / HOUR_MS) * HOUR_MS;
const aapiIso = (ts) => new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z');
// One GET. Array params keep their literal `[]` (the documented form; the URL
// parser leaves brackets in a query alone); values are percent-encoded. The
// key rides in a header only, and no redirect is followed.
function aapiGet(pathname, params, key, beta, cb) {
  const qs = params.map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const headers = { 'x-api-key': key, 'anthropic-version': ANTHROPIC_API_VERSION, 'Accept': 'application/json', 'User-Agent': AAPI_USER_AGENT };
  if (beta) headers['anthropic-beta'] = ANTHROPIC_ANALYTICS_BETA;
  fetchUrl(ANTHROPIC_ADMIN_BASE + pathname + (qs ? '?' + qs : ''), { timeoutMs: 30000, redirects: 0, headers }, cb);
}
let aapiLastRequestAt = 0;
function aapiPaced(fn) {
  const wait = Math.max(0, aapiLastRequestAt + AAPI_PACE_MS - Date.now());
  const go = () => { aapiLastRequestAt = Date.now(); fn(); };
  if (wait > 0) setTimeout(go, wait); else go();
}
// Every page of one request series → { rows, refreshedAt } (the newest page's
// data_refreshed_at is not trusted over an older one: the MINIMUM wins). An
// expired cursor (410) restarts the series once from page 1. `still` is asked
// before EVERY page: once the user turns the source off or removes / replaces
// the key, not one more request goes out with the old key (a cancelled series
// calls back with err.cancelled; callers see !still() and just end). A page
// claiming more without a usable cursor, or repeating a cursor, fails the
// series — never a truncated result taken as complete.
function aapiPaged(pathname, params, key, beta, cb, still) {
  let rows = [], refreshed = null, sawRefreshed = false, pages = 0, restarted = false;
  let seen = new Set();
  const fail = (msg, extra) => { const e = Object.assign(new Error(msg), { status: 0 }, extra || {}); cb(e); };
  const step = (page) => {
    if (still && !still()) return fail('cancelled', { cancelled: true });
    if (pages >= AAPI_MAX_PAGES) return fail('too many pages', { tooManyPages: true });
    pages++;
    aapiPaced(() => {
      if (still && !still()) return fail('cancelled', { cancelled: true });
      aapiGet(pathname, page ? params.concat([['page', page]]) : params, key, beta, (err, body) => {
      if (err) {
        if (err.status === 410 && !restarted) { restarted = true; rows = []; refreshed = null; sawRefreshed = false; seen = new Set(); return step(null); }
        return cb(err);
      }
      let j = null;
      try { j = JSON.parse(body); } catch (_) { /* below */ }
      if (!j || typeof j !== 'object' || !Array.isArray(j.data)) return cb(new Error('unexpected response shape'));
      for (const r of j.data) rows.push(r);
      if (Object.prototype.hasOwnProperty.call(j, 'data_refreshed_at')) {
        const t = typeof j.data_refreshed_at === 'string' ? Date.parse(j.data_refreshed_at) : NaN;
        if (isFinite(t)) { sawRefreshed = true; refreshed = refreshed == null ? t : Math.min(refreshed, t); }
      }
      if (j.has_more === true) {
        if (typeof j.next_page !== 'string' || !j.next_page) return fail('incomplete pagination (more pages, no cursor)');
        if (seen.has(j.next_page)) return fail('incomplete pagination (a cursor came back twice)');
        seen.add(j.next_page);
        return step(j.next_page);
      }
      cb(null, { rows, refreshedAt: sawRefreshed ? refreshed : null });
      });
    });
  };
  step(null);
}
// Cents as a decimal string ("41280.000000") or a number → USD. Never a
// non-finite value (a 400-digit string parses to Infinity).
function aapiCentsToUsd(v) {
  let n = 0;
  if (typeof v === 'number' && isFinite(v)) n = v / 100;
  else if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) n = Number(v.trim()) / 100;
  return isFinite(n) ? n : 0;
}
function aapiUsageTokens(u) {
  const cc = u && u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : {};
  const st = u && u.server_tool_use && typeof u.server_tool_use === 'object' ? u.server_tool_use : {};
  return {
    i: aapiNum(u && u.uncached_input_tokens), o: aapiNum(u && u.output_tokens), cr: aapiNum(u && u.cache_read_input_tokens),
    w5: aapiNum(cc.ephemeral_5m_input_tokens), w1: aapiNum(cc.ephemeral_1h_input_tokens), ws: aapiNum(st.web_search_requests),
  };
}
// Usage rows + cost rows of the analytics API → billed store records, one per
// (hour, product, model, key). A model-less row gets a label instead
// (code execution has no model; a model-less cost row is named by cost_type).
function aapiBilledRecords(usageRows, costRows) {
  const map = new Map();
  const rec = (h, p, m, nm, k) => {
    const id = h + '|' + p + '|' + m + '|' + k;
    let r = map.get(id);
    if (!r) { r = { h, p, m, nm, k, i: 0, o: 0, cr: 0, w5: 0, w1: 0, ws: 0, rq: 0, c: 0 }; map.set(id, r); }
    return r;
  };
  const head = (row) => {
    if (!row || typeof row !== 'object') return null;
    const t = typeof row.starting_at === 'string' ? Date.parse(row.starting_at) : NaN;
    if (!isFinite(t)) return null;
    const g = row.group && typeof row.group === 'object' ? row.group : {};
    return { h: floorUtcHour(t), p: aapiProduct(g.product), model: aapiId(g.model), k: aapiId(g.api_key_id), g };
  };
  for (const row of usageRows) {
    const x = head(row);
    if (!x) continue;
    const u = row.usage && typeof row.usage === 'object' ? row.usage : {};
    const r = rec(x.h, x.p, x.model || 'code-execution', x.model ? 0 : 1, x.k);
    const t = aapiUsageTokens(u);
    r.i += t.i; r.o += t.o; r.cr += t.cr; r.w5 += t.w5; r.w1 += t.w1; r.ws += t.ws;
    r.rq += aapiNum(u.requests);
  }
  for (const row of costRows) {
    const x = head(row);
    if (!x) continue;
    const c = row.cost && typeof row.cost === 'object' ? row.cost : {};
    const ct = typeof x.g.cost_type === 'string' ? x.g.cost_type : '';
    const label = x.model || AAPI_NOMODEL_LABELS[ct] || 'unknown-model';
    rec(x.h, x.p, label, x.model ? 0 : 1, x.k).c += aapiCentsToUsd(c.amount);
  }
  return Array.from(map.values());
}
// Legacy usage_report buckets → estimate store records.
function aapiEstimateRecords(buckets) {
  const out = [];
  for (const b of buckets) {
    if (!b || typeof b !== 'object' || !Array.isArray(b.results)) continue;
    const t = typeof b.starting_at === 'string' ? Date.parse(b.starting_at) : NaN;
    if (!isFinite(t)) continue;
    for (const r of b.results) {
      if (!r || typeof r !== 'object') continue;
      const tk = aapiUsageTokens(r);
      if (!(tk.i || tk.o || tk.cr || tk.w5 || tk.w1 || tk.ws)) continue;
      out.push({
        h: floorUtcHour(t), m: aapiId(r.model) || 'unknown-model', k: aapiId(r.api_key_id),
        t: aapiId(r.service_tier) || 'standard', s: r.speed === 'fast' ? 'fast' : 'standard',
        g: r.inference_geo === 'us' ? 'us' : '', x: r.context_window === '200k-1M' ? 1 : 0, ...tk,
      });
    }
  }
  return out;
}
// Retry-After (seconds or HTTP-date), else doubling from a minute.
function aapiBackoffMs(err, streak) {
  let waitMs = null;
  const ra = err && err.retryAfter;
  if (ra != null) {
    const sec = parseInt(ra, 10);
    if (isFinite(sec) && sec > 0) waitMs = sec * 1000;
    else { const t = Date.parse(ra); if (isFinite(t)) waitMs = t - Date.now(); }
  }
  if (waitMs == null || !isFinite(waitMs) || waitMs <= 0) {
    waitMs = Math.min(60 * 1000 * Math.pow(2, Math.max(0, streak - 1)), AAPI_429_MAX_MS);
  }
  return Math.max(5000, Math.min(waitMs, AAPI_429_MAX_MS));
}
// Where the next billed read starts: the whole backfill on a fresh store, the
// current month (+ the previous one until the 8th, while Anthropic may still
// revise it) once a day, else the last 48 h before the previous cutoff.
function aapiBilledStart(store, now) {
  const floor = Math.max(AAPI_ANALYTICS_FLOOR, floorUtcHour(now - 364 * 24 * HOUR_MS));
  const backfill = Math.max(floor, startOfLocalDay(now - (AAPI_BACKFILL_DAYS - 1) * 24 * HOUR_MS));
  if (store.billedFrom == null || store.billedFrom > backfill + 24 * HOUR_MS) return { start: backfill, revise: true };
  const recent = Math.max(store.billedFrom, floorUtcHour((store.billedThrough || now) - AAPI_RECENT_MS));
  if (now - (store.revisedAt || 0) >= AAPI_REVISE_MS) {
    const d = new Date(now);
    const month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (d.getUTCDate() <= 8 ? 1 : 0), 1);
    return { start: Math.max(floor, store.billedFrom, Math.min(month, recent)), revise: true };
  }
  return { start: Math.max(floor, recent), revise: false };
}

function refreshAnthropicApi(done, opts) {
  const finish = () => { if (done) done(aapiState); };
  const force = !!(opts && opts.force);
  if (!anthropicApiEnabled()) { aapiState.status = aapiSessionOff ? 'error' : 'disabled'; return finish(); }
  if (anthropicApiLegacyHomeReason()) { aapiState.status = 'unavailable'; aapiState.error = anthropicApiLegacyHomeReason(); return finish(); }
  const key = anthropicApiKey();
  if (!key) {
    aapiState.status = 'missing-key';
    aapiState.error = anthropicApiConfiguredKey()
      ? 'The stored Admin API key has characters that cannot go in an HTTP header — paste it again.'
      : 'No Admin API key stored — add one from the dashboard.';
    return finish();
  }
  if (!anthropicApiOwner) return finish(); // only the port owner asks
  const keyHash = meshyKeyHash(key);
  aapiLastKeyHash = keyHash;
  if (aapiState.badKeyHash) {
    // Not retried on its own until the key changes (turning the source off
    // and on, or saving a key, clears the latch and tries once more).
    if (aapiState.badKeyHash === keyHash) return finish();
    aapiState.badKeyHash = null;
    aapiState.error = null;
  }
  if (aapiInFlight) return finish();
  const now = Date.now();
  const billedDue = force || now >= aapiState.nextBilledAt;
  const estDue = force || billedDue || now >= aapiState.nextEstimateAt;
  if (!billedDue && !estDue) return finish();
  aapiInFlight = true;
  const startedAt = now;
  const store = readAapiStore();
  // Rows already in the store stay on screen through a failure: 'stale'.
  const softStatus = () => (aapiState.lastGoodAt || store.billedThrough != null ? 'stale' : 'error');
  const still = () => anthropicApiEnabled() && anthropicApiKey() === key; // consent / key unchanged mid-flight
  const end = () => { aapiInFlight = false; finish(); };
  const authFail = (err) => {
    aapiState.badKeyHash = keyHash;
    aapiState.status = 'expired';
    aapiState.fetchedAt = Date.now();
    aapiState.billedLimited = false;
    aapiState.error = 'Anthropic rejected the Admin API key (' + err.message + '). It may be revoked or expired, or not be an ' +
      'Admin key of an organization. ' + BRAND + ' won’t retry it on its own until you change the key (or turn the source off and on).';
    console.warn('[nightglass] anthropic api: ' + aapiState.error);
    end();
  };
  const throttled = (err) => {
    aapi429Streak++;
    const waitMs = aapiBackoffMs(err, aapi429Streak);
    aapiState.nextBilledAt = Math.max(aapiState.nextBilledAt, Date.now() + waitMs);
    aapiState.nextEstimateAt = Math.max(aapiState.nextEstimateAt, Date.now() + waitMs);
    return waitMs;
  };

  const runEstimate = (billedOk) => {
    if (!estDue || !still()) return wrapUp(billedOk);
    const endH = floorUtcHour(Date.now()); // the current hour is never returned
    const startH = Math.max(store.billedThrough != null ? store.billedThrough : floorUtcHour(Date.now() - AAPI_RECENT_MS),
      endH - AAPI_EST_MAX_HOURS * HOUR_MS);
    if (endH <= startH) { store.est = []; store.estFrom = store.estTo = null; aapiState.estimateError = null; aapiState.estimateLimited = false; return wrapUp(billedOk); }
    const params = [['starting_at', aapiIso(startH)], ['ending_at', aapiIso(endH)], ['bucket_width', '1h'], ['limit', '168'],
      ['group_by[]', 'model'], ['group_by[]', 'api_key_id'], ['group_by[]', 'service_tier'], ['group_by[]', 'speed'],
      ['group_by[]', 'inference_geo'], ['group_by[]', 'context_window']];
    aapiPaged('/v1/organizations/usage_report/messages', params, key, false, (err, res) => {
      if (!still()) return end();
      if (err) {
        // A 401/403 from the hourly report with a key the BILLED read just
        // accepted is that endpoint's trouble, not a bad key: only the
        // estimates pause, and the billed rows read this run are kept.
        const keyWorked = billedOk === true || aapiGoodKeyHash === keyHash;
        if ((err.status === 401 || err.status === 403) && !keyWorked) return authFail(err);
        let msg = 'hourly estimate read failed: ' + err.message;
        aapiState.estimateLimited = false;
        if (err.status === 429) { throttled(err); aapiState.estimateLimited = true; }
        else if (err.status === 401 || err.status === 403) {
          msg += ' (the billed read works with this key; estimates paused for an hour)';
          aapiState.nextEstimateAt = Date.now() + AAPI_429_MAX_MS;
        } else aapiState.nextEstimateAt = Date.now() + AAPI_ERR_MS;
        aapiState.estimateError = msg;
        console.warn('[nightglass] anthropic api: ' + msg);
        return wrapUp(billedOk);
      }
      const through = store.billedThrough;
      store.est = aapiEstimateRecords(res.rows).filter((r) => r.h >= startH && r.h < endH && (through == null || r.h >= through));
      store.estFrom = startH; store.estTo = endH;
      aapiState.estimateError = null;
      aapiState.estimateLimited = false;
      aapiState.nextEstimateAt = Math.max(aapiState.nextEstimateAt, Date.now() + AAPI_ESTIMATE_MS);
      wrapUp(billedOk);
    }, still);
  };

  let billedMsg = null;
  const wrapUp = (billedOk) => {
    if (!still()) return end();
    pruneAapiStore(store, Date.now());
    writeAapiStore(store);
    aapiState.fetchedAt = Date.now();
    if (billedOk) {
      aapi429Streak = 0;
      aapiErrStreak = 0;
      aapiGoodKeyHash = keyHash;
      aapiState.status = 'ok';
      aapiState.lastGoodAt = Date.now();
      aapiState.error = null;
      aapiState.billedLimited = false;
      aapiState.billedUnavailable = false;
    } else if (billedOk === false) {
      aapiState.status = softStatus();
      aapiState.error = billedMsg;
    } else if (aapiState.status !== 'ok' && aapiState.status !== 'stale') {
      // estimate-only run before any billed success this session
      aapiState.status = store.billedThrough != null ? 'stale' : aapiState.status;
    }
    console.log('[nightglass] anthropic api refreshed (' + store.billed.length + ' billed / ' + store.est.length +
      ' estimate row(s), billed through ' + (store.billedThrough ? new Date(store.billedThrough).toISOString() : 'n/a') +
      ', ' + (Date.now() - startedAt) + 'ms)');
    end();
  };

  if (!billedDue) return runEstimate(null);
  const { start, revise } = aapiBilledStart(store, now);
  const endH = floorUtcHour(now) + HOUR_MS;
  const spanMs = aapiSpanMs || AAPI_SPAN_MS;
  const chunks = [];
  for (let s = start; s < endH; s += spanMs) chunks.push([s, Math.min(endH, s + spanMs)]);
  const usageRows = [], costRows = [];
  // Only COMPLETELY read chunks (both series) count: their row counts and the
  // minimum data_refreshed_at they reported.
  let doneChunks = 0, doneU = 0, doneC = 0, refreshed = null;
  const take = (t) => { if (t != null) refreshed = refreshed == null ? t : Math.min(refreshed, t); };
  const groups = [['group_by[]', 'product'], ['group_by[]', 'model'], ['group_by[]', 'api_key_id']];
  const walk = (ci) => {
    if (!still()) return end();
    if (ci >= chunks.length) {
      applyBilled(true);
      aapiState.nextBilledAt = Date.now() + AAPI_BILLED_MS;
      return runEstimate(true);
    }
    const [s, e] = chunks[ci];
    const base = [['starting_at', aapiIso(s)], ['ending_at', aapiIso(e)], ['time_bucket_width', '1h'], ['limit', '1000']];
    aapiPaged('/v1/organizations/analytics/usage', base.concat(groups, [['order_by', 'time'], ['order', 'asc']]), key, true, (err, u) => {
      if (err) return billedFail(err);
      if (!still()) return end();
      for (const r of u.rows) usageRows.push(r);
      aapiPaged('/v1/organizations/analytics/cost',
        base.concat(groups, [['group_by[]', 'cost_type'], ['order_by', 'time'], ['order', 'asc']]), key, true, (err2, c) => {
          if (err2) return billedFail(err2);
          if (!still()) return end();
          for (const r of c.rows) costRows.push(r);
          take(u.refreshedAt); take(c.refreshedAt);
          doneChunks = ci + 1; doneU = usageRows.length; doneC = costRows.length;
          walk(ci + 1);
        }, still);
    }, still);
  };
  const billedFail = (err) => {
    if (!still()) return end();
    if (err.status === 401 || err.status === 403) return authFail(err);
    // Chunks read completely before the failure are kept, so a long backfill
    // makes progress instead of starting over every time.
    applyBilled(false);
    if (err.status === 429) {
      const waitMs = throttled(err);
      aapiState.billedLimited = true; // the payload re-renders "retrying in …" from nextBilledAt
      billedMsg = 'Anthropic rate-limited the usage read (HTTP 429)';
      console.warn('[nightglass] anthropic api: ' + billedMsg + ' — retrying in ~' + Math.max(1, Math.round(waitMs / 60000)) + 'm');
      // A 429 holds the estimate feed back as well — same organization limit.
      return wrapUp(false);
    }
    aapiState.billedLimited = false;
    // A busy organization overran the page ceiling: smaller requests next time.
    if (err.tooManyPages) aapiSpanMs = Math.max(24 * HOUR_MS, Math.floor(spanMs / 2));
    aapiErrStreak++;
    aapiState.nextBilledAt = Date.now() + Math.min(AAPI_ERR_MS * Math.pow(2, aapiErrStreak - 1), AAPI_429_MAX_MS);
    aapiState.billedUnavailable = err.status === 400;
    billedMsg = 'billed usage read failed: ' + err.message +
      (err.status === 400 ? ' (the organization may not have the Usage and Cost Analytics API, e.g. with HIPAA readiness)' : '');
    console.warn('[nightglass] anthropic api: ' + billedMsg);
    // Billed figures stay as last read; the hours after them still get estimates.
    runEstimate(false);
  };
  // Replaces what the completely read chunks covered: empty hours produce no
  // row, so stale rows of the covered range go even when nothing replaces
  // them. The cutoff never passes the range read or the current hour (a
  // data_refreshed_at ahead of this clock would mark unread hours billed for
  // good), and nothing moves while no export covers the range yet (null).
  const applyBilled = (complete) => {
    if (doneChunks > 0) {
      const upTo = chunks[doneChunks - 1][1];
      const newThrough = refreshed != null ? Math.min(floorUtcHour(refreshed), upTo, floorUtcHour(Date.now())) : null;
      if (newThrough != null && newThrough > start) {
        const recs = aapiBilledRecords(usageRows.slice(0, doneU), costRows.slice(0, doneC));
        store.billed = store.billed.filter((r) => r.h < start || r.h >= newThrough);
        for (const r of recs) if (r.h >= start && r.h < newThrough) store.billed.push(r);
        store.billedThrough = Math.max(store.billedThrough || 0, newThrough);
        store.dataRefreshedAt = refreshed;
        if (store.billedFrom == null || start < store.billedFrom) store.billedFrom = start;
        if (revise && complete) store.revisedAt = Date.now();
      }
    }
    if (store.billedThrough != null) store.est = store.est.filter((r) => r.h >= store.billedThrough);
    aapiStoreTouched(store);
  };
  walk(0);
}

// ---- entries (what the aggregation sees) ----
// Billed records → one entry per (hour, model), cost verbatim; estimate
// records → priced at list (batch half price), one entry per (hour, model,
// speed, tier). Every entry is costFromSource (never re-priced, no cache
// economics), source 'anthropic-api', provider 'anthropic', no session/project;
// `msgs` = the billed request count (estimates: 0 — the legacy report has none).
function aapiEstimateCost(r, ts) {
  const e = { inputTokens: r.i, outputTokens: r.o, cacheRead: r.cr, cacheWrite5m: r.w5, cacheWrite1h: r.w1, geoUs: r.g === 'us' };
  // context_window '200k-1M' is classified against the model's OWN boundary,
  // so it selects a row's long-context tier (Haiku 5.5's > 100K) directly; an
  // hour's summed tokens would put every busy hour there.
  const price = priceFor(r.m, ts, r.s, false, r.x ? Infinity : 0);
  // Batch: half price. Priority Tier: requests under a commitment carry ZERO
  // token cost in the billed figures (the commitment is billed apart); web
  // search on them is still billed at the standard rate. flex / flex_discount
  // / priority_on_demand have no published discount: priced at list.
  const tierMult = r.t === 'batch' ? 0.5 : r.t === 'priority' ? 0 : 1;
  const tok = claudeTokenCost(e, price) * tierMult;
  return tok + (r.ws / 1000) * price.webSearchPer1k;
}
function aapiEntry(key, ts, model, speed, tier, t, cost, msgs, estimate) {
  return {
    key, ts, model: intern(model), source: API_SOURCE, provider: 'anthropic', speed, serviceTier: intern(tier),
    inputTokens: t.i, outputTokens: t.o, cacheWrite5m: t.w5, cacheWrite1h: t.w1, cacheRead: t.cr, webSearches: t.ws,
    sessionId: '', project: '', cost, costFromSource: true, estimate, msgs,
    effort: null, ultracode: false, parseEffort: null, sidechain: false,
  };
}
function aapiZero() { return { cost: 0, tokens: 0, requests: 0 }; }
let aapiEntriesMemo = { sig: '', entries: [], info: null };
function anthropicApiData(now) {
  const enabled = anthropicApiEnabled();
  const store = enabled ? readAapiStore() : emptyAapiStore();
  const includeCC = anthropicApiIncludeClaudeCode();
  const exKeys = anthropicApiExcludedKeys();
  const day = localDateStr(now);
  const sig = (enabled ? 1 : 0) + '|' + aapiStoreMemo.ver + '|' + (includeCC ? 1 : 0) + '|' + day + '|' + Array.from(exKeys).sort().join(',');
  if (aapiEntriesMemo.sig === sig) return aapiEntriesMemo;
  const since = startOfLocalDay(now) - 29 * 24 * HOUR_MS;
  const excluded = {
    since, includeClaudeCode: includeCC,
    billed: { claudeCode: aapiZero(), unattributed: aapiZero(), excludedKeys: aapiZero() },
    estimate: { claudeCodeKey: aapiZero(), noKey: aapiZero(), unknownKey: aapiZero(), excludedKeys: aapiZero() },
    excludedKeyCount: exKeys.size,
  };
  const add = (b, cost, tokens, rq) => { b.cost += cost; b.tokens += tokens; b.requests += rq; };
  const tokOf = (r) => r.i + r.o + r.cr + r.w5 + r.w1;
  const keyInfo = new Map();
  const billedMap = new Map();
  const days = new Set();
  for (const r of store.billed) {
    let cls = 'in';
    if (r.k && exKeys.has(r.k)) cls = 'excludedKeys'; // another local agent's key: its own source counts it
    else if (!includeCC) {
      // claude_code* only: other cc_* values are not Claude Code on this PC
      // (cc_security_autopatch is Claude Security's cloud work, counted as
      // API usage); an unknown cc_* falls to 'unattributed' below.
      if (r.p && (AAPI_LOCAL_PRODUCTS.has(r.p) || /^claude_code/.test(r.p))) cls = 'claudeCode';
      else if (r.p && AAPI_API_PRODUCTS.has(r.p)) cls = 'in';
      else if (!r.p && r.nm) cls = 'in'; // model-less server tools (code execution, agent session time): in no local log
      else cls = 'unattributed';
    }
    if (r.k && cls !== 'excludedKeys') {
      const ki = keyInfo.get(r.k) || { api: false, cc: false, other: false };
      if (cls === 'claudeCode') ki.cc = true;
      else if (cls === 'unattributed') ki.other = true;
      else if (r.p) ki.api = true;
      keyInfo.set(r.k, ki);
    }
    if (cls !== 'in') { if (r.h >= since) add(excluded.billed[cls], r.c, tokOf(r), r.rq); continue; }
    const id = r.h + '|' + r.m;
    let a = billedMap.get(id);
    if (!a) { a = { h: r.h, m: r.m, i: 0, o: 0, cr: 0, w5: 0, w1: 0, ws: 0, rq: 0, c: 0 }; billedMap.set(id, a); }
    a.i += r.i; a.o += r.o; a.cr += r.cr; a.w5 += r.w5; a.w1 += r.w1; a.ws += r.ws; a.rq += r.rq; a.c += r.c;
  }
  const entries = [];
  for (const a of billedMap.values()) {
    if (!(a.c || a.rq || tokOf(a) || a.ws)) continue;
    entries.push(aapiEntry('aa:b:' + a.h + ':' + a.m, a.h, a.m, 'standard', 'standard', a, a.c, a.rq, false));
    days.add(localDateStr(a.h));
  }
  const estMap = new Map();
  let estimatedFrom = null;
  for (const r of store.est) {
    if (store.billedThrough != null && r.h < store.billedThrough) continue; // billed covers it now
    const cost = aapiEstimateCost(r, r.h);
    let cls = 'in';
    if (r.k && exKeys.has(r.k)) cls = 'excludedKeys';
    else if (!includeCC) {
      const ki = r.k ? keyInfo.get(r.k) : null;
      if (!r.k) cls = 'noKey';
      else if (ki && ki.cc) cls = 'claudeCodeKey';
      else if (!ki || !ki.api || ki.other) cls = 'unknownKey';
    }
    if (cls !== 'in') { add(excluded.estimate[cls], cost, tokOf(r), 0); continue; }
    const id = r.h + '|' + r.m + '|' + r.s + '|' + r.t;
    let a = estMap.get(id);
    if (!a) { a = { h: r.h, m: r.m, s: r.s, t: r.t, i: 0, o: 0, cr: 0, w5: 0, w1: 0, ws: 0, c: 0 }; estMap.set(id, a); }
    a.i += r.i; a.o += r.o; a.cr += r.cr; a.w5 += r.w5; a.w1 += r.w1; a.ws += r.ws; a.c += cost;
  }
  for (const a of estMap.values()) {
    entries.push(aapiEntry('aa:e:' + a.h + ':' + a.m + ':' + a.s + ':' + a.t, a.h, a.m, a.s, a.t, a, a.c, 0, true));
    days.add(localDateStr(a.h));
    if (estimatedFrom == null || a.h < estimatedFrom) estimatedFrom = a.h;
  }
  // Hours neither billed nor estimated: the estimate window is capped at
  // 168 h, so a billed cutoff more than a week behind leaves a gap until the
  // billed read catches up. Reported, never filled with a guess.
  const gap = store.billedThrough != null && store.estFrom != null && store.estFrom > store.billedThrough
    ? { from: store.billedThrough, to: store.estFrom } : null;
  const info = {
    billedThrough: store.billedThrough, dataRefreshedAt: store.dataRefreshedAt, billedFrom: store.billedFrom,
    estFrom: store.estFrom, estTo: store.estTo, estimatedFrom, excluded, days: days.size, gap,
  };
  aapiEntriesMemo = { sig, entries, info };
  return aapiEntriesMemo;
}
function anthropicApiEntries() { return anthropicApiData(Date.now()).entries; }
// The archive seals an API day only once the billed figure covers ALL of it —
// an estimate (or a half-billed day) is never written to history.
function anthropicApiBilledThrough() { return anthropicApiEnabled() ? readAapiStore().billedThrough : null; }

function anthropicApiForPayload(background) {
  const reason = anthropicApiLegacyHomeReason();
  const enabled = anthropicApiEnabled();
  const configured = anthropicApiConfiguredKey();
  const hasKey = !!configured;
  // A boolean, never the key: does it look like an Admin key (sk-ant-admin…)?
  const keyLooksAdmin = hasKey ? /^sk-ant-admin/.test(configured) : null;
  const base = {
    supported: !reason, enabled, hasKey, keyLooksAdmin, includeClaudeCode: anthropicApiIncludeClaudeCode(),
    status: 'disabled', fetchedAt: null, lastGoodAt: null, dataRefreshedAt: null, billedThrough: null,
    estimatedFrom: null, estimatedTo: null, error: null, estimateError: null, excluded: null, days: 0,
    gap: null, billedUnavailable: false,
  };
  if (reason) return { ...base, reason, status: 'unavailable', enabled: false };
  // Off for this session although config.json still says on (the off couldn't be saved).
  if (aapiSessionOff) return { ...base, status: 'error', error: aapiState.error };
  if (!enabled) return base;
  if (!hasKey) return { ...base, status: 'missing-key', error: 'No Admin API key stored — add one from the dashboard.' };
  const now = Date.now();
  if (anthropicApiOwner && !aapiInFlight) {
    const due = now >= Math.min(aapiState.nextBilledAt || 0, aapiState.nextEstimateAt || 0);
    const bgOk = !background || now - (aapiState.fetchedAt || 0) >= BACKGROUND_METERS_MS;
    if (due && bgOk) refreshAnthropicApi(); // async; the next poll picks it up
  }
  const d = anthropicApiData(now).info;
  const st = aapiState.status;
  // A 429's "retrying in …" is rendered from the retry time on EVERY payload
  // (frozen at the moment the 429 arrived, it said ~60m for the whole hour).
  const later = (msg, at) => msg + ' — retrying ' + retryInText((at || 0) - Date.now()) + '.';
  const error = aapiState.billedLimited && aapiState.error ? later(aapiState.error, aapiState.nextBilledAt) : aapiState.error;
  const estimateError = aapiState.estimateLimited && aapiState.estimateError
    ? later(aapiState.estimateError, aapiState.nextEstimateAt) : aapiState.estimateError;
  return {
    ...base,
    // Before this process's first answer the stored rows are real but unconfirmed.
    status: st === 'idle' || st === 'disabled' || st === 'unavailable' ? (d.billedThrough != null ? 'stale' : 'idle') : st,
    fetchedAt: aapiState.fetchedAt, lastGoodAt: aapiState.lastGoodAt,
    dataRefreshedAt: d.dataRefreshedAt, billedThrough: d.billedThrough,
    estimatedFrom: d.estimatedFrom, estimatedTo: d.estimatedFrom != null ? d.estTo : null,
    error, estimateError, excluded: d.excluded, days: d.days,
    gap: d.gap, billedUnavailable: !!aapiState.billedUnavailable,
  };
}
function resetAnthropicApiState(status) {
  aapiState.status = status;
  aapiState.fetchedAt = null; aapiState.lastGoodAt = null;
  aapiState.error = null; aapiState.estimateError = null;
  aapiState.nextBilledAt = 0; aapiState.nextEstimateAt = 0;
  aapiState.badKeyHash = null;
  aapiState.billedLimited = false; aapiState.estimateLimited = false; aapiState.billedUnavailable = false;
  aapi429Streak = 0;
  aapiErrStreak = 0;
}

// ---------------------------------------------------------------------------
// DISCORD RICH PRESENCE (opt-in, off by default)
// Talks the Discord desktop client's local IPC protocol directly — a named
// pipe on Windows, a Unix socket elsewhere; 8-byte header (op + length,
// little-endian) followed by JSON. No SDK, no network: the socket is local,
// and Discord's own client does the publishing. Zero-dependency by design.
// NOTE: presence is PUBLIC to anyone who can see your Discord profile —
// that's the whole point, but it's why this is opt-in and the copy says so.
// Requires a Discord Application ID (free, discord.com/developers) in
// config discordClientId — client IDs are public identifiers, not secrets.
// ---------------------------------------------------------------------------
// The official application (registered by the repo owner as "Pulse", renamed
// "Burnglass" and then "Nightglass" in the Developer Portal — the id is FROZEN, and so is
// the `pulse` idle-art asset key: the art behind it is swapped, not the key).
// Client IDs are public identifiers — every rich-presence tool ships one.
// Override with config discordClientId / env NIGHTGLASS_DISCORD_CLIENT_ID
// (PULSE_DISCORD_CLIENT_ID) to use your own app.
const DISCORD_CLIENT_ID_DEFAULT = '1527236432375189535';
const DISCORD_TICK_MS = parseInt(envv('DISCORD_TICK_MS'), 10) || 15 * 1000;
const DISCORD_RETRY_MS = 30 * 1000;
const DISCORD_FAST_RETRY_MS = 4 * 1000; // quick re-sweeps right after a miss (startup race)

function discordEnabled() { return readConfig().discordPresence === true; }
function discordClientId() {
  const c = readConfig();
  return envv('DISCORD_CLIENT_ID') ||
    (typeof c.discordClientId === 'string' && /^\d{5,25}$/.test(c.discordClientId) ? c.discordClientId : '') ||
    DISCORD_CLIENT_ID_DEFAULT;
}

const discordState = {
  status: 'off', // off | no-client-id | connecting | ok | discord-not-found | error
  error: null,
  connectedAt: null,
};
let discordSock = null;
let discordReady = false;
let discordConnecting = false;
let discordNonce = 0;
let discordLastActivity = '';
let discordNextAttemptAt = 0;
let discordNotFoundStreak = 0; // consecutive failed sweeps → fast retries first, then back off

// Candidate IPC socket paths, most likely first. Discord numbers them 0-9;
// Linux packagings (snap/flatpak) nest them one directory deeper.
function discordIpcCandidates() {
  if (envv('DISCORD_IPC')) return [envv('DISCORD_IPC')];
  const out = [];
  if (process.platform === 'win32') {
    // Discord's named pipe lives in the same object namespace under either
    // prefix; some Node/Windows combos connect via one but not the other, so
    // try both forms of each index (\\.\pipe\ then \\?\pipe\).
    for (let i = 0; i < 10; i++) {
      out.push('\\\\.\\pipe\\discord-ipc-' + i);
      out.push('\\\\?\\pipe\\discord-ipc-' + i);
    }
    return out;
  }
  // Discord's own search order (RPC-over-IPC docs, 2026-04): XDG_RUNTIME_DIR,
  // TMPDIR, TMP, TEMP, then /tmp.
  const bases = [];
  for (const b of [process.env.XDG_RUNTIME_DIR, process.env.TMPDIR, process.env.TMP, process.env.TEMP, '/tmp']) {
    if (b && !bases.includes(b)) bases.push(b);
  }
  for (const b of bases) {
    for (const sub of ['', 'snap.discord', 'app/com.discordapp.Discord']) {
      for (let i = 0; i < 10; i++) out.push(path.join(b, sub, 'discord-ipc-' + i));
    }
  }
  return out;
}

function discordFrame(op, obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(8);
  head.writeUInt32LE(op, 0);
  head.writeUInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

function discordDisconnect() {
  if (discordSock) { try { discordSock.destroy(); } catch (_) {} }
  discordSock = null;
  discordReady = false;
  discordLastActivity = '';
}

// Try each candidate socket in order; first successful handshake wins.
function discordConnect() {
  if (discordConnecting || discordSock) return;
  const id = discordClientId();
  if (!id) {
    discordState.status = 'no-client-id';
    discordState.error = 'No Discord application ID configured — set discordClientId in ' + homeLabel('config.json') + ' ' +
      '(create one free at discord.com/developers/applications).';
    return;
  }
  discordConnecting = true;
  const candidates = discordIpcCandidates();
  let idx = 0;
  const tryNext = () => {
    if (idx >= candidates.length) {
      discordConnecting = false;
      discordState.status = 'discord-not-found';
      discordState.error = 'Discord desktop client not found — is it running? (Browser Discord has no local IPC.) ' +
        'If Discord is open, make sure it and ' + BRAND + ' run at the same privilege level (both normal, or both as admin). ' +
        BRAND + ' retries automatically.';
      // Fast re-sweeps for the first few misses (covers a Discord/Pulse startup
      // race — heals in seconds instead of leaving "not found" up for 30s),
      // then back off. A one-shot timer drives the quick retries so they don't
      // wait for the slower 15s tick.
      discordNotFoundStreak++;
      const wait = discordNotFoundStreak <= 4 ? DISCORD_FAST_RETRY_MS : DISCORD_RETRY_MS;
      discordNextAttemptAt = Date.now() + wait;
      if (wait < DISCORD_TICK_MS) {
        const t = setTimeout(() => {
          if (discordEnabled() && !discordSock && !discordConnecting && Date.now() >= discordNextAttemptAt) discordConnect();
        }, wait + 50);
        if (t.unref) t.unref();
      }
      return;
    }
    const p = candidates[idx++];
    let sock;
    try { sock = net.connect(p); } catch (_) { return tryNext(); } // bad path → next candidate
    let buf = Buffer.alloc(0);
    let settled = false;
    const fail = () => {
      if (settled) return; settled = true;
      try { sock.destroy(); } catch (_) {}
      tryNext();
    };
    sock.setTimeout(3000, fail); // connect + handshake; dead Windows pipes still error instantly
    sock.on('error', () => {
      if (settled) return fail();
      // post-handshake error: drop and retry later
      discordDisconnect();
      discordState.status = 'connecting';
      discordNextAttemptAt = Date.now() + DISCORD_RETRY_MS;
    });
    sock.on('connect', () => {
      sock.write(discordFrame(0, { v: 1, client_id: id }));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const len = buf.readUInt32LE(4);
        if (buf.length < 8 + len) break;
        let msg = null;
        try { msg = JSON.parse(buf.slice(8, 8 + len).toString('utf8')); } catch (_) {}
        buf = buf.slice(8 + len);
        if (!msg) continue;
        if (!settled && msg.evt === 'READY') {
          settled = true;
          discordConnecting = false;
          discordNotFoundStreak = 0; // connected — reset the fast-retry counter
          discordSock = sock;
          discordReady = true;
          discordState.status = 'ok';
          discordState.error = null;
          discordState.connectedAt = Date.now();
          console.log('[nightglass] discord presence connected (' + p + ')');
          sock.setTimeout(0);
          discordTick(); // publish immediately
        } else if (msg.evt === 'ERROR') {
          // e.g. invalid client id, or an activity Discord rejected (a bad
          // image URL) — surface it, don't hammer (the same activity is never
          // re-sent; the next real change is)
          discordState.status = 'error';
          discordState.error = 'Discord: ' + ((msg.data && msg.data.message) || 'unknown error');
          console.warn('[nightglass] discord presence: ' + discordState.error);
        } else if (settled && msg.cmd === 'SET_ACTIVITY' && !msg.evt && discordState.status === 'error') {
          // A later activity was accepted — the error is over. Without this
          // the panel showed "error" until the next reconnect.
          discordState.status = 'ok';
          discordState.error = null;
        }
      }
    });
    sock.on('close', () => {
      if (!settled) return fail();
      // Discord quit or restarted — reconnect on a later tick.
      discordDisconnect();
      if (discordEnabled()) {
        discordState.status = 'connecting';
        discordNextAttemptAt = Date.now() + 5000;
      }
    });
  };
  discordState.status = 'connecting';
  tryNext();
}

// Money and token formatting for the activity strings, the status line and
// --summary (server-side, tiny). `cur` = a payload.currency block (or its slim
// form from the statusline feed); absent / unusable = USD.
function fmtMoney(v, cur) {
  const c = usableCurrency(cur);
  const x = c ? v * c.rate : v;
  return (c ? c.prefix : '$') + (x >= 100 ? x.toFixed(0) : x.toFixed(c ? c.digits : 2));
}
function fmtTok(v) {
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'K';
  return String(Math.round(v));
}
// ---------------------------------------------------------------------------
// LIVE AGENT STATE — working / thinking / waiting / idle, for the Discord
// state art. Two read-only sources:
//  1. Claude Code's own live-session registry (≥ 2.1.119):
//     ~/.claude/sessions/<pid>.json = {pid, sessionId, status, …} with status
//     busy | shell | waiting | idle, rewritten on every state change and
//     deleted on a clean exit. Undocumented — only `status` is read, anything
//     else is tolerated, nothing is ever written. `waiting` is the one signal
//     transcripts cannot give (a pending permission prompt is never logged).
//  2. Where each transcript/rollout's main thread stopped (the `conv` state
//     parseAll merges) — decides working vs thinking, and is the whole story
//     for Codex and for Claude Code builds that don't write the registry.
const LIVE_STATE_RANK = { waiting: 4, working: 3, thinking: 2, idle: 1 };
const SIDE_ACTIVE_MS = 30 * 1000;       // a subagent line this recent = the session is working
const LIVE_STATE_MAX_AGE_MS = 15 * 60 * 1000; // transcript-only states expire (crashed sessions)
function liveStateMemoMs() {
  const v = Number(envv('LIVE_STATE_MEMO_MS'));
  return Number.isFinite(v) && v >= 0 ? v : 3000;
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}
// A crash, kill or reboot leaves <pid>.json behind, and the OS later reuses
// the pid — so "that pid is alive" is not enough. A record is only trusted
// when its file was written during THIS boot and (on Linux, where /proc gives
// the start time for free) after its process started; computeAgentState
// additionally caps how old a busy/waiting record may be.
// Boot time, fixed when Pulse starts: recomputing Date.now() − uptime on
// every scan moves with wall-clock steps (NTP, a VM resumed after host
// sleep) and would reject files written earlier in THIS boot. Only used
// where no process start time exists (not Linux); on Windows with Fast
// Startup it can be weeks old — the image-name check below is the real
// guard there.
const BOOT_AT_START = Date.now() - os.uptime() * 1000;
// Linux: a process's real start time = boot (btime in /proc/stat, re-read
// each scan because the kernel recomputes it after clock steps) + field 22
// of /proc/<pid>/stat in clock ticks (USER_HZ, 100). NOT the /proc/<pid>
// directory's ctime — procfs stamps that when the inode is first looked up.
// This alone rejects every leftover from a previous boot or a dead process.
function procBtime() {
  try { return Number((fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)/m) || [])[1]) || 0; } catch (_) { return 0; }
}
function pidStartedAfter(pid, ms, btime) {
  if (process.platform !== 'linux' || !btime) return false;
  try {
    const st = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const ticks = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[19]); // comm may contain spaces/parens
    return Number.isFinite(ticks) && (btime + ticks / 100) * 1000 > ms + 2000;
  } catch (_) { return false; }
}
// Windows / macOS have no cheap start time, and PIDs are reused quickly (a
// terminal closed at a permission prompt leaves its file behind). Check what
// the pid IS: tasklist / ps (OS builtins, argv arrays) run asynchronously and
// are cached per pid; a record whose pid now runs something other than
// Claude Code is ignored. Unknown or pending = trusted for that scan.
const PID_IMAGE_TTL_MS = 10 * 60 * 1000;
const CLAUDE_IMAGE_RE = /^(claude|node|bun)\b/i;
const pidImages = new Map(); // pid -> { name, at, pending }
function pidImageMode() {
  const v = envv('IMAGE_CHECK'); // test/dev hook: ps | tasklist | off
  if (v === 'ps' || v === 'tasklist' || v === 'off') return v;
  return process.platform === 'win32' ? 'tasklist' : process.platform === 'darwin' ? 'ps' : 'off';
}
function pidLooksLikeClaude(pid, now) {
  const mode = pidImageMode();
  if (mode === 'off') return true;
  const hit = pidImages.get(pid);
  const fresh = hit && !hit.pending && now >= hit.at && now - hit.at < PID_IMAGE_TTL_MS;
  if (!fresh && !(hit && hit.pending)) {
    if (pidImages.size > 512) pidImages.clear();
    pidImages.set(pid, { name: hit ? hit.name : null, at: hit ? hit.at : 0, pending: true });
    const done = (name) => pidImages.set(pid, { name, at: Date.now(), pending: false });
    try {
      const args = mode === 'tasklist' ? ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'] : ['-o', 'comm=', '-p', String(pid)];
      require('child_process').execFile(mode === 'tasklist' ? system32Exe('tasklist.exe') : 'ps', args, { windowsHide: true, timeout: 5000 }, (err, out) => {
        let name = null;
        if (!err && typeof out === 'string') {
          const s = out.trim();
          if (mode === 'tasklist') {
            const m = s.match(/^"([^"]+)","(\d+)"/); // "claude.exe","1234",…
            if (m && Number(m[2]) === pid) name = m[1];
          } else if (s) name = path.basename(s.split('\n')[0].trim());
        }
        done(name);
      });
    } catch (_) { done(null); }
  }
  return !hit || !hit.name || CLAUDE_IMAGE_RE.test(hit.name);
}
let claudeRegistryMemo = { at: 0, list: [] };
function claudeLiveRegistry(now) {
  if (now >= claudeRegistryMemo.at && now - claudeRegistryMemo.at < liveStateMemoMs()) return claudeRegistryMemo.list;
  const list = [];
  const dir = path.join(claudeDir(), 'sessions');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) {}
  // Filter by name and by the pid in the NAME (Claude Code names the file
  // after its own pid) BEFORE capping: the directory also holds a
  // <pid>.<hash>.key peer-token file per session (never read) and leftovers.
  const live = names.filter((n) => /^\d{1,10}\.json$/.test(n) && pidAlive(parseInt(n, 10))).slice(0, 256);
  const linux = process.platform === 'linux';
  const btime = linux ? procBtime() : 0;
  for (const n of live) {
    const f = path.join(dir, n);
    let st, j = null;
    try { st = fs.statSync(f); } catch (_) { continue; }
    if (!st.isFile() || st.size > 64 * 1024) continue;
    const pid = parseInt(n, 10);
    if (linux ? pidStartedAfter(pid, st.mtimeMs, btime) // pid reused by a newer process
      : st.mtimeMs < BOOT_AT_START - 60 * 1000) continue; // written before this boot
    if (!pidLooksLikeClaude(pid, now)) continue; // Windows/macOS: the pid now runs something else
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { continue; }
    if (!j || typeof j !== 'object' || typeof j.status !== 'string') continue;
    list.push({ sessionId: typeof j.sessionId === 'string' ? j.sessionId : '', status: j.status, writtenAt: st.mtimeMs });
  }
  claudeRegistryMemo = { at: now, list };
  return list;
}

// One session's state from its transcript alone (null = not live).
function convState(c, now) {
  if (!c) return null;
  const sideLive = !!c.sideTs && now - c.sideTs <= SIDE_ACTIVE_MS;
  // A long Agent/Task run: the main thread is quiet but its subagents write.
  if (!c.kind || now - c.ts > LIVE_STATE_MAX_AGE_MS) return sideLive ? 'working' : null;
  if (c.kind === 'tool_use' && c.open.length) return c.open.some((n) => WAITING_TOOLS.has(n)) ? 'waiting' : 'working';
  if (c.kind === 'prompt' || c.kind === 'tool_result' || c.kind === 'tool_use') return sideLive ? 'working' : 'thinking';
  return sideLive ? 'working' : 'idle';
}
// How long a registry record may go without any sign of life before it is
// treated as a leftover (Windows/macOS have no cheap process start time).
const REG_BUSY_MAX_MS = Number(envv('REG_BUSY_MAX_MS')) || 6 * 60 * 60 * 1000; // env: test hook
const REG_IDLE_MAX_MS = 24 * 60 * 60 * 1000;

// Count running subagents for one live session:
//   - Claude: max(open Agent/Task tool_use calls on main thread, subagent files active within SIDE_ACTIVE_MS)
//   - Codex: subagent rollouts still in an active turn within LIVE_STATE_MAX_AGE_MS
function sessionSubagents(c, state, now) {
  if (!c) return 0;
  if (c.provider === 'claude') {
    const openSubs = (state === 'working' || state === 'waiting')
      ? (c.open || []).filter((n) => n === 'Agent' || n === 'Task').length : 0;
    const activeSide = (c.sideFiles || []).filter((t) => now - t <= SIDE_ACTIVE_MS).length;
    return Math.max(openSubs, activeSide);
  }
  if (c.provider === 'codex') {
    return (c.subFiles || []).filter((t) => now - t <= LIVE_STATE_MAX_AGE_MS).length;
  }
  return 0;
}

// → { provider, state, sessions, subagents, subagentsByProvider, source } for the most urgent live session,
// or null. Ranking: waiting > working > thinking > idle.
function computeAgentState(conv, now) {
  conv = conv || {};
  const states = [];
  const reg = claudeLiveRegistry(now);
  let trusted = 0;
  let subagents = 0;
  const subagentsByProvider = {};
  const countedSids = new Set();
  const addSubagents = (prov, n) => {
    if (!n) return;
    subagents += n;
    subagentsByProvider[prov] = (subagentsByProvider[prov] || 0) + n;
  };
  // `claude --resume` keeps the sessionId, so a crashed process's record and
  // the resumed one can share it: only the newest may borrow the transcript
  // as its sign of life, or the leftover would never age out.
  const newestBySid = new Map();
  for (const r of reg) if (!(newestBySid.get(r.sessionId) >= r.writtenAt)) newestBySid.set(r.sessionId, r.writtenAt);
  for (const r of reg) {
    const c = conv[r.sessionId];
    const sideLive = !!(c && c.sideTs) && now - c.sideTs <= SIDE_ACTIVE_MS;
    const lastSign = r.writtenAt >= newestBySid.get(r.sessionId)
      ? Math.max(r.writtenAt, c ? c.ts : 0, c ? c.sideTs : 0) : r.writtenAt;
    let state = null;
    if (r.status === 'waiting') {
      if (now - r.writtenAt <= REG_IDLE_MAX_MS) state = 'waiting';
    } else if (r.status === 'busy' || r.status === 'shell') {
      if (now - lastSign <= REG_BUSY_MAX_MS) {
        const open = c ? c.open : [];
        state = open.some((n) => WAITING_TOOLS.has(n)) ? 'waiting'
          : open.length || sideLive || r.status === 'shell' ? 'working' : 'thinking';
      }
    } else if (r.status === 'idle') {
      if (now - lastSign <= REG_IDLE_MAX_MS) state = sideLive ? 'working' : 'idle';
    }
    if (state) {
      trusted++;
      states.push({ provider: 'claude', state, source: 'claude-status' });
      if (r.sessionId && !countedSids.has(r.sessionId)) {
        addSubagents('claude', sessionSubagents(c, state, now));
        countedSids.add(r.sessionId);
      }
    }
  }
  // The registry is authoritative for Claude whenever it lists a trusted
  // live session: a session missing from it has exited. Otherwise (older
  // Claude Code, a build that doesn't write it, only leftovers) fall back to
  // the transcripts.
  for (const sid in conv) {
    const c = conv[sid];
    if (c.provider === 'claude' && trusted) continue;
    const state = convState(c, now);
    if (state) {
      states.push({ provider: c.provider, state, source: 'transcript' });
      if (!countedSids.has(sid)) {
        addSubagents(c.provider, sessionSubagents(c, state, now));
        countedSids.add(sid);
      }
    }
  }
  if (!states.length) return null;
  let best = states[0];
  const byProvider = {};
  for (const s of states) {
    if (LIVE_STATE_RANK[s.state] > LIVE_STATE_RANK[best.state]) best = s;
    const cur = byProvider[s.provider];
    if (!cur || LIVE_STATE_RANK[s.state] > LIVE_STATE_RANK[cur]) byProvider[s.provider] = s.state;
  }
  return { provider: best.provider, state: best.state, sessions: states.length, subagents, subagentsByProvider, source: best.source, byProvider };
}

// Human model name for the presence line: claude-opus-5-5 → "Opus 5.5",
// claude-3-5-sonnet-20241022 → "Sonnet 3.5", gpt-6-sol → "GPT-6 Sol",
// gpt-5.3-codex → "GPT-5.3 Codex", glm-5.1 → "GLM-5.1". Partner-cloud forms
// are canonicalized first and date stamps (Anthropic -YYYYMMDD, OpenAI
// -YYYY-MM-DD) and -latest dropped; anything unrecognised is shown as-is.
function prettyModelName(model) {
  if (!model) return '';
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  let m = canonicalClaudeModel(canonicalOpenAIModel(String(model))).replace(/\[1m\]$/, '')
    .replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2}|latest)$/, '');
  if (m.startsWith('claude-')) {
    const parts = m.slice(7).split('-');
    const fam = parts.filter((p) => /^[a-z]/.test(p) && !/^v\d+$/.test(p));
    const ver = parts.filter((p) => /^\d+$/.test(p));
    return fam.length ? fam.map(cap).join(' ') + (ver.length ? ' ' + ver.join('.') : '') : m;
  }
  if (m.startsWith('gpt-')) {
    const [v, ...rest] = m.slice(4).split('-');
    return /^\d/.test(v) ? 'GPT-' + v + (rest.length ? ' ' + rest.map(cap).join(' ') : '')
      : 'GPT ' + [v, ...rest].map(cap).join(' ');
  }
  if (m.startsWith('glm-')) return 'GLM-' + m.slice(4);
  // deepseek-v4-pro → "DeepSeek V4 Pro", deepseek-flash → "DeepSeek Flash"
  if (m.startsWith('deepseek-')) return 'DeepSeek ' + m.slice(9).split('-').map((p) => (/^v\d/.test(p) ? p.toUpperCase() : cap(p))).join(' ');
  // kimi-k3.1-pro-highspeed → "Kimi K3.1 Pro Highspeed", kimi-k3 → "Kimi K3"
  if (m.startsWith('kimi-')) return 'Kimi ' + m.slice(5).split('-').map((p) => (/^k\d/.test(p) ? p.toUpperCase() : cap(p))).join(' ');
  // gemini-3.1-pro → "Gemini 3.1 Pro" (Antigravity's Gemini models)
  if (m.startsWith('gemini-')) return 'Gemini ' + m.slice(7).split('-').map(cap).join(' ');
  return m;
}
// Effort level as the presence shows it ("Sonnet 5 · Medium"): xhigh reads as
// "Extra High"; unknown levels are just capitalised.
const EFFORT_LABELS = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' };
function effortLabel(effort) {
  if (!effort) return '';
  return EFFORT_LABELS[effort] || effort.charAt(0).toUpperCase() + effort.slice(1);
}

// Compose the activity from the same aggregates the dashboard shows.
// buildSummary() is mtime-cached, so a 15s cadence costs ~the same as one
// dashboard poll. Numbers shown: today's spend/tokens + live window meters.
// Page rotation cadence: default 45s (comfortably above Discord's 15s update
// floor), configurable via discordRotateSecs (clamped 15–300) or the test
// hook PULSE_DISCORD_ROTATE_MS. Pages derive from the wall clock, so no
// rotation state survives reconnects — it just keeps cycling.
const DISCORD_ROTATE_MS_DEFAULT = 45 * 1000;
function discordRotateMs() {
  const env = parseInt(envv('DISCORD_ROTATE_MS'), 10);
  if (isFinite(env) && env >= 500) return env;
  const c = readConfig().discordRotateSecs;
  if (typeof c === 'number' && isFinite(c)) return Math.min(300, Math.max(15, c)) * 1000;
  return DISCORD_ROTATE_MS_DEFAULT;
}

// Discord's elapsed-time counter is anchored to `timestamps.start`. Anchoring
// it to SERVER_START would reset the timer to 0 on every process restart —
// including the relaunch a self-update performs — which is jarring (your
// "Pulse for 3h" jumps back to 0s just because it updated). So we PERSIST the
// anchor to ~/.burnglass and reuse it when Nightglass was only briefly down: definitely
// on a post-update relaunch (IS_AFTER_UPDATE), and on a quick manual restart
// (last heartbeat within the grace window). A cold start after a long gap
// resets, so the counter never shows a misleading multi-day age.
const DISCORD_START_GRACE_MS = 10 * 60 * 1000;
function discordStartFilePath() { return path.join(appHome(), 'discord-presence.json'); }
let discordStart = null;         // resolved presence anchor (ms epoch)
let discordStartLastSaved = 0;   // last heartbeat write (throttle)
function persistDiscordStart(now) {
  if (discordStart == null) return;
  try {
    fs.mkdirSync(appHome(), { recursive: true });
    fs.writeFileSync(discordStartFilePath(), JSON.stringify({ start: discordStart, savedAt: now }));
    discordStartLastSaved = now;
  } catch (_) { /* home unwritable → timer just resets next relaunch */ }
}
function discordPresenceStart() {
  if (discordStart != null) return discordStart;
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(discordStartFilePath(), 'utf8')); } catch (_) {}
  // Anchor must be a plausible recent epoch: not in the future, and not absurdly
  // old (a corrupt/zero value would otherwise show a nonsense multi-year timer).
  const validPrev = prev && typeof prev.start === 'number' && isFinite(prev.start)
    && prev.start <= SERVER_START && (SERVER_START - prev.start) < 400 * 86400e3;
  const recent = validPrev && typeof prev.savedAt === 'number' && (SERVER_START - prev.savedAt) < DISCORD_START_GRACE_MS;
  // Reuse the old anchor across an update relaunch or a brief restart; else
  // begin a fresh session at this process's start.
  discordStart = (validPrev && (IS_AFTER_UPDATE || recent)) ? prev.start : SERVER_START;
  persistDiscordStart(SERVER_START);
  return discordStart;
}

// Per-state Claude art (Server panel → Discord images); an empty slot falls
// back to the Claude Code image.
const DISCORD_STATE_SLOTS = { working: 'discordClaudeWorkingImage', thinking: 'discordClaudeThinkingImage', waiting: 'discordClaudeWaitingImage' };
const DISCORD_STATE_TEXT = { working: 'working', thinking: 'thinking', waiting: 'waiting for you' };
// Built-in ANIMATED Claude Code art (v2.0.1): the Clawd state GIFs committed in
// .github/assets/discord/. Discord animates ONLY external https images (Art
// Assets are stills), so these are links — raw.githubusercontent.com PINNED to
// the v2.0.0 tag, which never moves, so a later docs reshuffle on main can't
// break anyone's presence (FROZEN: never delete/move those files at that tag;
// a new art set gets a new pinned base). Discord's media proxy fetches them —
// never Nightglass (no network call from here). Precedence per state: the
// user's own state link > their Claude Code image (discordClaudeImage, which
// has always covered every state) > this default. discordShowState:false =
// static art (discordClaudeImage || 'claude'), as before.
// Repo rename (Burnglass → Nightglass): the SAME tag and the SAME files, under
// the new repo slug. Copies up to 2.7.x keep emitting the …/Burnglass/… path,
// which resolves only through GitHub's rename redirect — so the v2.0.0 tag, the
// commit below and their files stay forever, and no repo named Burnglass may
// ever be created again under ReFxFrank.
const DISCORD_DEFAULT_ART_BASE = 'https://raw.githubusercontent.com/ReFxFrank/Nightglass/v2.0.0/.github/assets/discord/';
// Built-in animated Codex and Antigravity art: the GIFs added in PR #4. No
// release tag holds them yet, so the base is PINNED to the FULL merge-commit
// SHA (a short SHA can turn ambiguous and 404 later). Same rules as the Clawd
// base: never move or delete these files at that commit; a new set gets a new base.
const DISCORD_EXTRA_ART_BASE = 'https://raw.githubusercontent.com/ReFxFrank/Nightglass/6ded8285b7f84b7098ebdee062d5c4aec42eb6b5/.github/assets/discord/';
// Holiday art (v3.0.4): the festive set under .github/assets/discord/festive/ —
// transparent ANIMATED WEBP (Discord animates an https GIF or animated WebP).
// The v3.0.3 GIF set stays at commit 74e05a9923ff9940d423be1574e9209840a91be3
// FOREVER (shipped 3.0.3 copies link there); this is a new base for a new set.
// PINNED like the Codex base — the release manager replaces the placeholder
// below with the FULL 40-hex commit that first holds the art, before the
// release is built (build/check-release-slug.mjs fails while anything but a
// 40-hex SHA is still there, and checks in CI that the commit really holds the
// files). Same rules as the other bases: never move or delete those files at
// that commit; a new set gets a new base.
const DISCORD_FESTIVE_ART_BASE = 'https://raw.githubusercontent.com/ReFxFrank/Nightglass/8243230fa20d981ad5f26154ad6792e18e5375e3/.github/assets/discord/festive/';
// Extension of the 512 px files Discord gets (build/check-release-slug.mjs reads the
// names below from the festiveArt('…') calls + this constant).
const DISCORD_FESTIVE_EXT = '.webp';
const festiveArt = (name) => DISCORD_FESTIVE_ART_BASE + name + DISCORD_FESTIVE_EXT;
// A copy that still carries the placeholder (run from source, a VPS clone made
// between the art commit and the pin commit) must never publish links that 404:
// the holiday art is offered only when the base is pinned to a full commit, so
// such a copy keeps the usual art and payload.discord.festive says so.
const DISCORD_FESTIVE_PINNED = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\/\.github\//.test(DISCORD_FESTIVE_ART_BASE);
// The season: Dec 1 00:00 → Jan 6 23:59:59.999, LOCAL time, inclusive, every
// year (the window crosses New Year, so the test is month/day, not a range of
// one year). PULSE_DISCORD_FESTIVE_NOW (an ISO date / date-time; a bare date
// or a time without a zone is LOCAL) replaces "now" for THIS decision only —
// a test hook; nothing else in the server reads it.
const DISCORD_FESTIVE_WINDOW = { from: '12-01', to: '01-06' };
function discordFestiveClock() {
  const raw = envv('DISCORD_FESTIVE_NOW');
  if (raw) {
    const t = String(raw).trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(t);
    if (!isNaN(d.getTime())) return d;
  }
  return new Date();
}
function festiveSeason(now) {
  const d = now == null ? discordFestiveClock() : new Date(now);
  if (isNaN(d.getTime())) return false;
  const month = d.getMonth(), day = d.getDate(); // local time
  return month === 11 || (month === 0 && day <= 6);
}
// Config discordFestive: absent / true = seasonal (automatic), false = never.
function discordFestiveEnabled(cfg) { return !cfg || cfg.discordFestive !== false; }
// "In force": the setting is on, the base is pinned, the state art is on (with
// discordShowState:false the presence stays static, nothing festive is shown)
// and the season is on. Everything that picks or reports art asks THIS.
function discordFestiveActive(cfg) {
  return discordFestiveEnabled(cfg) && DISCORD_FESTIVE_PINNED && !(cfg && cfg.discordShowState === false) && festiveSeason();
}
// The Claude Code large image for a live state (working|thinking|waiting|idle|
// null): the user's state link > their Claude Code image > the built-in
// animated Clawd (idle/unknown → asleep); state art off → static art.
function discordClaudeArt(cfg, live) {
  const slot = live && DISCORD_STATE_SLOTS[live];
  return (slot && cfg[slot]) || cfg.discordClaudeImage ||
    (cfg.discordShowState === false ? 'claude' : discordClaudeTable(cfg)[slot ? live : 'idle']);
}
// Codex / Antigravity large image: the user's own image (for Antigravity, its
// slot and then the Idle image, as before) > the built-in animated GIF for the
// live state (idle/unknown → idle); state art off → the old static key.
function discordProviderArt(custom, table, fallbackKey, cfg, live) {
  if (custom) return custom;
  if (cfg.discordShowState === false) return fallbackKey;
  return table[live && DISCORD_STATE_SLOTS[live] ? live : 'idle'];
}
function discordAntigravityArt(cfg, live) {
  return discordProviderArt(cfg.discordAntigravityImage || cfg.discordLargeImage,
    discordAntigravityTable(cfg), 'pulse', cfg, live);
}
const DISCORD_DEFAULT_CLAUDE_ART = {
  working: DISCORD_DEFAULT_ART_BASE + 'working-512.gif',   // hammering
  thinking: DISCORD_DEFAULT_ART_BASE + 'thinking-512.gif', // typing
  waiting: DISCORD_DEFAULT_ART_BASE + 'waiting-512.gif',   // "!" — waiting on you
  idle: DISCORD_DEFAULT_ART_BASE + 'idle-512.gif',         // asleep between turns
};
const DISCORD_DEFAULT_CODEX_ART = {
  working: DISCORD_EXTRA_ART_BASE + 'codex-working-512.gif',
  thinking: DISCORD_EXTRA_ART_BASE + 'codex-thinking-512.gif',
  waiting: DISCORD_EXTRA_ART_BASE + 'codex-waiting-512.gif',
  idle: DISCORD_EXTRA_ART_BASE + 'codex-idle-512.gif',
};
const DISCORD_DEFAULT_ANTIGRAVITY_ART = {
  working: DISCORD_EXTRA_ART_BASE + 'antigravity-working-512.gif',
  thinking: DISCORD_EXTRA_ART_BASE + 'antigravity-thinking-512.gif',
  waiting: DISCORD_EXTRA_ART_BASE + 'antigravity-waiting-512.gif',
  idle: DISCORD_EXTRA_ART_BASE + 'antigravity-idle-512.gif',
};
// Festive twins of the three tables (the Claude files carry a claude- prefix
// there because the festive folder holds all four presences side by side), and
// the festive idle art — the Nightglass lens, shown where the key 'pulse' is.
const DISCORD_FESTIVE_CLAUDE_ART = {
  working: festiveArt('claude-working-512'),
  thinking: festiveArt('claude-thinking-512'),
  waiting: festiveArt('claude-waiting-512'),
  idle: festiveArt('claude-idle-512'),
};
const DISCORD_FESTIVE_CODEX_ART = {
  working: festiveArt('codex-working-512'),
  thinking: festiveArt('codex-thinking-512'),
  waiting: festiveArt('codex-waiting-512'),
  idle: festiveArt('codex-idle-512'),
};
const DISCORD_FESTIVE_ANTIGRAVITY_ART = {
  working: festiveArt('antigravity-working-512'),
  thinking: festiveArt('antigravity-thinking-512'),
  waiting: festiveArt('antigravity-waiting-512'),
  idle: festiveArt('antigravity-idle-512'),
};
const DISCORD_FESTIVE_IDLE_ART = festiveArt('idle-512');
// The built-in tables IN FORCE right now (evaluated per call — a season that
// starts or ends while the server runs needs no restart, and nothing caches
// the choice). A slot the user set never reaches these: the callers check it first.
function discordClaudeTable(cfg) { return discordFestiveActive(cfg) ? DISCORD_FESTIVE_CLAUDE_ART : DISCORD_DEFAULT_CLAUDE_ART; }
function discordCodexTable(cfg) { return discordFestiveActive(cfg) ? DISCORD_FESTIVE_CODEX_ART : DISCORD_DEFAULT_CODEX_ART; }
function discordAntigravityTable(cfg) { return discordFestiveActive(cfg) ? DISCORD_FESTIVE_ANTIGRAVITY_ART : DISCORD_DEFAULT_ANTIGRAVITY_ART; }
// The idle large image when no provider is active: the user's Idle image >
// (state art on + season) the festive idle WebP > the frozen key 'pulse'.
function discordIdleArt(cfg) {
  return cfg.discordLargeImage || (discordFestiveActive(cfg) ? DISCORD_FESTIVE_IDLE_ART : 'pulse');
}
// Working ↔ thinking flip every few seconds — faster than a 15 s tick can
// show honestly, and every image swap makes viewers reload a GIF. Once one of
// the two is on screen, the other must persist for the hold before taking
// over. Waiting and idle switch at once: those you want to see immediately.
// The same goes for the PROVIDER: with Claude and Codex both mid-turn the
// top-ranked one alternates with Claude's tool/think phase, so while the
// shown provider is still busy, another busy one doesn't take over inside
// the hold. The hold only ever applies within one provider.
let discordShownState = { prov: null, state: null, since: 0 };
function discordStateHoldMs() {
  const v = Number(envv('DISCORD_STATE_HOLD_MS'));
  return Number.isFinite(v) && v >= 0 ? v : 45 * 1000;
}
// ag = computeAgentState() result or null → the { prov, state } to show.
function heldAgentState(ag, now) {
  const cur = discordShownState;
  const busy = (st) => st === 'working' || st === 'thinking';
  let prov = ag ? ag.provider : null;
  let state = ag ? ag.state : null;
  if (ag && cur.prov && busy(cur.state) && now - cur.since < discordStateHoldMs()) {
    const curNow = ag.byProvider ? ag.byProvider[cur.prov] : null; // the shown provider, right now
    if (prov !== cur.prov && busy(state) && busy(curNow)) { prov = cur.prov; state = curNow; }
    if (prov === cur.prov && busy(state) && state !== cur.state) state = cur.state;
  }
  if (prov !== cur.prov || state !== cur.state) discordShownState = { prov, state, since: now };
  return { prov, state };
}

function buildDiscordActivity() {
  let s = null;
  try { s = buildSummary(null, { background: true }); } catch (_) { return null; }
  if (!s) return null;
  // One period per page — Today / Past 7 days / All-time — alternating on
  // the shared clock. First line: tokens + spend, nothing else.
  const pages = [
    { label: 'Today', tokens: s.today.tokens, cost: s.today.cost },
    { label: 'Past 7 days', tokens: s.week.tokens, cost: s.week.cost },
    { label: 'All-time', tokens: s.totals.tokens, cost: s.totals.cost },
  ];
  const p = pages[Math.floor(Date.now() / discordRotateMs()) % pages.length];
  const details = p.label + ': ' + fmtTok(p.tokens) + ' tokens · ' + fmtMoney(p.cost, s.currency);
  // The large logo tracks who you're actively using: Claude → the Claude art,
  // Codex → the Codex art, idle → Pulse. Asset keys must exist in the Discord
  // application's Rich Presence art (upload images keyed claude / codex / pulse);
  // an unknown key just renders no image, so this degrades cleanly. Each key is
  // overridable in config (discordClaudeImage / discordCodexImage /
  // discordAntigravityImage / discordLargeImage).
  const cfg = readConfig();
  // Live state (working / thinking / waiting / idle — see computeAgentState).
  // A session that is working or waiting on you keeps its provider's art
  // even after 15 quiet minutes: a pending permission prompt writes nothing.
  const ag = cfg.discordShowState === false ? null : s.agentState;
  const shown = heldAgentState(ag, Date.now());
  let prov = s.activeProvider;
  if (shown.prov && shown.state && shown.state !== 'idle') prov = shown.prov;
  const live = shown.prov === prov ? shown.state : null;
  const claudeArt = discordClaudeArt(cfg, live);
  const codexArt = discordProviderArt(cfg.discordCodexImage, discordCodexTable(cfg), 'codex', cfg, live);
  const antigravityArt = discordAntigravityArt(cfg, live);
  const asset = prov === 'codex' ? codexArt
    : prov === 'claude' ? claudeArt
    : prov === 'antigravity' ? antigravityArt
    : discordIdleArt(cfg);
  const verb = live && DISCORD_STATE_TEXT[live];
  const assetText = prov === 'codex' ? (verb ? 'OpenAI Codex · ' + verb : 'Using OpenAI Codex')
    : prov === 'claude' ? (verb ? 'Claude Code · ' + verb : 'Using Claude Code')
    : prov === 'antigravity' ? (verb ? 'Antigravity · ' + verb : 'Using Antigravity')
    : BRAND + ' — idle';
  // Second line while active: "Opus 5.5 · Extra High · 3 sessions" — the
  // model + effort you're running and how many sessions are live. Absent when
  // idle (the activity collapses back to one line). Friends can see presence,
  // so it can be turned off with config `discordShowModel: false`.
  let state;
  const an = s.activeNow;
  if (an && an.provider === prov && cfg.discordShowModel !== false) {
    const parts = [prettyModelName(an.model), an.ultracode ? 'Ultracode' : effortLabel(an.effort)];
    if (an.sessions > 0) parts.push(an.sessions + (an.sessions === 1 ? ' session' : ' sessions'));
    if (an.subagents > 0) parts.push(an.subagents + (an.subagents === 1 ? ' subagent' : ' subagents'));
    const line = parts.filter(Boolean).join(' · ').slice(0, 128);
    if (line.length >= 2) state = line; // Discord rejects a 1-char state
  }
  return {
    details: details.slice(0, 128),
    ...(state ? { state } : {}),
    timestamps: { start: discordPresenceStart() }, // persisted → survives update relaunches
    assets: {
      large_image: asset,
      large_text: assetText,
    },
    buttons: [{ label: 'Get ' + BRAND, url: REPO_URL }],
    instance: false,
  };
}

function discordSetActivity(activity) {
  if (!discordSock || !discordReady) return;
  try {
    discordSock.write(discordFrame(1, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid, activity },
      nonce: String(++discordNonce),
    }));
  } catch (_) { discordDisconnect(); }
}

function discordTick() {
  if (!discordEnabled()) return;
  if (!discordSock) {
    if (Date.now() >= discordNextAttemptAt) discordConnect();
    return;
  }
  const act = buildDiscordActivity();
  if (!act) return;
  // Heartbeat the persisted anchor (throttled) so a brief manual restart also
  // continues the timer, not just post-update relaunches.
  const nowTs = Date.now();
  if (nowTs - discordStartLastSaved >= 60000) persistDiscordStart(nowTs);
  const key = JSON.stringify(act);
  if (key === discordLastActivity) return; // only send real changes
  discordLastActivity = key;
  discordSetActivity(act);
}

let discordTimer = null;
function startDiscordLoop() {
  if (discordTimer) return;
  discordTimer = setInterval(discordTick, DISCORD_TICK_MS);
  if (discordTimer.unref) discordTimer.unref(); // never keep the process alive
  if (discordEnabled()) discordTick();
}

// The large-image slots and their config keys. A slot holds a
// Developer-Portal Art Asset key, an https link (the ONLY way Discord
// animates a GIF / animated WebP), or nothing (= the built-in key).
const DISCORD_IMAGE_SLOTS = {
  claude: 'discordClaudeImage', claudeWorking: 'discordClaudeWorkingImage', claudeThinking: 'discordClaudeThinkingImage',
  claudeWaiting: 'discordClaudeWaitingImage', codex: 'discordCodexImage', antigravity: 'discordAntigravityImage',
  idle: 'discordLargeImage',
};
const DISCORD_IMAGE_MAX = 256; // Discord's external-asset URL limit

// Validate one slot value from the dashboard → { value } (null clears the
// slot) or { error }. Discord's image proxy — never Pulse — fetches a link,
// so this only has to keep junk and non-https schemes out of the presence.
function validDiscordImage(raw) {
  if (raw === null || raw === undefined) return { value: null };
  if (typeof raw !== 'string') return { error: 'must be text' };
  const v = raw.trim();
  if (!v) return { value: null };
  if (v.length > DISCORD_IMAGE_MAX) return { error: 'is longer than ' + DISCORD_IMAGE_MAX + ' characters (Discord\'s limit)' };
  if (!/^[\x21-\x7e]+$/.test(v)) return { error: 'contains spaces or unsupported characters' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) {
    // The raw string must itself be a well-formed https://host link: the URL
    // parser forgives "https:host/x", "https:/host" and backslashes, but
    // Discord gets the raw string, not the normalized one.
    let u = null;
    try { u = new URL(v); } catch (_) {}
    if (!u || u.protocol !== 'https:' || !u.hostname || !/^https:\/\/[^/\\?#@]/i.test(v) || v.includes('\\')) {
      return { error: 'must be an https:// link (Discord ignores http and other schemes)' };
    }
    // The presence is public: never publish credentials embedded in a link.
    if (u.username || u.password) return { error: 'must not contain a username or password' };
    return { value: 'https://' + v.slice(8) }; // lowercase scheme
  }
  // Art Asset key: Discord lowercases keys on upload.
  if (!/^[a-z0-9_.-]{1,64}$/i.test(v)) return { error: 'is neither an https:// link nor an art-asset key' };
  return { value: v.toLowerCase() };
}

function discordImagesForPayload() {
  const cfg = readConfig();
  const out = {};
  for (const [slot, key] of Object.entries(DISCORD_IMAGE_SLOTS)) {
    out[slot] = typeof cfg[key] === 'string' && cfg[key] ? cfg[key] : null;
  }
  return out;
}

// Additive: what an EMPTY slot shows RIGHT NOW (the dashboard's placeholders) —
// the festive set during the season, the frozen v2.0.0 / PR #4 art otherwise.
// Built from the same deciders the presence uses; with discordShowState:false
// the presence is static, so an empty slot shows the old art KEYS.
function discordImageDefaults(cfg) {
  const idle = discordIdleArt({ ...cfg, discordLargeImage: null });
  if (cfg && cfg.discordShowState === false) {
    return { claude: 'claude', claudeWorking: 'claude', claudeThinking: 'claude', claudeWaiting: 'claude', codex: 'codex', antigravity: 'pulse', idle };
  }
  const cl = discordClaudeTable(cfg);
  return {
    claude: cl.idle, claudeWorking: cl.working, claudeThinking: cl.thinking, claudeWaiting: cl.waiting,
    codex: discordCodexTable(cfg).idle,
    antigravity: discordAntigravityTable(cfg).idle,
    idle,
  };
}
// Additive payload.discord.festive: the setting, whether holiday art is IN FORCE
// now (`active` = enabled + pinned + state art on + season, what an empty slot
// really shows), and `season` = the calendar window alone (so the dashboard
// can tell "out of season" from "season, but not applied").
function discordFestiveForPayload(cfg) {
  const enabled = discordFestiveEnabled(cfg);
  return { enabled, active: discordFestiveActive(cfg), season: festiveSeason(), from: DISCORD_FESTIVE_WINDOW.from, to: DISCORD_FESTIVE_WINDOW.to };
}
function discordForPayload() {
  const cfg = readConfig();
  const images = discordImagesForPayload();
  images.defaults = discordImageDefaults(cfg);
  const festive = discordFestiveForPayload(cfg);
  if (!discordEnabled()) return { enabled: false, status: 'off', images, festive };
  return { enabled: true, status: discordState.status === 'off' ? 'connecting' : discordState.status, error: discordState.error, images, festive };
}

// ---------------------------------------------------------------------------
// STATUSLINE FEED (§7)
// A tiny projection for `pulse --statusline` — today's cross-tool spend, the
// current 5-hour block, and the official meter percentages Pulse already
// caches. Memoized ~3s so the frequently-invoked statusline never triggers a
// heavy rebuild, and (crucially) so it reads Pulse's CACHED meters rather than
// hitting the provider endpoints itself — one shared poller, no 429 storms.
// ---------------------------------------------------------------------------
let statuslineMemo = { at: 0, data: null };
function statuslineMeterPcts(s) {
  const out = {};
  if (s.meters && s.meters.enabled && Array.isArray(s.meters.buckets)) {
    const fh = s.meters.buckets.find((b) => b.key === 'five_hour');
    // A rolled-over weekly window is left out (the status line then falls
    // back to the rate_limits Claude Code passes on stdin), like Codex's.
    const wk = s.meters.buckets.find((b) => (b.key === 'seven_day' || b.key === 'seven_day_overall') && !b.stale);
    if (fh) out.claudeFiveHour = Math.round(fh.pct);
    // Additive: the tray shows its neutral base icon for stale data (the
    // tooltip still carries the last %).
    if (fh && fh.stale) out.claudeFiveHourStale = true;
    if (wk) out.claudeWeekly = Math.round(wk.pct);
    // Additive: the account has NO 5-hour window (verified Ultra) — tells the
    // tray why claudeFiveHour is missing (its icon then follows the weekly %
    // either way; this only lets the tooltip say "no 5h limit").
    if (s.meters.noFiveHour) out.claudeNoFiveHour = true;
  }
  if (s.codexMeters && Array.isArray(s.codexMeters.buckets)) {
    // By window LENGTH, not slot: the primary slot can hold the weekly window.
    const cw = s.codexMeters.buckets.find((b) => codexWindowIsWeekly(b) && !b.stale);
    if (cw) out.codexWeekly = Math.round(cw.pct);
  }
  return out;
}
function trayLevels() {
  const th = alertThresholds();
  const warn = th[0];
  const crit = th.length > 1 ? th[th.length - 1] : Math.max(95, warn);
  return { warn, crit };
}
function statuslineData() {
  const now = Date.now();
  if (statuslineMemo.data && now - statuslineMemo.at < 3000) return statuslineMemo.data;
  let s = null;
  try { s = buildSummary(null, { background: true }); } catch (_) {}
  const d = s ? {
    today: { cost: s.today.cost, tokens: s.today.tokens },
    week: { cost: s.week.cost, tokens: s.week.tokens },
    block: (s.currentBlock && s.currentBlock.end > now)
      ? { cost: s.currentBlock.cost, endsAt: s.currentBlock.end, official: !!s.currentBlock.official,
          // Additive: the account has no 5-hour limit — --statusline drops "5h".
          noLimit: !!s.currentBlock.noLimit }
      : null,
    meters: statuslineMeterPcts(s),
    // The tray polls this feed; when the toggle turns the tray off it sees
    // trayEnabled:false here and exits itself. trayDesired covers a
    // flag-started tray with no config key.
    trayEnabled: trayDesired !== null ? trayDesired : readConfig().tray === true,
    stripEnabled: readConfig().strip === true,
    // Additive: the tray's warn/crit levels = the dashboard's alertThresholds,
    // so the icon, the meters and the notifications always agree.
    trayLevels: trayLevels(),
    // Additive: how to show money (null = USD) — the status line and the tray.
    currency: slimCurrency(s.currency),
    version: PULSE_VERSION,
  } : { today: null, trayEnabled: trayDesired !== null ? trayDesired : readConfig().tray === true, stripEnabled: readConfig().strip === true, version: PULSE_VERSION };
  statuslineMemo = { at: now, data: d };
  return d;
}

// How stale a background consumer (status line / Discord) tolerates before it
// trickles a refresh. The dashboard refreshes at the normal cadence
// (METERS_OK_MS); background paths only poll the shared usage endpoint this
// rarely, so Pulse isn't hammering it 24/7 when no one's watching the card.
// With the TRAY enabled the strip/icon is a live gauge on the taskbar — a
// permanently-visible consumer — so the trickle tightens to 5 minutes.
const BACKGROUND_METERS_MS = 15 * 60 * 1000;
const TRAY_METERS_MS = 5 * 60 * 1000;

// Lazily refresh on summary builds; serve the cached state immediately.
// background=true (status line, Discord) only triggers a refresh when the data
// is already quite stale; the dashboard (background=false) uses the normal gate.
// Per-bucket (ts, pct) sample history for the "~N% left at reset" projection.
// In-memory only, bounded, and self-clearing when a window rolls over (a pct
// DROP means the window reset — earlier samples describe a dead window).
const METER_PROJ_MIN_MS = parseInt(envv('METER_PROJ_MIN_MS') || '', 10) || 10 * 60e3;
const METER_PROJ_WINDOW_MS = 2 * 3600e3; // project from at most the last 2h
const _meterSamples = new Map(); // key -> { resetsAt, arr: [{ts, pct}] }
function recordMeterSamples(buckets) {
  const now = Date.now();
  for (const b of buckets) {
    if (typeof b.pct !== 'number' || !isFinite(b.pct)) continue;
    let st = _meterSamples.get(b.key);
    if (!st) { st = { resetsAt: b.resetsAt || null, arr: [] }; _meterSamples.set(b.key, st); }
    // A window roll shows up as the pct FALLING or resets_at JUMPING a whole
    // window forward — and a roll under load can land the new pct HIGHER than
    // the old one, so the pct check alone is not enough. Dead-window samples
    // must never pollute the new window's slope. The 2-minute tolerance
    // absorbs server-side jitter in the reported reset time.
    const resetJumped = b.resetsAt && st.resetsAt && Math.abs(b.resetsAt - st.resetsAt) > 120e3;
    const pctDropped = st.arr.length && b.pct < st.arr[st.arr.length - 1].pct - 0.5;
    if (resetJumped || pctDropped) st.arr.length = 0;
    if (b.resetsAt) st.resetsAt = b.resetsAt;
    st.arr.push({ ts: now, pct: b.pct });
    while (st.arr.length && now - st.arr[0].ts > METER_PROJ_WINDOW_MS) st.arr.shift();
    if (st.arr.length > 200) st.arr.splice(0, st.arr.length - 200);
  }
}
// Straight-line projection of "% left when the window resets" from the recent
// burn rate. Only offered with enough observation time and a real reset time;
// a flat or falling trend projects to the CURRENT remaining (no invention).
function projectedLeftAtReset(b) {
  if (typeof b.pct !== 'number' || !b.resetsAt) return null;
  const st = _meterSamples.get(b.key);
  const arr = st && st.arr;
  if (!arr || arr.length < 2) return null;
  const first = arr[0], last = arr[arr.length - 1];
  if (last.ts - first.ts < METER_PROJ_MIN_MS) return null;
  const slope = (last.pct - first.pct) / (last.ts - first.ts); // pct per ms
  const remainingMs = b.resetsAt - Date.now();
  if (remainingMs <= 0) return null;
  const projUsed = b.pct + Math.max(0, slope) * remainingMs;
  return Math.max(0, Math.round(100 - projUsed));
}

function metersForPayload(background) {
  // Additive (3.0.1): `renew` = the opt-in Claude login renewal (also while
  // the meters are off, so the switch can be shown).
  if (!metersEnabled()) return { enabled: false, renew: claudeRenewForPayload() };
  // A rejected login that has not changed: no request at all (an fs.stat
  // here notices a refreshed login and makes the check due at once).
  const latched = metersLoginLatched(Date.now());
  const due = !latched && Date.now() >= (metersState.nextAttemptAt || 0);
  const trayOn = trayDesired !== null ? trayDesired : readConfig().tray === true;
  const bgWindow = trayOn ? TRAY_METERS_MS : BACKGROUND_METERS_MS;
  const bgOk = !background || metersLoginReleased || (Date.now() - (metersState.fetchedAt || 0) >= bgWindow);
  // Claude Code's status line keeps the windows the account has (5-hour and
  // weekly, or weekly alone without a 5-hour limit) live: while its readings
  // are fresh, ask the endpoint only every METERS_OBS_MS.
  const obsOk = !meterObsFresh(Date.now()) || Date.now() - (metersState.fetchedAt || 0) >= METERS_OBS_MS;
  if (due && bgOk && obsOk) {
    refreshAccountMeters(null, background ? 'background' : 'dashboard'); // async; next poll picks it up
  }
  const now = Date.now();
  const merged = mergeMeterObservations(metersState.buckets || [], now, metersState.lastGoodAt);
  return {
    enabled: true,
    status: metersState.status === 'off' ? 'loading' : metersState.status,
    // Attach the burn-rate projection per bucket (null until observed long
    // enough). Fresh objects — the state buckets stay unclobbered.
    // `stale` (the Codex snapshot rule): a window whose resetsAt has passed
    // rolled over since this reading, so its % says nothing about the new
    // window. Last-good rows outlive their windows whenever no fresh reading
    // arrives — a 429 backoff, an expired login, a failed check, and above
    // all a reading restored from meters-cache.json at start-up — and a stale
    // row is skipped by computeAlerts, flagged to the tray / status line
    // (statuslineMeterPcts), dimmed on the dashboard and dropped by the strip.
    buckets: merged.map((b) => ({
      ...b,
      stale: b.resetsAt != null && b.resetsAt <= now,
      projLeftAtReset: projectedLeftAtReset(b),
    })),
    fetchedAt: metersState.fetchedAt,
    lastGoodAt: metersState.lastGoodAt,
    // Additive: this account has no 5-hour limit (a verified Ultra account —
    // Anthropic's endpoint reports only weekly windows). The 5-hour tile, the
    // status line's "5h", the tray and the strip stop presenting one.
    noFiveHour: noFiveHourLimit(merged),
    // Additive (2.2): the usage-check journal, Claude Code status-line
    // readings in use, and hints about other pollers after a 429.
    checks: meterChecksForPayload(now),
    observed: meterObservedForPayload(now),
    hints: meterHintsForPayload(),
    renew: claudeRenewForPayload(),
    error: metersState.status === 'rate-limited'
      ? metersRateLimitMessage((metersState.nextAttemptAt || 0) - now)
      : metersState.status === 'expired' && metersLoginLatch
        ? metersLoginRejectedMessage(metersLoginLatch, now)
        : metersState.error,
  };
}

// The built React frontend (Vite output). Served as static files; the server
// itself keeps zero RUNTIME dependencies — the React toolchain is build-time
// only (see web/). Run `npm run build` if this directory is missing.
const WEB_DIR = path.join(__dirname, 'web', 'dist');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

// Serve a file from WEB_DIR for the given request path. Returns true if handled.
// Path-traversal safe: the resolved path must stay within WEB_DIR. Unknown
// non-asset routes fall back to index.html (SPA). Returns false only when the
// frontend build is missing entirely.
function serveStatic(route, res) {
  let rel = decodeURIComponent(route);
  if (rel === '/' || rel === '') rel = '/index.html';

  // Packaged binary: serve from embedded SEA assets.
  if (seaApi) {
    let target = rel;
    let buf = seaAsset('web/dist' + rel);
    if (!buf) { target = '/index.html'; buf = seaAsset('web/dist/index.html'); } // SPA fallback
    if (!buf) return false;
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': target === '/index.html' ? 'no-store' : 'public, max-age=31536000, immutable',
    });
    res.end(buf);
    return true;
  }

  const indexFile = path.join(WEB_DIR, 'index.html');
  if (!fs.existsSync(indexFile)) return false; // not built
  // Resolve within WEB_DIR and reject anything that escapes it.
  const resolved = path.normalize(path.join(WEB_DIR, rel));
  let target = resolved;
  if (!target.startsWith(WEB_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = indexFile; // SPA fallback (also covers deep links / unknown routes)
  }
  const ext = path.extname(target).toLowerCase();
  const type = CONTENT_TYPES[ext] || 'application/octet-stream';
  // Immutable hashed assets can cache hard; index.html must not.
  const cache = target === indexFile ? 'no-store' : 'public, max-age=31536000, immutable';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
  res.end(fs.readFileSync(target));
  return true;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

// Guard for endpoints with side effects (stop, update). Any web page can fire
// simple POSTs at localhost, so require a custom header — that forces a CORS
// preflight no cross-origin page ever passes (we send no CORS headers) — plus
// a loopback source address and a localhost Host header (DNS-rebinding guard).
// `X-Pulse: 1` is the FROZEN wire header (v1 servers accept only it, and the
// web app, tray and old strips send it); `X-Burnglass: 1` and
// `X-Nightglass: 1` are aliases, accepted forever. Clients keep SENDING X-Pulse.
function markedRequest(req) {
  const h = req.headers;
  return h['x-pulse'] === '1' || h['x-burnglass'] === '1' || h['x-nightglass'] === '1';
}
function allowMutation(req, res) {
  const ra = req.socket.remoteAddress || '';
  const isLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
  const hostHdr = String(req.headers.host || '')
    .replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  const marked = markedRequest(req);
  if (req.method === 'POST' && isLoop && LOOPBACK_HOSTS.has(hostHdr) && marked) {
    return true;
  }
  // A paired phone with edit rights (2.7.2): phoneHandle sets this only after
  // checking the edit cookie AND that the route is in PHONE_EDIT_ROUTES.
  if (req.method === 'POST' && marked && typeof req[PHONE_EDIT] === 'string') return true;
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'forbidden' }));
  return false;
}

// DNS-rebinding guard for data reads. A malicious page can point its own
// hostname at 127.0.0.1 and fetch same-origin — the browser then happily
// exposes the response. When Pulse is bound to loopback, only answer requests
// whose Host header is a loopback name. (An explicit --host network bind is
// the documented VPS opt-in, where foreign Hosts are expected.)
function allowRead(req, res, boundLoopback) {
  if (!boundLoopback) return true;
  const hostHdr = String(req.headers.host || '')
    .replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (LOOPBACK_HOSTS.has(hostHdr)) return true;
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'forbidden' }));
  return false;
}

// Read a small JSON request body. Pulse's mutation routes are otherwise all
// query-string driven; this exists because a SECRET (the Meshy API key) must
// not travel in a URL, where it would land in server logs, browser history
// and Referer headers — and it also carries the Discord image links, which
// are URLs themselves. Size-capped, and every failure path answers the
// callback exactly once.
function readJsonBody(req, limitBytes, cb) {
  cb = once(cb);
  let body = '';
  let overflowed = false;
  req.setEncoding('utf8');
  req.on('data', (d) => {
    if (overflowed) return;
    body += d;
    if (body.length > limitBytes) {
      overflowed = true;
      body = ''; // don't keep a partial secret around any longer than needed
      req.destroy();
      cb(new Error('request body too large'));
    }
  });
  req.on('end', () => {
    if (overflowed) return;
    if (!body.trim()) return cb(null, {}); // empty body is a valid "no fields"
    let j;
    try { j = JSON.parse(body); } catch (e) { return cb(new Error('invalid JSON body')); }
    cb(null, j && typeof j === 'object' ? j : {});
  });
  req.on('error', (e) => cb(e));
  req.on('aborted', () => cb(new Error('request aborted')));
}

// Probe whether a running instance answers /api/health on the port.
// cb receives { kind: 'pulse', version } | { kind: 'other' } | { kind: 'free' }.
function probeInstance(port, cb) {
  cb = once(cb); // error/timeout/end can otherwise race a double call
  const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1500 }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; if (body.length > 65536) req.destroy(); });
    res.on('end', () => {
      try {
        const j = JSON.parse(body);
        // kind 'pulse' = one of ours (internal, never sent). `brand` is
        // additive since the Nightglass rename; older servers have none.
        if (j && j.ok) {
          return cb({ kind: 'pulse', version: j.version || null, brand: cleanBrand(j.brand) });
        }
      } catch (_) {}
      cb({ kind: 'other' });
    });
    res.on('error', () => cb({ kind: 'other' }));
  });
  req.on('timeout', () => { req.destroy(); cb({ kind: 'other' }); });
  req.on('error', (e) => cb(e && e.code === 'ECONNREFUSED' ? { kind: 'free' } : { kind: 'other' }));
}

// What to call a running instance: the brand its /api/health reports (since
// the Nightglass rename), else by version — 2.0–2.7.x was Burnglass, v1 Pulse.
function instanceName(version, brand) {
  if (brand) return brand;
  return version && versionNum(version) >= versionNum('2.0.0-alpha') ? FORMER_BRAND : 'Pulse';
}

// Port taken — say WHO has it. The classic upgrade trap is double-clicking a
// new pulse.exe while the old one still runs; name that case explicitly.
function diagnosePortConflict(port) {
  probeInstance(port, (inst) => {
    if (inst.kind === 'pulse') {
      const v = inst.version ? 'v' + inst.version : 'an older version (v1.0.3 or earlier)';
      console.error(`\n[nightglass] Another ${instanceName(inst.version, inst.brand)} — ${v} — is already running on port ${port}.`);
      if (inst.version === PULSE_VERSION) {
        console.error(`[nightglass] The dashboard is already available: http://localhost:${port}`);
      } else {
        console.error(`[nightglass] This is v${PULSE_VERSION}. Stop the old one first — from its dashboard`);
        console.error('[nightglass] (Server panel → Stop), its console window, or Task Manager →');
        console.error('[nightglass] ' + EXE_BASES.map((b) => b + '.exe').join(' / ') + ' → End task — then run this again.');
      }
    } else {
      console.error(`\n[nightglass] Port ${port} is already in use by another program.`);
      console.error('[nightglass] Try: --port 4748   (or set PORT=)');
    }
    holdOpenAndExit(1);
  });
}

// A double-clicked exe's console closes with the process — pause so the
// message is actually readable. No-op when piped, scripted, or headless.
function holdOpenAndExit(code) {
  if (seaApi && process.platform === 'win32' && process.stdin.isTTY && !IS_DAEMON_CHILD) {
    console.error('\nPress Enter to close…');
    try {
      process.stdin.resume();
      process.stdin.once('data', () => process.exit(code));
      return;
    } catch (_) {}
  }
  process.exit(code);
}

function openBrowser(port) {
  if (process.platform !== 'win32') return;
  // windowsHide: launched from the hidden daemon, cmd.exe must not flash a
  // console; `start` (ShellExecute) still opens the default browser fine.
  try { require('child_process').exec(`start "" "http://localhost:${port}"`, { windowsHide: true }); } catch (_) {}
}

// ---------------------------------------------------------------------------
// WINDOWS TRAY (opt-in: --tray or {"tray": true})
// A hand-rolled notification-area icon with zero dependencies: Nightglass
// writes a PowerShell script to its home (the only writable location) and
// spawns it detached. The script owns a WinForms NotifyIcon: tooltip refreshed
// from the slim /api/statusline feed (loopback only — the tray never talks to
// any provider), left-click opens the mini overview, right-click menu offers
// the dashboard / mini / Stop Nightglass / Exit tray. A named mutex (per port,
// FROZEN as `PulseTray<port>` so a v1 icon and a v2 icon exclude each other
// during the upgrade handoff) makes it single-instance, and it exits by
// itself once the server stops answering.
//
// Icons follow the brand guide (BRAND.md "Tray"): the tray NEVER loads the app
// icon (its mint point sits in the status slot and would read as a status).
// It shows `tray-base` (a dimmed neutral ring) when meters are off / no login /
// stale / loading, and swaps the WHOLE icon to `tray-status-{good,warn,crit}` for the
// live Claude 5-hour window — good = the violet C-ring with its mint point,
// warn = an amber ring inside a neutral ring, crit = a red disc with a white
// bar inside a neutral ring — at the dashboard's alertThresholds
// (default 80 / 95). Shape carries the state; the tooltip carries the %.
// The per-size PNGs (16/20/24/32, picked from the DPI's small-icon size) are
// embedded below as base64, decoded once at start: no per-tick GDI churn.
// ---------------------------------------------------------------------------
// Generated from the Nightglass brand set (redesign-wip/brand-final/tray-icons.json:
// tray-{base,good,warn,crit}-N.png, dark-taskbar set). Every name in the tray
// script must stay ASCII and free of quotes (it is spliced into PS strings);
// BRAND is.
const TRAY_ICONS = {
  base: {
    16: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABJUlEQVR42q1TTUtDMRCsePLjoIKId+8WSg/+Aj0Int5FCgX1DxQqSSao0SoerNl9guCp6PMivfoHZXlpXyrW1GJgIWxmJ7OTTa3236vbfVgBuAXQDcDvZcjeH3c6funXYq3zhrVUWMufPwe9AlSfUtxvjoAAXWjtd0SNhOyN4cvRudb9xkSxc8+r1c15e5pCgE7KC/jNObc8PlDKHwX2u4RFC9ZyT7DG8GHEzEqSSj3upkwW+UHF+ThpLQ8kKf2mCJzzG0HtICIo+3eO1tIK7tfLFqiICPx1cL8+ewt0FRHk7SCrlzIRoNvgQSs2cQvgYXD3NMuyxe+VkgPoLGA+jHnanAAYQ3vVIPGL1v5AQABtA7wvuWqQuDnvKBeCmfszzfLMf15fquTfRqVoHuEAAAAASUVORK5CYII=',
    20: 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAYAAACNiR0NAAABiUlEQVR42r1UTUsDMRCtH3jU4kWkoh689O8oCyLFUvRiQageujsvC8biQbDNZEtB6EmKULy0tf5BCZu1sZ+7ly4MLMnLm5mXycvl1vUFAZ8GQesCYBKCe3HogIjPhWiepCaSUm4TqQqgv4XQP/PC7BGpssEuJavX20eAfncODomYhdBVE+Yf4NFkn9tCqMKiynaE0F0H/FKrcX4Wx3mAG07F3bmVAnw7IYsuV0kDRFcJPgyjylSrXAR4HAPUc1q9TRe2m3EYcvFvg4jrVrO+77/upb9AtQ/wlz374BJyXB0/Zh2vpBgifnNK1/14UVWyEoahvrGEn26WnhW4mpXQjpQh7LniSqtDMzth1LIX8+S2fJ3clnly6Z+nOkumA9All/AA0IO47aiVkm8D4I4lGxiOqWzayzbYupTgjYnMADzP20oy2vYbUrZ3p3HmOSYDbZN3pJSbCwRWhf+keghoRcR3AN/PMweAD1falxBRebl98SiVfc0zWCIdmqEl4g+AhVnzfX28Nqf/BYgvSgcti0HkAAAAAElFTkSuQmCC',
    24: 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAB1klEQVR42sVWS0vDQBAuIoKKL9CfUL30pv9AkCo+wIp6ExHEo+IjO7MR9uYj6e6kVATR4kl84QP/oCxaM61JmgTEhb1kMvNlZr75JoXCfx6A2hgALUpJApEuEM3D16UL+0xKvaCUP5o58MGB1y9lsINo3qSkj6SLSK+IentvT/emCi7EyQhiUO8U+DdQULe+icEd53QI0dxwRwDjIZpZRK+kVG3QXsSgBFCdQyS/Deh6d9cMRwZXSnUDmCpL/QXALCuluuI+yNqkpIp9NwQxXqQPol4Ng5u3w8PzYtqeuW5QbOtXpeUFmxYiPYcAejUrMRD1Osv+8ejobIDRkeZZzU1SWZLKhWhqzThCBGWGbhRjw3TeuRFCl1mZj38MUprbpsF1aSIvgGVaWAlqMENY/9QDE3FsL1kfniMBOg5LhyFlJXpiJaLrEMCfzAsgpZ5iVL3iTZaMRSv5M6A1BiCYISjzcbdTnYOmPVxmhNAzLeoJQPdhFnojK4DrBpusCndKqb629KoVxoB3gOp4+uA0YX2a/o6jlyLFzgpVVrGzPeNiB2DOYn2+edyIk2urL1+SHi/XLRoUdfb3/VFEuvyThcObbtdg2pXpurSVSwHSLH2b8b/+mXwCWDD6ypNtZsMAAAAASUVORK5CYII=',
    32: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACmElEQVR42tVX3WsTQRAPKn4goigqIqgPfoAIikXFgoKIT360UvPkQ5DaqoVIC2n3ZjYP96DFmtzuXBBRxKhpi1YLfv2DdhoCe9NLm8utD11YCOzOzi8z85v5XaGwWdbMzNwepei61vQckeoA1ESk5fa2H7W2Na1pAsBcq1Rqu705npoyuxDNOKL9pTX97WXzXQAaZdtczgHsVURa7NXx2m1bQUCX+nIeBFREtH/6d96JBv0GsMOZnGttnqY9xnkHoDGOjNb14xxi3vxbqWiQU6U1NbvYjvXqfCglp0uI9nYYhts2suc7AHSPbeQ7SpmhdY1XiucChyyJ3LaUomNZU8g2bCvTsZLWi92Qb0ekeWGwCNA42G8RVyq1QwB2QRYm+0qr+AfC+U+A6HReGlerdCaFwiNpAFoC6UNfvQTAlMSf+5K4MD39+pS4MJ8aplzNLNlPgsCcdCo/LgnKPPHdyrlNJ32Yknv4MomuPuAfgLksqP3CoR+9cw/D0Oz3DYDZJAC8dfm/lASwccPJusrlxg5RZ19dAD/cQ77sG0AYhjsFgO8ugA/i8LBvAIj2iEjBe6dAVsWEy4Ir/oswHhQtfs49lNNv4j9EoJyMgBl3Zn99QETgm09ZxXJOFrpS0fnECGVtl4xCXPIFoFqlUVFjy2EYbhGX4kdyGPEg8cD/s3IYJbrgev2aBxTAmwN5mk/KmwtdxSqLBSlIEO0nrc1Rf4IkPpdZknFRam3u9i7J7HCaJAOgOz1SZlVcpopSLqiOKOXuxmwJAnuiI0rbEUv9VnicUZZHI35kOb8R3+/7wwTAfs4BoJm7qxaLxa2IdAvRNjL8a0KMbq7het41OWn3MRgA+wwxnuWRyjRDtLPt/Ec3lHq1t7CZ1j/64lDFL/g/NQAAAABJRU5ErkJggg==',
  },
  good: {
    16: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABM0lEQVR42q2T3ypFQRTGNylXdFwpF1IewSOgSEjhDbiiXEms2abcHGXPbFt5A0e5lAvHKc/BFU75d+0BfprdHGdT+88pU1+t1qz1rfWtWRME/32spmYUR0ZoGsVnCqFpBX28y1Bxcsi8FT6sghy8GmEmL3mhE2gU16eKKdeNQ2orbn7uhblfyed7jHQqG6Ge16ERTlIS4S3RDHerK3Z85fsiiQT0WaHlY7eyzFfOGYVMlw3Zte8JLrPOdtqaplZGcKYZ81LbXQlef7zPaBmB1vS7OCusZmdwmxKEzBYlL7401peeLh4cnJ2VUPfTbRURuMTl5wYOzs5u34RVfPl3jrRmoCeCtIuQlcwiPRrFZnzIeCJMRsKGW7RcCVVWOVa8RwesJdsMVvpMVnH39zNVeeaezzdcezVYZY8J3gAAAABJRU5ErkJggg==',
    20: 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAYAAACNiR0NAAABwUlEQVR42r2UzyttURTHpUfvD3gos9crlB8jAzE2vfe/eGMT6rpraZsg193Lo0Rv8OrpnAxIRtwiKSTuQFEmco4iMlCUEs/7amvfa7tunGvg1Kqzzzr7s7977b2+ZWWf9Yz2okUYPUKYE8K5Cc2Y1YTuX71oigxSCpWaMKwZD8JAsTA5zRic+omKN2EjCg2acZCfTLjTjKwQJk2Yd824d8C7aYW6orA/Cl+FcOj8vJxSqC5SihpNyDiLHppdvQIKQxxY33ul0Yx+pwypF8l0Eu1C+G+TS1HrLYQVq9LM7XATM0/KCJdjCVRFBY4r1ArjykL/uvKzdqvTpV6vnBhhbD4DCZdW4XDJQEaXMG6EcOEqPLOyJz/SBEqhXCfR6ipctLK3okJip9P18cDLxALvOh76q2bs1mEgd1qm5SIBQ289HvrIR+A/i0kRvgvh1qrcjgQM/FsXaMaFp5Uo5WLHQy/7Ahj6+4WF/SKEvTyUkBlR+FYIMu04RvgRO/Y7Y4G3Zmu4YcavLYtQ70KfzIGwI4QJYfzOmYNmHKWTaIt0esaSNGHoLfsSwr9I9lXQ/M3WYBfMpdWEEyHMm2+a0fhpTv8IKDvFc8ICJY8AAAAASUVORK5CYII=',
    24: 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAB8klEQVR42sVWz0vUURBfDD1EEmSJB/WvqOhkV+ngnrx3chMkT2n2naF3yh+187ZFD3sTwxXEQ3TpP0gFwQ4J3r5bEHSUyqhUPjHS7s5+y+/u2wIfDHx582Y+7zPzZuabyZznKjzGoBAmhbEhjD0hfD4V/WZsFBj38xEGgh3PTeOyMJaEceQZSBXCT2E8n59Cd0vOFxz6hPGuqeOEqI3apjovzuCaECoJ4zfCuFeIMPTM4aqKMG57wrhnbCXOxk8dev/qvDSGTiFsG+rfhfDAOXScdSHVFQjTerbGhLC5PooLfxz2hMg4P5YI11t+DIwbalO1V9CGA0pLCN9MPB+FPgxPYBOqL4sz6KkphTFhnO+khSUtXMJ4a1jk6gCE1wb9brt1I4wxc9FXdXqMj1VFPsKttgszwpC56HvLoBb/JYdL7QJoLg3AoWVwWFU0LZaUtfgEPZ6w6xk/hPDVAsTmHQ//aw/TKPgIeZuclyY5D0Md3onX+7KV1ZWRuPxJRb91r54cQs6Wu3PoCgEYqayuZStlWNG9xu5JODAsZkMAsnH5IAmge42VyJgyACcS4eZ/Bfjd7DZDm12phM6mIUr0pA9ntWtxuHLa0m27Jiw3TXLDTHDo94T9wGHzouRwMWhkekKx5ZFJkJZHZujQV8bn+mfyC321u82jsMgJAAAAAElFTkSuQmCC',
    32: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACuUlEQVR42tVXS2sTURQOvusDRdCFgrpzUV0p6h+QdtEmKoguBMGFG/ERkdY658TBTSMx905SK+1C3JgsxJ8gPkCIG8GVoCBNq1hrxdZXF74+OWVKb24nTTKZCr1wYZj7ON+c851zvonFFstQLjYqxnHNuK0ZzzRjWBGm/FlWhJImDHgOjmkXGyIzfL0L6xQjpxi/NAP1TH9vtt/F2ua+OoXDmvCpXsNzJuGDR+gIZVwTejThb2jjs974oxkXGzV+s8qFEndPPJO7gl3iYpnyrAlHpkNFGAkEQvDqczshGXDBF004M3gay2udd12sUITzivA14J4L8x72Ujjou8x04ahitDbMH0arnLXD4aXQFnjgjotVijFmHRj3rmJbWBLfcLBdEz7axFRJtAQhvmxt/Kkc7Gs2jbMODmjCb/Nuj9AdBGDUAnAtsiLG6LXufl+5wcFey/VjgW4KOSRT7HqSY+wxmZ+2APRFXcqlTFs2ek0XPbRytj3yXpJCpwXggQnglbnY52JL1AAkmywevDRDUFE0pJhEDWDQxWqrKE2YAL6bi7I5agD5s1jpt/LXvp1vswRhvKlA52LHQmoLj7FfMe6bHihVECSFRFTGOofvdsTLhaeJcmFCpjzLO9fFEpOE/RZBBiIxPlQ8lCgXETRlzfRAu5WGk+lurG8WQLxcKFUDIGsVLVQzflgg0s0CSAwVJ6sBkLXKSsXI2M1IGsl/A+CLz/E5WsDB1gUPgSFI2mxBohlvPcLOhktvEi11k7CWJBNSeoxz9UoyEaFZwpN7R7G0WhrW6lz5eUSpmhGlmUtYI9miGLtnRKl4zGw4GRebw7VPRlcUslwkmUeIh/4xUYR3of8JCCOhjRsxXaYZpxTjRQNf/Vw5OCkciLSJSDwFjCbcUozHivB5OnUJj4Q3WcaJfA82xRbT+Af1tpwv4GGzDQAAAABJRU5ErkJggg==',
  },
  warn: {
    16: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABeElEQVR42q1TvUoDQRDOCyhaKRYi2GhaH+GSvUSD4kNoZWGTy84kxYEWETS7F9FXELTT3WiMWBnfwTbgH6hEbAOre7tJLpIEkRwMDPPzzffdzsRio/58n00A8B0AVgVgr9aqiMz3vL2xoc2ILI3IXxC56mcA/JHSUmJQ80q3mJ1TGixpNtq0j8hEO09pkOpppvR4MjK5qKS7pgSpK0maoWlfuHrAvh3w5Pvl8Q4AANu2zbdKkoySruprl8llAFYzLPhWhD4/NQCBYya7SglypipOPDTtm1hd07fDTqL6Gzqo9SpB3kxxYrGdD0EMi3fPO5yxMhpRBm39U7ooLK448X4A2ezRtH2R5yjAlQVI9ki4IAuDJABwGQUomiCrDf2JFaL35MZK2I08I5tD5F8W5KAlUqtKuPdKup9KuB9KkruWJBkAzmxNM5fjsz27kM8H692NYw+IpU1dVCiU5382cMPEOhuZ+dcqmxxL/+mYEPn172PSuZFf7zd5fIo/yJ3tvwAAAABJRU5ErkJggg==',
    20: 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAYAAACNiR0NAAACPklEQVR42r1UzWtTQRCPGMU/QC14UhAj+HHxppdizW5BPPZf6Fm0Jm+mQZ4UVFrNTkyRtAqCXkQUKbyXtKj0JlIjKApeCqIojYJFb1rbru6+eem+9Bl66sLAMDvz29/sfGQym3UQ6SiAKgCoR4jUYnmISBcQK4c3DOT7/nZEGkVUK4ik00WtANCVwcGJbV3BAKoHAeh9HAhASwDUBKAaSxNR/Vm7V68Brh/4D7M7OxBp3mHydGhobHfKV/QAqBnHb95klcKOlMPsorHpujijA/lKh+KHFaMH8jT7X3KYjiXAhocrx/+BrLLDtAULZFGHUqdKXZ6PQNUzJrAKoE647O7zxSLAjV06kKccgO86FLcjMTrbG/m+QqG6B5F+Msu7LmCT2d1jdk9sUCBaeqqvJ/YzurVZUFFPklHPXcBFBhy1gaH4GgHKaudf61CO82NfuEhlzu6bC7jAxloCMJTjXQBbHFvj2AUXsMHGF4mUQ/lBz/Zm22CzvVlri9hPc+wcx4ZOb6nLcbXMyOlQ5NufH4iP7aJYPa60OOl5lWNxdwDQSBuwVKruA6BffDEXpZY/pwO5vK5ljC2QZzMZvQWR3vIo/vY8tbdjAhSsa+xGf04HYlKH4pNN1eiN/hynOuI0diFtKWTXXrROM75/bWennxlHM5aO37uBgQdbU+e5VKJcEpSWENVLAHUTUd3qXA6I9Mbzyvu7bhyzkhDparf1BUDLG1pf7ikWy0eiBUtTpmkR1WcAemxsxWL50KZt+r99pzyqQdWt0AAAAABJRU5ErkJggg==',
    24: 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAACjklEQVR42sVWzWsTQRQPioJQFYzWCOpfoeJJAyG70ouneLFKDyVVELXQfLwZhbkVqe5MFnPovyBRquw2ViMeFKvgwUMLHoSqGOtFELUifjA6yUz2bT62qSBdeLDse/P7vY95720stp5PoSD2E1K6QIioAIhFAP65KWJRfztP6bV9/wA8vZ0QUSaE/yREyCgBED8ARCmfv7K1L/BcrpwA4AurAXcS8QV1NhIcwN1FCH/ddvAJpaUzlIojjF3dqQTAPQrAzwKIp23RLE1MTA12Bc9mpzcRwp8h4++EiBxjbEMvh5SOEFHQtoZoPpO5sbHD+G++KQL/RalzwOikb5+Svn1Tela9IY339LDRF4vioDqDSAohcBUWAP+GCEgTOJmQvvVA+rbsLtY9eTu1Wzt4GRF8AbgejyEPziHw5yYt0rce9wbX4tk1ky4A/gLhjKHiimrAzkd0WkYR0LKctU83I0ommu/2cqBPjzSjcLII5w4mqBsFpe5hTVBFBCfaa6a+oVQ1wNRNQxG8QQRB/hkrD2iAwMOHyYEOgloqHqTJqptaojqsoBskVozCNEuIoJaKRxL49nvTpKh/vuIULRlFsVg6pgs8G3iYzvSTIoDSEIrgFe6BGZS7ogY4Hi6ydVLOWYPyrr2nUWTP+tDSV9ND2tFLiKCCIxjD7c4Y29wg8ezaqtfUt2eU7fi4syU8ZvhoaHoC8E+IZLLVaJ59P7LR5qxBfVGmEPhHxtxtbYOO55HBb0qdQ618e+lh6Vm39Kh4J32rgkeFutrqDCrwxR7DTsyvddipmrUNu0ddh11wj/nb3uPa2aFGetS4VjaROyGfd/cSIl7+l4UTXpnc7XdlEiKcvlfmWpe+inhd/0z+AJxZVivNH94nAAAAAElFTkSuQmCC',
    32: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAADr0lEQVR42tVXW0gUURgWsigrFKMeCuz2EHR5MkwrSNDO+NCFCqmHIOjBl+hiLDv7n/Vhu5CaNOfMluES0Xtv4cxqJHkJ7AJBT0FEUBaZJnY3yMtpT7o7Z/7dwVnXlwYODJw5///93/n+y+Tl/S9PJGIUU2oeo5TdBuBPAPg7ADYmF6XsLaX8MQBvC4X40UiEFc2b42CweTkANyll45Ry4W+xcQB2LRJpXZaT83DYPATAR/w7TlufAPi+OTmnlAEAn8rBeZKNSQB2PlvnNzIZk/dOKeOSGUrNrZJiueQ7ADs8c1UDHkC4T+e8PoOBb5SyU3V1sYWzizWyiFLzbCLq7+kBsHOzOd8rKUNRD+q6sSXbK5Rn5Fl8HYls0TyQ31kMwIbQgc+6zkvU70RHTYWwSExYWp+wyMj00vqETdqETXa4RXxjLQAfxsKsrzeWpAEA4CEU+Z9w2ChLOb67eZGwyVVhaZPC1kTGZWkTwiZX5LcOiGg5AJ9AIPRMADBdF1POuyvzha0983ScDuSpPKPYbkS2P6J8N7YjsQypNIk4uezbuQPignO9rctwPQmFzFJVfE2I/usp5+1ambDJFDJ+T8T37hLdlUX/lny3NMsNgkwJi5QqLLQhH40qgIcIXU0KgK3dQYbbvZQvLGK7gZKYwvJ+pIMu5f7ZK3UzGLy+2jGq9buMxqvLPQHEq8sR2B4nLXkJ0sFLFYCraMhiokQ14jLaXenZYESnVowADDk6iBUgBr6oAH66AcQKlCsYdBnt1Ir9A9AGk3uBQMtSBOCHCuCNWwNsnQOAxF1GO2oqPAHIIuUWq5Xca2iIbkSZ9loV4WN1Mxw2DyoAGn2LEIO1ySVHhPwIYuCRCqAVpUibo4GqDcImv3FkwiI7xYPqQtFVteLfe3oGjIn7ZL3SYW8hH2YKgEw7RM9XXY8VKpGFsi9EJOAe52RHVRkwq1AL5b8QRU1OH6hdIGzyJIsq2C/PKAwbKMCx2tq7C1AvYC3pzSha7m5GWrOPZtTobkZ8N25GriqoDp+y/eJZIBw21mRsxzbpFZY2Ol0nSG+mdjxdfNJsDnsOq3JYyDCQvG9o4JvmayABiO7JeiSTogTgZ/yOZHIIzTSSUcpO+x1Ko95DKTeSQ6msbjJbdN3YlhxKJWMeZ1lWFCaUGpyPsVzaSJT6wJx/TChlH3L4JxgA4Ady/CeM5CcMnQRgL7Jw/BzAPJGW67k+gUDLqhkwNwFYT0KYozLNAHj3jG6OA0RX5v1Pz1+10rYtTj0glgAAAABJRU5ErkJggg==',
  },
  crit: {
    16: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABUUlEQVR42q1TvUoDQRDOCyhaKRYi+Ag+ggoGD4l1NqVWFrJHLjuTFAdaRNDMXERfQbAUBWPESsgz2Ab8qzywFVbX2ySbkDNBsjAwzM838+3MZDKTfmFIMwB8AEANAHq30kCkMAiOpv5MRqQsIr8hsh4mAPysVG0tLXmzF0xXSkUrphsjRkek645fqWijL1mp81mnclXnpaeFfNQF+fErRs9LD5GPbYGXMKxPdwEAaN8mP2jh53TB10NF+DkAaiZd8J7TPl8mANGqFrKVDiBbpn1b7MLl3zZGw1cLP9ZpT/hxEJwuWBptt4MO/7lRAMXi2bydyKsLcGsB1selAMA3LkA1MVJz1Cci8r2lcOiMkZYQ+dOCnHwJuTU4RmMDYLIxcanEi327UC5H272NoyfE2q4JqlTqyz8buJPYuhvp/WuVEx9lxzomRL4bPCbjm/j1fgP8zKIvA8ec5AAAAABJRU5ErkJggg==',
    20: 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAYAAACNiR0NAAACDUlEQVR42r1UTWsTURSNVMUf4Ae4siAq1bpxp6uCm/6AbJoZl13Lm5rMuQ0yJVCl1bwbA1JREHQj4gcuxAR0K9KmUFFw04ULoaGLijutJk/f9Ma+iZO0ddEHF4b7cebc9+49mcxuHSI+C+g8oJ8ScVPsCRFfIaqc2TZQFEX7iXiGSLeI2KSbbgF8bXz8zr6+YED1FMCfOoUArwPcAHhOrEGkf27G9RJw80QPZvcPEPGyw+T1xMTs4ZSrOALoupO3bLtKYcfaYXbV+kwuGDWeWjS++hqb/c4Fo5I/5TCdTYBNTlbO/wFpS0LNZLMDxlfTxlNt4wcmYdaXC0o2B9BvhEAb0Bdcdo8ksAbcOmTG1Mg/QElrmUuXL+bz1aNE/E1YPnABG8LuYdyqH9S2ALRWS5LRb13ANQGciQE91TTP6qbnsTFPNeWRytLdqgu4Is65nQLaGqldcQFfifPdf7Q8L7UvndnS053XsitnL3zLRxlTI2FYOdeZDoBLfwGLxeogwN8lML/RdsA9AT0VZTJmDxF/kFX8EYb6WNcGaKQM9pDx1T3jBZ9js9+5YEhaLTmDnU8Thb2bf4yT6lF042B3nl1Hu5ZO3sds9vFA6j4Xi3wyCcrrRHoB0LeJ9N1ucSDi92FYPt5XcawkEfH1fvIF8K9tyZd7CoXy8IbA8gs7tET6C8DPra9QKJ/eNaX/DUcNbS6YokOYAAAAAElFTkSuQmCC',
    24: 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAACS0lEQVR42sVWS2sUQRBeFAXBB/jCQzRXf4CKJ72Kp1xyMO6AAdkoiJrt3dmpaoW+iSRO1wzuIX9BogQvJueIUfDgIQEPQlQI5CKIMRJ80Noz02ztZncyWZAsFCxbVd/XVdX91ZZKO/lpNOgUYnQHkaYBaAlAf0uNlrLfbkv56GQfwFOHEKmJqH8hkskzAPoJQJHvPzxQCLxeb54A0ItbAW8m0os2NxccID6GqD92JL6SMrohJV1QavKoNYD4IoC+CUCvO6pZrtUmjncFr1Sm9iDqNyx4A5HqSqldvQ5kfYjUyGId0cLw8JPdm4L/9Vsy8N9Shmecz3jCM554aspiJTH73ROe8wcBnbU5jKTRBm7LAtA/GAEmwCNi0JSrc8YTpqtZ34gYzA54nxGsATw+UmInuMXA37q2mHL1ZU/wls27dgHodwxnjA2XXrTY9bUUvDZaADyrpDaaVhFWGM5zTrDiHFLG57O+zybJz+byLSWZtTn2prEKPjGCVv+Vau7P2rOaJG/1SWex6mbJ5rDObhCtO4d7LP0Q2Fz2fr7zFi07RxBEl/ptEUB0mVXwgb+BGda7IK1ADBUfshjKDnqPEUzzCsb4c1dK7W2rIteqMzZ2fDzc1y4z+nqbegLor4zkQUJwRZw2XnUj56Gtmav+QHZRJhj4F6Xigx1Cp30W8EfK8FxRqbBX2+awAd/tIXa0sF2xszPrELv5rmLXusf6c2+5Dg9bSc+TaxuTuxN8Px5ApPf/ZeG0r0wdF12ZiBQWXpnbXfq24h39Z/IXK9OadF8dD6EAAAAASUVORK5CYII=',
    32: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAADWElEQVR42tVXzWsTQRQv1EqtFUXQg0IVVDyoeFCkiOBBRA9+oBIU3WDx0IuozW7M5s3msHhpS3FnNm0lQcS7f0EPokUP7UXtSRQRtIq2tWi1WtC2jnm12cy+Tejm49KBgcBk3u83v/e5dXXLZdm2s54x9wJj/B6AGAYQ7wH4DG7G+DvGxBCAyCST4rxt83U1A04kutcACJcxPsuYkOE2nwXgt227v7kqcMtyzwCIyfDAgT0GIE5UBM4YBwDxtwrwvBrzAFwvF7yvmDH0O2NcoDKMubtRYtz4G4CfXXTVaAkiIiS4iBUx8J0xfrW9PduwdLDaKxlzb+Re/SP4AN6xFPhRlIy8+rNpOrvKdSHewbvUHblsOVaC+f1GAD5OLnwxTdGi/k9e0lulZmSlpj+RUWNyYeNvTc/gmT+I+7YAiAkamLGYsypAAEAkycv/WJZzwANusxtlVO+Wmj4no4YsuvFM07tke3tDgUS6FUDMERJmMQJUrlseuKbvlZrxqiRwkMgI3lFsdxLbn0i+O/tJsIyrMi28Kix4gURXwb39zbSeJJPuPjX4uoj8vQr4QRk15ssmgHf8KmQIRqdK4BFhd1whkKkAPK9CRlH5JImDh4r/+Wv1MJHo3eQRiBrDnsGwyyOhDxbSUrSQOHipEvAVDSwmBQWMqYoJaPpYIQ6yTUSBbyqBn34C2SbFBWO1IBCP96wmBKZVAm/9McC3Ki4YqNwFxkDeTiqV3kYy7Y0ahEPqoWW5p6tKwSKpaFniHFHgqUqgn6SIF73y4s0dUjN+VwA+LbXYdqXD3iUYrkcA047IM2Wa2bWF+m8ky1dA7/CPc9hRVQXcI6SFil9EIk8+GYnUy6j+PPzrjRd4R1HYIQ+ciUQe1JNewHuCzSjd6mtGGA9LNSNsWG12o+L7Q7QZ+aqgOnxi+6WzgGU5m4PtWM8E27GRpe34f/EJ2JwoOazisFBkIPmQSomdtRpIANKHyx7JMCgBxPWwIxkOocVGMsb4tbBDabr0UCqc/FCK1Q2zxTSdPfmhFBUrcZeXJWEuUhO1GMvRRq7Uxyv+MGGMf6zim2AUQJyq8pvQXpEzdAWAj5QB/AzAvRzI9WpXPN6zcZHMHQA+mAvMr5hmAOLxYtxoAOkNdctp/QPu/jrp2b6l6gAAAABJRU5ErkJggg==',
  },
};
// Effective tray state: --tray starts it without touching config, and the
// dashboard toggle must override either source — the statusline feed reports
// THIS (falling back to config when nothing has decided yet), or a
// flag-started tray would read config tray!==true and kill itself in 30s.
let trayDesired = null;
// The tray's compiled guard (see trayScript): DPI awareness + a WinForms
// ThreadException handler. C# 5 (Windows PowerShell 5.1 compiles with the
// .NET Framework csc) and NO single quotes: it is embedded verbatim in a
// PowerShell single-quoted string.
const TRAY_GUARD_CS = [
  'using System;using System.IO;using System.Text;using System.Threading;using System.Windows.Forms;using System.Runtime.InteropServices;',
  'public static class NightglassTrayGuard{',
  '[DllImport("user32.dll")]static extern bool SetProcessDPIAware();',
  'static string logPath;',
  'public static void DpiAware(){try{SetProcessDPIAware();}catch{}}',
  'public static void Install(string path){logPath=path;',
  'Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);',
  'Application.ThreadException+=new ThreadExceptionEventHandler(OnThread);',
  'AppDomain.CurrentDomain.UnhandledException+=new UnhandledExceptionEventHandler(OnDomain);}',
  'static void Log(string msg){',
  'try{string line=DateTime.UtcNow.ToString("o").Substring(0,23)+"Z ERROR [nightglass] tray: "+msg+"\\n";',
  'using(FileStream fs=new FileStream(logPath,FileMode.Append,FileAccess.Write,FileShare.ReadWrite|FileShare.Delete)){byte[] b=Encoding.UTF8.GetBytes(line);fs.Write(b,0,b.Length);}}catch{}',
  'try{Console.Error.WriteLine("ERROR "+msg);}catch{}}',
  'static void OnThread(object s,ThreadExceptionEventArgs e){Log("unexpected error in the icon ("+e.Exception.GetType().Name+": "+e.Exception.Message+") - the tray closed itself; toggle Tray icon off and on to restart it.");Environment.Exit(3);}',
  'static void OnDomain(object s,UnhandledExceptionEventArgs e){Exception x=e.ExceptionObject as Exception;Log("fatal error ("+(x!=null?x.GetType().Name+": "+x.Message:"unknown")+")");}',
  '}',
].join('');

function trayScript(port) {
  const pngTable = (state) => '@{ ' + [16, 20, 24, 32].map((n) => n + " = '" + TRAY_ICONS[state][n] + "'").join('; ') + ' }';
  return '﻿' + [ // BOM: PowerShell 5.1 reads a BOM-less script as ANSI and would garble a non-ASCII home path
    // Where this process reports (the dashboard's log tail is the SERVER's
    // in-memory ring, so none of this reaches it directly):
    //  - <home>/burnglass.log via Add-Content, in the server's own line shape;
    //  - stdout, which startTray points at <home>/tray-error.log (truncated
    //    per spawn, stderr goes there too). PowerShell's OWN errors — a Group
    //    Policy or antivirus block, a parse error — land there before one line
    //    of this script runs, and the server reads that file when this process
    //    exits early or non-zero (payload.tray.lastError). (v1 hard-coded
    //    ~/.pulse here and so ignored a pinned home.)
    // Exit codes (read by the server): 0 normal (Exit tray, turned off in the
    // dashboard, a version relaunch) - 2 setup failed - 4 another instance
    // owns the icon lock - 5 the server stopped answering. The whole script
    // stays ASCII (see Write-BgLog) apart from the home path in $logFile.
    // Absolute: the tray runs with cwd = the home, so a relative pinned home
    // would otherwise resolve twice.
    '$logFile = ' + psQuote(path.resolve(appHome(), 'burnglass.log')),
    "$myVer = '" + PULSE_VERSION + "'",
    '$script:out = $null',
    'try { $script:out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object System.Text.UTF8Encoding($false))); $script:out.AutoFlush = $true } catch { }',
    // Same shape as the server's own lines so the file reads uniformly.
    // ASCII only: PowerShell 5.1 + the log's other readers disagree about
    // encoding often enough that a stray em-dash shows up as mojibake.
    "function Write-BgLog([string]$msg, [string]$level = 'INFO') {",
    "  $ts = ''",
    "  try { $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } catch { }",
    "  $line = $ts + ' ' + $level.PadRight(5) + ' [nightglass] tray: ' + $msg",
    // No writer (Constrained Language mode refuses StreamWriter): the host's
    // own output also lands in the redirected stdout.
    '  if ($script:out) { try { $script:out.WriteLine($line) } catch { } } else { try { Write-Host $line } catch { } }',
    '  try { Add-Content -Path $logFile -Value $line -Encoding UTF8 -ErrorAction Stop } catch { }',
    '}',
    // NO script-level `trap`, and no try/catch around Application.Run below
    // (the menu, click and timer handlers all run inside it): either one makes
    // PowerShell propagate a statement-terminating error inside a handler OUT
    // of the .NET delegate — WinForms then shows its unhandled-exception
    // dialog from this hidden process, or unwinds Run() and the icon vanishes.
    // Without them a failing statement is skipped (its text lands on stderr =
    // tray-error.log) and the icon lives on; the handlers that can fail
    // (opening a browser) catch locally and log a WARN.
    "Write-BgLog ('starting (v' + $myVer + ', port " + port + ", PowerShell ' + $PSVersionTable.PSVersion + ' ' + $PSVersionTable.PSEdition + ', ' + $ExecutionContext.SessionState.LanguageMode + ', pid ' + $PID + ')')",
    // Invoke-RestMethod's progress bar has no console to draw on here; some
    // hosts serialize it to stderr (= tray-error.log) on every poll.
    "$ProgressPreference = 'SilentlyContinue'",
    '$script:exitCode = 0',
    '$script:haveLock = $false',
    "$script:step = 'starting'",
    // Everything from the lock to the icon on screen: a failure here used to
    // leave a toggle that said On with nothing anywhere explaining why. Now it
    // names the step and the tray.ps1 line, and exits 2 for the server.
    'try {',
    "  $ErrorActionPreference = 'Stop'",
    "  $script:step = 'opening the single-instance lock'",
    // FROZEN name: an old v1 tray holds 'PulseTray<port>' during the handoff.
    "  $mtx = New-Object System.Threading.Mutex($false, 'PulseTray" + port + "')",
    // 10s (not 0): during a version handoff the new instance starts before
    // the old one has released the mutex. An owner that ended WITHOUT
    // releasing it (killed, crashed, a pre-rc.3 tray relaunching) leaves it
    // abandoned: the wait still acquires it but throws — before this
    // try/catch that error was skipped, so it has always meant "acquired".
    '  try { $script:haveLock = $mtx.WaitOne(10000) } catch {',
    '    if ($_.Exception.GetBaseException() -is [System.Threading.AbandonedMutexException]) {',
    '      $script:haveLock = $true',
    "      Write-BgLog 'took over the icon lock from an instance that ended without releasing it.'",
    '    } else { throw }',
    '  }',
    // Losing this race is NORMAL (a restart while an older icon is still up),
    // but exiting silently meant the dashboard reported the tray as enabled
    // with nothing on screen and nothing anywhere explaining why. Say it.
    '  if (-not $script:haveLock) {',
    "    Write-BgLog 'another instance already owns the icon on port " + port + "; this one is exiting. If no icon is visible, that owner is stale - end the powershell process running tray.ps1, or toggle Tray icon off and on in System > Integrations.' 'WARN'",
    '    exit 4',
    '  }',
    "  $script:step = 'loading Windows Forms'",
    '  Add-Type -AssemblyName System.Windows.Forms',
    '  Add-Type -AssemblyName System.Drawing',
    // GetHicon handles must be destroyed once cloned into a managed Icon. The
    // helper is compiled on the fly (csc, in %TEMP%): when that is blocked the
    // four icons (decoded once) just keep their handles — as before this
    // try/catch, where the failure was skipped — never a reason to show nothing.
    '  $script:canDestroy = $false',
    "  try { Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class NightglassIconUtil{[DllImport(\"user32.dll\")]public static extern bool DestroyIcon(IntPtr h);}'; $script:canDestroy = $true }",
    "  catch { Write-BgLog ('icon-handle helper unavailable (' + $_.Exception.Message + ') - continuing without it.') 'WARN' }",
    // Two things only compiled code can do, BEFORE the first control exists:
    //  - DPI awareness. powershell.exe is DPI-unaware, so SmallIconSize read 16
    //    on a 150% screen and Windows stretched the 16 px drawing (blurry) —
    //    the owner's log said "16px" on a 4K / 150% display. System-aware, the
    //    size is the real one (24 at 150%) and the matching drawing is used.
    //  - A WinForms ThreadException handler in C#. Without one, an exception
    //    that escapes an event handler shows .NET's "Unhandled exception has
    //    occurred" dialog (seen when a PowerShell pipeline was stopped under
    //    the icon — a scriptblock handler cannot run at all then, so this must
    //    not be PowerShell). It logs one ERROR line (log file shared for
    //    read/write — the server keeps it open) + stderr, and exits 3 quietly.
    // Compile blocked → the old behaviour, never a reason to show nothing.
    "  try { Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition '" + TRAY_GUARD_CS + "'; [NightglassTrayGuard]::DpiAware(); [NightglassTrayGuard]::Install($logFile) }",
    "  catch { Write-BgLog ('error guard unavailable (' + $_.Exception.Message + ') - continuing without it.') 'WARN' }",
    "  $script:step = 'creating the notification icon'",
    "  $base = 'http://127.0.0.1:" + port + "'",
    '  $ni = New-Object System.Windows.Forms.NotifyIcon',
    // Windows asks for 16 at 100% scaling, 20 at 125%, 24 at 150%, 32 at 200%:
    // take the smallest drawn size that covers it (never a non-integer
    // rescale of a smaller drawing).
    '  $want = [System.Windows.Forms.SystemInformation]::SmallIconSize.Width',
    '  $px = 32',
    '  foreach ($c in @(16, 20, 24, 32)) { if ($c -ge $want) { $px = $c; break } }',
    "  $script:step = 'decoding the icons'",
    '  $PNG = @{',
    '    base = ' + pngTable('base'),
    '    good = ' + pngTable('good'),
    '    warn = ' + pngTable('warn'),
    '    crit = ' + pngTable('crit'),
    '  }',
    '  function New-BgIcon([string]$b64) {',
    '    $bytes = [Convert]::FromBase64String($b64)',
    '    $ms = New-Object System.IO.MemoryStream(,$bytes)',
    '    $bmp = New-Object System.Drawing.Bitmap($ms)',
    '    $h = $bmp.GetHicon()',
    '    $icon = [System.Drawing.Icon]::FromHandle($h).Clone()',
    '    if ($script:canDestroy) { [void][NightglassIconUtil]::DestroyIcon($h) }',
    '    $bmp.Dispose(); $ms.Dispose()',
    '    return $icon',
    '  }',
    '  $icons = @{}',
    "  foreach ($k in @('base', 'good', 'warn', 'crit')) { $icons[$k] = New-BgIcon $PNG[$k][$px] }",
    "  $script:step = 'showing the notification icon'",
    "  $script:state = 'base'",
    "  $ni.Icon = $icons['base']",
    "  $ni.Text = '" + BRAND + "'",
    '  $ni.Visible = $true',
    "  Write-BgLog ('icon shown (v' + $myVer + ', port " + port + ", ' + $px + 'px). Windows hides new tray icons behind the ^ chevron until you drag one out or promote it in Taskbar settings.')",
    '} catch {',
    '  $e = $_',
    "  Write-BgLog ('failed while ' + $script:step + ' (tray.ps1 line ' + $e.InvocationInfo.ScriptLineNumber + '): ' + $e.Exception.Message) 'ERROR'",
    '  try { if ($ni) { $ni.Visible = $false; $ni.Dispose() } } catch { }',
    '  if ($script:haveLock) { try { $mtx.ReleaseMutex() } catch { } }',
    '  exit 2',
    '}',
    // Back to the default: the poll/menu code below keeps its old semantics.
    "$ErrorActionPreference = 'Continue'",
    'function Set-BgState([string]$st) {',
    '  if ($st -ne $script:state) { $ni.Icon = $icons[$st]; $script:state = $st }',
    '}',
    // base = meters off / no login / stale / loading; otherwise the live
    // 5-hour used-% against the dashboard's own alert thresholds. An account
    // with NO 5-hour window (verified Ultra, support.claude.com/en/articles/17728952)
    // only has the weekly meter, so the weekly % drives the icon instead —
    // claudeWeekly is already non-stale in the feed. A stale 5-hour reading
    // still shows base. if/elseif/else on one line: safe under PS 5.1.
    'function Get-BgState($s) {',
    '  $m = $s.meters',
    "  if (-not $m -or $m.claudeFiveHourStale) { return 'base' }",
    "  if ($m.claudeFiveHour -ne $null) { $p = [double]$m.claudeFiveHour } elseif ($m.claudeWeekly -ne $null) { $p = [double]$m.claudeWeekly } else { return 'base' }",
    '  $w = 80.0; $c = 95.0',
    '  if ($s.trayLevels) { $w = [double]$s.trayLevels.warn; $c = [double]$s.trayLevels.crit }',
    "  if ($p -ge $c) { return 'crit' }",
    "  if ($p -ge $w) { return 'warn' }",
    "  return 'good'",
    '}',
    // Today's spend in the dashboard's display currency (the feed's additive
    // `currency`: prefix / rate per USD / decimals; absent = USD). Invariant
    // culture, so a comma-decimal Windows locale never prints "12,50".
    'function Format-BgMoney([double]$usd, $cur) {',
    "  $p = '$'; $r = 1.0; $d = 2",
    '  if ($cur -and $cur.prefix -and [double]$cur.rate -gt 0) { $p = [string]$cur.prefix; $r = [double]$cur.rate; $d = [int]$cur.digits }',
    '  if ($d -lt 0 -or $d -gt 4) { $d = 2 }',
    "  return $p + ([math]::Round($usd * $r, $d)).ToString('N' + $d, [System.Globalization.CultureInfo]::InvariantCulture)",
    '}',
    // Left-click opens the mini overview as a chromeless app window (Edge is
    // on every Windows 11 box); falls back to the default browser.
    // Both catch LOCALLY (see the no-trap note at the top): a missing Edge
    // plus a broken default-browser association is logged, never thrown into
    // WinForms.
    'function Open-BgMini {',
    "  try { Start-Process 'msedge' -ArgumentList ('--app=' + $base + '/#mini'), '--window-size=380,800' -ErrorAction Stop }",
    '  catch {',
    "    try { Start-Process ($base + '/#mini') -ErrorAction Stop }",
    "    catch { Write-BgLog ('could not open the mini overview: ' + $_.Exception.Message) 'WARN' }",
    '  }',
    '}',
    'function Open-BgDashboard {',
    "  try { Start-Process ($base + '/') -ErrorAction Stop }",
    "  catch { Write-BgLog ('could not open the dashboard: ' + $_.Exception.Message) 'WARN' }",
    '}',
    '$menu = New-Object System.Windows.Forms.ContextMenuStrip',
    "[void]$menu.Items.Add('Open dashboard', $null, { Open-BgDashboard })",
    "[void]$menu.Items.Add('Open mini overview', $null, { Open-BgMini })",
    "[void]$menu.Items.Add('-')",
    // X-Pulse is the FROZEN mutation header (a v1 server only accepts it).
    "[void]$menu.Items.Add('Stop " + BRAND + "', $null, { Write-BgLog 'Stop " + BRAND + " chosen from the menu.'; try { Invoke-RestMethod -Method Post -Uri ($base + '/api/shutdown') -Headers @{ 'X-Pulse' = '1' } -TimeoutSec 3 | Out-Null } catch {}; $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() })",
    "[void]$menu.Items.Add('Exit tray', $null, { Write-BgLog 'Exit tray chosen from the menu - exiting.'; $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() })",
    '$ni.ContextMenuStrip = $menu',
    "$ni.add_MouseClick({ if ($_.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-BgMini } })",
    '$script:fails = 0',
    'function Update-BgTray {',
    '  try {',
    // ?from=tray&pid= (additive; the route is frozen) is how the server knows
    // the icon process is alive: payload.tray.running / lastSeen.
    "    $s = Invoke-RestMethod -Uri ($base + '/api/statusline?from=tray&pid=' + $PID) -TimeoutSec 3",
    // The dashboard toggle turns the tray off by flipping this field.
    "    if ($s.trayEnabled -eq $false) { Write-BgLog 'turned off in the dashboard - hiding the icon and exiting.'; $ni.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }",
    // Server updated under us: the server rewrote tray.ps1, so relaunch
    // from the fresh file and hand over the mutex. By absolute path (the one
    // running this script): a bare 'powershell.exe' is looked up in the
    // current folder first — the server's, e.g. Downloads for a portable exe.
    '    if ($s.version -and $s.version -ne $myVer) {',
    "      Write-BgLog ('server is now v' + $s.version + ' (icon was built for v' + $myVer + ') - relaunching from the rewritten script.')",
    "      $psExe = Join-Path $PSHOME 'powershell.exe'",
    "      if (-not (Test-Path -LiteralPath $psExe)) { $psExe = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe' }",
    "      Start-Process $psExe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ('\"' + $PSCommandPath + '\"')",
    '      $ni.Visible = $false; [System.Windows.Forms.Application]::Exit(); return',
    '    }',
    "    $t = '" + BRAND + "'",
    "    if ($s.today) { $t = '" + BRAND + " - today ' + (Format-BgMoney ([double]$s.today.cost) $s.currency) }",
    '    $m = $s.meters',
    "    if ($m -and $m.claudeFiveHour -ne $null) { $t = $t + ' - 5h ' + $m.claudeFiveHour + '%' }",
    "    if ($m -and $m.claudeWeekly -ne $null) { $t = $t + ' - wk ' + $m.claudeWeekly + '%' }",
    // Only when the server KNOWS the account has no 5-hour window (the feed's
    // additive claudeNoFiveHour) — a merely missing reading says nothing.
    "    if ($m -and $m.claudeNoFiveHour -and $m.claudeFiveHour -eq $null) { $t = $t + ' (no 5h limit)' }",
    '    if ($t.Length -gt 63) { $t = $t.Substring(0, 63) }',
    '    $ni.Text = $t',
    '    Set-BgState (Get-BgState $s)',
    '    $script:fails = 0',
    '  } catch {',
    '    $script:fails = $script:fails + 1',
    "    $ni.Text = '" + BRAND + " - server not responding'",
    "    Set-BgState 'base'",
    "    if ($script:fails -ge 6) { Write-BgLog ('server unreachable for 6 polls (~3 min, last error: ' + $_.Exception.Message + ') - exiting. Start " + BRAND + " again and the icon comes back.') 'WARN'; $script:exitCode = 5; $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() }",
    '  }',
    '}',
    '$timer = New-Object System.Windows.Forms.Timer',
    '$timer.Interval = 30000',
    '$timer.add_Tick({ Update-BgTray })',
    'Update-BgTray', // first paint immediately, not 30s in
    '$timer.Start()',
    '[System.Windows.Forms.Application]::Run()',
    '$ni.Visible = $false',
    // Release the lock instead of leaving it abandoned, so a relaunch or the
    // next start acquires it cleanly.
    'if ($script:haveLock) { try { $mtx.ReleaseMutex() } catch { } }',
    'exit $script:exitCode',
  ].join('\r\n') + '\r\n';
}

// ---- tray self-diagnosis ---------------------------------------------------
// The icon is a hidden PowerShell process: when it failed (a Group Policy or
// antivirus block, a script error, a stale instance holding the lock) the
// toggle said On with nothing on screen and nothing anywhere saying why —
// its own log lines went to burnglass.log on disk, which the dashboard's log
// tail (the in-memory ring) never shows. Now:
//  - its stdout+stderr go to <home>/tray-error.log (truncated per spawn);
//  - an early (< TRAY_EARLY_EXIT_MS) or non-zero exit of the tray THIS server
//    spawned is summarised from that file into payload.tray.lastError and
//    logged once (a lost-lock exit at info level: normal after a restart);
//  - its polls say ?from=tray, so payload.tray.running is "checked in within
//    TRAY_SEEN_MS" — a pre-rc.3 tray never says so, but it is the only
//    PowerShell client of that feed, so its WindowsPowerShell User-Agent
//    counts too (running is null only while nothing can be known yet).
const TRAY_SEEN_MS = 75 * 1000;       // it polls every 30 s: two missed polls
const TRAY_STARTING_MS = 20 * 1000;   // PowerShell + WinForms + first poll take a few s
const TRAY_EARLY_EXIT_MS = 60 * 1000; // an exit this soon is a failure, whatever the code
const TRAY_MSG_MAX = 300;
const trayProc = {
  child: null,      // the latest tray this server spawned, until it exits
  spawnedAt: null,  // when that spawn happened
  seenAt: null,     // the last /api/statusline poll that came from a tray
  seenPid: null,    // …and its pid (?pid=), so its exit ends "running" at once
  lockHeldAt: null, // the latest spawn found the icon lock held (exit 4)
  lastError: null,  // {code, at, message, kind} — cleared by a poll or a new spawn
};
function trayErrorLogPath() { return path.resolve(appHome(), 'tray-error.log'); }
// The suites run on Linux: BURNGLASS_TRAY_TEST_SCRIPT=<file.js> stands in for
// powershell + tray.ps1 (spawned as `node <file.js> <port> <tray.ps1>`), so
// the spawn / exit / poll bookkeeping runs for real. Test hook only.
function trayTestScript() { return envv('TRAY_TEST_SCRIPT') || ''; }
function trayCanSpawn() { return process.platform === 'win32' || !!trayTestScript(); }
function trayEnabledNow() { return trayDesired !== null ? trayDesired : readConfig().tray === true; }
function trayForPayload() {
  const now = Date.now();
  const seen = trayProc.seenAt !== null && now - trayProc.seenAt < TRAY_SEEN_MS;
  const alive = !!trayProc.child;
  const starting = !seen && alive && trayProc.spawnedAt !== null && now - trayProc.spawnedAt < TRAY_STARTING_MS;
  let running;
  if (seen) running = true;
  else if (starting) running = false;
  // Another instance holds the lock: it may be a healthy icon that simply
  // has not polled yet (every restart spawns a second copy that loses).
  else if (trayProc.lockHeldAt !== null && now - trayProc.lockHeldAt < TRAY_SEEN_MS) running = null;
  // Just started and spawned nothing: a tray from before may not have polled.
  else if (trayProc.spawnedAt === null && now - SERVER_START < TRAY_SEEN_MS) running = null;
  else running = false;
  return {
    supported: trayCanSpawn(),
    enabled: trayEnabledNow(),
    // Additive (rc.3): the dashboard's "Icon running / Starting / Not running".
    running,
    starting,
    alive,
    spawnedAt: trayProc.spawnedAt,
    lastSeen: trayProc.seenAt,
    lastError: trayProc.lastError,
  };
}
// /api/statusline: a tray identifies itself with ?from=tray; a pre-rc.3 one
// by Invoke-RestMethod's WindowsPowerShell User-Agent (nothing else polls it
// from PowerShell — the status line helper is node, the strip is .NET).
function noteTrayPoll(req, query) {
  let q = null;
  try { q = new URLSearchParams(query || ''); } catch (_) {}
  const fromTray = !!q && q.get('from') === 'tray';
  if (!fromTray && !/WindowsPowerShell\//i.test(String((req && req.headers && req.headers['user-agent']) || ''))) return;
  const pid = fromTray && /^\d{1,10}$/.test(q.get('pid') || '') ? Number(q.get('pid')) : null;
  trayProc.seenAt = Date.now();
  trayProc.seenPid = pid;
  trayProc.lockHeldAt = null;
  if (trayProc.lastError) trayProc.lastError = null;
}
function trayExitCodeText(code, signal) {
  if (signal) return 'signal ' + signal;
  if (typeof code !== 'number') return 'no exit code';
  // NTSTATUS crashes (0xC0000142 = the process could not initialise…) read as hex.
  return 'exit code ' + (code > 0xffff || code < -0xffff ? '0x' + (code >>> 0).toString(16).toUpperCase() : code);
}
// One printable line: no ANSI sequences, no control characters, the user's
// profile folder shown as ~, capped.
function trayCleanText(s) {
  let t = String(s || '')
    .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\ufffd]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const home = os.homedir();
  if (home && home.length > 3) {
    const esc = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(esc, 'gi'), '~');
  }
  return t.length > TRAY_MSG_MAX ? t.slice(0, TRAY_MSG_MAX - 1) + '…' : t;
}
// Pure: what a tray run's captured output says went wrong. No line of the
// script's own → PowerShell's own error text (printed before the script ran:
// policy, antivirus, parse errors — first paragraph, + "(line N)" from its
// "At …:N char:M" line). Otherwise the script's last ERROR line (step +
// tray.ps1 line + exception) > its last WARN line (lost lock, unreachable) >
// PowerShell's text > its last line. Handles UTF-16 and the CLIXML form
// PowerShell uses when it thinks its caller is PowerShell.
function summarizeTrayOutput(buf, code) {
  let text = '';
  if (Buffer.isBuffer(buf) && buf.length) {
    // UTF-16LE (no BOM) = NULs at odd offsets only. A NUL run at both (a
    // hole: an older instance still writing past our truncation) is not.
    let odd = 0, even = 0;
    const n = Math.min(buf.length, 400);
    for (let i = 0; i < n; i++) if (buf[i] === 0) { if (i % 2) odd++; else even++; }
    if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString('utf16le');
    else if (n > 8 && odd > n / 4 && even < n / 40) text = buf.toString('utf16le');
    else text = buf.toString('utf8');
  } else if (typeof buf === 'string') text = buf;
  text = text.replace(/^\uFEFF/, '');
  if (/^#< CLIXML/m.test(text)) {
    const errs = [];
    text.replace(/<S S="Error">([\s\S]*?)<\/S>/g, (_, s) => { errs.push(s); return ''; });
    const dec = errs.join('')
      .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    text = text.replace(/^#< CLIXML.*$/mg, '').replace(/<Objs[\s\S]*?(<\/Objs>|$)/g, '') + '\n' + dec;
  }
  // The tag changed with each rename ([pulse] → [burnglass] → [nightglass]); an
  // older tray.ps1 may still be the one running, so all three count as its own.
  const OWN = /^\S+\s+(INFO|WARN|ERROR)\s+\[(?:nightglass|burnglass|pulse)\] tray: (.*)$/;
  const NOISE = /^(At |\+|~|CategoryInfo|FullyQualifiedErrorId|#< CLIXML|<Objs)/;
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '').trim());
  // "At <file>:<line> char:<col>" follows a runtime error's message and
  // precedes a parse error's (with its "+ ~~~" marker lines in between).
  const AT = /^At .*:(\d+) char:\d+/;
  let ownErr = null, ownWarn = null, lastOwn = null, foreign = null, constrained = false, atBefore = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m = OWN.exec(l);
    if (m) {
      if (m[1] === 'ERROR') ownErr = m[2]; // the LAST one: only the setup catch writes ERROR (then exits 2)
      if (m[1] === 'WARN') ownWarn = m[2];
      if (/^starting \(/.test(m[2]) && /ConstrainedLanguage|RestrictedLanguage|NoLanguage/.test(m[2])) constrained = true;
      lastOwn = m[2];
      continue;
    }
    if (foreign !== null) continue;
    const a = AT.exec(l);
    if (a) atBefore = { line: a[1], i };
    if (!l || NOISE.test(l)) continue;
    let para = l, j = i + 1;
    for (; j < lines.length; j++) {
      const u = lines[j];
      if (!u || NOISE.test(u) || OWN.test(u)) break;
      para += ' ' + u;
    }
    const after = j < lines.length ? AT.exec(lines[j]) : null;
    const lineNo = after ? after[1] : atBefore && i - atBefore.i <= 4 ? atBefore.line : null;
    foreign = para + (lineNo ? ' (line ' + lineNo + ')' : '');
  }
  const pick = ownErr !== null ? ownErr : ownWarn !== null ? ownWarn : foreign !== null ? foreign : lastOwn;
  const message = trayCleanText(pick || '');
  let kind = 'error';
  const all = message + ' ' + (foreign || '');
  if (constrained || /language mode|only core types/i.test(all)) kind = 'language-mode';
  else if (/running scripts is disabled|not digitally signed|execution polic/i.test(all)) kind = 'policy';
  else if (/malicious content|antivirus|antimalware/i.test(all)) kind = 'antivirus';
  else if (code === 4 || /already owns the icon/.test(message)) kind = 'lock';
  else if (code === 5 || /server unreachable/.test(message)) kind = 'unreachable';
  else if (!message) kind = 'no-output';
  // `last` = the script's own LAST line, whatever its level: the one that
  // says whether the exit was asked for (message prefers an earlier, possibly
  // non-fatal WARN such as the icon-handle helper being unavailable).
  return { message, kind, last: trayCleanText(lastOwn || '') };
}
function readTrayOutput(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n);
    } finally { fs.closeSync(fd); }
  } catch (_) { return null; }
}
function onTrayExit(child, spawnedAt, errPath, code, signal) {
  const now = Date.now();
  if (trayProc.child === child) trayProc.child = null;
  // It was the one checking in: "running" ends now, not 75 s from now.
  if (trayProc.seenPid !== null && trayProc.seenPid === child.pid) { trayProc.seenAt = null; trayProc.seenPid = null; }
  const ran = now - spawnedAt;
  const secs = Math.max(0, Math.round(ran / 1000));
  const { message, kind, last } = summarizeTrayOutput(readTrayOutput(errPath), code);
  // Exit 0 soon after start is a failure too (PowerShell ending quietly),
  // unless its LAST own line says it was asked to go — never the summary
  // pick, which prefers an earlier non-fatal WARN over that line.
  const deliberate = code === 0 && !signal
    && /chosen from the menu|turned off in the dashboard|relaunching from the rewritten script/.test(last);
  const failed = (typeof code === 'number' && code !== 0) || !!signal
    || (ran < TRAY_EARLY_EXIT_MS && trayEnabledNow() && !deliberate);
  if (!failed) {
    console.log('[nightglass] tray icon exited after ' + slDur(ran) + (last ? ' (its last line: ' + last + ')' : ''));
    return;
  }
  // Its first action is the "starting" line, so no output at all means
  // PowerShell ended before the script ran (or the output was not captured).
  const text = message || (errPath ? 'no output: PowerShell ended before the first line of tray.ps1 ran' : 'no output captured');
  trayProc.lastError = { code: typeof code === 'number' ? code : null, at: now, message: text, kind };
  if (code === 4) trayProc.lockHeldAt = now;
  const line = '[nightglass] tray icon exited (' + trayExitCodeText(code, signal) + ', ' + secs + ' s after start): ' + text +
    (errPath ? ' — its full output: ' + errPath : '');
  if (kind === 'lock') console.log(line); else console.warn(line);
}
// A spawn that could not happen (non-loopback bind, spawn error): say so in
// the dashboard instead of a toggle that reads On over nothing.
function noteTrayNotStarted(kind, message) {
  trayProc.lastError = { code: null, at: Date.now(), message: trayCleanText(message), kind };
  if (kind === 'not-loopback') console.warn('[nightglass] tray icon not started: ' + message);
}

function startTray(port) {
  trayDesired = true;
  const testScript = trayTestScript();
  // Test hook FIRST, before the platform gate: its log line is the e2e proof
  // that a boot path reached startTray at all, and the suites run on Linux —
  // behind the win32 check the boot-path regression guard could never fire.
  if (envv('NO_TRAY_SPAWN') && !testScript) {
    console.log('[nightglass] tray spawn suppressed (BURNGLASS_NO_TRAY_SPAWN / PULSE_NO_TRAY_SPAWN — test hook)');
    return;
  }
  if (process.platform !== 'win32' && !testScript) {
    console.log('[nightglass] --tray is Windows-only (notification-area icon) — ignored on this OS.');
    return;
  }
  // Absolute everywhere: the child's cwd is the home (below), so a relative
  // pinned home (BURNGLASS_HOME=./x) would otherwise resolve twice.
  const home = path.resolve(appHome());
  const scriptPath = path.join(home, 'tray.ps1');
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(scriptPath, trayScript(port));
  } catch (e) {
    console.warn('[nightglass] tray: could not write script: ' + e.message);
    noteTrayNotStarted('spawn', 'tray.ps1 could not be written: ' + e.message);
    return;
  }
  // stdout + stderr → <home>/tray-error.log (truncated per spawn), PIPED
  // through this process rather than handed over as a file descriptor: an
  // inherited descriptor makes libuv drop CREATE_NO_WINDOW, and the console
  // Windows would then allocate can surface as a visible (Windows Terminal)
  // window. Unopenable → start it without.
  const errPath = trayErrorLogPath();
  let out = null;
  try { out = fs.openSync(errPath, 'w'); } catch (e) {
    console.warn('[nightglass] tray: could not open ' + errPath + ' for its output (' + e.message + ') — starting it without');
  }
  const outStream = out !== null ? fs.createWriteStream(errPath, { fd: out, autoClose: true }) : null;
  if (outStream) outStream.on('error', () => {});
  const spawnedAt = Date.now();
  trayProc.lastError = null;
  trayProc.lockHeldAt = null;
  try {
    const cmd = testScript ? process.execPath : powershellExe();
    const args = testScript ? [testScript, String(port), scriptPath]
      : ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath];
    // cwd = the home: tray.ps1 starts msedge / a relaunch by name, and a bare
    // name is looked up in the current folder first — the server's own cwd
    // is wherever it was started (Downloads, for a portable exe).
    // NOT detached on Windows. Detached = DETACHED_PROCESS = no console at
    // all, and Windows PowerShell 5.1 died there before running a line of
    // tray.ps1: every server-started tray on the owner's machine left no
    // output while the same script run from a terminal showed its icon.
    // Not detached + windowsHide = CREATE_NO_WINDOW: a real console with no
    // window. It also puts the tray in libuv's kill-on-close job, so it ends
    // WITH the server (Stop, update relaunch) instead of lingering as a dead
    // icon until its polls fail; what IT starts (Edge, a relaunch) breaks
    // away. Off Windows (test hook) it stays detached as before.
    const child = require('child_process').spawn(cmd, args,
      { detached: process.platform !== 'win32', stdio: outStream ? ['ignore', 'pipe', 'pipe'] : 'ignore', windowsHide: true, cwd: home });
    if (outStream) {
      child.stdout.pipe(outStream, { end: false });
      child.stderr.pipe(outStream, { end: false });
    }
    trayProc.child = child;
    trayProc.spawnedAt = spawnedAt;
    let ended = false;
    // Spawn failures surface as an ASYNC 'error' event, not a throw — without
    // this listener a blocked/missing powershell.exe would crash the whole
    // server (and with {"tray": true} persisted, crash-loop every start).
    child.on('error', (e) => {
      console.warn('[nightglass] tray failed to start: ' + e.message);
      if (ended) return;
      ended = true;
      if (trayProc.child === child) trayProc.child = null;
      noteTrayNotStarted('spawn', path.basename(cmd) + ' could not be started: ' + e.message);
    });
    // Judge the exit once its output is in the file: 'close' (pipes drained),
    // or 500 ms after 'exit' if something it started still holds the pipes.
    child.on('exit', (code, signal) => {
      const finish = () => {
        if (ended) return;
        ended = true;
        const judge = () => onTrayExit(child, spawnedAt, outStream ? errPath : null, code, signal);
        if (outStream && !outStream.writableEnded) outStream.end(judge); else judge();
      };
      const t = setTimeout(finish, 500);
      child.once('close', () => { clearTimeout(t); finish(); });
    });
    child.unref();
    if (child.pid) console.log('[nightglass] tray icon starting (Windows notification area, pid ' + child.pid + ') — right-click it for the menu.');
  } catch (e) {
    console.warn('[nightglass] tray failed to start: ' + e.message);
    noteTrayNotStarted('spawn', 'the tray could not be started: ' + e.message);
  } finally {
    // the stream owns the descriptor (autoClose); a spawn that threw never
    // got a child to pipe from, so close it here
    if (outStream && !trayProc.child) { try { outStream.end(); } catch (_) {} }
  }
}

// ---- WINDOWS BUILTINS (tasklist / taskkill / reg / powershell) ------------
// A Windows builtin by ABSOLUTE path under %SystemRoot%\System32. A bare
// name is looked up in the CURRENT folder first (libuv's search_path, like
// CreateProcess), and the server's cwd is wherever it was started — the exe's
// own folder on a double-click, e.g. Downloads for a portable copy — so a
// tasklist.exe / reg.exe / powershell.exe planted there would run instead.
// Off Windows (test hooks only, e.g. BURNGLASS_IMAGE_CHECK=tasklist) the bare
// name without ".exe" is returned, as before.
function system32Exe(...parts) {
  if (process.platform !== 'win32') return parts[parts.length - 1].replace(/\.exe$/i, '');
  return path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', ...parts);
}
function powershellExe() { return system32Exe('WindowsPowerShell', 'v1.0', 'powershell.exe'); }
// Any of several image names running? One unfiltered tasklist (IMAGENAME
// filters can't be OR-ed) — still a Windows builtin, still zero-dep.
function imagesRunning(names, cb) {
  const want = new Set(names.map((n) => String(n).toLowerCase()));
  try {
    require('child_process').execFile(system32Exe('tasklist.exe'), ['/FO', 'CSV', '/NH'],
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err || typeof out !== 'string') return cb(false);
        for (const line of out.split(/\r?\n/)) {
          const m = /^"([^"]+)"/.exec(line);
          if (m && want.has(m[1].toLowerCase())) return cb(true);
        }
        cb(false);
      });
  } catch {
    cb(false);
  }
}

// ---- NIGHTGLASS STRIP (opt-in, Windows) ----------------------------------
// The own taskbar strip + popover: nightglass-strip.exe (burnglass-strip.exe /
// pulse-strip.exe under older names), a compiled companion (strip/ in the repo
// — ported from openusage-windows under MIT, fed by this server's
// /api/summary). The server only STARTS it (dedupe via tasklist); disable
// stops future launches and the strip exits itself when the statusline feed
// says stripEnabled off.
let stripMemo = { at: 0, key: null, path: null };
function findPulseStrip() {
  const c = readConfig();
  const key = typeof c.stripPath === 'string' ? c.stripPath : '';
  const now = Date.now();
  if (stripMemo.key === key && now - stripMemo.at < 30000) return stripMemo.path;
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  let resolved = null;
  if (key) {
    resolved = isFile(key) ? key : null; // explicit-but-missing must NOT fall back
  } else {
    // Newest name first at every spot (STRIP_NAMES: nightglass-strip.exe,
    // burnglass-strip.exe, then the v1 pulse-strip.exe — upgraders put
    // pulse-strip.exe beside pulse.exe or in ~/.pulse/bin; the 105 MB bin/
    // folder is deliberately NOT copied by the migration, so it is looked up
    // in place; after a one-click update refreshStripAfterUpdate puts a
    // current nightglass-strip.exe in <home>/bin, which wins over it).
    const exeDir = stripExeDir();
    const legacy = legacyCompatHome();
    const at = (dir) => STRIP_NAMES.map((n) => path.join(dir, n));
    const candidates = [
      ...at(exeDir), // beside the packaged exe
      ...at(path.join(appHome(), 'bin')),
      ...(legacy ? at(path.join(legacy, 'bin')) : []),
      ...at(path.join(__dirname, 'strip', 'dist-strip')), // dev builds
    ];
    for (const p of candidates) {
      if (isFile(p)) { resolved = p; break; }
    }
  }
  stripMemo = { at: now, key, path: resolved };
  return resolved;
}
function launchPulseStrip() {
  // BURNGLASS_STRIP_PROC_STUB (test hook, see stripProcStub) records the
  // launch instead of spawning, on any platform.
  const stub = stripProcStub();
  if (process.platform !== 'win32' && !stub) return;
  if (envv('NO_STRIP_SPAWN') && !stub) {
    console.log('[nightglass] strip spawn suppressed (BURNGLASS_NO_STRIP_SPAWN — test hook)');
    return;
  }
  const exe = findPulseStrip();
  if (!exe) {
    console.warn('[nightglass] strip: ' + STRIP_NAMES[0] + ' not found — download it from the ' + BRAND + ' release next to your server binary, or set "stripPath" in ' + homeLabel('config.json'));
    return;
  }
  if (stub) { stubStripLaunch(stub, exe); return; }
  // Dedupe on EVERY image name: an old burnglass-strip.exe / pulse-strip.exe
  // still on the taskbar means don't start another (the frozen
  // PulseStrip_SingleInstance mutex would bounce it anyway, but this avoids
  // the flash).
  imagesRunning([...STRIP_NAMES, path.basename(exe)], (running) => {
    if (running) return;
    try {
      // A v2 strip resolves its home from BURNGLASS_HOME first (FROZEN — an
      // unrefreshed burnglass-strip.exe reads it), so a pinned or degraded
      // home reaches it (v1's strip hard-coded ~/.pulse). NIGHTGLASS_HOME gets
      // the same folder, so a strip that reads it first can never diverge.
      const env = Object.assign({}, process.env, { NIGHTGLASS_HOME: appHome(), BURNGLASS_HOME: appHome() });
      const child = require('child_process').spawn(exe, [],
        { detached: true, stdio: 'ignore', cwd: path.dirname(exe), env });
      child.on('error', (e) => console.warn('[nightglass] strip failed to start: ' + e.message));
      child.unref();
      console.log('[nightglass] strip started (' + exe + ')');
    } catch (e) {
      console.warn('[nightglass] strip failed to start: ' + e.message);
    }
  });
}

// ---- STRIP REFRESH AFTER UPDATE (Windows, packaged exe) --------------------
// A one-click update swaps only the SERVER exe, so every strip user kept the
// strip they once dropped in (a v1.34 user updated to v2 still ran the v1.34
// pulse-strip.exe). On the start right after an update (--after-update, which
// the v1.34 and v2 updaters pass to the relaunched exe) the strip exe is
// brought up to THIS release:
//   - only a packaged Windows exe, only when update checks are allowed (the
//     SAME updateCheck / --no-update-check gate as checkForUpdate, and the
//     same PUBLIC GitHub release data — nothing about the user is sent), and
//     never when config.stripPath names a strip the user manages;
//   - managed targets = strip exes that EXIST beside the server exe (each
//     refreshed under its OWN name — shortcuts, pins and a v1 layout point at
//     it) and in <home>/bin. Never the dev strip/dist-strip, and never a file
//     inside ~/.pulse (hard rule 3b: nothing there is renamed or replaced): a
//     strip found only in ~/.pulse/bin gets a FRESH nightglass-strip.exe in
//     <home>/bin instead, which findPulseStrip prefers;
//   - the release is looked up BY TAG (v<PULSE_VERSION>), so the strip only
//     ever moves to the version the server now runs. The asset named like
//     the target wins, else its byte-identical alias; no sha256 digest →
//     skipped (fail closed); a local file with the same sha256 is left alone;
//   - ONE verified download (size + sha256, sane minimum size) per distinct
//     digest, then per target installUpdate's rename-aside swap
//     (<t>.download → <t>, the previous bytes kept as <t>.old until the next
//     start's cleanup) with rollback — a running strip can be renamed, not
//     overwritten;
//   - a server-managed strip (config.strip === true, loopback bind) that is
//     running is stopped (taskkill) and relaunched from the new file. On such
//     a start the listen callback hands its usual strip launch to this code,
//     so the strip is launched exactly once, after the files are in place.
// Never fatal and never blocking: every failure is logged, reported in
// payload.strip.refresh, and the server runs on.
//
// A FAILED refresh is retried, so one passing failure (a GitHub 5xx or 403
// rate limit, a network blip at the relaunch, a server stopped during the
// ~100 MB download, a swap that hits a locked file) does not leave the strip
// on the old version until the next release. <home>/strip-refresh.json
// ({v, version, status: failed|pending, at, attempts, error?, pid?}) exists
// only while a refresh of THIS version is owed: "pending" is written when an
// attempt starts (a process that dies mid-download leaves it behind), the
// outcome replaces it, and any result but a failure removes it. A later
// start of the same version retries a failed or interrupted refresh under
// the same gates (packaged Windows, updateCheck, no stripPath); within a
// process a failure is retried on a timer (30 min, doubling, at most 6 h).
// At most STRIP_REFRESH_MAX_ATTEMPTS attempts per version — after that the
// failure stays in the payload (the System section's strip row shows it with
// the release link) and nothing is fetched any more. Never written when the
// home IS ~/.pulse (hard rule 3b: nothing there is deleted).
//
// Test hooks (envv — NIGHTGLASS_*, BURNGLASS_* or PULSE_*; the real after-update condition
// is the --after-update flag itself, which a suite passes on the command line):
//   BURNGLASS_STRIP_REFRESH_FORCE=1   treat this process as the packaged
//       Windows exe for the strip refresh + leftover cleanup (the win32 and
//       packaged gates only; after-update, updateCheck and stripPath still
//       apply)
//   BURNGLASS_STRIP_EXE_DIR=<dir>     the folder treated as "beside the
//       server exe" (findPulseStrip and the refresh)
//   BURNGLASS_STRIP_RELEASE_API=<url> GitHub API root for the release-by-tag
//       lookup (default https://api.github.com)
//   BURNGLASS_STRIP_PROC_STUB=<dir>   replaces tasklist/taskkill/spawn for the
//       strip: <dir>/running present = a strip runs; a stop appends the
//       taskkill argv to <dir>/kills.log and removes `running` (kept when
//       <dir>/sticky exists — a strip that will not die); a launch appends
//       "launch <exe>" (or "already-running <exe>") to <dir>/launches.log
//   BURNGLASS_STRIP_REFRESH_RETRY_MS=<ms>  the in-process retry's first delay
//       (default 30 min; doubles per attempt, capped at 6 h)
// The real strip is a ~100 MB self-contained .NET exe; anything this small is
// an error page or a truncated file, whatever its digest says.
const STRIP_MIN_BYTES = 2 * 1024 * 1024;
const STRIP_DOWNLOAD_MAX_MS = 10 * 60 * 1000;
const STRIP_STOP_WAIT_MS = 5000;
const STRIP_RELAUNCH_DELAY_MS = 1500;
let stripRefreshState = null; // payload.strip.refresh
const STRIP_REFRESH_FILE = 'strip-refresh.json';
const STRIP_REFRESH_MAX_ATTEMPTS = 5;
const STRIP_REFRESH_RETRY_MAX_MS = 6 * 3600e3;
let stripRefreshAttempts = 0;      // attempts for PULSE_VERSION so far (persisted in the marker)
let stripRefreshBusy = false;      // an attempt is in flight
let stripRefreshRetryTimer = null;
let stripRefreshRetryAt = null;    // when the in-process retry fires (payload)
let stripRefreshUpdateCheck = false; // the listen callback's updateCheck gate
let stripLaunchLoopback = false;   // bound to loopback: the server may launch the strip

function stripExeDir() { return envv('STRIP_EXE_DIR') || path.dirname(process.execPath); }
function stripProcStub() { return envv('STRIP_PROC_STUB') || ''; }
function stripRefreshPlatformOk() {
  return !!envv('STRIP_REFRESH_FORCE') || (process.platform === 'win32' && !!seaApi);
}
function stripReleaseUrl() {
  const root = String(envv('STRIP_RELEASE_API') || 'https://api.github.com').replace(/\/+$/, '');
  return root + '/repos/' + UPDATE_REPO + '/releases/tags/' + encodeURIComponent('v' + PULSE_VERSION);
}
// The real path of p, even when p (or its last few parts) does not exist yet:
// the nearest existing ancestor is resolved (links and junctions followed)
// and the rest re-appended. Compared case-insensitively on Windows.
function realishPath(p) {
  let cur = path.resolve(String(p));
  const rest = [];
  for (;;) {
    try {
      const r = fs.realpathSync.native(cur);
      const full = rest.length ? path.join(r, ...rest.reverse()) : r;
      return process.platform === 'win32' ? full.toLowerCase() : full;
    } catch (_) { /* walk up */ }
    const up = path.dirname(cur);
    if (up === cur) { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; }
    rest.push(path.basename(cur));
    cur = up;
  }
}
// Is p the legacy ~/.pulse or inside it, by real path (a <home> that IS
// ~/.pulse — pre-migration, degraded, pinned there, or linked to it — counts)?
function insideLegacyHome(p) {
  const L = realishPath(legacyHomePath()), P = realishPath(p);
  return P === L || P.startsWith(L.endsWith(path.sep) ? L : L + path.sep);
}
function setStripRefresh(status, extra) {
  stripRefreshState = Object.assign({ status, at: Date.now(), version: PULSE_VERSION, attempts: stripRefreshAttempts }, extra || {});
  summaryMemo = { at: 0, payload: null }; // payload.strip carries it
  // Owed again (failed) → the marker keeps it for the next start; anything
  // else settles this version's refresh.
  if (status === 'failed') {
    writeStripRefreshMarker({ status, at: stripRefreshState.at, attempts: stripRefreshAttempts, error: stripRefreshState.error || null });
  } else {
    removeStripRefreshMarker();
  }
}
function stripRefreshForPayload() {
  const s = stripRefreshState;
  if (!s) return null;
  const out = Object.assign({}, s, s.files ? { files: s.files.map((f) => Object.assign({}, f)) } : {});
  if (s.status === 'failed') {
    // Additive: how the failure will heal — an in-process retry at retryAt,
    // else one at the next start while retriesLeft > 0, else by hand.
    out.retriesLeft = Math.max(0, STRIP_REFRESH_MAX_ATTEMPTS - (s.attempts || 0));
    out.retryAt = stripRefreshRetryAt;
    out.checking = stripRefreshBusy;
  }
  return out;
}

// ---- the retry marker (<home>/strip-refresh.json) ----
function stripRefreshMarkerPath() {
  // Hard rule 3(b): the marker is removed again, and nothing under ~/.pulse
  // is ever deleted — a run whose home IS the legacy folder keeps it in
  // memory only (its refresh is skipped there anyway).
  const home = appHome();
  if (sameEntry(home, legacyHomePath())) return null;
  return path.join(home, STRIP_REFRESH_FILE);
}
// Re-validated: it is only data on disk. Null when absent or unusable.
function readStripRefreshMarker() {
  const f = stripRefreshMarkerPath();
  if (!f) return null;
  let j = null;
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > 64 * 1024) return null;
    j = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1) return null;
  if (typeof j.version !== 'string' || !j.version || j.version.length > 64) return null;
  if (j.status !== 'failed' && j.status !== 'pending') return null;
  const attempts = Number.isInteger(j.attempts) && j.attempts > 0 ? Math.min(j.attempts, 1000) : 1;
  const at = typeof j.at === 'number' && isFinite(j.at) && j.at > 0 ? j.at : null;
  const error = typeof j.error === 'string' && j.error ? j.error.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 400) : null;
  const pid = Number.isInteger(j.pid) && j.pid > 0 ? j.pid : null;
  return { version: j.version, status: j.status, attempts, at, error, pid };
}
function writeStripRefreshMarker(m) {
  const f = stripRefreshMarkerPath();
  if (!f) return;
  const body = Object.assign({ v: 1, version: PULSE_VERSION }, m);
  const tmp = f + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(body));
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    console.warn('[nightglass] strip refresh: could not save ' + homeLabel(STRIP_REFRESH_FILE) + ' (' + stripErrText(e) + ') — a failure is not retried after a restart');
  }
}
function removeStripRefreshMarker() {
  const f = stripRefreshMarkerPath();
  if (!f) return;
  try { fs.unlinkSync(f); } catch (_) { /* none */ }
}
function stripRefreshRetryBaseMs() {
  const n = Number(envv('STRIP_REFRESH_RETRY_MS'));
  return isFinite(n) && n > 0 ? n : 30 * 60 * 1000;
}
// In-process retry of a failed attempt (at most one timer; unref'd).
function scheduleStripRefreshRetry() {
  const s = stripRefreshState;
  if (stripRefreshRetryTimer || !s || s.status !== 'failed' || stripRefreshAttempts >= STRIP_REFRESH_MAX_ATTEMPTS) return;
  const delay = Math.min(stripRefreshRetryBaseMs() * Math.pow(2, Math.max(0, stripRefreshAttempts - 1)), STRIP_REFRESH_RETRY_MAX_MS);
  stripRefreshRetryAt = Date.now() + delay;
  summaryMemo = { at: 0, payload: null };
  console.log('[nightglass] strip refresh: retrying in ~' + Math.max(1, Math.round(delay / 60000)) + 'm (attempt ' +
    (stripRefreshAttempts + 1) + ' of ' + STRIP_REFRESH_MAX_ATTEMPTS + ')');
  stripRefreshRetryTimer = setTimeout(() => {
    stripRefreshRetryTimer = null;
    stripRefreshRetryAt = null;
    if (stripRefreshBusy) return;
    console.log('[nightglass] strip refresh: retrying the failed refresh to v' + PULSE_VERSION);
    try {
      runStripRefreshAttempt((res) => {
        if (!res || !(res.swapped > 0)) return;
        // Files changed under a strip that may be running: a server-managed
        // one is restarted on the new file — only if it IS running (the user
        // may have closed it; the next start launches it).
        if (readConfig().strip === true && stripLaunchLoopback) launchStripAfterRefresh(res, { onlyRestart: true });
        else console.log('[nightglass] strip refresh: the strip runs v' + PULSE_VERSION + ' from its next start');
      });
    } catch (e) {
      console.warn('[nightglass] strip refresh failed: ' + ((e && e.message) || e));
    }
  }, delay);
  if (stripRefreshRetryTimer.unref) stripRefreshRetryTimer.unref();
}
// Payload/marker-safe error text: fs errors become "CODE (syscall)" (their
// messages carry full paths); everything else is our own or a network
// message, capped.
function stripErrText(e) {
  if (!e) return 'unknown error';
  if (e.code && e.syscall) return e.code + ' (' + e.syscall + ')';
  return String(e.message || e).slice(0, 200);
}

// Which files to refresh: { targets: [{path, name, where, fresh}], reason? }.
function stripRefreshTargets() {
  const spots = [
    { dir: stripExeDir(), where: 'exe-folder' },
    { dir: path.join(appHome(), 'bin'), where: 'home-bin' },
  ];
  const targets = [], seen = new Set();
  let legacyBeside = false; // a strip beside the server exe, inside ~/.pulse
  let legacyHomeBin = false;
  for (const s of spots) {
    for (const name of STRIP_NAMES) {
      const p = path.join(s.dir, name);
      if (!isFileAt(p)) continue;
      const id = realishPath(p);
      if (seen.has(id)) continue; // the server exe living in <home>/bin
      seen.add(id);
      if (insideLegacyHome(p)) {
        if (s.where === 'exe-folder') legacyBeside = true; else legacyHomeBin = true;
        continue;
      }
      targets.push({ path: p, name, where: s.where, fresh: false });
    }
  }
  if (targets.length) return { targets };
  // A strip beside a server exe that itself lives in ~/.pulse would still win
  // findPulseStrip's order over a fresh <home>/bin copy — nothing useful to do.
  if (legacyBeside) return { targets, reason: 'the strip sits next to the server inside the old Pulse folder, which is never modified' };
  const legacy = legacyCompatHome();
  const inLegacyBin = legacyHomeBin || (legacy && STRIP_NAMES.some((n) => isFileAt(path.join(legacy, 'bin', n))));
  // (reasons land in the payload: no paths in them)
  if (!inLegacyBin) return { targets, reason: 'no ' + BRAND + ' Strip next to the server or in the data folder\'s bin folder' };
  const binDir = path.join(appHome(), 'bin');
  if (insideLegacyHome(binDir)) {
    // Pre-migration / degraded (retried next start) or pinned there.
    return { targets, reason: 'the data folder is the old Pulse folder, which is never modified — its strip is left as it is' };
  }
  return { targets: [{ path: path.join(binDir, STRIP_NAMES[0]), name: STRIP_NAMES[0], where: 'home-bin', fresh: true }] };
}

function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    let s;
    try { s = fs.createReadStream(p); } catch (e) { return reject(e); }
    s.on('data', (d) => h.update(d));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}
function fetchText(u) {
  return new Promise((resolve, reject) => fetchUrl(u, {}, (err, body) => (err ? reject(err) : resolve(body))));
}
// Stream asset → dest, verifying size + sha256 (+ the minimum size). Settles
// only once dest is CLOSED, so the caller can unlink a rejected file at once
// (Windows refuses to delete a file that is still open).
function downloadStripAsset(asset, dest) {
  return new Promise((resolve, reject) => {
    fetchUrl(asset.url, { asStream: true, timeoutMs: 300000 }, (err, res) => {
      if (err) return reject(err);
      let out;
      try { out = fs.createWriteStream(dest); } catch (e) { try { res.destroy(); } catch (_) {} return reject(e); }
      const hash = crypto.createHash('sha256');
      const deadline = Date.now() + STRIP_DOWNLOAD_MAX_MS;
      let bytes = 0, failure = null;
      const abort = (e) => {
        if (!failure) failure = e || new Error('download failed');
        try { res.destroy(); } catch (_) {}
        try { out.destroy(); } catch (_) {}
      };
      res.on('data', (d) => {
        hash.update(d);
        bytes += d.length;
        if (asset.size > 0 && bytes > asset.size) abort(new Error(`size mismatch (more than ${asset.size} bytes)`));
        else if (Date.now() > deadline) abort(new Error('download took too long'));
      });
      res.on('error', abort);
      res.on('aborted', () => abort(new Error('download interrupted')));
      res.on('close', () => { if (!res.complete) abort(new Error('download interrupted')); });
      out.on('error', abort);
      out.on('close', () => {
        if (failure) return reject(failure);
        if (bytes < STRIP_MIN_BYTES) return reject(new Error(`download too small (${bytes} bytes)`));
        if (asset.size > 0 && bytes !== asset.size) return reject(new Error(`size mismatch (got ${bytes}, expected ${asset.size})`));
        if (hash.digest('hex') !== asset.digest) return reject(new Error('sha256 mismatch — refusing to install'));
        resolve(bytes);
      });
      res.pipe(out);
    });
  });
}
// installUpdate's swap, per strip file: previous .old out of the way, the
// current file aside to .old, the verified download into place — rolled back
// when the last rename fails. A fresh target has nothing to set aside.
function swapStripFile(t, dl) {
  if (t.fresh) { fs.renameSync(dl, t.path); return; }
  const old = t.path + '.old';
  try { fs.unlinkSync(old); } catch (_) { /* none, or still locked (then the next rename fails) */ }
  fs.renameSync(t.path, old);
  try {
    fs.renameSync(dl, t.path);
  } catch (e) {
    try { fs.renameSync(old, t.path); } catch (_) {} // roll back
    throw e;
  }
}

async function runStripRefresh(targets) {
  const finish = (status, extra) => {
    setStripRefresh(status, extra);
    return stripRefreshState;
  };
  const label = (t) => t.name + (t.where === 'home-bin' ? ' (' + homeLabel('bin') + ')' : ' (next to the server)');
  let body;
  try {
    body = await fetchText(stripReleaseUrl());
  } catch (e) {
    // A 404 is a FAILURE (kept in strip-refresh.json, retried), not a skip:
    // this start follows a one-click update to v<PULSE_VERSION>, so that
    // release exists. Not finding it means the lookup itself is wrong for now —
    // a release built before the GitHub repo rename asks for a slug that only
    // resolves after it — and a skip would never look again.
    if (e && e.status === 404) return finish('failed', { error: 'release lookup failed: no v' + PULSE_VERSION + ' release found on GitHub (HTTP 404)' });
    return finish('failed', { error: 'release lookup failed: ' + stripErrText(e) });
  }
  let rel = null;
  try { rel = JSON.parse(body); } catch (_) {}
  const assets = rel && Array.isArray(rel.assets) ? rel.assets : null;
  if (!assets) return finish('failed', { error: 'release lookup failed: unexpected API response' });
  const digestOf = (a) => {
    const m = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(a.digest.trim()) : null;
    return m ? m[1].toLowerCase() : null;
  };
  let anyStripAsset = false;
  const plan = [];
  for (const t of targets) {
    const order = [t.name, ...STRIP_NAMES.filter((n) => n !== t.name)];
    const cands = order.map((n) => assets.find((x) => x && x.name === n)).filter(Boolean);
    if (cands.length) anyStripAsset = true;
    // Own name first, else the byte-identical alias — whichever carries a
    // digest (its bytes are verified against ITS digest either way).
    const a = cands.find((x) => digestOf(x) && (x.browser_download_url || x.url));
    if (a) {
      plan.push({ t, asset: { name: a.name, url: a.browser_download_url || a.url, digest: digestOf(a), size: Number(a.size) > 0 ? Number(a.size) : 0 } });
    }
  }
  if (!plan.length) {
    return finish('skipped', {
      reason: anyStripAsset ? 'the release\'s strip asset has no sha256 digest — not replaced (download it manually: ' + RELEASES_PAGE + ')'
        : 'release v' + PULSE_VERSION + ' has no strip asset',
    });
  }
  const files = [], errors = [];
  const record = (t, result) => files.push({ file: t.name, where: t.where, result });
  const needed = [];
  for (const p of plan) {
    if (p.t.fresh) { needed.push(p); continue; }
    try {
      if ((await sha256File(p.t.path)) === p.asset.digest) {
        record(p.t, 'current');
        console.log('[nightglass] strip refresh: ' + label(p.t) + ' is already v' + PULSE_VERSION);
      } else {
        needed.push(p);
      }
    } catch (e) {
      record(p.t, 'failed');
      errors.push(p.t.name + ': ' + stripErrText(e));
    }
  }
  let swapped = 0;
  // One download per distinct digest (the byte-identical nightglass-/burnglass-/pulse- names share one).
  const groups = new Map();
  for (const p of needed) {
    if (!groups.has(p.asset.digest)) groups.set(p.asset.digest, []);
    groups.get(p.asset.digest).push(p);
  }
  for (const group of groups.values()) {
    const asset = group[0].asset;
    const stage = group[0].t.path + '.download';
    try {
      if (group[0].t.fresh) fs.mkdirSync(path.dirname(group[0].t.path), { recursive: true });
      console.log(`[nightglass] strip refresh: downloading ${asset.name} v${PULSE_VERSION}…`);
      const bytes = await downloadStripAsset(asset, stage);
      console.log(`[nightglass] strip refresh: verified ${asset.name} (${(bytes / 1048576).toFixed(1)} MB, sha256 ok)`);
    } catch (e) {
      try { fs.unlinkSync(stage); } catch (_) {}
      for (const p of group) record(p.t, 'failed');
      errors.push(asset.name + ': ' + stripErrText(e));
      console.warn('[nightglass] strip refresh: download of ' + asset.name + ' failed: ' + ((e && e.message) || e) + ' — the current strip is kept');
      continue;
    }
    // Every copy is staged BEFORE the first swap moves the staged download.
    const ready = [{ p: group[0], dl: stage }];
    for (const p of group.slice(1)) {
      const dl = p.t.path + '.download';
      try {
        await fs.promises.copyFile(stage, dl);
        ready.push({ p, dl });
      } catch (e) {
        try { fs.unlinkSync(dl); } catch (_) {}
        record(p.t, 'failed');
        errors.push(p.t.name + ': ' + stripErrText(e));
      }
    }
    for (const { p, dl } of ready) {
      try {
        swapStripFile(p.t, dl);
        swapped++;
        record(p.t, p.t.fresh ? 'created' : 'updated');
        console.log('[nightglass] strip refresh: ' + (p.t.fresh ? 'placed ' : 'updated ') + label(p.t) + ' → v' + PULSE_VERSION);
      } catch (e) {
        try { fs.unlinkSync(dl); } catch (_) {}
        record(p.t, 'failed');
        errors.push(p.t.name + ': ' + stripErrText(e));
        console.warn('[nightglass] strip refresh: could not replace ' + label(p.t) + ': ' + ((e && e.message) || e) + ' — the current strip is kept');
      }
    }
  }
  if (swapped) stripMemo = { at: 0, key: null, path: null }; // a new <home>/bin copy may win now
  const st = errors.length ? finish('failed', { error: errors.join('; ').slice(0, 400), files })
    : finish(swapped ? 'updated' : 'current', { files });
  return Object.assign({ swapped }, st);
}

// Entry point (listen callback). Calls done(result) exactly once — at once
// when there is nothing to refresh on this start (result null, or a skip),
// else after the refresh settles; result.swapped > 0 when a file changed.
// Applies on the start right after an update, and on a later start of the
// same version that still owes one (a failed or interrupted attempt — the
// strip-refresh.json marker), up to STRIP_REFRESH_MAX_ATTEMPTS.
function refreshStripAfterUpdate(opts, done) {
  done = once(done || (() => {}));
  if (!stripRefreshPlatformOk()) return done(null);
  stripRefreshUpdateCheck = !!(opts && opts.updateCheck);
  const marker = readStripRefreshMarker();
  const same = !!(marker && marker.version === PULSE_VERSION);
  if (marker && !same) removeStripRefreshMarker(); // an older release's leftover
  stripRefreshAttempts = same ? marker.attempts : 0;
  if (!IS_AFTER_UPDATE) {
    // A "pending" marker whose process is still alive is another server's
    // attempt in flight (a second port on the same home) — not ours to redo.
    const inFlightElsewhere = same && marker.status === 'pending' && marker.pid && marker.pid !== process.pid && pidAlive(marker.pid);
    if (!same || inFlightElsewhere) return done(null);
    const shown = { status: 'failed', at: marker.at || Date.now(), version: PULSE_VERSION, attempts: marker.attempts,
      error: marker.status === 'pending' ? 'the previous attempt was interrupted' : (marker.error || 'unknown error') };
    if (marker.attempts >= STRIP_REFRESH_MAX_ATTEMPTS) {
      // Given up: nothing is fetched any more, but the failure stays visible.
      stripRefreshState = shown;
      summaryMemo = { at: 0, payload: null };
      console.warn('[nightglass] strip refresh: v' + PULSE_VERSION + ' could not be installed after ' + marker.attempts +
        ' attempts — download ' + STRIP_NAMES[0] + ' from ' + RELEASES_PAGE);
      return done(null);
    }
    stripRefreshState = shown; // until this attempt settles
    summaryMemo = { at: 0, payload: null };
    console.log('[nightglass] strip refresh: retrying the ' + (marker.status === 'pending' ? 'interrupted' : 'failed') +
      ' refresh to v' + PULSE_VERSION + ' (attempt ' + (marker.attempts + 1) + ' of ' + STRIP_REFRESH_MAX_ATTEMPTS + ')');
  }
  runStripRefreshAttempt(done);
}

// One attempt under the gates (updateCheck, stripPath, something to refresh);
// done(result) once, as above. Shared by the start-up path and the retry timer.
function runStripRefreshAttempt(done) {
  done = once(done || (() => {}));
  const skip = (reason) => {
    setStripRefresh('skipped', { reason });
    console.log('[nightglass] strip refresh skipped: ' + reason);
    return done(stripRefreshState);
  };
  if (!stripRefreshUpdateCheck || readConfig().updateCheck === false) return skip('update checks are off (--no-update-check / "updateCheck": false)');
  const c = readConfig();
  if (typeof c.stripPath === 'string' && c.stripPath) return skip('"stripPath" is set — a strip at a path you chose is never replaced');
  stripRefreshAttempts++;
  let found;
  try { found = stripRefreshTargets(); } catch (e) {
    setStripRefresh('failed', { error: stripErrText(e) });
    console.warn('[nightglass] strip refresh failed: ' + ((e && e.message) || e));
    scheduleStripRefreshRetry();
    return done(stripRefreshState);
  }
  if (!found.targets.length) return skip(found.reason);
  // Written before the first byte moves: a process that dies mid-download
  // leaves "pending" behind, and the next start retries it.
  writeStripRefreshMarker({ status: 'pending', at: Date.now(), attempts: stripRefreshAttempts, pid: process.pid });
  stripRefreshBusy = true;
  summaryMemo = { at: 0, payload: null };
  console.log('[nightglass] strip refresh: checking ' + found.targets.map((t) => t.name).join(', ') + ' against release v' + PULSE_VERSION);
  runStripRefresh(found.targets).then((st) => {
    if (st.status === 'failed') console.warn('[nightglass] strip refresh failed: ' + st.error);
    else if (st.status === 'skipped') console.log('[nightglass] strip refresh skipped: ' + st.reason);
    return st;
  }, (e) => {
    setStripRefresh('failed', { error: stripErrText(e) });
    console.warn('[nightglass] strip refresh failed: ' + ((e && e.message) || e));
    return stripRefreshState;
  }).then((st) => {
    stripRefreshBusy = false;
    summaryMemo = { at: 0, payload: null };
    scheduleStripRefreshRetry();
    done(st);
  })
    // A throw in the launch that follows must not become an unhandled
    // rejection (which ends the process on Node >= 15).
    .catch((e) => console.warn('[nightglass] strip relaunch after the refresh failed: ' + ((e && e.message) || e)));
}

// After the refresh (or at once when it did not apply): a server-managed
// strip starts once. When files were swapped and the OLD strip still runs, it
// is stopped first (the mutex would bounce the new one) and waited for.
// opts.onlyRestart (the in-process retry): only a strip that IS running is
// restarted — nothing is launched otherwise.
function launchStripAfterRefresh(res, opts) {
  const onlyRestart = !!(opts && opts.onlyRestart);
  if (!res || !(res.swapped > 0)) return onlyRestart ? undefined : launchPulseStrip();
  const relaunch = () => {
    stripMemo = { at: 0, key: null, path: null };
    // Re-read at the moment of the launch: the stop + wait + pause below
    // takes up to ~6.5 s, and a dashboard "off" in that window must win (the
    // caller's check ran before it).
    if (readConfig().strip !== true) {
      console.log('[nightglass] strip refresh: the strip was turned off meanwhile — not starting it again');
      return;
    }
    launchPulseStrip();
  };
  stripRunning((running) => {
    if (!running) return onlyRestart ? undefined : relaunch();
    console.log('[nightglass] strip refresh: restarting the running strip on v' + PULSE_VERSION);
    stopStrips(() => waitStripsGone(Date.now() + STRIP_STOP_WAIT_MS, (gone) => {
      if (!gone) console.warn('[nightglass] strip refresh: the old strip did not exit within ' + (STRIP_STOP_WAIT_MS / 1000) + ' s — it runs the new version from its next start');
      // The killed strip's WebView2 browser processes wind down on their own
      // (they watch their host) and the new strip opens the SAME WebView2
      // profile folder — give them a moment, like the installer's Sleep
      // after StopRunning.
      setTimeout(relaunch, gone ? STRIP_RELAUNCH_DELAY_MS : 0);
    }));
  });
}
function stripRunning(cb) {
  const stub = stripProcStub();
  if (stub) return cb(isFileAt(path.join(stub, 'running')));
  imagesRunning(STRIP_NAMES, cb);
}
function stopStrips(cb) {
  cb = once(cb);
  // EVERY name (never hard-coded indexes: a missing one would never be
  // stopped, and waitStripsGone would time out); still no /T.
  const args = ['/F', ...STRIP_NAMES.flatMap((n) => ['/IM', n])];
  const stub = stripProcStub();
  if (stub) {
    try { fs.appendFileSync(path.join(stub, 'kills.log'), JSON.stringify(args) + '\n'); } catch (_) {}
    if (!isFileAt(path.join(stub, 'sticky'))) { try { fs.unlinkSync(path.join(stub, 'running')); } catch (_) {} }
    return cb();
  }
  // taskkill.exe from System32 by absolute path (system32Exe: a copy beside
  // the exe or in the cwd must not be picked up — the tasklist polls in
  // stripRunning / waitStripsGone go the same way); argv array, never a shell
  // string. Its exit status is ignored — "not found" for the image that was
  // not running is normal; waitStripsGone is the real check. Deliberately NO
  // /T: a browser the strip opened ("Open dashboard") can be its child
  // process, and a tree kill would close the user's browser.
  const exe = system32Exe('taskkill.exe');
  try {
    require('child_process').execFile(exe, args, { windowsHide: true, timeout: 15000 }, () => cb());
  } catch (_) { cb(); }
}
function waitStripsGone(deadline, cb) {
  stripRunning((running) => {
    if (!running) return cb(true);
    if (Date.now() >= deadline) return cb(false);
    setTimeout(() => waitStripsGone(deadline, cb), 250);
  });
}
function stubStripLaunch(stub, exe) {
  const running = isFileAt(path.join(stub, 'running'));
  try { fs.appendFileSync(path.join(stub, 'launches.log'), (running ? 'already-running ' : 'launch ') + exe + '\n'); } catch (_) {}
  if (!running) { try { fs.writeFileSync(path.join(stub, 'running'), exe); } catch (_) {} }
}
// Start-up cleanup (from cleanupOldExecutable): the aside copies a refresh
// left in the managed folders — never inside ~/.pulse, never for a stripPath
// the user manages.
function cleanupStripLeftovers() {
  if (!stripRefreshPlatformOk()) return;
  const c = readConfig();
  if (typeof c.stripPath === 'string' && c.stripPath) return;
  for (const dir of [stripExeDir(), path.join(appHome(), 'bin')]) {
    if (insideLegacyHome(dir)) continue;
    for (const n of STRIP_NAMES) {
      for (const ext of ['.old', '.download']) {
        const p = path.join(dir, n + ext);
        try {
          if (isFileAt(p)) {
            fs.unlinkSync(p);
            if (ext === '.old') console.log('[nightglass] removed previous strip version (' + n + ext + ')');
          }
        } catch (_) { /* still locked — next start */ }
      }
    }
  }
}

// ---- RUN AT STARTUP (opt-in, Windows) -------------------------------------
// The ONE thing Nightglass deliberately writes outside ~/.burnglass: a value under the
// per-user Run key. That is inherent — a startup entry has to live where
// Windows looks for one. It stays honest by being opt-in, reversible from the
// same UI/CLI that created it, and HKCU-only (no admin rights, no machine-wide
// state). Written with reg.exe, a Windows builtin, via execFile with an argv
// array (never a shell string) so the quoted path can't be re-parsed.
const STARTUP_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
// FROZEN at 'Pulse' across the rename (it is invisible — Settings > Startup
// shows the exe, not the value name). One name = one slot: the installer's
// startup task, --install, and this toggle keep overwriting the SAME value as
// in v1, so a portable v1 entry and a v2 install can never both launch at
// sign-in, and a still-v1 Inno uninstaller (which only knows 'Pulse') can
// still remove whatever v2 wrote.
const STARTUP_VALUE_NAME = 'Pulse';
// Test hook: PULSE_STARTUP_STUB=<file> routes the whole feature through a JSON
// file instead of the registry, so the suites can exercise enable/disable
// without ever touching a real machine's Run key (same convention as
// PULSE_METERS_API / PULSE_DISCORD_IPC / PULSE_MODES_FILE; BURNGLASS_STARTUP_STUB
// is the v2 spelling).
function startupStubFile() { return envv('STARTUP_STUB') || ''; }
// `--no-open` suppresses the browser, so signing in starts the server silently.
// From a source checkout the value has to carry node + the script path; that
// still works, it's just tied to wherever node lives.
// exe: --install passes the INSTALLED copy it just wrote.
function startupCommand(exe) {
  if (exe) return `"${exe}" --no-open`;
  return seaApi
    ? `"${process.execPath}" --no-open`
    : `"${process.execPath}" "${__filename}" --no-open`;
}
// Windows-only in the real world; the stub also flips support on so a suite
// can drive the feature end-to-end wherever it runs.
function startupSupported() { return process.platform === 'win32' || !!startupStubFile(); }

let startupWarned = false; // reg.exe failures warn once, never per payload
function readStartupEntry() {
  const stub = startupStubFile();
  if (stub) {
    try {
      const j = JSON.parse(fs.readFileSync(stub, 'utf8')) || {};
      return { enabled: !!j.enabled, command: typeof j.command === 'string' ? j.command : '' };
    } catch (_) { return { enabled: false, command: '' }; } // no stub file yet = not enabled
  }
  if (process.platform !== 'win32') return { enabled: false, command: '' };
  try {
    const out = require('child_process').execFileSync(system32Exe('reg.exe'),
      ['query', STARTUP_RUN_KEY, '/v', STARTUP_VALUE_NAME],
      { windowsHide: true, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
    // "    Pulse    REG_SZ    "C:\...\pulse.exe" --no-open"  (lazy + \s*$ keeps
    // interior spaces of the command but trims the CRLF padding)
    const m = new RegExp('^\\s*' + STARTUP_VALUE_NAME + '\\s+REG_[A-Z_]+\\s+(.*?)\\s*$', 'm').exec(out || '');
    return m ? { enabled: true, command: m[1] } : { enabled: false, command: '' };
  } catch (e) {
    // reg.exe reports "no such value" as exit status 1 — that is the ordinary
    // not-enabled case, not an error. Anything else (reg.exe missing, hive
    // unreadable) fails CLOSED to disabled and warns once: a checkbox must
    // never be able to throw out of a payload build.
    if (!e || e.status !== 1) {
      if (!startupWarned) {
        startupWarned = true;
        console.warn('[nightglass] could not read the startup registry entry: ' + ((e && e.message) || e));
      }
    }
    return { enabled: false, command: '' };
  }
}
// Memoized like findPulseStrip: payload.startup is built on every
// summary, and spawning reg.exe per build is not acceptable.
let startupMemo = { at: 0, state: null };
function startupState(force) {
  const now = Date.now();
  if (!force && startupMemo.state && now - startupMemo.at < 30000) return startupMemo.state;
  const state = readStartupEntry();
  startupMemo = { at: now, state };
  return state;
}
function startupForPayload() {
  return { supported: startupSupported(), enabled: !!startupState().enabled };
}
// Returns { ok, command, error } — callers report, never throw.
function setStartup(on, exe) {
  const command = startupCommand(exe);
  startupMemo = { at: 0, state: null }; // a write must never be shadowed by the read memo
  const stub = startupStubFile();
  if (stub) {
    try {
      fs.mkdirSync(path.dirname(stub), { recursive: true });
      fs.writeFileSync(stub, JSON.stringify({ enabled: !!on, command: on ? command : '' }, null, 2) + '\n');
      return { ok: true, command: on ? command : '' };
    } catch (e) { return { ok: false, command: '', error: (e && e.message) || String(e) }; }
  }
  if (process.platform !== 'win32') return { ok: false, command: '', error: 'run at startup is Windows-only' };
  const cp = require('child_process');
  const opts = { windowsHide: true, timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] };
  try {
    if (on) {
      cp.execFileSync(system32Exe('reg.exe'),
        ['add', STARTUP_RUN_KEY, '/v', STARTUP_VALUE_NAME, '/t', 'REG_SZ', '/d', command, '/f'], opts);
    } else {
      try {
        cp.execFileSync(system32Exe('reg.exe'), ['delete', STARTUP_RUN_KEY, '/v', STARTUP_VALUE_NAME, '/f'], opts);
      } catch (e) {
        if (!e || e.status !== 1) throw e; // status 1 = already absent, which IS the goal
      }
    }
    return { ok: true, command: on ? command : '' };
  } catch (e) { return { ok: false, command: '', error: (e && e.message) || String(e) }; }
}

// ---------------------------------------------------------------------------
// PHONE ACCESS (opt-in) — a paired, VIEW-ONLY listener on the home network
// ---------------------------------------------------------------------------
// The main server stays on 127.0.0.1 (hard rule 4) — the tray, the strip, the
// status line and every mutation keep their loopback guarantees. Phone access
// adds a SECOND listener (default: the main port + 1, all interfaces) that:
//   - answers only private / link-local / CGNAT (Tailscale) source addresses;
//   - refuses everything until the device is paired: the dashboard's QR code
//     carries a 256-bit code in the URL FRAGMENT (`#pair=…`, never sent to a
//     server or logged); an inline page POSTs it to /pair, which sets an
//     HttpOnly SameSite=Lax cookie = HMAC(code), then drops the code from the
//     address bar and history;
//   - once paired: GET/HEAD only, and of the API only PHONE_API_ROUTES —
//     every other /api route (all mutations, logs, the tray/status-line feed)
//     is 403, before the main handler is ever reached.
// Config: `phoneAccess === true` + `phoneToken` (the code; secret — never in
// a payload, an export or a log line) + optional `phonePort`. Turning it off
// deletes the code (revokes every paired device); "New code" replaces it.
// config.json is re-read on every phone request, so a hand edit to
// `phoneAccess: false` shuts phones out at once (and closes the listener).
// That edit only PAUSES: the code stays, so setting it back to true by hand
// lets the same phones in (the next payload build re-opens the listener),
// while the dashboard's On makes a new code. The revoking routes re-read the
// file after writing, so a write that failed (read-only file, antivirus /
// OneDrive lock) is reported, never claimed.
// Never on the legacy ~/.pulse home (phoneLegacyHomeReason).
// Plain HTTP on a trusted LAN: the cookie is not Secure (no TLS without a
// certificate the phone would warn about) — documented in privacy-security.
const PHONE_COOKIE = 'burnglass_phone';
const PHONE_API_ROUTES = new Set(['/api/health', '/api/summary', '/api/export']);
// Edit rights (2.7.2), per phone and opt-in: the PC makes a ONE-TIME edit
// grant (POST /api/phone/pairing?edit=1, valid PHONE_EDIT_GRANT_MS, one phone),
// shown as its own QR (/pair#pair=<code>&edit=<grant>). The phone that redeems
// it gets a SECOND cookie, burnglass_phone_edit=<id>.<secret>; config keeps only
// sha256(secret) in `phoneEditors` [{id, h, at, claimedAt}] (≤ PHONE_EDITORS_MAX).
// An edit phone may POST exactly PHONE_EDIT_ROUTES (settings + update, never
// Stop, keys, integrations or phone access itself), with X-Pulse (or an alias)
// (forces a CORS preflight), still behind the view cookie. Off, New code and
// a fresh code on enable revoke every editor; /api/phone/editors/revoke one.
const PHONE_EDIT_COOKIE = 'burnglass_phone_edit';
const PHONE_EDIT_ROUTES = new Set([
  '/api/budget/set', '/api/plan/set', '/api/accounts/plan', '/api/accounts/label', '/api/accounts/forget',
  '/api/currency/set', '/api/update/check', '/api/update/install',
]);
const PHONE_EDIT_GRANT_MS = 10 * MINUTE_MS;
const PHONE_EDITORS_MAX = 8;
const PHONE_EDITOR_ID_RE = /^[0-9a-f]{8}$/;
const PHONE_EDIT = Symbol('burnglass.phoneEdit'); // set on req by phoneHandle only
const phoneEditorSeen = new Map(); // editor id -> last request (memory only)
const PHONE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;          // 32 random bytes, base64url
const PHONE_PAIR_MAX_FAILS = 10;                       // per source address…
const PHONE_PAIR_FAIL_WINDOW_MS = 10 * MINUTE_MS;      // …per 10 minutes
const PHONE_PAIR_FAIL_ADDRS = 1000;                    // addresses tracked (oldest evicted)
// Every device on the network can reach this listener, so a slow or idle
// client must not hold sockets (and their memory) open for long.
const PHONE_MAX_CONNECTIONS = 256;
const PHONE_HEADERS_TIMEOUT_MS = 10 * 1000;
const PHONE_REQUEST_TIMEOUT_MS = 15 * 1000;
const PHONE_KEEPALIVE_TIMEOUT_MS = 5 * 1000;
// At startup the phone port may still be held for a moment by the copy being
// replaced (a --stop + start, daemonize's replace, an update relaunch): retry
// the bind like the main server does before calling it a port conflict.
const PHONE_BIND_RETRY_MS = 5 * 1000;
const PHONE_BIND_RETRY_EVERY_MS = 400;
let phoneServer = null;
let phoneMainHandler = null;   // the main server's request handler (startServer)
// The port owner, set in the listen callback (cleared by /api/shutdown): only
// it may bring a listener back from a payload build (phoneForPayload) — never
// `--summary`, never a process on its way out.
let phoneOwner = false;
let phoneMainPort = 4747;
let phoneState = { status: 'off', port: null, host: null, error: null, since: null, lastSeen: null };
let phoneWaiters = [];
const phoneSockets = new Set();
const phonePairFails = new Map(); // remoteAddress -> { count, first }
let phoneMintWarned = null;       // the last "couldn't store a new code" reason logged

function phoneEnabled() { return readConfig().phoneAccess === true; }
function phoneTokenOf(cfg) {
  const t = cfg && cfg.phoneToken;
  return typeof t === 'string' && PHONE_TOKEN_RE.test(t) ? t : null;
}
function phoneToken() { return phoneTokenOf(readConfig()); }
function newPhoneToken() { return crypto.randomBytes(32).toString('base64url'); }
// A short, NON-secret fingerprint of the code (32 bits of its SHA-256): the
// dashboard compares it with the code it is showing, so a QR made stale by
// New code or off in another window is noticed. Never the code itself.
function phoneCodeId(token) {
  return token ? crypto.createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 8) : null;
}
// Pure: the phone listener's port. A configured port wins unless it is not a
// port or is the main port; else main + 1 — or main − 1 when main is 65535,
// because 65536 makes listen() THROW (ERR_SOCKET_BAD_PORT) instead of
// emitting 'error', which would crash the listen callback.
function phonePortFor(mainPort, configured) {
  const s = configured == null ? '' : String(configured).trim();
  const v = /^\d{1,5}$/.test(s) ? Number(s) : NaN;
  if (v > 0 && v < 65536 && v !== mainPort) return v;
  return mainPort < 65535 ? mainPort + 1 : mainPort - 1;
}
function phonePort(cfg) { return phonePortFor(phoneMainPort, envv('PHONE_PORT') || (cfg || readConfig()).phonePort); }
// The port to ADVERTISE: the one actually bound while a listener exists. A
// phonePort edited by hand only takes effect at the next (re)start, and a URL
// with the new port would point at nothing until then.
function phoneLivePort(cfg) { return phoneServer ? phoneState.port : phonePort(cfg); }
// Test hook: PULSE_PHONE_HOST binds somewhere narrower (127.0.0.1 keeps a
// suite from raising the Windows Firewall prompt). The product binds all
// IPv4 interfaces and filters by source address.
function phoneBindHost() { return envv('PHONE_HOST') || '0.0.0.0'; }
// Phone access is refused while the live home IS the legacy ~/.pulse (a
// failed migration, or a home pinned or linked to it): the pairing code would
// be stored there, the next migration would copy it, and nothing may ever
// scrub it from ~/.pulse afterwards — hard rule 3b allows exactly three
// compat writes there. Returns the reason, or null.
function phoneLegacyHomeReason() {
  if (!sameEntry(appHome(), legacyHomePath())) return null;
  const head = BRAND + ' is using its old Pulse data folder (' + homeLabel() + '), where phone access never stores a pairing code. ';
  if (explicitHome()) return head + 'Point NIGHTGLASS_HOME at another folder to use phone access.';
  // Only a failed (or not yet run) move is retried at the next start.
  if ((homeMigration && homeMigration.status === 'failed') || homeMigrationPending()) {
    return head + 'It becomes available once the move to ~/.burnglass succeeds (' + BRAND + ' retries it at its next start).';
  }
  // ~/.burnglass exists and IS ~/.pulse (a link or junction, either way):
  // migrateHome skips it, so no move is pending and none will ever retry.
  return BRAND + '’s data folder ~/.burnglass and the old Pulse folder ~/.pulse are the same folder here (one is a link ' +
    'to the other), and phone access never stores a pairing code in the old folder. Make ~/.burnglass a separate folder ' +
    'to use phone access.';
}
const sha256hex = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
// config.json phoneEditors → validated list (hand edits, older shapes dropped).
function phoneEditorsOf(cfg) {
  const list = cfg && Array.isArray(cfg.phoneEditors) ? cfg.phoneEditors : [];
  const out = [];
  for (const e of list.slice(0, PHONE_EDITORS_MAX * 2)) {
    if (!e || typeof e !== 'object' || !PHONE_EDITOR_ID_RE.test(e.id) || !/^[0-9a-f]{64}$/.test(e.h)) continue;
    if (typeof e.at !== 'number' || !isFinite(e.at)) continue;
    if (out.some((x) => x.id === e.id)) continue;
    out.push({ id: e.id, h: e.h, at: e.at, claimedAt: typeof e.claimedAt === 'number' && isFinite(e.claimedAt) ? e.claimedAt : null });
  }
  return out.slice(-PHONE_EDITORS_MAX);
}
// Unclaimed grants past their window are dropped (never redeemable).
function phoneEditorsLive(cfg, now) {
  return phoneEditorsOf(cfg).filter((e) => e.claimedAt || now - e.at < PHONE_EDIT_GRANT_MS);
}
// The editor a request's edit cookie proves, or null (constant-time compare).
function phoneEditorOf(req, cfg) {
  const c = phoneCookies(req)[PHONE_EDIT_COOKIE];
  const m = /^([0-9a-f]{8})\.([A-Za-z0-9_-]{43})$/.exec(c || '');
  if (!m) return null;
  const e = phoneEditorsOf(cfg).find((x) => x.id === m[1] && x.claimedAt);
  return e && phoneSafeEqual(sha256hex(m[2]), e.h) ? e : null;
}
// Save phoneEditors and check it stuck (same rule as the code routes).
function phoneSaveEditors(list) {
  const wrote = writeConfig({ phoneEditors: list.length ? list : undefined });
  const now = readConfigStrict();
  return !!(wrote && now && JSON.stringify(phoneEditorsOf(now)) === JSON.stringify(list));
}
function phoneEditorsForPayload(cfg) {
  const now = Date.now();
  const live = phoneEditorsLive(cfg, now);
  return {
    editors: live.filter((e) => e.claimedAt).map((e) => ({ id: e.id, pairedAt: e.claimedAt, lastSeen: phoneEditorSeen.get(e.id) || null })),
    editPending: (() => { const p = live.find((e) => !e.claimedAt); return p ? { id: p.id, expiresAt: p.at + PHONE_EDIT_GRANT_MS } : null; })(),
  };
}
function phoneCookieValue(token) {
  return crypto.createHmac('sha256', token).update('burnglass-phone-cookie-v1').digest('base64url');
}
// Constant-time string compare (digest both first, so lengths always match).
function phoneSafeEqual(a, b) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}
// Private, loopback, link-local and CGNAT (100.64/10 — Tailscale) sources.
function phonePrivateAddress(ra) {
  let a = String(ra || '').toLowerCase();
  if (a.startsWith('::ffff:') && a.includes('.')) a = a.slice(7);
  if (net.isIPv4(a)) {
    const [p, q] = a.split('.').map(Number);
    return p === 10 || p === 127 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) ||
      (p === 169 && q === 254) || (p === 100 && q >= 64 && q <= 127);
  }
  if (net.isIPv6(a)) {
    if (a === '::1') return true;
    const first = parseInt(a.split(':')[0] || '0', 16);
    return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00;
  }
  return false;
}
// The addresses a phone can open, best first: home-router ranges, then
// Tailscale, virtual adapters (WSL / Hyper-V / Docker / VMs) last.
function phoneAddresses() {
  const bind = phoneBindHost();
  if (bind !== '0.0.0.0') return [{ address: bind, iface: 'configured' }];
  const out = [];
  let ifs = {};
  try { ifs = os.networkInterfaces() || {}; } catch (_) {}
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (!a || a.internal || !(a.family === 'IPv4' || a.family === 4)) continue;
      if (!phonePrivateAddress(a.address) || /^(127|169\.254)\./.test(a.address)) continue;
      const virt = /vEthernet|WSL|Hyper-?V|VirtualBox|VMware|docker|vbox|virbr|^br-|veth|Loopback/i.test(name) ? 10 : 0;
      const r = a.address.startsWith('192.168.') ? 0 : a.address.startsWith('10.') ? 1
        : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address) ? 3 : 2;
      out.push({ address: a.address, iface: name, rank: virt + r });
    }
  }
  out.sort((x, y) => x.rank - y.rank);
  return out.slice(0, 8).map(({ address, iface }) => ({ address, iface }));
}
function phoneUrl(address, port) { return 'http://' + address + ':' + port + '/'; }
// Turned off in config.json by hand while the listener runs: whatever notices
// first (a payload build, a phone request) closes it. The dashboard's own
// toggle closes it directly, so this only ever logs for a hand edit.
function phoneStopBecauseOff() {
  if (!phoneServer || phoneEnabled()) return;
  console.log('[nightglass] phone access: turned off in config.json — closing the listener');
  stopPhoneServer();
}
function phoneForPayload() {
  const cfg = readConfig();
  const legacy = phoneLegacyHomeReason();
  if (legacy) {
    return { supported: false, reason: legacy, enabled: false, status: 'off', port: phonePort(cfg), error: null,
      lastSeen: null, codeId: null, addresses: [] };
  }
  const enabled = cfg.phoneAccess === true;
  if (!enabled && phoneServer) phoneStopBecauseOff();
  // On in the file, no listener and no error to show: it was closed because
  // config.json read as off — a hand edit since undone (or a hand edit to
  // true), or a moment the file couldn't be read (a save in progress, an
  // antivirus lock). Without this the row said "Starting…" forever over a
  // URL nothing listened on. A failed start is status error and waits for
  // Retry / Pair instead of re-binding on every poll.
  if (enabled && !phoneServer && phoneState.status === 'off' && phoneOwner) startPhoneServer();
  const port = phoneLivePort(cfg);
  return {
    supported: true,
    enabled,
    status: enabled ? phoneState.status : 'off',
    port,
    error: enabled ? phoneState.error : null,
    lastSeen: phoneState.lastSeen,
    codeId: enabled ? phoneCodeId(phoneTokenOf(cfg)) : null,
    addresses: enabled ? phoneAddresses().map((a) => ({ address: a.address, iface: a.iface, url: phoneUrl(a.address, port) })) : [],
    // Additive (2.7.2): phones allowed to change settings (ids only — never a
    // secret or hash) and an edit QR waiting to be scanned.
    ...(enabled ? phoneEditorsForPayload(cfg) : { editors: [], editPending: null }),
  };
}
// Main server only (POST, allowMutation): the code + one pairing URL per address.
function phonePairingInfo(grant) {
  const t = phoneToken();
  if (!t) return null;
  const port = phoneLivePort();
  // An edit grant pairs through /pair (served to paired phones too, so a phone
  // already paired view-only can be given edit rights).
  const frag = grant ? 'pair#pair=' + t + '&edit=' + grant.secret : '#pair=' + t;
  const out = { code: t, codeId: phoneCodeId(t),
    urls: phoneAddresses().map((a) => ({ address: a.address, url: phoneUrl(a.address, port) + frag })) };
  if (grant) out.edit = { id: grant.id, secret: grant.secret, expiresAt: grant.at + PHONE_EDIT_GRANT_MS };
  return out;
}
function phoneCookies(req) {
  const out = Object.create(null);
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
function phonePaired(req, token) {
  const c = phoneCookies(req)[PHONE_COOKIE];
  return !!(token && c && phoneSafeEqual(c, phoneCookieValue(token)));
}
// The only page an unpaired device ever gets: inline, no assets, no data.
const PHONE_PAIR_STYLE = 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0f;color:#ededf2;' +
  'font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}main{max-width:22rem;padding:1.5rem}' +
  'h1{font-size:1.25rem;margin:0 0 .5rem;color:#8f7dff}p{margin:0;color:#a7a7b6}'; // Observatory --bg/--text/--accent/--text-2
// Runs at load AND on hashchange: following the pairing link while this page
// is already open changes only the fragment, which does not reload the page.
// Success lands on /?paired=1: a browser that refused the cookie (blocked
// cookies, some private modes) comes straight back here, and the marker lets
// this page say why instead of asking for a scan that would fail the same way.
const PHONE_PAIR_SCRIPT = '(function(){var msg=document.getElementById("msg");function run(){' +
  'var m=/(?:^|[#&])pair=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash||"");if(!m)return;' +
  'var g=/(?:^|[#&])edit=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash||"");' +
  'msg.textContent="Pairing this device\\u2026";' +
  'try{history.replaceState(null,"",location.pathname)}catch(e){}' +
  'fetch("/pair",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","X-Nightglass":"1"},' +
  'body:JSON.stringify(g?{code:m[1],edit:g[1]}:{code:m[1]})}).then(function(r){if(r.ok){location.replace("/?paired=1");return}' +
  'msg.textContent=r.status===429?"Too many tries. Wait a few minutes, then scan the code again.":' +
  '"That code no longer works. On your PC, open ' + BRAND + ', go to System, Phone access, and scan the new code."})' +
  '.catch(function(){msg.textContent="Could not reach ' + BRAND + ' on your PC. Check that this device is on the same Wi-Fi."})}' +
  'run();window.addEventListener("hashchange",run)})();';
const cspHash = (s) => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'";
const PHONE_PAIR_CSP = "default-src 'none'; script-src " + cspHash(PHONE_PAIR_SCRIPT) + '; style-src ' + cspHash(PHONE_PAIR_STYLE) +
  "; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
function phonePairPage(res, query) {
  let cookieLost = false;
  try { cookieLost = new URLSearchParams(query || '').get('paired') === '1'; } catch (_) {}
  const text = cookieLost
    ? 'This browser didn’t keep the pairing. Allow cookies for this address, then scan the code again.'
    : 'This device isn’t paired yet. On your PC, open ' + BRAND + ', go to System, Phone access, and scan the code with this device.';
  res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': PHONE_PAIR_CSP });
  res.end('<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">' +
    '<title>' + BRAND + ' — pair this device</title><style>' + PHONE_PAIR_STYLE + '</style></head><body><main>' +
    '<h1>' + BRAND + '</h1><p id="msg">' + text + '</p></main><script>' + PHONE_PAIR_SCRIPT + '</script></body></html>');
}
function phoneJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function phonePair(req, res, ra) {
  const now = Date.now();
  let f = phonePairFails.get(ra);
  if (f && now - f.first > PHONE_PAIR_FAIL_WINDOW_MS) { phonePairFails.delete(ra); f = null; }
  if (f && f.count >= PHONE_PAIR_MAX_FAILS) { phoneJson(res, 429, { ok: false, error: 'too many tries' }); return; }
  // The custom header forces a CORS preflight on any cross-origin attempt.
  if (!markedRequest(req)) { phoneJson(res, 403, { ok: false, error: 'forbidden' }); return; }
  // Count the attempt BEFORE reading the body: counting after it let any
  // number of attempts whose bodies arrive slowly all be checked past the
  // limit. A right code clears the count.
  if (!f) {
    // Bounded by evicting the OLDEST addresses (a Map iterates in insertion
    // order) — clearing the whole map also reset an address being throttled.
    while (phonePairFails.size >= PHONE_PAIR_FAIL_ADDRS) phonePairFails.delete(phonePairFails.keys().next().value);
    f = { count: 0, first: now };
    phonePairFails.set(ra, f);
  }
  const nth = ++f.count;
  readJsonBody(req, 1024, (err, body) => {
    const cfg = readConfig();
    const t = cfg.phoneAccess === true ? phoneTokenOf(cfg) : null;
    const code = body && typeof body.code === 'string' ? body.code : '';
    if (!err && t && PHONE_TOKEN_RE.test(code) && phoneSafeEqual(code, t)) {
      phonePairFails.delete(ra);
      const now = Date.now();
      phoneState.lastSeen = now;
      const cookies = [PHONE_COOKIE + '=' + phoneCookieValue(t) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000'];
      // Optional one-time edit grant: redeemed by the FIRST phone only.
      let edit = false;
      const g = body && typeof body.edit === 'string' && PHONE_TOKEN_RE.test(body.edit) ? body.edit : null;
      if (g) {
        const list = phoneEditorsLive(cfg, now);
        const hit = list.find((e) => !e.claimedAt && phoneSafeEqual(sha256hex(g), e.h));
        if (hit) {
          hit.claimedAt = now;
          if (phoneSaveEditors(list)) {
            edit = true;
            cookies.push(PHONE_EDIT_COOKIE + '=' + hit.id + '.' + g + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000');
            phoneEditorSeen.set(hit.id, now);
          } else console.warn('[nightglass] phone access: couldn’t save config.json (' + (configWriteError || configReadError || 'unknown error') + '): the phone was paired view-only');
        } else console.warn('[nightglass] phone access: an edit code that was used, expired or replaced — paired view-only');
      }
      console.log('[nightglass] phone access: a device paired' + (edit ? ' with edit rights' : '') + ' (' + ra.replace(/^::ffff:/, '') + ')');
      res.writeHead(204, { 'Cache-Control': 'no-store', 'Set-Cookie': cookies });
      res.end();
      return;
    }
    if (nth === 1) console.warn('[nightglass] phone access: a pairing attempt with a wrong or old code (' + ra.replace(/^::ffff:/, '') + ')');
    phoneJson(res, 401, { ok: false, error: 'not paired' });
  });
}
function phoneHandle(req, res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const ra = req.socket.remoteAddress || '';
    if (!phonePrivateAddress(ra)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(BRAND + ' phone access only answers devices on your home network.\n');
      return;
    }
    let route = '/', query = '';
    try { const u = url.parse(req.url); route = u.pathname || '/'; query = u.query || ''; } catch (_) {}
    const cfg = readConfig();
    // Off in config.json (a hand edit; the toggle closes the listener itself):
    // nothing is served, not even to a paired phone, and the listener closes
    // once this answer is out. 401 on the API, as for a revoked pairing — the
    // phone's dashboard reloads on it.
    if (cfg.phoneAccess !== true) {
      res.setHeader('Connection', 'close');
      res.once('close', phoneStopBecauseOff);
      if (route.startsWith('/api/') || route === '/pair') phoneJson(res, route === '/pair' ? 403 : 401, { ok: false, error: 'phone access is off' });
      else {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(BRAND + ' phone access is turned off on this PC.\n');
      }
      return;
    }
    if (route === '/pair') {
      // GET: the pairing page even for a paired phone — an edit QR points here.
      if (req.method === 'GET' || req.method === 'HEAD') { phonePairPage(res, query); return; }
      if (req.method !== 'POST') { phoneJson(res, 405, { ok: false, error: 'method not allowed' }); return; }
      phonePair(req, res, ra);
      return;
    }
    if (!phonePaired(req, phoneTokenOf(cfg))) {
      if (!route.startsWith('/api/') && (req.method === 'GET' || req.method === 'HEAD')) phonePairPage(res, query);
      else phoneJson(res, 401, { ok: false, error: 'not paired' });
      return;
    }
    phoneState.lastSeen = Date.now();
    const editor = phoneEditorOf(req, cfg);
    if (editor) phoneEditorSeen.set(editor.id, Date.now());
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const marked = markedRequest(req);
      if (editor && req.method === 'POST' && marked && PHONE_EDIT_ROUTES.has(route)) {
        if (!phoneMainHandler) { phoneJson(res, 503, { ok: false, error: 'starting' }); return; }
        req[PHONE_EDIT] = editor.id; // allowMutation honours it (this route only)
        phoneMainHandler(req, res, { phone: true, phoneEdit: true });
        return;
      }
      phoneJson(res, 403, { ok: false, error: editor ? 'not from a phone: change this on the PC' : 'view only: change settings on the PC' });
      return;
    }
    if (route.startsWith('/api/') && !PHONE_API_ROUTES.has(route)) {
      phoneJson(res, 403, { ok: false, error: 'view only: change settings on the PC' });
      return;
    }
    if (!phoneMainHandler) { phoneJson(res, 503, { ok: false, error: 'starting' }); return; }
    phoneMainHandler(req, res, { phone: true, phoneEdit: !!editor });
  } catch (err) {
    console.error('[nightglass] phone access request error:', err && err.message ? err.message : err);
    try { phoneJson(res, 500, { ok: false, error: 'internal error' }); } catch (_) {}
  }
}
function phoneSettle() {
  const w = phoneWaiters;
  phoneWaiters = [];
  for (const cb of w) { try { cb(); } catch (_) {} }
}
// phoneAccess on but no usable code (a hand-edited config.json): nothing could
// ever pair and the dashboard would have no QR to show, so the port owner
// makes one, exactly as the toggle would. Returns null, or why the new code
// couldn't be stored.
function phoneMintToken() {
  const t = newPhoneToken();
  writeConfig({ phoneToken: t });
  if (phoneToken() === t) {
    phoneMintWarned = null;
    console.log('[nightglass] phone access: config.json had phone access on but no valid pairing code — made a new one');
    return null;
  }
  const why = 'couldn’t save config.json (' + (configWriteError || 'unknown error') + '): phone access is on but has no ' +
    'pairing code, so no phone can pair. Check that the file isn’t read-only or locked, then turn phone access on again';
  if (phoneMintWarned !== why) { phoneMintWarned = why; console.warn('[nightglass] phone access: ' + why); }
  return why;
}
// opts.retryUntil (the listen callback only): an EADDRINUSE before then is
// retried every PHONE_BIND_RETRY_EVERY_MS with status 'starting' — the copy
// this one replaces may still hold the phone port for up to a second.
function startPhoneServer(cb, opts) {
  if (phoneLegacyHomeReason() || !phoneEnabled()) {
    if (phoneServer) return stopPhoneServer(cb); // off by now: a listener from before closes
    phoneState = Object.assign({}, phoneState, { status: 'off', error: null });
    if (cb) phoneWaiters.push(cb);
    return phoneSettle();
  }
  if (!phoneToken()) {
    const why = phoneMintToken();
    if (why) {
      // No code and none storable: a running listener could only refuse
      // everyone, so it closes, and the dashboard shows why.
      const fail = () => {
        phoneState = Object.assign({}, phoneState, { status: 'error', error: why });
        if (cb) phoneWaiters.push(cb);
        phoneSettle();
      };
      return phoneServer ? stopPhoneServer(fail) : fail();
    }
  }
  // phonePort edited (by hand) since this listener started: move to it, so
  // the advertised port and the bound one never disagree for long. Paired
  // phones stay paired (the cookie is per host, not per port).
  if (phoneServer && phoneState.port !== phonePort()) {
    console.log('[nightglass] phone access: moving the listener from port ' + phoneState.port + ' to ' + phonePort());
    return stopPhoneServer(() => startPhoneServer(cb), { keepLastSeen: true });
  }
  if (cb) phoneWaiters.push(cb);
  if (phoneServer) {
    if (phoneState.status !== 'starting') phoneSettle(); // listening: nothing to do
    return;                                             // starting: settled by listen/error
  }
  const port = phonePort();
  const host = phoneBindHost();
  // Node enforces headersTimeout / requestTimeout only on its connection
  // check, every 30 s by default and fixed at construction — so the check
  // interval is the one setting that must go in here.
  const srv = http.createServer({ connectionsCheckingInterval: 2000 }, phoneHandle);
  srv.maxConnections = PHONE_MAX_CONNECTIONS;
  srv.headersTimeout = PHONE_HEADERS_TIMEOUT_MS;
  srv.requestTimeout = PHONE_REQUEST_TIMEOUT_MS;
  srv.keepAliveTimeout = PHONE_KEEPALIVE_TIMEOUT_MS;
  phoneServer = srv;
  phoneState = Object.assign({}, phoneState, { status: 'starting', port, host, error: null, since: Date.now() });
  srv.on('connection', (s) => {
    if (phoneServer !== srv) { s.destroy(); return; }
    phoneSockets.add(s);
    s.on('close', () => phoneSockets.delete(s));
  });
  const retryUntil = (opts && opts.retryUntil) || 0;
  // One path for an async 'error' and a synchronous throw from listen().
  const fail = (err) => {
    const code = (err && err.code) || (err && err.message) || 'error';
    if (code === 'EADDRINUSE' && phoneServer === srv && Date.now() < retryUntil) {
      // Same server object, as the main server's retry: listen()'s callback
      // is a once('listening') that is still registered.
      setTimeout(() => {
        if (phoneServer !== srv) return; // turned off or replaced meanwhile
        try { srv.listen(port, host); } catch (e) { fail(e); }
      }, PHONE_BIND_RETRY_EVERY_MS);
      return;
    }
    try { srv.close(); } catch (_) {}
    if (phoneServer !== srv) return; // stopped or replaced meanwhile: not this listener's state to set
    phoneServer = null;
    phoneState = Object.assign({}, phoneState, {
      status: 'error',
      error: code === 'EADDRINUSE'
        ? 'port ' + port + ' is already in use (set "phonePort" in config.json to another port)'
        : 'could not listen on port ' + port + ' (' + code + ')',
    });
    console.warn('[nightglass] phone access: ' + phoneState.error);
    phoneSettle();
  };
  srv.on('error', fail);
  try {
    srv.listen(port, host, () => {
      // Turned off (or moved) while the bind was in flight: Node 18/20 still
      // completes a listen() that close() raced, which would bring back a
      // listener nobody wants.
      if (phoneServer !== srv) { try { srv.close(); } catch (_) {} return; }
      phoneState = Object.assign({}, phoneState, { status: 'listening', port, host, error: null, since: Date.now() });
      console.log('[nightglass] phone access: listening on ' + host + ':' + port +
        ' — paired devices on your network can view the dashboard');
      phoneSettle();
    });
  } catch (e) { fail(e); }
}
// opts.keepLastSeen: a move to another port keeps "phone seen …" (the phones
// are still paired). Off and New code clear it — those phones are unpaired.
// opts.error: stopped although config.json still says on (an off that
// couldn't be saved): status error at once, never a moment of 'off', which
// phoneForPayload would take as "bring the listener back".
function stopPhoneServer(cb, opts) {
  const srv = phoneServer;
  phoneServer = null;
  const error = (opts && opts.error) || null;
  phoneState = Object.assign({}, phoneState, { status: error ? 'error' : 'off', error,
    lastSeen: opts && opts.keepLastSeen ? phoneState.lastSeen : null });
  phoneSettle(); // anything waiting on a start that is now moot
  if (!srv) { if (cb) cb(); return; }
  let done = false;
  const fin = () => { if (!done) { done = true; if (cb) cb(); } };
  try { srv.close(fin); } catch (_) { fin(); }
  for (const s of phoneSockets) { try { s.destroy(); } catch (_) {} }
  phoneSockets.clear();
  setTimeout(fin, 2000).unref();
}

function startServer(port, host, opts) {
  phoneMainPort = port;
  const boundLoopback = LOOPBACK_HOSTS.has(host);
  // ctx.phone: the request came through the paired phone listener (PHONE
  // ACCESS), which has already checked the source address, the pairing
  // cookie, the method (GET/HEAD only) and the route allowlist. It skips only
  // the loopback Host check below — its Host is the PC's LAN address by
  // design, and the pairing cookie is what stands in for that guard.
  const handleRequest = (req, res, ctx) => {
    // url.parse THROWS on some request targets the HTTP parser lets through
    // (an absolute-form "GET http://[::1/api" → ERR_INVALID_URL). Outside a
    // try that is an exception in the request listener, which ends the whole
    // process — any local program could stop Nightglass with one line.
    let parsed;
    try { parsed = url.parse(req.url); } catch (_) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'bad request' }));
      return;
    }
    const route = parsed.pathname || '/';
    const viaPhone = !!(ctx && ctx.phone);

    try {
      // Every API route — including plain reads — refuses foreign Host
      // headers on a loopback bind (DNS-rebinding guard). Mutations add
      // stricter checks on top (allowMutation).
      if (route.startsWith('/api/') && !viaPhone && !allowRead(req, res, boundLoopback)) return;
      if (route === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        // brand is additive (old trays / strips / --stop parse ok + version).
        res.end(JSON.stringify({ ok: true, version: PULSE_VERSION, pid: process.pid, brand: BRAND }));
        return;
      }
      if (route === '/api/summary') {
        const t0 = Date.now();
        // ?sources=cli,codex — scope the whole payload to those sources.
        let sourceFilter = null;
        const rawSources = new URLSearchParams(parsed.query || '').get('sources');
        if (rawSources) {
          const names = rawSources.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
          if (names.length) sourceFilter = new Set(names);
        }
        const payload = buildSummary(sourceFilter);
        console.log(`[nightglass] /api/summary built in ${payload.buildMs}ms`);
        // charset matters: PowerShell 5.1 consumers (the tray) decode JSON as
        // Latin-1 without it, mojibaking "·" in meter labels.
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        // access (additive): who is looking. A paired phone gets a view-only
        // dashboard; the web app hides every control that would POST. Added on
        // a shallow copy — the payload object itself may be the memoized one.
        // The one-time rename notice is never shown on a phone.
        res.end(JSON.stringify(Object.assign({}, payload,
          viaPhone ? { rename: null } : null,
          { access: viaPhone
            ? (ctx.phoneEdit ? { mode: 'phone', readOnly: false, edit: true, allow: Array.from(PHONE_EDIT_ROUTES) } : { mode: 'phone', readOnly: true })
            : { mode: 'local', readOnly: false } })));
        return;
      }
      if (route === '/api/statusline') {
        // Slim, memoized feed for `pulse --statusline` (see STATUSLINE FEED).
        // A tray's poll doubles as its heartbeat (?from=tray, additive).
        noteTrayPoll(req, parsed.query);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(statuslineData()));
        return;
      }
      if (route === '/api/export') {
        // Download the dashboard's aggregations. Read-only: covered by the
        // allowRead DNS-rebinding guard above like every /api route. Accepts
        // the same ?sources= scoping as /api/summary so a download matches
        // exactly what the dashboard shows.
        const q = new URLSearchParams(parsed.query || '');
        let sourceFilter = null;
        const rawSources = q.get('sources');
        if (rawSources) {
          const names = rawSources.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
          if (names.length) sourceFilter = new Set(names);
        }
        const payload = buildSummary(sourceFilter);
        const stamp = localDateStr(Date.now()).replace(/-/g, '');
        if (q.get('format') === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + BRAND_SLUG + '-export-' + stamp + '.json"',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(payload, null, 2));
          return;
        }
        const periodKey = q.get('period') || '';
        // No / unknown period → Last 30 days (the default since exports began;
        // the list no longer starts with it).
        const list = payload.periods || [];
        const period = list.find((p) => p.key === periodKey) || list.find((p) => p.key === 'last30') || list[0];
        const data = q.get('data') || 'daily';
        if (!period) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'no data to export yet' }));
          return;
        }
        const csv = exportCsv(payload, period, data);
        if (!csv) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unknown data set "' + data + '" — use daily|models|sources|projects|sessions' }));
          return;
        }
        // Sessions is the whole-session recent list, not period-scoped — its
        // filename must not imply a period.
        const fname = data === 'sessions'
          ? BRAND_SLUG + '-sessions-' + stamp + '.csv'
          : BRAND_SLUG + '-' + data + '-' + period.key + '-' + stamp + '.csv';
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + fname + '"',
          'Cache-Control': 'no-store',
        });
        res.end(String.fromCharCode(0xFEFF) + csv); // UTF-8 BOM so Excel opens the file correctly
        return;
      }
      if (route === '/api/logs') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ lines: logRing }));
        return;
      }
      if (route === '/api/shutdown') {
        if (!allowMutation(req, res)) return;
        console.log('[nightglass] stop requested — shutting down');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, stopping: true }));
        setTimeout(() => {
          // The phone listener first: server.close() waits for open
          // connections (up to the 1 s fallback below), and a replacement
          // started as soon as the MAIN port frees — daemonize's replace,
          // `--stop` then start — must find the phone port free too. Not the
          // owner any more, so no payload built meanwhile brings it back.
          phoneOwner = false;
          anthropicApiOwner = false;
          renewState.stopped = true; // no Claude login renewal starts while this copy exits
          renewAbort(null);
          stopPhoneServer();
          try { server.close(() => process.exit(0)); } catch (_) {}
          setTimeout(() => process.exit(0), 1000);
        }, 200);
        return;
      }
      if (route === '/api/meters/enable' || route === '/api/meters/disable') {
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        // One dashboard gesture covers both providers — the button copy names
        // both endpoints. Pre-1.6.0 configs with accountMeters alone never
        // gain the ChatGPT call until the user re-toggles here.
        writeConfig({ accountMeters: on, codexAccountUsage: on });
        console.log('[nightglass] account meters ' + (on ? 'enabled' : 'disabled') + ' from the dashboard');
        clearMetersLoginLatch(); // off, or a deliberate fresh start
        clearCodexLoginLatches();
        renewReset(); // every login may be tried again
        if (!on) {
          renewAbort('idle'); // a running login renewal stops with the meters
          metersState.status = 'off';
          metersState.buckets = [];
          metersState.error = null;
          metersState.fetchedAt = null;
          metersState.lastGoodAt = null;
          metersState.noFiveHour = false;
          removeMetersCache(); // consent withdrawn: the saved reading goes too
          // ...and every Claude account's saved reading (labels stay).
          for (const k of Object.keys(accountsState.accounts)) {
            if (accountsState.accounts[k].meters) { delete accountsState.accounts[k].meters; accountsState.dirty = true; }
          }
          persistAccounts(true);
          codexUsageState.status = 'off';
          codexUsageState.stats = null;
          codexUsageState.error = null;
          codexUsageState.fetchedAt = null;
          resetCodexLimits(true); // the account's plan-limit reading goes too
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, meters: { enabled: false } }));
          return;
        }
        // Fresh credential lookup + immediate attempt on every enable.
        credCache = { at: 0, cred: null };
        meters429Streak = 0;
        metersState.nextAttemptAt = 0;
        clearClaudeAccountBackoff();
        persistMetersCache(); // drop a saved backoff — this attempt is deliberate
        codexUsage429Streak = 0;
        codexUsageState.nextAttemptAt = 0;
        refreshCodexUsage(); // async; the summary poll picks it up
        resetCodexLimits(false);
        refreshCodexLimits();
        // Respond after the first fetch so the card can render immediately.
        refreshAccountMeters(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, meters: metersForPayload() }));
        }, 'enable');
        return;
      }
      if (route === '/api/meters/renew/enable' || route === '/api/meters/renew/disable') {
        // Opt-in (3.0.1): let Nightglass ask Claude Code to renew its own
        // login when the account meters find it rejected. Not a phone-edit
        // route: it starts a program on this PC.
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        if (!writeConfig({ claudeLoginRenew: on }) || claudeRenewEnabled() !== on) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'couldn’t save config.json' + (configWriteError ? ' (' + configWriteError + ')' : '') }));
          return;
        }
        console.log('[nightglass] Claude login renewal ' + (on ? 'enabled' : 'disabled') + ' from the dashboard');
        renewReset();
        if (!on) renewAbort('idle');
        else {
          if (!renewState.running) renewSet('idle', { method: null, error: null });
          // Already rejected right now: renew at once (an fs.stat first — a
          // login refreshed meanwhile releases the latch instead).
          if (metersEnabled() && metersLoginLatched(Date.now())) maybeRenewClaudeLogin('enable');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, renew: claudeRenewForPayload() }));
        return;
      }
      if (route === '/api/meters/recheck') {
        if (!allowMutation(req, res)) return;
        // "Recheck now" from the connect card: force a fresh credential lookup +
        // immediate attempt (e.g. the user just logged into Claude Code) so
        // meters light up without restarting or waiting for the poll cadence.
        if (!metersEnabled()) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, meters: metersForPayload() }));
          return;
        }
        credCache = { at: 0, cred: null };
        meters429Streak = 0;
        metersState.nextAttemptAt = 0;
        clearMetersLoginLatch(); // the user asked: one deliberate attempt
        renewReset(); // and a login renewal may run again for it
        clearCodexLoginLatches();
        clearClaudeAccountBackoff();
        // Forced: the saved backoff (restored across a restart or live) is
        // cleared too, so a restart after this doesn't resurrect it.
        persistMetersCache();
        codexUsage429Streak = 0;
        codexUsageState.nextAttemptAt = 0;
        refreshCodexUsage();
        resetCodexLimits(false);
        refreshCodexLimits();
        refreshAccountMeters(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, meters: metersForPayload() }));
        }, 'recheck');
        return;
      }
      if (route === '/api/meters/observe') {
        // Claude Code's own 5-hour / weekly readings, forwarded by the
        // Nightglass status line (--statusline) from its stdin. Loopback +
        // X-Pulse like every mutation; tiny JSON body; never triggers a fetch.
        if (!allowMutation(req, res)) return;
        readJsonBody(req, 4096, (err, body) => {
          let accepted = 0;
          pollClaudeAccount(false);
          // A Nightglass status line is in use (any session, any reading): the
          // rate-limit hints never blame "another" status line then.
          if (!err && body && typeof body === 'object' && !Array.isArray(body)) meterObsPostAt = Date.now();
          if (!err && body && typeof body === 'object' && metersEnabled() && !meterObsFromOldLogin(body, Date.now())) {
            const now = Date.now();
            // Additive optional {sid, api}: new reading vs redraw (see the
            // status-line observations section). The body stays tiny.
            const kind = meterObservationKind(body);
            for (const key of ['five_hour', 'seven_day']) {
              if (noteMeterObservation(key, body[key], now, kind)) accepted++;
            }
            if (accepted) {
              const merged = mergeMeterObservations(metersState.buckets || [], now, metersState.lastGoodAt)
                .filter((b) => b.source === 'statusline');
              recordMeterSamples(merged);
            }
          }
          res.writeHead(err ? 400 : 200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(err ? { ok: false, error: 'bad body' } : { ok: true, accepted }));
        });
        return;
      }
      if (route === '/api/accounts/plan') {
        // Per-account plan (2.7.1): JSON {key, amount?, currency?, desktop?}.
        // amount ≤ 0 / null clears the cost; absent leaves it. desktop: true
        // makes this the account Claude Desktop signs in with (only one can
        // be), false clears it if it was this one. Answers with planValue +
        // accounts so the card redraws without a second round trip.
        if (!allowMutation(req, res)) return;
        readJsonBody(req, 2048, (err, body) => {
          const send = (code, obj) => {
            res.writeHead(code, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(obj));
          };
          if (err || !body || typeof body !== 'object') return send(400, { ok: false, error: 'bad body' });
          loadAccountsIfNeeded();
          const key = body.key;
          const r = typeof key === 'string' && ACCOUNT_KEY_RE.test(key) ? accountsState.accounts[key] : null;
          if (!r) return send(400, { ok: false, error: 'unknown account' });
          if (body.desktop != null && typeof body.desktop !== 'boolean') return send(400, { ok: false, error: 'desktop must be true or false' });
          let patch = null;
          if (body.amount !== undefined) {
            const amount = body.amount == null || body.amount === '' ? 0 : Number(body.amount);
            if (!isFinite(amount)) return send(400, { ok: false, error: 'amount must be a number' });
            const clearing = !(amount > 0);
            if (!clearing && (amount < PLAN_COST_MIN || amount > PLAN_COST_MAX)) {
              return send(400, { ok: false, error: 'amount must be between ' + PLAN_COST_MIN + ' and ' + PLAN_COST_MAX });
            }
            const code = body.currency == null || body.currency === '' ? 'USD' : currencyCode(String(body.currency));
            if (!code) return send(400, { ok: false, error: 'bad currency code' });
            const pp = amountPatch(clearing ? null : amount, code, 'planCost', 'planCurrency', 'planAmount');
            if (pp.error) return send(400, { ok: false, error: pp.error });
            patch = pp.patch;
          }
          if (patch) {
            for (const fld of Object.keys(patch)) { if (patch[fld] == null) delete r[fld]; else r[fld] = patch[fld]; }
          }
          if (body.desktop === true) accountsState.desktopAccount = key;
          else if (body.desktop === false && accountsState.desktopAccount === key) accountsState.desktopAccount = null;
          accountsState.dirty = true;
          persistAccounts(true);
          summaryMemo.at = 0;
          console.log('[nightglass] account plan ' + (patch ? (r.planCost ? 'set' : 'cleared') : 'unchanged')
            + (body.desktop != null ? ', Claude Desktop ' + (accountsState.desktopAccount === key ? 'on' : 'off') : '') + ' from the dashboard');
          let planValue = null;
          try { planValue = buildSummary(null).planValue; } catch (_) { /* the next poll brings it */ }
          send(200, { ok: true, planValue, accounts: claudeAccountsForPayload() });
        });
        return;
      }
      if (route === '/api/accounts/label' || route === '/api/accounts/forget') {
        // Claude accounts (2.7): a user label for an account, or forget its
        // saved reading + label + display fields. The timeline (what the spend
        // split is built from) is kept — forgetting is not rewriting history.
        if (!allowMutation(req, res)) return;
        readJsonBody(req, 2048, (err, body) => {
          const send = (code, obj) => {
            res.writeHead(code, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(obj));
          };
          if (err || !body || typeof body !== 'object') return send(400, { ok: false, error: 'bad body' });
          loadAccountsIfNeeded();
          const key = body.key;
          const r = typeof key === 'string' && ACCOUNT_KEY_RE.test(key) ? accountsState.accounts[key] : null;
          if (!r) return send(400, { ok: false, error: 'unknown account' });
          if (route.endsWith('/label')) {
            if (body.label != null && typeof body.label !== 'string') return send(400, { ok: false, error: 'label must be text' });
            const label = cleanAccountLabel(body.label || '');
            if (label) r.label = label; else delete r.label;
          } else {
            for (const fld of ['label', 'meters', 'name', 'email', 'org', 'plan', 'planSrc', 'planCost', 'planCurrency', 'planAmount']) delete r[fld];
            if (accountsState.desktopAccount === key) accountsState.desktopAccount = null;
            // The signed-in account's display fields come back with the next
            // look at Claude Code's config; let that happen at once.
            accountsState.identSig = null;
          }
          accountsState.dirty = true;
          persistAccounts(true);
          summaryMemo.at = 0;
          send(200, { ok: true, accounts: claudeAccountsForPayload() });
        });
        return;
      }
      if (route === '/api/discord/enable' || route === '/api/discord/disable') {
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        writeConfig({ discordPresence: on });
        console.log('[nightglass] discord presence ' + (on ? 'enabled' : 'disabled') + ' from the dashboard');
        if (!on) {
          discordSetActivity(null); // clear the presence before dropping the socket
          discordDisconnect();
          discordState.status = 'off';
          discordState.error = null;
        } else {
          discordNextAttemptAt = 0;
          discordState.error = null;
          discordTick(); // connect + publish now, not on the next 15s tick
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, discord: discordForPayload() }));
        return;
      }
      if (route === '/api/discord/images') {
        if (!allowMutation(req, res)) return;
        // JSON body {claude?, claudeWorking?, claudeThinking?, claudeWaiting?,
        // codex?, idle?}: only the slots present change;
        // an empty value restores the built-in art key. All-or-nothing — one
        // bad value rejects the whole request and nothing is written.
        readJsonBody(req, 4096, (bodyErr, body) => {
          const fail = (msg) => {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: msg }));
          };
          if (bodyErr) return fail(bodyErr.message);
          const patch = {};
          for (const [slot, key] of Object.entries(DISCORD_IMAGE_SLOTS)) {
            if (!Object.prototype.hasOwnProperty.call(body, slot)) continue;
            const r = validDiscordImage(body[slot]);
            if (r.error) return fail(slot + ' image ' + r.error);
            patch[key] = r.value;
          }
          if (!Object.keys(patch).length) return fail('no image slots given (' + Object.keys(DISCORD_IMAGE_SLOTS).join(', ') + ')');
          writeConfig(patch);
          console.log('[nightglass] discord images updated from the dashboard (' +
            Object.keys(patch).map((k) => k + '=' + (patch[k] ? 'set' : 'default')).join(', ') + ')');
          // Publish now rather than on the next 15s tick.
          discordLastActivity = '';
          if (discordEnabled()) discordTick();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, discord: discordForPayload() }));
        });
        return;
      }
      if (route === '/api/discord/festive') {
        // Holiday art (v3.0.3): JSON {enabled: boolean} → config discordFestive
        // (true = seasonal, false = never; absent = seasonal). Loopback only —
        // NOT one of PHONE_EDIT_ROUTES. The write is VERIFIED by re-reading
        // config.json, so a locked file can't claim a setting that didn't stick.
        if (!allowMutation(req, res)) return;
        readJsonBody(req, 1024, (bodyErr, body) => {
          const reply = (code, obj) => {
            res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(obj));
          };
          if (bodyErr) return reply(400, { ok: false, error: bodyErr.message });
          if (typeof body.enabled !== 'boolean') return reply(400, { ok: false, error: 'enabled must be true or false' });
          const wrote = writeConfig({ discordFestive: body.enabled });
          const back = wrote ? readConfigStrict() : null;
          if (!wrote || !back || back.discordFestive !== body.enabled) {
            return reply(500, { ok: false, error: 'couldn’t save config.json (' + (configWriteError || configReadError || 'unknown error') + '): holiday art is unchanged', discord: discordForPayload() });
          }
          console.log('[nightglass] discord holiday art ' + (body.enabled ? 'on (seasonal)' : 'off') + ' from the dashboard');
          discordLastActivity = ''; // publish now rather than on the next tick
          if (discordEnabled()) discordTick();
          reply(200, { ok: true, discord: discordForPayload() });
        });
        return;
      }
      if (route === '/api/tray/enable' || route === '/api/tray/disable') {
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        writeConfig({ tray: on });
        trayDesired = on;
        console.log('[nightglass] tray ' + (on ? 'enabled' : 'disabled') + ' from the dashboard');
        // Enable starts it right now (Windows only) — also the dashboard's
        // Retry. Disable is picked up by the running tray's own poll: the
        // feed carries trayEnabled.
        if (on && trayCanSpawn()) {
          if (boundLoopback) startTray(port);
          else noteTrayNotStarted('not-loopback', 'this server listens on ' + host + ', and the tray icon only runs beside a server bound to 127.0.0.1');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, tray: trayForPayload() }));
        return;
      }
      // Phone access (opt-in): a second, view-only listener on the home
      // network (PHONE ACCESS). All four routes live only on THIS loopback
      // server behind allowMutation; the phone listener's allowlist never
      // reaches them. enable/reset/pairing answer with the pairing code — the
      // ONLY place it ever leaves the server (never in /api/summary, never
      // logged) — because the dashboard must draw it as a QR code.
      if (route === '/api/phone/editors/revoke') {
        // One phone's edit rights (2.7.2); it stays paired view-only.
        if (!allowMutation(req, res)) return;
        const id = String((url.parse(req.url, true).query || {}).id || '');
        const list = phoneEditorsOf(readConfig());
        const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
        if (!PHONE_EDITOR_ID_RE.test(id) || !list.some((e) => e.id === id)) { reply(400, { ok: false, error: 'unknown phone', phone: phoneForPayload() }); return; }
        if (!phoneSaveEditors(list.filter((e) => e.id !== id))) {
          reply(500, { ok: false, error: 'couldn’t save config.json (' + (configWriteError || configReadError || 'unknown error') + '): that phone can still edit', phone: phoneForPayload() });
          return;
        }
        phoneEditorSeen.delete(id);
        console.log('[nightglass] phone access: edit rights revoked for one phone from the dashboard');
        reply(200, { ok: true, phone: phoneForPayload() });
        return;
      }
      if (route === '/api/phone/enable' || route === '/api/phone/disable' ||
          route === '/api/phone/reset' || route === '/api/phone/pairing') {
        if (!allowMutation(req, res)) return;
        const reply = (code, obj) => {
          res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(obj));
        };
        // Each write below is checked by RE-READING config.json: a failed
        // write (read-only file, antivirus / OneDrive lock) keeps the old
        // values, so "revoked" would be a lie — the old code would keep
        // working and the listener would come back at the next start.
        const notSaved = (what, code) => 'couldn’t save config.json (' + (code || configWriteError || 'unknown error') + '): ' + what +
          '. Check that the file isn’t read-only or locked, then try again';
        if (route === '/api/phone/disable') {
          // Off also REVOKES: the code is deleted, so a later enable pairs anew.
          // Verified strictly: the write must have succeeded AND a re-read
          // that can't fail open (readConfigStrict) must show it — a lock
          // that blocks reads too made the lenient re-read return {}, which
          // confirmed a revocation that never happened.
          const wrote = writeConfig({ phoneAccess: false, phoneToken: undefined, phoneEditors: undefined });
          const now = readConfigStrict();
          const stored = wrote && !!now && now.phoneAccess !== true && !phoneTokenOf(now);
          const why = stored ? null : notSaved('phone access is stopped until ' + BRAND + ' restarts, but it is still on in the file, ' +
            'so the pairing code still works and the listener comes back at the next start', !wrote ? configWriteError : configReadError);
          // The listener stops for this session either way: the user asked
          // for off, and that much can be honoured without the file.
          stopPhoneServer(() => {
            if (stored) {
              console.log('[nightglass] phone access turned off from the dashboard (paired devices revoked)');
              reply(200, { ok: true, phone: phoneForPayload() });
              return;
            }
            console.warn('[nightglass] phone access: ' + why);
            reply(500, { ok: false, error: why, phone: phoneForPayload() });
          }, { error: why });
          return;
        }
        const legacyWhy = phoneLegacyHomeReason();
        if (legacyWhy) { reply(409, { ok: false, error: legacyWhy, phone: phoneForPayload() }); return; }
        if (route === '/api/phone/pairing') {
          if (!phoneEnabled()) { reply(409, { ok: false, error: 'phone access is off', phone: phoneForPayload() }); return; }
          // Through startPhoneServer, which settles at once when already
          // listening: it also makes a missing code (a hand-edited
          // config.json), follows a phonePort edit and retries a failed bind,
          // so the QR never points at a port nothing listens on.
          let grant = null;
          const q = url.parse(req.url, true).query || {};
          if (q.edit === '1') {
            // One pending grant at a time: a new one replaces an unscanned one.
            const now = Date.now();
            const keep = phoneEditorsLive(readConfig(), now).filter((e) => e.claimedAt);
            if (keep.length >= PHONE_EDITORS_MAX) { reply(409, { ok: false, error: PHONE_EDITORS_MAX + ' phones can already edit: revoke one first', phone: phoneForPayload() }); return; }
            const secret = newPhoneToken();
            let id;
            do { id = crypto.randomBytes(4).toString('hex'); } while (keep.some((e) => e.id === id));
            const entry = { id, h: sha256hex(secret), at: now, claimedAt: null };
            if (!phoneSaveEditors([...keep, entry])) { reply(500, { ok: false, error: notSaved('no edit code was made'), phone: phoneForPayload() }); return; }
            grant = { id, secret, at: now };
            console.log('[nightglass] phone access: an edit code was made (one phone, ' + Math.round(PHONE_EDIT_GRANT_MS / MINUTE_MS) + ' min)');
          }
          startPhoneServer(() => {
            const pairing = phonePairingInfo(grant);
            if (!pairing) { reply(500, { ok: false, error: phoneState.error || 'no pairing code', phone: phoneForPayload() }); return; }
            reply(200, { ok: true, phone: phoneForPayload(), pairing });
          });
          return;
        }
        const reset = route === '/api/phone/reset';
        if (reset && !phoneEnabled()) { reply(409, { ok: false, error: 'phone access is off', phone: phoneForPayload() }); return; }
        // enable keeps the code only while the file already says ON — a
        // Retry after a port error or a failed off, which must not unpair the
        // phone. A code left behind by "phoneAccess": false set by hand is
        // NOT reused: the switch's On ("scan the code below") must not quietly
        // let every phone paired before back in. reset always mints a new one.
        const want = (!reset && phoneEnabled() && phoneToken()) || newPhoneToken();
        const keepEditors = !reset && phoneEnabled() && phoneToken() === want;
        writeConfig(keepEditors ? { phoneAccess: true, phoneToken: want } : { phoneAccess: true, phoneToken: want, phoneEditors: undefined });
        if (!phoneEnabled() || phoneToken() !== want) {
          // Nothing changes: reset leaves the listener and the old code
          // working (it was NOT replaced), enable starts nothing.
          const why = notSaved(reset ? 'the pairing code was not replaced, so phones paired with it still work' : 'phone access was not turned on');
          console.warn('[nightglass] phone access: ' + why);
          reply(500, { ok: false, error: why, phone: phoneForPayload() });
          return;
        }
        if (reset) phoneState.lastSeen = null; // the phones seen so far are unpaired now
        console.log('[nightglass] phone access ' + (reset ? 'pairing code replaced (paired devices revoked)' : 'turned on') + ' from the dashboard');
        startPhoneServer(() => reply(200, { ok: true, phone: phoneForPayload(), pairing: phonePairingInfo() }));
        return;
      }
      if (route === '/api/strip/enable' || route === '/api/strip/disable') {
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        // Deliberately NO path parameter: allowMutation proves loopback, not
        // same-user — any local account can reach 127.0.0.1, so a spawn path
        // must come from the user-gated config file (stripPath), never from a
        // loopback-reachable route.
        writeConfig({ strip: on });
        console.log('[nightglass] strip ' + (on ? 'enabled' : 'disabled') + ' from the dashboard');
        // Enable launches now; disable is picked up by the strip's own
        // statusline poll (stripEnabled:false -> it exits itself).
        if (on && process.platform === 'win32' && boundLoopback) launchPulseStrip();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, strip: { supported: process.platform === 'win32', enabled: on, path: findPulseStrip(), refresh: stripRefreshForPayload() } }));
        return;
      }
      if (route === '/api/meshy/enable' || route === '/api/meshy/disable') {
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        if (!on) {
          writeConfig({ meshy: false });
          // Consent withdrawn: stop fetching and clear the live numbers. The
          // stored key is left alone (re-enabling shouldn't demand a re-paste)
          // — clearing it is an explicit enable with an empty key. The task
          // cache in ~/.burnglass/meshy.json also stays: it is the user's own
          // local history, and keeping it means re-enabling doesn't re-page
          // the whole account.
          meshyState.status = 'disabled';
          meshyState.balance = null;
          meshyState.families = [];
          meshyState.fetchedAt = null;
          meshyState.nextAttemptAt = 0;
          meshyState.error = null;
          console.log('[nightglass] meshy credits disabled from the dashboard');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, meshy: meshyForPayload() }));
          return;
        }
        // The key arrives in the POST BODY, never a query string — see
        // readJsonBody. 8 KB is far more than any API key needs.
        readJsonBody(req, 8192, (bodyErr, body) => {
          if (bodyErr) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: bodyErr.message }));
            return;
          }
          const patch = { meshy: true };
          if (body && Object.prototype.hasOwnProperty.call(body, 'key')) {
            const raw = typeof body.key === 'string' ? body.key.trim() : '';
            if (raw && !HEADER_SAFE.test(raw)) {
              // Rejected without ever echoing the value back.
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'api key contains characters that cannot go in an HTTP header' }));
              return;
            }
            if (raw.length > 512) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'api key is implausibly long' }));
              return;
            }
            // An empty key CLEARS the stored key (documented behaviour).
            patch.meshyApiKey = raw || null;
          }
          writeConfig(patch);
          // Deliberately logs the ACT, never the key or any part of it.
          console.log('[nightglass] meshy credits enabled from the dashboard' +
            (Object.prototype.hasOwnProperty.call(patch, 'meshyApiKey')
              ? (patch.meshyApiKey ? ' (api key set)' : ' (api key cleared)') : ''));
          // A new key deserves a fresh attempt: drop the 401 latch and any
          // backoff so the card can render immediately.
          meshyState.badKeyHash = null;
          meshyState.nextAttemptAt = 0;
          meshy429Streak = 0;
          if (meshyState.status === 'disabled') meshyState.status = 'idle';
          refreshMeshy(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, meshy: meshyForPayload() }));
          });
        });
        return;
      }
      if (route === '/api/anthropic-api/enable' || route === '/api/anthropic-api/disable' || route === '/api/anthropic-api/key') {
        if (!allowMutation(req, res)) return;
        const reply = (code, obj) => {
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(obj));
        };
        const notSavedMsg = () => 'couldn’t save config.json (' + (configWriteError || configReadError || 'unknown') + ')';
        if (route.endsWith('/disable')) {
          // Verified strictly (like phone access): the write must succeed AND
          // a re-read that can't fail open must show it — a lock that blocks
          // reads too makes the lenient readConfig() return {}, which would
          // confirm an off that never reached the file.
          const wrote = writeConfig({ anthropicApi: false });
          const nowCfg = readConfigStrict();
          const stored = wrote && !!nowCfg && nowCfg.anthropicApi !== true;
          // Consent withdrawn: no more requests, and the cached rows go (the
          // key stays until it is removed — re-enabling needn't re-paste it).
          // Days already sealed into history stay there, like every source.
          removeAapiStore();
          resetAnthropicApiState('disabled');
          if (!stored) {
            // Off for THIS session anyway (no requests, no figures); the file
            // still says on, so it comes back at the next start.
            aapiSessionOff = true;
            aapiState.status = 'error';
            aapiState.error = 'couldn’t save config.json (' + ((!wrote ? configWriteError : configReadError) || 'unknown') +
              '): Anthropic API usage is off until ' + BRAND + ' restarts, but it is still on in the file. Check that the file isn’t read-only or locked, then turn it off again';
            console.warn('[nightglass] anthropic api: ' + aapiState.error);
            reply(500, { ok: false, error: aapiState.error, anthropicApi: anthropicApiForPayload() });
            return;
          }
          aapiSessionOff = false;
          console.log('[nightglass] Anthropic API usage disabled from the dashboard');
          reply(200, { ok: true, anthropicApi: anthropicApiForPayload() });
          return;
        }
        const legacyWhy = anthropicApiLegacyHomeReason();
        if (legacyWhy) { reply(409, { ok: false, error: legacyWhy, anthropicApi: anthropicApiForPayload() }); return; }
        // The key arrives in the POST BODY, never a query string (readJsonBody).
        readJsonBody(req, 8192, (bodyErr, body) => {
          if (bodyErr) { reply(400, { ok: false, error: bodyErr.message }); return; }
          const keyRoute = route.endsWith('/key');
          const patch = keyRoute ? {} : { anthropicApi: true };
          let keyChanged = false, warning = null;
          if (body && Object.prototype.hasOwnProperty.call(body, 'key')) {
            const raw = typeof body.key === 'string' ? body.key.trim() : '';
            // Rejections never echo the value back.
            if (raw && !HEADER_SAFE.test(raw)) { reply(400, { ok: false, error: 'the key contains characters that cannot go in an HTTP header' }); return; }
            if (raw.length > 512) { reply(400, { ok: false, error: 'the key is implausibly long' }); return; }
            keyChanged = (raw || null) !== anthropicApiConfiguredKey();
            patch.anthropicAdminKey = raw || null; // empty CLEARS the stored key
            if (raw && !/^sk-ant-admin/.test(raw)) {
              warning = 'This doesn’t look like an Admin API key (sk-ant-admin01-…). Only an Admin key of a Console organization can read its usage; Anthropic will refuse other keys.';
            }
          } else if (keyRoute) { reply(400, { ok: false, error: 'missing "key" in the request body' }); return; }
          // Verified strictly: a lock that blocks reads AND writes makes the
          // lenient readConfig() return {}, which matches a REMOVED key
          // (null === null) and would report a key gone that is still on disk.
          const oldKey = anthropicApiKey();
          const wrote = writeConfig(patch);
          const c = readConfigStrict();
          const stuck = wrote && !!c && (!patch.anthropicApi || c.anthropicApi === true) &&
            (!Object.prototype.hasOwnProperty.call(patch, 'anthropicAdminKey') ||
              ((typeof c.anthropicAdminKey === 'string' && c.anthropicAdminKey.trim()) || null) === patch.anthropicAdminKey);
          if (!stuck) {
            const why = 'couldn’t save config.json (' + ((!wrote ? configWriteError : configReadError) || 'unknown') + ')';
            // A removal that didn't stick: the old key is not used again this
            // session (latched by fingerprint — never the key itself).
            if (Object.prototype.hasOwnProperty.call(patch, 'anthropicAdminKey') && !patch.anthropicAdminKey) {
              const oldHash = oldKey ? meshyKeyHash(oldKey) : aapiLastKeyHash;
              if (oldHash) {
                aapiState.badKeyHash = oldHash;
                aapiState.status = 'error';
                aapiState.error = why + ': the key is still in the file, so it was NOT removed. ' + BRAND + ' won’t use it again until it restarts. Check that the file isn’t read-only or locked, then remove it again';
              }
            }
            reply(500, { ok: false, error: why + (Object.prototype.hasOwnProperty.call(patch, 'anthropicAdminKey') && !patch.anthropicAdminKey ? ' — the key was NOT removed' : ''), anthropicApi: anthropicApiForPayload() });
            return;
          }
          if (patch.anthropicApi) aapiSessionOff = false;
          // Another key may be another organization: its rows start afresh.
          if (keyChanged) removeAapiStore();
          // Deliberately logs the ACT, never the key or any part of it.
          console.log('[nightglass] Anthropic API usage ' + (keyRoute ? 'key ' : 'enabled from the dashboard') +
            (Object.prototype.hasOwnProperty.call(patch, 'anthropicAdminKey')
              ? (patch.anthropicAdminKey ? (keyRoute ? 'set from the dashboard' : ' (key set)') : (keyRoute ? 'removed from the dashboard' : ' (key removed)'))
              : ''));
          resetAnthropicApiState(anthropicApiEnabled() ? 'idle' : 'disabled');
          if (!anthropicApiEnabled() || !anthropicApiKey()) { reply(200, { ok: true, warning, anthropicApi: anthropicApiForPayload() }); return; }
          // A first read (the backfill) can take a while: answer after it, or
          // after 8 s with whatever is there — the dashboard polls anyway.
          let sent = false;
          const send = () => { if (sent) return; sent = true; reply(200, { ok: true, warning, anthropicApi: anthropicApiForPayload() }); };
          const t = setTimeout(send, 8000);
          refreshAnthropicApi(() => { clearTimeout(t); send(); }, { force: true });
        });
        return;
      }
      if (route === '/api/startup/enable' || route === '/api/startup/disable') {
        if (!allowMutation(req, res)) return;
        const on = route.endsWith('enable');
        // No path/command parameter, for the same reason as strip:
        // what gets written into the Run key comes from THIS binary's own
        // path, never from anything a loopback caller supplies.
        const r = setStartup(on);
        console.log('[nightglass] run at startup ' + (on ? 'enabled' : 'disabled') + ' from the dashboard'
          + (r.ok ? '' : ' — FAILED: ' + r.error));
        res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r.ok
          ? { ok: true, startup: startupForPayload() }
          : { ok: false, error: r.error, startup: startupForPayload() }));
        return;
      }
      if (route === '/api/currency/set') {
        if (!allowMutation(req, res)) return;
        const q = url.parse(req.url, true).query || {};
        const code = currencyCode(String(q.code || 'USD'));
        const rawRate = q.rate == null || q.rate === '' ? null : Number(q.rate);
        const bad = (msg) => {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: msg }));
        };
        if (!code || !knownCurrency(code)) return bad('unknown currency code');
        if (rawRate != null && !validFxRate(rawRate)) return bad('rate must be between ' + FX_RATE_MIN + ' and ' + FX_RATE_MAX);
        const rate = code === 'USD' ? null : rawRate;
        // A currency the ECB doesn't publish can only be shown with a typed rate.
        if (code !== 'USD' && rate == null && !ECB_CURRENCIES.includes(code)) {
          return bad(code + ' is not in the ECB reference rates — type its rate (1 USD = … ' + code + ')');
        }
        writeConfig({ currency: code === 'USD' ? null : code, currencyRate: rate });
        const next = readConfig(); // what is really stored (writeConfig returns only whether it wrote)
        console.log('[nightglass] display currency ' + code +
          (code === 'USD' ? '' : rate != null ? ' (typed rate ' + rate + ' per USD)' : ' (ECB reference rates)') + ' from the dashboard');
        const reply = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, currency: currencyForPayload() }));
        };
        // Wait for the first rates so the dashboard can switch in one step.
        if (fxOwner && fxNeededCodes(next).size && !fxRateFor(code, next)) return refreshFx(reply);
        maybeRefreshFx(next);
        return reply();
      }
      if (route === '/api/budget/set') {
        if (!allowMutation(req, res)) return;
        const q = url.parse(req.url, true).query || {};
        const amount = parseFloat(q.amount);
        const period = q.period === 'week' ? 'week' : 'month';
        // amount <= 0 / blank / NaN clears the budget.
        const target = isFinite(amount) && amount > 0 ? amount : null;
        // Additive: `currency` = what the amount is in (absent = USD, as before).
        const code = q.currency == null || q.currency === '' ? 'USD' : currencyCode(String(q.currency));
        const ap = code ? amountPatch(target, code, 'budget', 'budgetCurrency', 'budgetAmount') : { error: 'bad currency code' };
        if (ap.error) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: ap.error }));
          return;
        }
        writeConfig({ ...ap.patch, budgetPeriod: period });
        console.log('[nightglass] budget ' + (target ? target + ' ' + code + '/' + period : 'cleared') + ' from the dashboard');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, budget: target ? { target: ap.usd, period, currency: code, amount: target } : null }));
        return;
      }
      if (route === '/api/plan/set') {
        if (!allowMutation(req, res)) return;
        const q = url.parse(req.url, true).query || {};
        const amount = parseFloat(q.amount);
        // amount <= 0 / blank / NaN clears the plan — and the label with it, so
        // a stale "Ultra" can never outlive the number it described.
        const clearing = !(isFinite(amount) && amount > 0);
        // Anything in range is a plan someone could actually pay for. Outside it
        // is rejected rather than stored: a denormal like 5e-324 passes
        // "finite and > 0" but makes every multiplier Infinity (→ JSON null →
        // a "—x" rendered beside a confident dollar figure), and --summary would
        // report the plan as costing "$0.00/mo".
        if (!clearing && (amount < PLAN_COST_MIN || amount > PLAN_COST_MAX)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'amount must be between ' + PLAN_COST_MIN + ' and ' + PLAN_COST_MAX }));
          return;
        }
        const planCode = q.currency == null || q.currency === '' ? 'USD' : currencyCode(String(q.currency));
        const pp = planCode ? amountPatch(clearing ? null : amount, planCode, 'planCost', 'planCurrency', 'planAmount')
          : { error: 'bad currency code' };
        if (pp.error) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: pp.error }));
          return;
        }
        const planCost = clearing ? null : pp.usd;
        // Strip C0/C1 control characters BEFORE the length slice (slicing first
        // could cut a multi-byte escape and leave a fragment). An unsanitized
        // label reaches the terminal via --summary OUTSIDE the colour gate, so
        // an embedded ESC would run as an ANSI command (\x1b[2J clears the
        // screen) even under NO_COLOR, and be replayed from ~/.burnglass/burnglass.log.
        const rawLabel = typeof q.label === 'string' ? q.label.replace(CONTROL_CHARS, '').trim() : '';
        const planLabel = planCost && rawLabel ? rawLabel.slice(0, 60) : null;
        writeConfig({ ...pp.patch, planLabel });
        console.log('[nightglass] plan ' + (planCost ? amount + ' ' + planCode + '/mo' + (planLabel ? ' (' + planLabel + ')' : '') : 'cleared') + ' from the dashboard');
        // Echo the payload block, not just the config, so the caller can render
        // the new state without a second round trip. writeConfig busted the
        // summary memo, so this build already reflects the new plan. If the
        // rebuild fails the write still stands — answer with the spend-less
        // block rather than a 500 that implies nothing was saved.
        let planValue;
        try { planValue = buildSummary(null).planValue; }
        catch (_) { planValue = computePlanValue([]); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, planValue }));
        return;
      }
      if (route === '/api/update/check') {
        if (!allowMutation(req, res)) return;
        checkForUpdate((st) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(st));
        });
        return;
      }
      if (route === '/api/update/install') {
        if (!allowMutation(req, res)) return;
        installUpdate((err) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(err
            ? { ok: false, error: err.message, state: updateState }
            : { ok: true, state: updateState }));
        });
        return;
      }
      // An /api path no handler above claimed (e.g. the retired
      // /api/openusage/enable|disable) is a JSON 404 — not the SPA's
      // index.html with a 200, which a POST caller (lib.postJson) would read
      // as success. Every real route is matched above, so nothing a current
      // or v1 companion calls lands here.
      if (route.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'unknown API route' }));
        return;
      }
      // Everything else: the built frontend (SPA).
      if (serveStatic(route, res)) return;

      // Frontend not built.
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>' + BRAND + ' frontend not built</h1><p>Run <code>npm run build</code> (installs and builds <code>web/</code>), then reload.</p>');
    } catch (err) {
      console.error('[nightglass] request error:', err && err.stack ? err.stack : err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err && err.message || err) }));
    }
  };
  const server = http.createServer((req, res) => handleRequest(req, res, null));
  // The phone listener serves through this same handler (behind its own gate),
  // so the phone sees exactly the dashboard this server builds.
  phoneMainHandler = handleRequest;

  // After an update (or when replacing an older instance) the old process may
  // hold the port for a moment — retry briefly instead of giving up.
  const retryBindUntil = (opts && opts.retryBindUntil) || 0;
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      if (Date.now() < retryBindUntil) {
        setTimeout(() => { try { server.listen(port, host); } catch (_) {} }, 400);
        return;
      }
      // The bind is lost for good. A daemon whose log was deferred for the
      // migration opens it now (in the still-legacy home — the migration is
      // NOT run: this process never owned the port), so the reason lands
      // somewhere a hidden process can be diagnosed from.
      if (logOpenDeferred) { logOpenDeferred = false; openLogFile(true); }
      diagnosePortConflict(port);
      return;
    }
    throw err;
  });

  // Local-only by default: bind to loopback (§2). A non-loopback host is an
  // explicit opt-in (--host / HOST) for VPS/LAN use and is warned about.
  server.listen(port, host, () => {
    // FIRST, before anything reads the home: this process owns the port now,
    // so it is the one that may copy ~/.pulse → ~/.burnglass (a v2 that lost
    // the bind to a running v1 must not use the migration up — see
    // migrateHome). Every earlier read resolved to ~/.pulse, whose content is
    // exactly what was just copied.
    migrateHome();
    if (logOpenDeferred) { logOpenDeferred = false; openLogFile(true); }
    console.log(`\n  ${BRAND} v${PULSE_VERSION} — local usage dashboard for Claude Code, Codex and more`);
    console.log(`  reading (read-only): ${claudeDir()}`);
    console.log(`  home: ${appHome()}${homeMigration && homeMigration.status === 'failed' ? '  (the old Pulse folder — the move to ~/.burnglass failed, retried next start)' : ''}`);
    console.log(`  listening: http://${host}:${port}${IS_DAEMON_CHILD ? '  (background)' : ''}`);
    // The one-time Burnglass → Nightglass marker (port owner only, after the
    // home is settled; see RENAME NOTICE).
    try { noteRename(); } catch (_) {}
    // Record where this instance is listening so the short-lived `--statusline`
    // process (and any other helper) can find it. Writes ONLY to the home
    // (+ the legacy server.json mirror when that file exists).
    writeRuntimeFile(port, host);
    // A still-running v1 tray relaunches ~/.pulse/tray.ps1 on the version
    // change — keep an existing copy current (any platform: the file check
    // is the gate, which also lets the Linux suites assert it).
    refreshLegacyTrayScript(port);
    warnBrokenIntegrations();
    // Claude accounts (2.7): this process owns accounts.json from here on.
    // The first look at the signed-in account comes BEFORE the meters
    // restore, so a reading saved for another login is not restored as this
    // one's. A 30 s timer keeps switch times sharp with no dashboard open.
    accountsOwner = true;
    try {
      pollClaudeAccount(true);
      persistAccounts(true);
      if (!accountsTimer) {
        process.on('exit', () => { try { persistAccounts(true); } catch (_) {} });
        accountsTimer = setInterval(() => { try { pollClaudeAccount(false); persistAccounts(false); } catch (_) {} }, ACCOUNT_TIMER_MS);
        if (accountsTimer.unref) accountsTimer.unref();
      }
    } catch (e) { console.warn('[nightglass] Claude accounts: ' + e.message); }
    // The last good account-meter reading (and any 429 backoff) from before
    // this restart — or the file's removal when the meters are off. Only the
    // port owner does this, after the migration settled the home.
    restoreMetersCache();
    // Only the port owner fetches exchange rates and writes fx-rates.json.
    fxOwner = true;
    maybeRefreshFx();
    // ...and asks chatgpt.com for the Codex plan limits (a short-lived
    // --summary would only start the request and exit).
    codexLimitsOwner = true;
    // ...and reads the Anthropic API usage + writes anthropic-api.json.
    anthropicApiOwner = true;
    if (anthropicApiEnabled()) {
      const legacyWhy = anthropicApiLegacyHomeReason();
      if (legacyWhy) console.warn('[nightglass] Anthropic API usage is on in config.json but was not started: ' + legacyWhy);
    }
    // Packaged exe on Windows: open the dashboard for the user.
    if (seaApi && process.platform === 'win32' && (!opts || opts.open !== false) && LOOPBACK_HOSTS.has(host)) {
      openBrowser(port);
    }
    // Windows notification-area icon (opt-in) — loopback only, self-exits
    // when the server stops.
    // Always refresh tray.ps1 when the tray is configured, even when the
    // spawn is skipped (non-loopback bind): a surviving pre-1.24 strip
    // version-handoff relaunches from this file, and without the rewrite it
    // would respawn its own old script in a loop.
    if (process.platform === 'win32' && !envv('NO_TRAY_SPAWN') &&
        ((opts && opts.tray) || readConfig().tray === true)) {
      try { fs.mkdirSync(appHome(), { recursive: true }); fs.writeFileSync(path.join(appHome(), 'tray.ps1'), trayScript(port)); } catch {}
    }
    // Spawn from the CONFIG too, not just the --tray flag. `tray: true` is a
    // persisted preference (the dashboard toggle writes it), so a flag-only
    // spawn meant every restart silently lost the icon while payload.tray kept
    // reporting enabled:true — the toggle looked on with nothing on screen.
    // Matches how the strip launches from config just below.
    if ((opts && opts.tray) || readConfig().tray === true) {
      if (LOOPBACK_HOSTS.has(host)) startTray(port);
      else if (trayCanSpawn()) noteTrayNotStarted('not-loopback', 'this server listens on ' + host + ', and the tray icon only runs beside a server bound to 127.0.0.1');
    }
    // Phone access (opt-in): the paired, view-only LAN listener comes back
    // with the server — only here, in the port owner, after the migration
    // settled the home its config is read from. The port actually bound
    // (PORT=0 binds a random one) is what "main port + 1" counts from. A home
    // that is still the legacy ~/.pulse (failed migration, pinned or linked)
    // never gets phone access — see phoneLegacyHomeReason.
    try { const a = server.address(); if (a && a.port) phoneMainPort = a.port; } catch (_) {}
    phoneOwner = true;
    if (phoneEnabled()) {
      const legacyWhy = phoneLegacyHomeReason();
      if (legacyWhy) console.warn('[nightglass] phone access is on in config.json but was not started: ' + legacyWhy);
      else startPhoneServer(null, { retryUntil: Date.now() + PHONE_BIND_RETRY_MS });
    }
    // Nightglass Strip (opt-in) — the own taskbar strip companion. On the
    // start right after a one-click update the strip exe is first brought up
    // to this release (refreshStripAfterUpdate — async, never blocks this
    // callback) and the launch happens ONCE, after it: a strip launched now
    // would be the old one, only to be stopped again. Any other start calls
    // back at once, so the launch is unchanged. Config is re-read then — a
    // dashboard toggle during a long download wins.
    const stripLoopback = LOOPBACK_HOSTS.has(host);
    stripLaunchLoopback = stripLoopback; // the retry timer's launch gate
    const afterStripRefresh = once((res) => {
      if (readConfig().strip === true && stripLoopback) launchStripAfterRefresh(res);
      else if (res && res.swapped > 0) console.log('[nightglass] strip refresh: the strip runs v' + PULSE_VERSION + ' from its next start');
    });
    try {
      refreshStripAfterUpdate({ updateCheck: !!(opts && opts.updateCheck) }, afterStripRefresh);
    } catch (e) { // never let it take the rest of this callback down
      console.warn('[nightglass] strip refresh failed: ' + ((e && e.message) || e));
      afterStripRefresh(null);
    }
    if (LOOPBACK_HOSTS.has(host)) {
      console.log(`  open: http://localhost:${port}\n`);
    } else {
      console.log('');
      console.log(`  ⚠  Bound to ${host} — reachable from the network.`);
      console.log('     The dashboard exposes usage metadata (project paths, session');
      console.log('     titles, costs). Prefer 127.0.0.1 + an SSH tunnel, or put a');
      console.log('     firewall / authenticating reverse proxy in front of it.\n');
    }
    cleanupOldExecutable();
    if (opts && opts.updateCheck) {
      setTimeout(() => checkForUpdate(), 2500);
      const iv = setInterval(() => checkForUpdate(), 24 * 3600 * 1000);
      if (iv.unref) iv.unref();
      // Community reach shares the update check's opt-out and network path.
      // Its own 6h cache means the interval is just a ceiling, never a poll.
      setTimeout(() => refreshReach(), 3200);
      const riv = setInterval(() => refreshReach(), 6 * 3600 * 1000);
      if (riv.unref) riv.unref();
    }
    startDiscordLoop(); // no-ops every tick unless discordPresence is on
    // Seal history even on a headless daemon that no one is viewing (viewers
    // and the Discord tick would otherwise be the only triggers).
    try { sealHistory(parseAll().entries); } catch (_) {}
    const sealIv = setInterval(() => { try { sealHistory(parseAll().entries); } catch (_) {} }, 30 * 60 * 1000);
    if (sealIv.unref) sealIv.unref();
  });
  return server;
}

// ---------------------------------------------------------------------------
// BACKGROUND MODE (Windows packaged exe)
// Double-clicking pulse.exe should not leave a console window around: the
// visible parent preflights the port (so conflicts are readable — including
// auto-replacing an older running Pulse), then hands off to a hidden child
// (--daemon-child) that logs to ~/.burnglass/burnglass.log and is controlled from the
// dashboard's Server panel. --no-daemon keeps it in the console.
// ---------------------------------------------------------------------------
function shouldDaemonize(args) {
  return !!(seaApi && process.platform === 'win32' && !args.daemonChild && !args.noDaemon);
}

function daemonize(args, port, host) {
  probeInstance(port, (inst) => {
    // Same version OR NEWER already running → just open its dashboard. Never
    // auto-replace a newer Pulse with an older exe (silent downgrade).
    if (inst.kind === 'pulse' && versionNum(inst.version) >= versionNum(PULSE_VERSION)) {
      // --no-open is what the sign-in (Run key) launch passes: a second copy
      // racing the first at sign-in must not pop a browser window.
      console.log(`[nightglass] v${inst.version || PULSE_VERSION} is already running` +
        (args.noOpen ? ' — nothing to do (--no-open).' : ' — opening the dashboard.'));
      if (!args.noOpen) openBrowser(port);
      setTimeout(() => process.exit(0), 1200);
      return;
    }
    if (inst.kind === 'pulse') {
      // An OLDER Pulse holds the port. v1.1.0+ accepts a local stop request;
      // anything older must be closed by hand.
      console.log(`[nightglass] replacing running ${instanceName(inst.version, inst.brand)} ${inst.version ? 'v' + inst.version : '(pre-1.1.0)'}…`);
      requestShutdown(port, (ok) => {
        if (!ok) {
          console.error('\n[nightglass] The running Pulse is too old to stop automatically.');
          console.error('[nightglass] Close it (Task Manager → pulse.exe → End task), then run this again.');
          holdOpenAndExit(1);
          return;
        }
        waitForPortFree(port, 8000, (free) => {
          if (!free) {
            console.error('[nightglass] The old instance did not exit — close it manually and retry.');
            holdOpenAndExit(1);
            return;
          }
          spawnDaemon(args, port, host);
        });
      });
      return;
    }
    if (inst.kind === 'other') {
      console.error(`\n[nightglass] Port ${port} is already in use by another program.`);
      console.error('[nightglass] Try: ' + path.basename(process.execPath) + ' --port 4748');
      holdOpenAndExit(1);
      return;
    }
    spawnDaemon(args, port, host);
  });
}

function requestShutdown(port, cb) {
  cb = once(cb);
  const req = http.request({
    host: '127.0.0.1', port, path: '/api/shutdown', method: 'POST',
    headers: { 'X-Pulse': '1', 'Host': 'localhost' }, timeout: 2500,
  }, (res) => {
    // Pre-1.1.0 Pulse serves the SPA fallback (200 text/html) for unknown
    // routes — only a real {ok:true} JSON acknowledgment counts as stopped.
    let body = '';
    res.on('data', (d) => { body += d; if (body.length > 65536) req.destroy(); });
    res.on('end', () => {
      let ok = false;
      try { ok = res.statusCode === 200 && JSON.parse(body).ok === true; } catch (_) {}
      cb(ok);
    });
    res.on('error', () => cb(false));
  });
  req.on('error', () => cb(false));
  req.on('timeout', () => { req.destroy(); cb(false); });
  req.end();
}

function waitForPortFree(port, ms, cb) {
  const deadline = Date.now() + ms;
  (function poll() {
    probeInstance(port, (inst) => {
      if (inst.kind === 'free') return cb(true);
      if (Date.now() > deadline) return cb(false);
      setTimeout(poll, 350);
    });
  })();
}

function spawnDaemon(args, port, host) {
  const passthrough = process.argv.slice(2).filter((a) => a !== '--no-daemon');
  try {
    const child = require('child_process').spawn(process.execPath, [...passthrough, '--daemon-child'],
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch (e) {
    console.error('[nightglass] failed to start the background process: ' + e.message);
    console.error('[nightglass] falling back to running in this window.');
    startServer(port, host, serverOpts(args));
    return;
  }
  console.log(`\n  ${BRAND} v${PULSE_VERSION} is starting in the background.`);
  console.log(`  Dashboard: http://localhost:${port}  (opens automatically)`);
  console.log(`  Logs, updates and Stop live in the dashboard's Server panel.`);
  console.log('  Tip: ' + path.basename(process.execPath) + ' --install-shortcuts adds Start/Stop buttons to your Desktop.');
  console.log('  (Run with --no-daemon to keep it in a console window.)');
  setTimeout(() => process.exit(0), 2500);
}

// ---------------------------------------------------------------------------
// START / STOP CONVENIENCES
// `--stop` stops a running instance from anywhere (shortcut, script, console).
// `--install-shortcuts` (Windows) drops "Pulse" (start / open dashboard —
// starting is idempotent) and "Pulse - Stop" shortcuts on the Desktop: a real
// start/stop button pair, since a stopped server cannot render one.
// ---------------------------------------------------------------------------
function stopRunning(port) {
  // Double-clicked stop shortcut: keep the window up long enough to read.
  const exitSoon = (code) => setTimeout(() => process.exit(code),
    seaApi && process.platform === 'win32' && process.stdin.isTTY ? 1600 : 0);
  probeInstance(port, (inst) => {
    if (inst.kind === 'free') {
      console.log(`[nightglass] nothing is running on port ${port}.`);
      return exitSoon(0);
    }
    if (inst.kind === 'other') {
      console.log(`[nightglass] port ${port} is in use by another program — nothing to stop.`);
      return exitSoon(1);
    }
    requestShutdown(port, (ok) => {
      if (!ok) {
        console.error(`[nightglass] the running ${instanceName(inst.version, inst.brand)} (${inst.version ? 'v' + inst.version : 'pre-1.1.0'}) does not support remote stop.`);
        console.error('[nightglass] Close it via Task Manager → ' + EXE_BASES.map((b) => b + '.exe').join(' / ') + ' → End task.');
        return exitSoon(1);
      }
      waitForPortFree(port, 8000, (free) => {
        console.log(free
          ? `[nightglass] stopped ${instanceName(inst.version, inst.brand)} ${inst.version ? 'v' + inst.version + ' ' : ''}on port ${port}.`
          : '[nightglass] stop acknowledged — the instance is taking a while to exit.');
        exitSoon(free ? 0 : 1);
      });
    });
  });
}

// Shortcut plumbing shared by --install-shortcuts and --install: WScript.Shell
// driven from powershell.exe. Both are Windows builtins, so no dependency.
// PowerShell ends a single-quoted string at ANY of ' \u2018 \u2019 \u201A
// \u201B (about_Quoting_Rules; the tray script is read as UTF-8 via its BOM),
// so every one is doubled — a quote followed by a quote is one literal of the
// SECOND kind, and doubling each in place round-trips the exact string. A
// profile folder like C:\Users\Seán O\u2019Neill must never end the literal.
function psQuote(s) { return "'" + String(s).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&') + "'"; }
function createShortcuts(specs) {
  const lines = ['$W = New-Object -ComObject WScript.Shell;'];
  specs.forEach((s, i) => {
    lines.push(`$s${i} = $W.CreateShortcut(${psQuote(s.path)});`);
    lines.push(`$s${i}.TargetPath = ${psQuote(s.target)};`);
    if (s.args) lines.push(`$s${i}.Arguments = ${psQuote(s.args)};`);
    lines.push(`$s${i}.WorkingDirectory = ${psQuote(path.dirname(s.target))};`);
    if (s.description) lines.push(`$s${i}.Description = ${psQuote(s.description)};`);
    lines.push(`$s${i}.Save();`);
  });
  require('child_process').execFileSync(powershellExe(),
    ['-NoProfile', '-NonInteractive', '-Command', lines.join(' ')],
    { stdio: 'ignore', windowsHide: true, timeout: 30000 });
}
// The Desktop is routinely redirected (OneDrive), so ask Windows for it rather
// than assuming %USERPROFILE%\Desktop — and keep the conventional spots as
// fallbacks, which --uninstall also sweeps. One powershell spawn per process.
let desktopDirsMemo = null;
function desktopDirs() {
  if (desktopDirsMemo) return desktopDirsMemo;
  const out = [];
  try {
    const s = require('child_process').execFileSync(powershellExe(),
      ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim();
    if (s) out.push(s);
  } catch (_) { /* fall back below */ }
  const home = os.homedir();
  const fallbacks = [path.join(home, 'Desktop')];
  if (process.env.ONEDRIVE) fallbacks.push(path.join(process.env.ONEDRIVE, 'Desktop'));
  for (const p of fallbacks) {
    if (!out.some((x) => samePath(x, p))) out.push(p);
  }
  desktopDirsMemo = out;
  return out;
}

// targetExe: what the shortcuts should point at (--install passes the INSTALLED
// copy; on its own this defaults to the running exe). Returns success.
function installShortcuts(targetExe) {
  const me = path.basename(process.execPath);
  if (process.platform !== 'win32') {
    console.log('[nightglass] Desktop shortcuts are Windows-only.');
    console.log('[nightglass] Start: run the binary (idempotent). Stop: --stop.');
    return false;
  }
  if (!seaApi) {
    console.log('[nightglass] run this from the packaged ' + BRAND + ' executable so shortcuts point at it.');
    return false;
  }
  const exe = targetExe || process.execPath;
  const desktop = desktopDirs()[0];
  try {
    createShortcuts([
      { path: path.join(desktop, BRAND + '.lnk'), target: exe,
        description: 'Start ' + BRAND + ' (opens the dashboard if already running)' },
      { path: path.join(desktop, BRAND + ' - Stop.lnk'), target: exe, args: '--stop',
        description: 'Stop the running ' + BRAND },
    ]);
    console.log('[nightglass] created Desktop shortcuts (-> ' + (targetExe ? path.basename(exe) : me) + '):');
    console.log('  "' + BRAND + '"        — start (or open the dashboard if already running)');
    console.log('  "' + BRAND + ' - Stop" — stop the running ' + BRAND);
    // Older-named shortcuts on that Desktop that start the SAME exe would now
    // be duplicates: removed (an explicit action on our own footprint; ones
    // pointing anywhere else are not ours and stay).
    const olds = shortcutTargets(FORMER_BRANDS.flatMap((b) => [b + '.lnk', b + ' - Stop.lnk']).map((n) => path.join(desktop, n)));
    for (const [lnk, tgt] of Object.entries(olds)) {
      if (!tgt || !samePath(path.resolve(tgt), path.resolve(exe))) continue;
      try { fs.unlinkSync(lnk); console.log('  (removed the older shortcut ' + path.basename(lnk) + ')'); } catch (_) {}
    }
    return true;
  } catch (e) {
    console.error('[nightglass] could not create shortcuts: ' + ((e && e.message) || e));
    return false;
  }
}

// ---------------------------------------------------------------------------
// `--install` / `--uninstall` (Windows, packaged exe)
//
// The primitives the Inno Setup installer wraps, usable on their own: copy the
// exe into the per-user Programs folder, add Start Menu + Desktop shortcuts,
// and register in Add/Remove Programs. Everything lands under HKCU and
// %LOCALAPPDATA%/%APPDATA% — no admin rights anywhere, and nothing
// machine-wide. Uninstall reverses it but NEVER touches either home
// (~/.burnglass or the old ~/.pulse): a user's config and archived history
// are not ours to delete.
//
// PARITY WITH THE INSTALLER (build/installer.iss) — both must pick the SAME
// folder, or a v1/v2 `--install` user who runs NightglassSetup ends up with two
// installs, two Apps entries and two sign-in launches:
//   1. an Inno install (its {AppId}_is1 key's InstallLocation) — the installer
//      reuses it via UsePreviousAppDir;
//   2. else %LOCALAPPDATA%\Programs\Pulse when it holds pulse.exe,
//      burnglass.exe or nightglass.exe (a v1/v2 install of either kind) —
//      the installer's DefaultDirName applies the same rule;
//   3. else %LOCALAPPDATA%\Programs\Burnglass when it holds one of them (a
//      v2 --install);
//   4. else %LOCALAPPDATA%\Programs\Nightglass (fresh).
// The main exe is nightglass.exe; a burnglass.exe / pulse.exe already in that
// folder is kept and refreshed as a byte-identical COMPAT TWIN (Claude Code
// hooks, pinned taskbar items and old Run values hold its absolute path, and
// Nightglass may
// never edit ~/.claude to re-point them). The HKCU Run value keeps its FROZEN
// name 'Pulse'. Inno-managed folders (unins000.exe present) are left to the
// installer: files written there outside it would be orphaned by its log.
// Removal only ever touches Run values, shortcuts and Apps entries whose
// target / InstallLocation is inside THIS install's folder.
// ---------------------------------------------------------------------------
const UNINSTALL_ROOT = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const UNINSTALL_KEY = UNINSTALL_ROOT + '\\' + BRAND;
// Written by v2 / v1 --install: read and deleted (same folder only), never created.
const LEGACY_UNINSTALL_KEYS = FORMER_BRANDS.map((b) => UNINSTALL_ROOT + '\\' + b);
const ALL_UNINSTALL_KEYS = [UNINSTALL_KEY, ...LEGACY_UNINSTALL_KEYS];
const INNO_UNINSTALL_KEY = UNINSTALL_ROOT + '\\{76C28179-9CBE-42EA-B9E6-7BE166115AD3}_is1'; // installer AppId: NEVER change
function localProgramsDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Programs');
}
// reg.exe query → the value's data, or null (absent / unreadable / not win32).
function regQueryValue(key, name) {
  if (process.platform !== 'win32') return null;
  try {
    const out = require('child_process').execFileSync(system32Exe('reg.exe'), ['query', key, '/v', name],
      { windowsHide: true, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp('^\\s*' + esc + '\\s+REG_[A-Z_]+\\s+(.*?)\\s*$', 'm').exec(out || '');
    return m ? m[1] : null;
  } catch (_) { return null; }
}
function regDeleteKey(key) {
  try {
    require('child_process').execFileSync(system32Exe('reg.exe'), ['delete', key, '/f'],
      { windowsHide: true, timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] });
    return true;
  } catch (e) {
    if (e && e.status === 1) return false; // already gone
    throw e;
  }
}
const stripTrailingSep = (p) => String(p || '').replace(/[\\/]+$/, '');
// Is file p inside dir (case-insensitive on Windows)?
function pathInside(p, dir) {
  if (!p || !dir) return false;
  const norm = (x) => { const r = path.resolve(String(x)); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const rel = path.relative(norm(dir), norm(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function innoInstallDir() {
  const v = stripTrailingSep(regQueryValue(INNO_UNINSTALL_KEY, 'InstallLocation'));
  return v && isDir(v) ? v : null;
}
// Every exe name an install folder may hold (nightglass.exe first).
const EXE_NAMES = EXE_BASES.map((b) => b + '.exe');
function holdsApp(dir) { return EXE_NAMES.some((n) => isFileAt(path.join(dir, n))); }
function programsDir() {
  const inno = innoInstallDir();
  if (inno) return inno;
  // Converge on an older install folder, never split: Programs\Pulse (v1),
  // then Programs\Burnglass (v2 --install), then the fresh Programs\Nightglass.
  for (const b of FORMER_BRANDS.slice().reverse()) {
    const d = path.join(localProgramsDir(), b);
    if (holdsApp(d)) return d;
  }
  return path.join(localProgramsDir(), BRAND);
}
function installManagedByInno(dir) { return isFileAt(path.join(dir, 'unins000.exe')); }
function installedExePath(dir) { return path.join(dir || programsDir(), EXE_NAMES[0]); }
function startMenuDir() {
  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
}
function startMenuLnk() { return path.join(startMenuDir(), BRAND + '.lnk'); }
// Every shortcut name any version creates (Start Menu + each Desktop). Only
// the Nightglass names are ever created; the older ones are only read or
// deleted (when they target this install's folder).
const SHORTCUT_NAMES = [BRAND, ...FORMER_BRANDS].flatMap((b) => [b + '.lnk', b + ' - Stop.lnk']);
const OLD_SHORTCUT_RE = new RegExp('[\\\\/](?:' + FORMER_BRANDS.join('|') + ')( - Stop)?\\.lnk$', 'i');
function shortcutCandidates() {
  const out = SHORTCUT_NAMES.map((n) => path.join(startMenuDir(), n));
  for (const d of desktopDirs()) {
    for (const n of SHORTCUT_NAMES) out.push(path.join(d, n));
  }
  return out;
}
// .lnk → TargetPath via WScript.Shell (one powershell spawn). A shortcut whose
// target cannot be read is reported as '' — callers then leave it alone.
function shortcutTargets(paths) {
  const existing = paths.filter(isFileAt);
  const out = {};
  if (!existing.length || process.platform !== 'win32') return out;
  const lines = ['[Console]::OutputEncoding = [Text.Encoding]::UTF8;', '$W = New-Object -ComObject WScript.Shell;', '$o = [ordered]@{};'];
  for (const p of existing) lines.push(`try { $o[${psQuote(p)}] = $W.CreateShortcut(${psQuote(p)}).TargetPath } catch { $o[${psQuote(p)}] = '' };`);
  lines.push('$o | ConvertTo-Json -Compress');
  try {
    const raw = require('child_process').execFileSync(powershellExe(),
      ['-NoProfile', '-NonInteractive', '-Command', lines.join(' ')],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const j = JSON.parse(String(raw).replace(/^﻿/, '').trim() || '{}');
    for (const p of existing) out[p] = typeof j[p] === 'string' ? j[p] : '';
  } catch (_) { for (const p of existing) out[p] = ''; }
  return out;
}
const samePath = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const errMsg = (e) => (e && e.message) || String(e);
// Copy src over dst the rename-aside way (dst may be running — a Claude Code
// --statusline copy — which blocks overwriting but not renaming).
function replaceFileFrom(src, dst) {
  fs.copyFileSync(src, dst + '.download');
  try { fs.unlinkSync(dst + '.old'); } catch (_) {}
  let aside = false;
  if (isFileAt(dst)) { fs.renameSync(dst, dst + '.old'); aside = true; }
  try { fs.renameSync(dst + '.download', dst); } catch (e) {
    if (aside) { try { fs.renameSync(dst + '.old', dst); } catch (_) {} }
    try { fs.unlinkSync(dst + '.download'); } catch (_) {}
    throw e;
  }
  if (aside) { try { fs.unlinkSync(dst + '.old'); } catch (_) { /* still running — removed on the next update */ } }
}

function installApp() {
  const me = path.basename(process.execPath);
  if (process.platform !== 'win32') {
    console.log('[nightglass] --install is Windows-only. Elsewhere: put the binary on your PATH.');
    return;
  }
  if (!seaApi) {
    console.log('[nightglass] run --install from the packaged ' + BRAND + ' executable (a source checkout has nothing to install).');
    return;
  }
  const dir = programsDir();
  if (installManagedByInno(dir)) {
    console.log('[nightglass] ' + dir + ' is managed by the ' + BRAND + ' (formerly ' + FORMER_BRANDS.join(' / ') + ') installer.');
    console.log('  Update it with ' + BRAND + 'Setup.exe or the dashboard\'s one-click update;');
    console.log('  remove it from Settings > Apps. Nothing was changed.');
    return;
  }
  const target = installedExePath(dir);
  const changed = [];

  if (samePath(process.execPath, target)) {
    changed.push('already installed at ' + target + ' (no copy needed)');
  } else {
    try {
      fs.mkdirSync(dir, { recursive: true });
      replaceFileFrom(process.execPath, target);
      changed.push('copied ' + me + ' -> ' + target);
    } catch (e) {
      console.error('[nightglass] could not copy the executable to ' + target + ': ' + errMsg(e));
      console.error('[nightglass] if ' + BRAND + ' is running from there, stop it first:  ' + me + ' --stop');
      return;
    }
  }
  // Upgrading a v1/v2 --install folder: keep an EXISTING burnglass.exe /
  // pulse.exe as a same-bytes twin (never created; never the running file).
  for (const n of EXE_NAMES.slice(1)) {
    const twin = path.join(dir, n);
    if (!isFileAt(twin) || samePath(process.execPath, twin) || samePath(target, twin)) continue;
    try { replaceFileFrom(target, twin); changed.push('refreshed the compat copy ' + twin + ' (older shortcuts, hooks and sign-in entries point at it)'); }
    catch (e) { console.warn('[nightglass] could not refresh ' + twin + ': ' + errMsg(e) + ' (it keeps working; retry after stopping it)'); }
  }

  // Shortcuts point at the INSTALLED copy, not at wherever this exe was run
  // from (the download in ~/Downloads is often deleted afterwards). Old
  // "Burnglass" / "Pulse" shortcuts are replaced only when they point into
  // this folder — a portable copy's own shortcuts are not ours.
  const olds = shortcutTargets(shortcutCandidates().filter((p) => OLD_SHORTCUT_RE.test(p)));
  for (const [lnk, tgt] of Object.entries(olds)) {
    if (!pathInside(tgt, dir)) continue;
    try { fs.unlinkSync(lnk); changed.push('removed old shortcut ' + lnk); } catch (_) {}
  }
  try {
    fs.mkdirSync(startMenuDir(), { recursive: true });
    createShortcuts([{ path: startMenuLnk(), target, description: 'Start ' + BRAND + ' (local usage dashboard)' }]);
    changed.push('Start Menu shortcut -> ' + startMenuLnk());
  } catch (e) {
    console.warn('[nightglass] could not create the Start Menu shortcut: ' + errMsg(e));
  }
  if (installShortcuts(target)) changed.push('Desktop shortcuts "' + BRAND + '" and "' + BRAND + ' - Stop"');

  // Add/Remove Programs. HKCU\...\Uninstall is the per-user list, so this shows
  // up in Settings > Apps without any elevation.
  const vals = [
    ['DisplayName', 'REG_SZ', BRAND],
    ['DisplayVersion', 'REG_SZ', PULSE_VERSION],
    ['Publisher', 'REG_SZ', 'ReFxFrank'],
    ['InstallLocation', 'REG_SZ', dir],
    ['UninstallString', 'REG_SZ', `"${target}" --uninstall`],
    ['DisplayIcon', 'REG_SZ', target + ',0'],
    ['NoModify', 'REG_DWORD', '1'],
    ['NoRepair', 'REG_DWORD', '1'],
  ];
  try {
    for (const [name, type, data] of vals) {
      require('child_process').execFileSync(system32Exe('reg.exe'),
        ['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', data, '/f'],
        { windowsHide: true, timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] });
    }
    changed.push('registered in Add/Remove Programs (uninstall with:  ' + path.basename(target) + ' --uninstall)');
    // v1 / v2 --install's own entry for this same folder → one Apps entry, not two.
    for (const key of LEGACY_UNINSTALL_KEYS) {
      if (!samePath(stripTrailingSep(regQueryValue(key, 'InstallLocation') || ''), stripTrailingSep(dir))) continue;
      try { if (regDeleteKey(key)) changed.push('removed the old "' + key.split('\\').pop() + '" Add/Remove Programs entry'); } catch (_) {}
    }
  } catch (e) {
    console.warn('[nightglass] could not register in Add/Remove Programs: ' + errMsg(e));
  }

  // A sign-in entry (FROZEN value name 'Pulse') that launches a copy in this
  // folder (pulse.exe, burnglass.exe…) is re-pointed at nightglass.exe; one
  // elsewhere is not ours to touch.
  const st = startupState(true);
  if (st.enabled && pathInside(commandTarget(st.command), dir)) {
    const r = setStartup(true, target);
    if (r.ok) changed.push('run-at-startup entry now starts ' + target);
  }

  console.log('');
  console.log('[nightglass] installed v' + PULSE_VERSION + ':');
  for (const c of changed) console.log('  • ' + c);
  console.log('');
  console.log('  Your data stays in ' + appHome() + ' (config + archived history).');
  console.log('  Run at sign-in:  ' + path.basename(target) + ' --startup on   (off again with --startup off)');
  console.log('  Note: ' + BRAND + ' binaries are UNSIGNED, so Windows SmartScreen may warn');
  console.log('  the first time you run one. "More info" -> "Run anyway".');
  console.log('');
}

function uninstallApp() {
  if (process.platform !== 'win32') {
    console.log('[nightglass] --uninstall is Windows-only. Elsewhere: delete the binary you downloaded.');
    return;
  }
  if (!seaApi) {
    console.log('[nightglass] run --uninstall from the packaged ' + BRAND + ' executable (a source checkout was never installed).');
    return;
  }
  // The folder to remove: the one this exe runs from when it is an install
  // folder (the Apps entry's UninstallString runs exactly that), else the
  // folder --install would pick.
  const exeDir = path.dirname(process.execPath);
  const isInstallDir = (d) =>
    [BRAND, ...FORMER_BRANDS].some((b) => samePath(stripTrailingSep(d), stripTrailingSep(path.join(localProgramsDir(), b)))) ||
    ALL_UNINSTALL_KEYS.some((k) => samePath(stripTrailingSep(regQueryValue(k, 'InstallLocation') || ''), stripTrailingSep(d)));
  const dir = isInstallDir(exeDir) ? exeDir : programsDir();
  if (installManagedByInno(dir)) {
    console.log('[nightglass] ' + dir + ' was installed by the ' + BRAND + ' (formerly ' + FORMER_BRANDS.join(' / ') + ') installer —');
    console.log('  uninstall it from Settings > Apps so its own uninstaller cleans up. Nothing was changed.');
    return;
  }
  const removed = [], left = [], kept = [];

  // 1. Startup entry first — an uninstalled copy must not be launched at
  // sign-in. Only when it launches a copy in THIS folder.
  const st = startupState(true);
  if (st.enabled) {
    if (pathInside(commandTarget(st.command), dir)) {
      const r = setStartup(false);
      if (r.ok) removed.push('run-at-startup entry (' + STARTUP_RUN_KEY + '\\' + STARTUP_VALUE_NAME + ')');
      else left.push('startup entry — ' + r.error);
    } else {
      kept.push('run-at-startup entry — it starts ' + st.command + ', not this install');
    }
  }

  // 2. Add/Remove Programs entries that describe THIS folder.
  for (const key of ALL_UNINSTALL_KEYS) {
    const loc = regQueryValue(key, 'InstallLocation');
    if (loc == null || !samePath(stripTrailingSep(loc), stripTrailingSep(dir))) continue;
    try { if (regDeleteKey(key)) removed.push('Add/Remove Programs entry (' + key.split('\\').pop() + ')'); }
    catch (e) { left.push('Add/Remove Programs entry — ' + errMsg(e)); }
  }

  // 3. Shortcuts of any name whose target is inside this folder (every
  // Desktop candidate: the folder may be OneDrive-redirected).
  for (const [lnk, tgt] of Object.entries(shortcutTargets(shortcutCandidates()))) {
    if (!pathInside(tgt, dir)) continue;
    try { fs.unlinkSync(lnk); removed.push('shortcut ' + lnk); }
    catch (e) { if (e && e.code !== 'ENOENT') left.push('shortcut ' + lnk + ' — ' + errMsg(e)); }
  }

  // 4. The installed copies. Windows will not let a running process delete
  // its own image, so say so plainly instead of pretending it worked.
  let selfLeft = null;
  for (const n of [...EXE_NAMES, ...STRIP_NAMES]) {
    const f = path.join(dir, n);
    if (!fs.existsSync(f)) continue;
    if (samePath(process.execPath, f)) {
      selfLeft = f;
      left.push(f + ' — still running as this process; delete it after this exits');
      continue;
    }
    try { fs.unlinkSync(f); removed.push(f); }
    catch (e) {
      left.push(f + ' — ' + errMsg(e) + (String(errMsg(e)).match(/EBUSY|EPERM/) ? ' (stop it first:  ' + path.basename(process.execPath) + ' --stop)' : ''));
    }
  }
  if (!selfLeft) { try { fs.rmdirSync(dir); } catch (_) { /* other files there: leave the folder */ } }

  console.log('');
  console.log('[nightglass] uninstalled:');
  if (!removed.length) console.log('  • nothing to remove — ' + BRAND + ' was not installed in ' + dir);
  for (const r of removed) console.log('  • removed ' + r);
  for (const l of left) console.log('  ! could not remove ' + l);
  for (const k of kept) console.log('  • kept ' + k);
  console.log('');
  const homes = [appHome()];
  const legacyKept = legacyCompatHome(); // a separate Pulse folder — not a link to this home, not PulseAudio's
  if (legacyKept) homes.push(legacyKept);
  for (const h of homes) console.log('  KEPT: ' + h + ' — your config, budget and archived history are untouched.');
  console.log('  Delete a folder yourself if you want it gone.');
  if (selfLeft) console.log('  KEPT: ' + selfLeft + ' (this executable) — remove it manually.');
  console.log('');
}

// `--startup on|off|status` — the CLI face of the Run-key entry. Writes the
// registry directly rather than going through a running server: the entry is
// per-user state that exists with or without a server, and a running one picks
// the change up when its 30s read memo expires. Always exits 0.
function startupCli(mode) {
  const m = String(mode || 'status').trim().toLowerCase();
  const where = startupStubFile()
    ? 'stub file ' + startupStubFile() + ' (BURNGLASS_STARTUP_STUB)'
    : STARTUP_RUN_KEY + '\\' + STARTUP_VALUE_NAME;
  if (!startupSupported()) {
    console.log('[nightglass] run at startup is Windows-only.');
    console.log('[nightglass] on macOS/Linux use launchd / a systemd --user unit running:');
    console.log('        ' + startupCommand());
    return;
  }
  if (m !== 'on' && m !== 'off' && m !== 'status') {
    console.log('[nightglass] usage: ' + cliCommand() + ' --startup on|off|status  (got "' + mode + '")');
  }
  if (m === 'on' || m === 'off') {
    const r = setStartup(m === 'on');
    if (!r.ok) {
      console.error('[nightglass] could not ' + (m === 'on' ? 'enable' : 'disable') + ' run at startup: ' + r.error);
      return; // still exit 0 — a startup toggle is never worth a failing shell
    }
    if (m === 'on') {
      console.log('[nightglass] run at startup ENABLED.');
      console.log('  ' + where);
      console.log('  = ' + r.command);
      if (!seaApi) console.log('  (source checkout — the entry runs node with this script; it breaks if either moves)');
      console.log('  ' + BRAND + ' will start silently at sign-in (--no-open: no browser tab).');
      console.log('  Turn it off with:  ' + cliCommand() + ' --startup off');
    } else {
      console.log('[nightglass] run at startup DISABLED — removed ' + where);
    }
    return;
  }
  const s = startupState(true); // status must never answer from the memo
  console.log('[nightglass] run at startup: ' + (s.enabled ? 'ON' : 'off'));
  console.log('  ' + where);
  if (s.enabled) console.log('  = ' + s.command);
  console.log('  Change with:  ' + cliCommand() + ' --startup ' + (s.enabled ? 'off' : 'on'));
}
// The command a user types to run THIS copy again: its own file name when
// packaged (an upgraded install keeps burnglass.exe / pulse.exe), else node.
function cliCommand() { return seaApi ? path.basename(process.execPath) : 'node server.js'; }

// ---------------------------------------------------------------------------
// CONFIG + CLI ENTRY
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// EFFORT / MODE HOOK  (`--mode-hook`)
//
// What Claude Code exposes about effort, by version (code.claude.com docs):
//   - ≥ 2.1.212 it records the level actually sent on EVERY assistant
//     transcript entry (top-level `effort`) — authoritative, no hook needed;
//   - ≥ 2.1.133 hook commands get $CLAUDE_EFFORT (and tool-context events an
//     `effort.level` payload field), set only when the model supports effort;
//   - before 2.1.251 `/effort` persisted a top-level `effortLevel` in
//     settings.json; since then it saves per model under
//     `modelSettings.<canonical id>.effortLevel` (and user settings ignore a
//     top-level effortLevel for Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 and
//     newer). Defaults: Fable 5.2 / Opus 5.5 / Sonnet 5.5 / Haiku 5.5 medium,
//     Opus 4.7 xhigh, other models high.
// Registered as a SessionStart + UserPromptSubmit hook (see --effort-setup),
// this subcommand appends changes to the sidecar log that readModes() joins in
// — it matters for builds before 2.1.212 (whose transcripts carry no level)
// and for ULTRACODE, which no transcript records: the prompt keyword, and the
// `ultracode: true` settings key a session STARTS with (readConfiguredUltracode).
// It must never disturb a session: always exits 0, prints nothing, swallows
// every error. Writes ONLY to ~/.burnglass — reads ~/.claude (and Claude Code's
// file-based managed policy) but never writes there.
// ---------------------------------------------------------------------------

// The top-level `effortLevel` from Claude Code's settings, project-local over
// project over user. Purely read-only; a level string or null. Only for CLIs
// before 2.1.251, where it was exactly what `/effort` persisted: once ANY of
// the files has a `modelSettings` object (2.1.251+ only), $CLAUDE_EFFORT and
// the transcript already carry the real level, and a top-level effortLevel is
// a stale pre-2.1.251 save or one user settings ignore for the newest models —
// a settings read could then only paint a wrong chip on an entry that sent no
// level at all, so it returns null. (Known gap: a 2.1.251+ install that never
// saved a per-model level, with an old top-level value, on a model without
// effort support — that entry sent no level either, so nothing real is lost.)
function readConfiguredEffort(cwd) {
  const files = [];
  if (cwd && typeof cwd === 'string') {
    files.push(path.join(cwd, '.claude', 'settings.local.json'));
    files.push(path.join(cwd, '.claude', 'settings.json'));
  }
  files.push(path.join(claudeDir(), 'settings.json'));
  let found = null;
  for (const f of files) {
    let j;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { continue; }
    if (!j || typeof j !== 'object') continue;
    if (j.modelSettings && typeof j.modelSettings === 'object') return null;
    if (found !== null) continue;
    const v = j.effortLevel;
    if (typeof v === 'string' && v.trim()) found = v.trim();
    else if (typeof v === 'number' && isFinite(v)) found = String(v);
  }
  return found;
}

// Claude Code's file-based managed policy: managed-settings.json in the system
// directory, then every *.json in the managed-settings.d/ beside it, merged in
// alphabetical order (code.claude.com/docs/en/managed-settings). Read-only.
// MDM profiles, the registry and server-managed settings are not visible here.
// BURNGLASS_CLAUDE_MANAGED_SETTINGS (= PULSE_…) points at another file: a test
// hook, so the suites never read a real C:\Program Files policy.
function claudeManagedSettingsFile() {
  const o = envv('CLAUDE_MANAGED_SETTINGS');
  if (o) return o;
  if (process.platform === 'win32') return path.join(process.env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode', 'managed-settings.json');
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}
function readClaudeManagedSettings() {
  const out = [];
  const file = claudeManagedSettingsFile();
  const read = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) out.push(j); } catch (_) {} };
  read(file);
  try {
    const dir = path.join(path.dirname(file), 'managed-settings.d');
    for (const n of fs.readdirSync(dir).filter((x) => x.endsWith('.json') && !x.startsWith('.')).sort().slice(0, 64)) read(path.join(dir, n));
  } catch (_) { /* no drop-ins */ }
  return out; // later entries win
}
// A boolean settings key as Claude Code resolves it: managed > project local >
// shared project > user (the --settings level is invisible here). null = unset.
function readClaudeSettingBool(cwd, key) {
  const managed = readClaudeManagedSettings();
  for (let i = managed.length - 1; i >= 0; i--) if (typeof managed[i][key] === 'boolean') return managed[i][key];
  const files = [];
  if (cwd && typeof cwd === 'string') files.push(path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json'));
  files.push(path.join(claudeDir(), 'settings.json'));
  for (const f of files) {
    let j;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { continue; }
    if (j && typeof j[key] === 'boolean') return j[key];
  }
  return null;
}
// Models without `xhigh` effort (Opus / Sonnet 4.6 and older, Haiku 4.5,
// Claude 3): ultracode is unavailable on them (model-config: "Ultracode is
// unavailable when … the model doesn't support xhigh effort"). Unknown and
// newer models are assumed to support it.
const NO_XHIGH_MODEL_RE = /^claude-(?:3|(?:opus|sonnet|haiku)-4(?:-[0-6])?(?:-\d{8})?$)/;
// Does a session start with ultracode on because of the `ultracode: true`
// settings key? Best effort: it also needs dynamic workflows (not turned off by
// `disableWorkflows` or CLAUDE_CODE_DISABLE_WORKFLOWS — the /config toggle and
// a Pro plan's opt-in are invisible here) and a model with xhigh. Claude Code
// "reads this key but never writes it". `--effort ultracode`, `--settings`,
// SDK applyFlagSettings and MDM / server-managed policy stay invisible.
function readConfiguredUltracode(cwd, model) {
  if (readClaudeSettingBool(cwd, 'ultracode') !== true) return false;
  if (readClaudeSettingBool(cwd, 'disableWorkflows') === true) return false;
  const dw = String(process.env.CLAUDE_CODE_DISABLE_WORKFLOWS || '').trim().toLowerCase();
  if (dw && dw !== '0' && dw !== 'false') return false;
  const m = canonicalClaudeModel(String(model || '').replace(/\[[^\]]*\]$/, '').trim().toLowerCase());
  if (m && NO_XHIGH_MODEL_RE.test(m)) return false;
  return true;
}

function runModeHook() {
  try {
    let raw = '';
    try { raw = fs.readFileSync(0, 'utf8'); } catch (_) {}
    let p = {};
    try { p = raw.trim() ? JSON.parse(raw) : {}; } catch (_) {}

    const sessionId = p.session_id || '';
    if (!sessionId) return;

    // Where the effort level comes from, in priority order:
    //   1. p.effort.level / p.effort — the hook payload (tool-context events;
    //      SessionStart / UserPromptSubmit carry none today);
    //   2. $CLAUDE_EFFORT — the level Claude Code RESOLVED for this session
    //      (≥ 2.1.133, set only when the model supports effort);
    //   3. $CLAUDE_CODE_EFFORT_LEVEL — the user's raw request, which a cap or
    //      an unsupported level can change, so it comes after the resolved one;
    //   4. the settings fallback (readConfiguredEffort) — only when none of
    //      the above named anything.
    // A named non-level (auto / unset / default …: no level is sent) records
    // NOTHING and never falls back to settings — written verbatim it painted an
    // "auto" chip and effort-spend bucket on every entry of such a session.
    // Any other value is recorded verbatim, so a future level name survives.
    let effort = null;
    const pe = p.effort && typeof p.effort === 'object' ? p.effort.level : p.effort;
    let named = null;
    for (const c of [pe, process.env.CLAUDE_EFFORT, process.env.CLAUDE_CODE_EFFORT_LEVEL]) {
      if ((typeof c === 'string' && c.trim()) || (typeof c === 'number' && isFinite(c))) { named = String(c).trim(); break; }
    }
    if (named !== null) effort = NON_EFFORT_LEVELS.has(named.toLowerCase()) ? null : named;
    else effort = readConfiguredEffort(p.cwd);

    const prompt = typeof p.prompt === 'string' ? p.prompt : '';
    // The `ultracode: true` settings key applies when a session STARTS — only
    // source "startup" (a new session). Not "compact" (the same live session,
    // where an `/effort ultracode off` must stay off) and not "resume", where
    // Claude Code keeps a session's earlier off (2.1.314 fixed background and
    // cloud sessions turning it back on at their next start); clear / fork are
    // unverified and left out.
    const ucSetting = p.hook_event_name === 'SessionStart' && p.source === 'startup'
      && readConfiguredUltracode(p.cwd, p.model);
    const ultracode = ucSetting || /\bultracode\b/i.test(prompt) || /^ultracode$/i.test(effort || '');
    if (!effort && !ultracode) return;

    const rec = { ts: Date.now(), sessionId, event: p.hook_event_name || '', effort: effort || null };
    if (ultracode) rec.ultracode = true;
    // Marks a session whose ULTRA came from the settings key: its later
    // snapshots' ultracode:false is an absence, not an "off" (mergeModes).
    if (ucSetting) rec.ultracodeSetting = true;
    if (p.model) rec.model = String(p.model);

    const file = modesFilePath();
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (_) {}

    // Append only when something changed for this session (hooks fire every
    // prompt; the log should only grow on change).
    try {
      const st = fs.statSync(file);
      if (st.size > 0 && st.size < 10 * 1024 * 1024) {
        const tail = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
        for (let i = tail.length - 1; i >= 0 && i >= tail.length - 200; i--) {
          let last;
          try { last = JSON.parse(tail[i]); } catch (_) { continue; }
          if (last.sessionId !== sessionId) continue;
          if (last.effort === rec.effort && !!last.ultracode === !!rec.ultracode) return;
          break;
        }
      }
    } catch (_) {}

    fs.appendFileSync(file, JSON.stringify(rec) + '\n');
  } catch (_) {}
}

// `--effort-setup` — print (never write) the settings.json snippet that
// enables effort logging. Pulse never modifies ~/.claude itself.
function effortSetup() {
  const cmdValue = seaApi
    ? `${q(process.execPath)} --mode-hook`
    : `${q(process.execPath)} ${q(__filename)} --mode-hook`;
  const hookEntry = [{ hooks: [{ type: 'command', command: cmdValue }] }];
  const snippet = { hooks: { SessionStart: hookEntry, UserPromptSubmit: hookEntry } };

  const settingsPath = path.join(claudeDir(), 'settings.json');
  console.log('\n' + BRAND + ' — effort logging setup');
  console.log('─'.repeat(64));
  console.log('Claude Code 2.1.212 and newer records the effort level on every');
  console.log('message, and ' + BRAND + ' reads it (and `/effort` commands) straight from');
  console.log('your transcripts — that needs NO setup and works retroactively.');
  console.log('This optional hook covers what transcripts never show: the level on');
  console.log('Claude Code builds before 2.1.212, and a session that starts with');
  console.log('ultracode on because a settings file has "ultracode": true.');
  console.log('');
  printExistingIntegration('effort-hook', cmdValue);
  console.log(`1. Open:  ${settingsPath}`);
  console.log('   (create it if missing; if a "hooks" section exists, merge the');
  console.log('   two entries into it instead of replacing it)');
  console.log('');
  console.log('2. Add:');
  console.log(JSON.stringify(snippet, null, 2));
  console.log('');
  console.log('3. Restart your Claude Code sessions. New sessions log their');
  console.log(`   effort level to ${modesFilePath()}`);
  console.log('   and ' + BRAND + ' picks it up automatically (nothing is ever written');
  console.log('   under ~/.claude by ' + BRAND + ').');
  console.log('');
  console.log('Note: ultracode started by `--effort ultracode`, `--settings`, an SDK');
  console.log('request or an MDM / server-managed policy leaves no trace ' + BRAND + ' can');
  console.log('read; typing "ultracode" in a prompt or `/effort ultracode` always shows.');
  console.log('');
}

function q(s) {
  return /[\s"]/.test(s) ? '"' + s.replace(/"/g, '\\"') + '"' : s;
}

// ---------------------------------------------------------------------------
// `--statusline` — a Claude Code status line fed by Pulse.
// Claude Code pipes a JSON payload on stdin (model, context %, cost,
// rate_limits, …) and displays our stdout. We enrich it with Pulse's CACHED
// numbers — today's cross-tool spend, the current 5-hour block, official meter
// percentages — fetched from the running server over loopback, so the status
// line reflects ALL your usage without ever hitting a provider endpoint itself
// (the server is the single, throttled poller). Fast, and fail-open: any error
// still prints a useful line from the stdin payload alone, and we always exit 0
// (a non-zero exit blanks the status line).
// ---------------------------------------------------------------------------
// maxBytes guards a runaway response. The statusline feed is tiny; --summary
// pulls the full payload, which with two years of month periods is comfortably
// larger than 1 MB — hence the parameter rather than a shared constant.
function slHttpGetJson(url, timeoutMs, cb, maxBytes) {
  let done = false;
  const cap = maxBytes || 1e6;
  const finish = (e, d) => { if (!done) { done = true; cb(e, d); } };
  try {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return finish(new Error('HTTP ' + res.statusCode)); }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; if (body.length > cap) req.destroy(new Error('too large')); });
      res.on('end', () => { try { finish(null, JSON.parse(body)); } catch (e) { finish(e); } });
      res.on('error', finish);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', finish);
  } catch (e) { finish(e); }
}

// Claude Code's stdin `rate_limits` → the body for POST /api/meters/observe
// (only well-formed 5-hour / weekly entries), or null. Claude Code sends
// rate_limits only to claude.ai Pro / Max / Ultra subscribers (or behind a
// Claude apps gateway, which carries `spend_limit` instead — shown by
// formatStatusline, never forwarded), only after a session's first API reply,
// and each window may be absent on its own (code.claude.com/docs/en/statusline).
// Two additive tags let the server tell a NEW reading from a redraw:
//   sid = the first 16 hex of sha256(session_id) — the raw id never leaves here;
//   api = cost.total_api_duration_ms, which grows with every API reply.
function statuslineObservations(ctx) {
  const rl = ctx && ctx.rate_limits;
  if (!rl || typeof rl !== 'object') return null;
  const out = {};
  for (const k of ['five_hour', 'seven_day']) {
    const v = rl[k];
    if (v && typeof v.used_percentage === 'number' && isFinite(v.used_percentage)) {
      out[k] = { used_percentage: v.used_percentage, resets_at: typeof v.resets_at === 'number' ? v.resets_at : null };
    }
  }
  if (!Object.keys(out).length) return null;
  const sid = ctx.session_id;
  const api = ctx.cost && typeof ctx.cost === 'object' ? Number(ctx.cost.total_api_duration_ms) : NaN;
  if (typeof sid === 'string' && sid && sid.length <= 200 && isFinite(api) && api >= 0) {
    out.sid = crypto.createHash('sha256').update(sid).digest('hex').slice(0, 16);
    out.api = api;
  }
  return out;
}
function slHttpPostJson(url, body, timeoutMs, cb) {
  let done = false;
  const finish = (e) => { if (!done) { done = true; cb(e || null); } };
  try {
    const data = JSON.stringify(body);
    const req = http.request(url, {
      method: 'POST',
      timeout: timeoutMs,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-Pulse': '1' },
    }, (res) => { res.resume(); res.on('end', () => finish()); res.on('error', finish); });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', finish);
    req.end(data);
  } catch (e) { finish(e); }
}

function slDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h > 0) return h + 'h' + (m ? m + 'm' : '');
  if (m > 0) return m + 'm';
  return s + 's';
}
function formatStatusline(ctx, data) {
  const noColor = !!process.env.NO_COLOR;
  const wrap = (open, s) => noColor ? s : '\x1b[' + open + 'm' + s + '\x1b[0m';
  const dim = (s) => wrap('2', s);
  const bold = (s) => wrap('1', s);
  const accent = (s) => wrap('38;5;141', s);
  const heat = (pct) => (s) => wrap(pct >= 85 ? '38;5;167' : pct >= 60 ? '38;5;179' : '38;5;71', s);
  const seg = [];

  const model = (ctx.model && (ctx.model.display_name || ctx.model.id)) || 'Claude';
  seg.push(accent('◉ ' + model));

  const cw = ctx.context_window;
  if (cw && typeof cw.used_percentage === 'number') {
    const p = Math.round(cw.used_percentage);
    seg.push(dim('ctx ') + heat(p)(p + '%'));
  }

  if (data && data.today) {
    seg.push(dim('today ') + bold(fmtMoney(data.today.cost, data.currency)));
    // No "5h" on an account without a 5-hour limit (verified Ultra): the block
    // there is only a local grouping, and a countdown would read as a limit.
    if (data.block && !data.block.noLimit) {
      const left = data.block.endsAt - Date.now();
      seg.push(dim('5h ') + bold(fmtMoney(data.block.cost, data.currency)) + (left > 0 ? dim(' ' + slDur(left)) : ''));
    }
  }

  // Weekly %: prefer Pulse's official meter (all devices); fall back to the
  // rate_limits Claude Code itself passes on stdin.
  let wk = data && data.meters && typeof data.meters.claudeWeekly === 'number' ? data.meters.claudeWeekly : null;
  if (wk == null && ctx.rate_limits && ctx.rate_limits.seven_day && typeof ctx.rate_limits.seven_day.used_percentage === 'number') {
    wk = Math.round(ctx.rate_limits.seven_day.used_percentage);
  }
  if (wk != null) seg.push(dim('wk ') + heat(wk)(wk + '%'));
  if (data && data.meters && typeof data.meters.codexWeekly === 'number') {
    seg.push(dim('cx ') + heat(data.meters.codexWeekly)(data.meters.codexWeekly + '%'));
  }

  // Claude apps gateway spend limit (Claude Code >= 2.1.251): rate_limits.spend_limit =
  // {used_percentage 0-100 (above 100 once over), resets_at unix s, and optionally
  // used_usd / limit_usd / period}. The dollar fields need >= 2.1.284 on both sides,
  // can lag about 5 min and may be absent; used_usd is the gateway's own estimate,
  // not a bill (code.claude.com/docs/en/statusline#spend-limit-fields). Read from
  // stdin only — never sent to the server, never in any $ total — and `period` is
  // an enum whitelist, so raw stdin text never reaches the terminal.
  const sl = ctx.rate_limits && typeof ctx.rate_limits === 'object' ? ctx.rate_limits.spend_limit : null;
  if (sl && typeof sl === 'object' && typeof sl.used_percentage === 'number' && isFinite(sl.used_percentage)
      && sl.used_percentage >= 0 && !(typeof sl.resets_at === 'number' && sl.resets_at * 1000 <= Date.now())) {
    const p = Math.round(sl.used_percentage);
    const fin = (v) => typeof v === 'number' && isFinite(v);
    const usd = fin(sl.used_usd) && sl.used_usd >= 0 && fin(sl.limit_usd) && sl.limit_usd > 0;
    const PERIODS = { daily: ' day', weekly: ' week', monthly: ' month' };
    const per = typeof sl.period === 'string' && Object.prototype.hasOwnProperty.call(PERIODS, sl.period) ? PERIODS[sl.period] : '';
    const cur = data && data.currency;
    seg.push(dim('spend ') + heat(p)(usd ? fmtMoney(sl.used_usd, cur) + '/' + fmtMoney(sl.limit_usd, cur) : p + '%')
      + (usd && per ? dim(per) : ''));
  }

  return seg.join(noColor ? ' · ' : dim(' · '));
}

function runStatusline() {
  let input = '';
  let finished = false;
  const guard = setTimeout(() => finish(), 1500); // stdin should be instant; never hang the shell
  const finish = () => {
    if (finished) return; finished = true; clearTimeout(guard);
    let ctx = {};
    try { ctx = JSON.parse(input) || {}; } catch (_) {}
    const rt = readRuntimeFile();
    const host = (rt && rt.host) || '127.0.0.1';
    const port = (rt && rt.port) || (process.env.PORT ? parseInt(process.env.PORT, 10) : 4747);
    // Hand the server the 5-hour / weekly readings Claude Code just gave us
    // (from its own API response headers), so the dashboard's meters stay live
    // without asking Anthropic's usage endpoint. Fire-and-forget, short timeout.
    const obs = statuslineObservations(ctx);
    let posting = !!obs, afterPost = null;
    if (obs) {
      slHttpPostJson('http://' + host + ':' + port + '/api/meters/observe', obs, 300, () => {
        posting = false;
        if (afterPost) afterPost();
      });
    }
    slHttpGetJson('http://' + host + ':' + port + '/api/statusline', 700, (err, data) => {
      let line;
      try { line = formatStatusline(ctx, err ? null : data); }
      catch (_) { line = (ctx.model && (ctx.model.display_name || ctx.model.id)) || BRAND; }
      // Exit from the write callback: process.exit() before stdout (a pipe)
      // flushes would truncate the line to nothing. A short backstop timer
      // guarantees we still exit if the callback never fires (or the
      // observation POST hangs).
      const bail = setTimeout(() => process.exit(0), 400);
      if (bail.unref) bail.unref();
      const exit = () => process.exit(0);
      try { process.stdout.write(line + '\n', () => { if (posting) afterPost = exit; else exit(); }); }
      catch (_) { process.exit(0); }
    });
  };
  try {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { input += d; if (input.length > 1e6) finish(); });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  } catch (_) { finish(); }
}

// ---------------------------------------------------------------------------
// `--summary` — the dashboard's headline numbers in the terminal, no browser.
// Same discovery + fail-open discipline as --statusline: ask the RUNNING server
// (it already has everything parsed and cached) via ~/.burnglass/server.json, and
// only fall back to an in-process build when nothing is listening. Always
// exits 0 — a summary that fails to format must never break a shell script.
// ---------------------------------------------------------------------------
function summaryLines(s) {
  const noColor = !!process.env.NO_COLOR || !process.stdout.isTTY;
  const wrap = (open, t) => noColor ? t : '\x1b[' + open + 'm' + t + '\x1b[0m';
  const dim = (t) => wrap('2', t);
  const bold = (t) => wrap('1', t);
  const accent = (t) => wrap('38;5;141', t);
  const heat = (pct, t) => wrap(pct >= 85 ? '38;5;167' : pct >= 60 ? '38;5;179' : '38;5;71', t);
  const out = [];
  const row = (label, value, tail) => out.push('  ' + dim(label.padEnd(10)) + value + (tail ? ' ' + dim(tail) : ''));

  out.push('');
  // The answering server may be an older one (a running 2.7.x says Burnglass).
  out.push('  ' + accent((cleanBrand(s.brand) || (s.version ? instanceName(s.version) : BRAND)) + ' v' + (s.version || PULSE_VERSION)) + dim(' — usage summary'));
  out.push('');

  const p30 = (s.periods || []).find((p) => p.key === 'last30');
  // The same 7 calendar days as the dashboard's Last 7 days (a server older
  // than 2.2 has no last7 period: its rolling week).
  const p7 = (s.periods || []).find((p) => p.key === 'last7');
  const cur = s.currency;
  const spend = (label, o) => { if (o) row(label, bold(fmtMoney(o.cost || 0, cur).padStart(9)), fmtTok(o.tokens || 0) + ' tokens'); };
  spend('today', s.today);
  spend('7 days', p7 || s.week);
  spend('30 days', p30);
  // The Anthropic API source's part of those 30 days (opt-in; recent hours are
  // list-price estimates until the billed figure covers them).
  const api30 = p30 && p30.bySource && p30.bySource[API_SOURCE];
  if (api30 && api30.cost) {
    const est = Array.isArray(s.estimatedSources) && s.estimatedSources.includes(API_SOURCE);
    row('api', fmtMoney(api30.cost, cur).padStart(9), 'of the 30 days: Anthropic API' + (est ? ' (recent hours estimated)' : ''));
  }

  // Meter percentages, when the (opt-in) account meters are on. Codex's come
  // from the local rollout snapshots, so they can be present on their own.
  const meterRows = [];
  const buckets = (s.meters && s.meters.enabled && Array.isArray(s.meters.buckets)) ? s.meters.buckets : [];
  // A window that rolled over since the reading (stale) has no current % to print.
  const fh = buckets.find((b) => b.key === 'five_hour' && !b.stale);
  const wk = buckets.find((b) => (b.key === 'seven_day' || b.key === 'seven_day_overall') && !b.stale);
  if (fh) meterRows.push(['5h', fh]);
  if (wk) meterRows.push(['weekly', wk]);
  // The weekly window by LENGTH (codexWindowIsWeekly), not by slot key.
  const cx = (s.codexMeters && Array.isArray(s.codexMeters.buckets) ? s.codexMeters.buckets : [])
    .find((b) => codexWindowIsWeekly(b) && !b.stale);
  if (cx) meterRows.push(['codex wk', cx]);
  // An account with no 5-hour limit (verified Ultra) says so instead of
  // silently leaving the row out (additive meters.noFiveHour; an older server
  // never sends it).
  const noFive = !fh && !!(s.meters && s.meters.enabled && s.meters.noFiveHour);
  if (meterRows.length || noFive) {
    out.push('');
    if (noFive) row('5h', dim('none'.padStart(9)), 'no 5-hour limit on this account');
    for (const [label, b] of meterRows) {
      const pct = Math.round(b.pct || 0);
      const left = b.resetsAt && b.resetsAt > Date.now() ? 'resets in ' + slDur(b.resetsAt - Date.now()) : '';
      row(label, heat(pct, (pct + '%').padStart(9)), left); // pad the plain text, THEN color — escapes have width 0
    }
  }

  const pv = s.planValue;
  if (pv && pv.configured) {
    out.push('');
    const mult = pv.multiplier != null ? pv.multiplier.toFixed(1) + 'x' : '—';
    // Re-strip on render: the label is printed outside the colour gate, so a
    // control character stored by an older Pulse must not reach the terminal.
    const plabel = pv.label ? stripControl(pv.label) : '';
    // Claude fast mode is in the 30-day spend but a Claude subscription pays it
    // from usage credits, not the plan (additive fastCredits30).
    const fastTail = typeof pv.fastCredits30 === 'number' && pv.fastCredits30 > 0
      ? ' (incl. ' + fmtMoney(pv.fastCredits30, cur) + ' Claude fast mode, billed to usage credits)' : '';
    const apiTail = typeof pv.apiExcluded30 === 'number' && pv.apiExcluded30 > 0 ? ' (Anthropic API not included)' : '';
    row('plan', bold(mult), (plabel ? plabel + ' · ' : '') + fmtMoney(pv.cost, cur) + '/mo vs ' + fmtMoney(pv.spend30, cur) + ' in 30 days' + fastTail + apiTail);
  }

  const byModel = (p30 && p30.byModel) || {};
  const top = Object.keys(byModel).sort((a, b) => byModel[b].cost - byModel[a].cost).slice(0, 3);
  if (top.length) {
    out.push('');
    out.push('  ' + dim('top models (30 days)'));
    for (const m of top) out.push('    ' + m.padEnd(26) + bold(fmtMoney(byModel[m].cost, cur).padStart(9)));
  }
  out.push('');
  return out.join('\n');
}

function runSummary() {
  const done = (text) => {
    const bail = setTimeout(() => process.exit(0), 400); // stdout is a pipe; never hang
    if (bail.unref) bail.unref();
    try { process.stdout.write(text + '\n', () => process.exit(0)); }
    catch (_) { process.exit(0); }
  };
  const render = (s) => {
    let text;
    try { text = summaryLines(s); }
    catch (_) { text = '\n  ' + BRAND + ' — summary unavailable (could not format the payload).\n'; }
    done(text);
  };
  const local = () => {
    // Nothing listening: parse in this process. Slower and it can't see the
    // server's cached meters, but it is the same code path the server runs.
    // parseAll and the pricing table narrate to the console; a readout piped
    // into another command has to be the readout alone, so mute them for the
    // build and restore before anything else can need them.
    const saved = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    let s = null, err = null;
    try { s = buildSummary(null, { background: true }); } catch (e) { err = e; }
    [console.log, console.warn, console.error] = saved;
    if (err) return done('\n  ' + BRAND + ' — could not read your usage logs: ' + (err.message || err) + '\n');
    render(s);
  };
  const rt = readRuntimeFile();
  const host = (rt && rt.host) || '127.0.0.1';
  const port = (rt && rt.port) || (process.env.PORT ? parseInt(process.env.PORT, 10) : 4747);
  slHttpGetJson('http://' + host + ':' + port + '/api/summary', 4000, (err, data) => {
    if (err || !data) return local();
    render(data);
  }, 32e6);
}

// ---------------------------------------------------------------------------
// CLAUDE CODE INTEGRATIONS — READ-ONLY health check
// The status line and the effort hook live in Claude Code's settings.json as
// an ABSOLUTE path to whichever exe printed the snippet (…\Programs\Pulse\
// pulse.exe, ~/Downloads/pulse-linux, ~/pulse/server.js …). The rename keeps
// those paths valid (in-place self-update, the installer's compat twin) —
// they only break if the file is deleted. Nightglass may never write under
// ~/.claude, so the fix is detection: parse the commands that carry
// --statusline / --mode-hook, resolve their target, and say so (server log,
// payload.integrations, the setup printers) when it no longer exists.
// ---------------------------------------------------------------------------
// First token of a command line ("quoted" or bare); for `node <script>` the
// script. Returns '' when there is nothing path-like. commandToken keeps a
// leading ~ as written; commandTarget expands it (the display form).
function commandTarget(cmd) { return expandTilde(commandToken(cmd)); }
function commandToken(cmd) {
  const toks = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(cmd || ''))) && toks.length < 12) toks.push(m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]);
  // Skip a leading `env` and NAME=value assignments — a value there may be a
  // secret, and it is never the program anyway.
  while (toks.length && (toks[0] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[0]))) toks.shift();
  if (!toks.length) return '';
  let t = toks[0];
  if (/^node(\.exe)?$/i.test(path.basename(t)) && toks[1] && !toks[1].startsWith('-')) t = toks[1];
  return t;
}
function isTildePath(t) { return t === '~' || t.startsWith('~/') || t.startsWith('~\\'); }
function expandTilde(t) { return t && isTildePath(t) ? path.join(os.homedir(), t.slice(1)) : t; }
// Does the command's target exist? true / false, or null when it cannot be
// VERIFIED from here — never a false "missing" (that is a permanent warning
// bar over a status line that works). On Windows, Claude Code runs these
// commands through Git Bash: `/c/Users/…` (and `/cygdrive/c/…`) is the MSYS
// spelling of `C:\Users\…` and is checked as such; any other drive-less
// rooted path (`/usr/bin/…`, `\foo`) is a Git Bash mount or the current
// drive — unverifiable; and `~` is Git Bash's $HOME, which need not be the
// profile folder, so a tilde path that is not found there is unknown, not
// gone. opts (tests): { platform, home, exists }.
function integrationTargetExists(raw, opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const exists = o.exists || fs.existsSync;
  if (!raw) return null;
  let t = String(raw);
  const tilde = isTildePath(t);
  if (tilde) t = P.join(o.home || os.homedir(), t.slice(1));
  else if (win) {
    const m = /^\/(?:cygdrive\/)?([a-zA-Z])(?:\/(.*))?$/.exec(t);
    if (m) t = m[1].toUpperCase() + ':\\' + (m[2] || '').replace(/\//g, '\\');
    else if (/^[\\/](?![\\/])/.test(t)) return null; // rooted, no drive: not checkable
  }
  if (!P.isAbsolute(t)) return null; // on PATH, relative, $VAR/…, %VAR%\…
  if (exists(t)) return true;
  return win && tilde ? null : false;
}
let integrationsMemo = { sig: '', list: [] };
// An older product name (burnglass*, pulse*) still works: every /api route the
// status line and the hook call is frozen (additive changes only), so an older
// copy keeps talking to this server. Only a file in THIS exe's folder is kept
// current (the in-place update refreshes the compat twins there); a stale
// portable copy elsewhere, or any copy when running from source, stays on its
// own version. The running copy's OWN file name is never "old": a self-updated
// install keeps burnglass.exe / pulse.exe.
const LEGACY_EXE_RE = new RegExp('^(?:' + EXE_BASES.slice(1).join('|') + ')([.-]|$)', 'i');
function legacyExeName(target) {
  if (!target) return false;
  const b = path.basename(String(target).replace(/\\/g, '/'));
  if (!LEGACY_EXE_RE.test(b)) return false;
  return !(seaApi && b.toLowerCase() === path.basename(process.execPath).toLowerCase());
}
function claudeIntegrations() {
  const f = path.join(claudeDir(), 'settings.json');
  let st;
  try { st = fs.statSync(f); } catch (_) { return []; }
  const sig = f + ':' + st.mtimeMs + ':' + st.size;
  if (integrationsMemo.sig === sig) return integrationsMemo.list;
  const list = [];
  let j = null;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) {}
  const add = (kind, command, event) => {
    if (typeof command !== 'string') return;
    const flag = kind === 'statusline' ? '--statusline' : '--mode-hook';
    if (!command.includes(flag)) return;
    const raw = commandToken(command);
    const target = expandTilde(raw);
    list.push({
      kind, event: event || null, command, target: target || null,
      exists: integrationTargetExists(raw), // null = not a path we can check (on PATH, env var, Git Bash mount…)
      legacyName: legacyExeName(target),
    });
  };
  if (j && typeof j === 'object') {
    if (j.statusLine && typeof j.statusLine === 'object') add('statusline', j.statusLine.command);
    if (j.hooks && typeof j.hooks === 'object') {
      for (const ev of Object.keys(j.hooks)) {
        const arr = Array.isArray(j.hooks[ev]) ? j.hooks[ev] : [];
        for (const g of arr) for (const h of (g && Array.isArray(g.hooks) ? g.hooks : [])) add('effort-hook', h && h.command, ev);
      }
    }
  }
  integrationsMemo = { sig, list };
  return list;
}
let integrationsWarned = '';
function warnBrokenIntegrations() {
  let broken = [];
  try { broken = claudeIntegrations().filter((i) => i.exists === false); } catch (_) {}
  const key = broken.map((b) => b.kind + b.target).join('|');
  if (!broken.length || key === integrationsWarned) return;
  integrationsWarned = key;
  const me = seaApi ? path.basename(process.execPath) : 'node server.js';
  for (const b of broken) {
    console.warn('[nightglass] Claude Code ' + (b.kind === 'statusline' ? 'status line' : 'effort hook (' + b.event + ')') +
      ' points at a file that no longer exists: ' + b.target + ' — run `' + me + ' ' +
      (b.kind === 'statusline' ? '--statusline-setup' : '--effort-setup') + '` for the command to paste (' + BRAND + ' never edits ~/.claude).');
  }
}
// For the setup printers: what an existing entry of this kind needs.
function printExistingIntegration(kind, cmdValue) {
  let mine = [];
  try { mine = claudeIntegrations().filter((i) => i.kind === kind); } catch (_) {}
  const cur = mine.find((i) => i.command !== cmdValue);
  if (!cur) return;
  if (cur.exists === false) {
    console.log('! Your settings.json currently runs ' + cur.target + ',');
    console.log('  which no longer exists. Replace that command with the one below.');
  } else {
    console.log('Note: your settings.json already runs:  ' + cur.command);
    console.log('  ' + (cur.legacyName ? 'That older ' + FORMER_BRANDS.join(' / ') + ' name still works; to' : 'To') + ' use THIS copy instead, replace it with the command below.');
  }
  console.log('');
}

// `--statusline-setup` — print (never write) the settings.json snippet. As with
// --effort-setup, Pulse never edits ~/.claude itself.
function statuslineSetup() {
  const cmdValue = seaApi
    ? `${q(process.execPath)} --statusline`
    : `${q(process.execPath)} ${q(__filename)} --statusline`;
  const snippet = { statusLine: { type: 'command', command: cmdValue, padding: 0, refreshInterval: 30 } };
  const settingsPath = path.join(claudeDir(), 'settings.json');
  console.log('\n' + BRAND + ' — status line setup');
  console.log('─'.repeat(64));
  console.log('Adds a Claude Code status line fed by ' + BRAND + ': your model + context');
  console.log('from Claude Code, plus today\'s cross-tool spend, the current 5-hour');
  console.log('block, and official meter %s that ' + BRAND + ' already caches (so the');
  console.log('status line never polls a provider endpoint itself).');
  console.log('');
  printExistingIntegration('statusline', cmdValue);
  console.log(`1. Make sure ${BRAND} is running (the status line reads it over loopback).`);
  console.log('');
  console.log(`2. Open:  ${settingsPath}`);
  console.log('   (create it if missing; merge this key if the file already exists)');
  console.log('');
  console.log('3. Add:');
  console.log(JSON.stringify(snippet, null, 2));
  console.log('');
  console.log('4. Start a new Claude Code session. ' + BRAND + ' never writes under ~/.claude;');
  console.log('   if ' + BRAND + ' is stopped the line still shows model + context from');
  console.log('   Claude Code alone. Set NO_COLOR=1 to disable the ANSI colors.');
  console.log('');
}

function parseArgs(argv) {
  const out = {
    port: null, host: null, inspectSchema: false, modeHook: false, effortSetup: false,
    noOpen: false, noDaemon: false, daemonChild: false, afterUpdate: false,
    noUpdateCheck: false, version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') { out.port = parseInt(argv[++i], 10); }
    else if (a.startsWith('--port=')) { out.port = parseInt(a.slice(7), 10); }
    else if (a === '--host') { out.host = argv[++i]; }
    else if (a.startsWith('--host=')) { out.host = a.slice(7); }
    else if (a === '--inspect-schema') { out.inspectSchema = true; }
    else if (a === '--mode-hook') { out.modeHook = true; }
    else if (a === '--effort-setup') { out.effortSetup = true; }
    else if (a === '--summary') { out.summary = true; }
    else if (a === '--statusline') { out.statusline = true; }
    else if (a === '--statusline-setup') { out.statuslineSetup = true; }
    else if (a === '--no-open') { out.noOpen = true; }
    else if (a === '--tray') { out.tray = true; }
    else if (a === '--no-daemon') { out.noDaemon = true; }
    else if (a === '--daemon-child') { out.daemonChild = true; }
    else if (a === '--after-update') { out.afterUpdate = true; }
    else if (a === '--no-update-check') { out.noUpdateCheck = true; }
    else if (a === '--stop') { out.stop = true; }
    else if (a === '--install-shortcuts') { out.installShortcuts = true; }
    // `--startup` alone is a status read, so a missing argument is not an error.
    else if (a === '--startup') { out.startup = argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : 'status'; }
    else if (a.startsWith('--startup=')) { out.startup = a.slice(10) || 'status'; }
    else if (a === '--install') { out.install = true; }
    else if (a === '--uninstall') { out.uninstall = true; }
    else if (a === '--version' || a === '-v') { out.version = true; }
    else if (a === '--help' || a === '-h') { out.help = true; }
  }
  return out;
}

function updateCheckEnabled(args) {
  if (args.noUpdateCheck || envv('NO_UPDATE_CHECK')) return false;
  return readConfig().updateCheck !== false;
}

function serverOpts(args) {
  return {
    // After a self-update the existing dashboard tab reloads itself — opening
    // another tab would duplicate it.
    open: !args.noOpen && !args.afterUpdate,
    updateCheck: updateCheckEnabled(args),
    // Windows tray icon: --tray flag or {"tray": true} in config.
    tray: !!args.tray || readConfig().tray === true,
    // an updated/replacing instance may need a moment for the old one's port
    retryBindUntil: (args.afterUpdate || args.daemonChild) ? Date.now() + 10000 : 0,
  };
}

function resolvePort(args) {
  if (args.port && !isNaN(args.port)) return args.port;
  if (process.env.PORT && !isNaN(parseInt(process.env.PORT, 10))) return parseInt(process.env.PORT, 10);
  return 4747;
}

function resolveHost(args) {
  return args.host || process.env.HOST || '127.0.0.1';
}

// Phase 0 helper: print the observed top-level keys and usage keys from a
// handful of real records so accessors can be confirmed against real data.
function inspectSchema() {
  const files = walkJsonl(projectsRoot());
  console.log(`[nightglass] --inspect-schema: found ${files.length} .jsonl file(s) under ${projectsRoot()}`);
  const topKeys = {}, msgKeys = {}, usageKeys = {}, entrypoints = {}, models = {};
  let sampled = 0, assistantWithUsage = 0;
  const SAMPLE_FILES = 8, SAMPLE_RECS = 200;

  for (const f of files.slice(0, SAMPLE_FILES)) {
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    let n = 0;
    for (const line of raw.split('\n')) {
      if (!line || n >= SAMPLE_RECS) continue;
      n++;
      let rec; try { rec = JSON.parse(line); } catch (_) { continue; }
      sampled++;
      for (const k of Object.keys(rec)) topKeys[k] = (topKeys[k] || 0) + 1;
      if (rec.entrypoint) entrypoints[rec.entrypoint] = (entrypoints[rec.entrypoint] || 0) + 1;
      if (rec.message && typeof rec.message === 'object') {
        for (const k of Object.keys(rec.message)) msgKeys[k] = (msgKeys[k] || 0) + 1;
        if (rec.message.model) models[rec.message.model] = (models[rec.message.model] || 0) + 1;
        if (rec.message.usage) {
          assistantWithUsage++;
          for (const k of Object.keys(rec.message.usage)) usageKeys[k] = (usageKeys[k] || 0) + 1;
        }
      }
    }
  }
  const show = (label, obj) => {
    console.log(`\n${label}:`);
    for (const [k, v] of Object.entries(obj).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${k}  (${v})`);
    }
  };
  console.log(`\nsampled ${sampled} record(s); ${assistantWithUsage} assistant records with usage`);
  show('top-level keys', topKeys);
  show('message.* keys', msgKeys);
  show('message.usage.* keys', usageKeys);
  show('entrypoint values', entrypoints);
  show('models', models);
  console.log('');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    const me = seaApi ? path.basename(process.execPath) : 'node server.js';
    console.log(`${BRAND} v${PULSE_VERSION} (formerly ${FORMER_BRAND}, originally Pulse) — local usage dashboard for Claude Code, Codex and more\n`);
    console.log('Usage: ' + me + ' [--port N] [--host H] [--inspect-schema]');
    console.log('  --port N          listen port (default 4747, or $PORT)');
    console.log('  --host H          bind address (default 127.0.0.1, or $HOST).');
    console.log('                    Use 0.0.0.0 to expose on the network — see the');
    console.log('                    warning it prints; prefer an SSH tunnel instead.');
    console.log('  --effort-setup    print the Claude Code hooks snippet that enables');
    console.log('                    reasoning-effort logging (' + BRAND + ' never edits ~/.claude)');
    console.log('  --summary         print today / 7d / 30d spend, limit meters and top');
    console.log('                    models to the terminal and exit (no browser). Reads');
    console.log('                    the running server when there is one. NO_COLOR works.');
    console.log('  --statusline      run as a Claude Code status line (reads the JSON on');
    console.log('                    stdin, prints a line enriched with ' + BRAND + '\'s numbers)');
    console.log('  --statusline-setup  print the settings.json snippet to enable it');
    console.log('  --mode-hook       (internal) run as a Claude Code hook — records the');
    console.log('                    effort level to ' + modesFilePath());
    console.log('  --no-open         do not auto-open the browser (packaged exe only)');
    console.log('  --stop            stop the running ' + BRAND + ' (or an older Burnglass / Pulse)');
    console.log('                    instance and exit');
    console.log('  --tray            (Windows) notification-area icon: live spend/limit');
    console.log('                    tooltip, open dashboard/mini, stop. Or {"tray": true}.');
    console.log('  --install-shortcuts  (Windows) add "' + BRAND + '" and "' + BRAND + ' - Stop"');
    console.log('                    shortcuts to the Desktop');
    console.log('  --startup on|off|status  (Windows) start ' + BRAND + ' silently when you');
    console.log('                    sign in. Written outside ' + homeLabel() + ': a value under');
    console.log('                    HKCU\\...\\CurrentVersion\\Run (no admin).');
    console.log('  --install         (Windows exe) install to %LOCALAPPDATA%\\Programs\\' + BRAND);
    console.log('                    (or an existing Programs\\Burnglass / Programs\\Pulse');
    console.log('                    folder when upgrading)');
    console.log('                    with Start Menu + Desktop shortcuts and an');
    console.log('                    Add/Remove Programs entry. The binaries are unsigned,');
    console.log('                    so SmartScreen may still warn.');
    console.log('  --uninstall       (Windows exe) undo --install and the startup entry.');
    console.log('                    Your ' + homeLabel() + ' config and history are kept.');
    console.log('  --no-daemon       (Windows exe) keep running in this console window');
    console.log('                    instead of backgrounding');
    console.log('  --no-update-check disable the GitHub version check and community counters');
    console.log('                    (and the strip refresh after a one-click update —');
    console.log('                    ' + BRAND + '\'s only default-on network calls; also:');
    console.log('                    NIGHTGLASS_NO_UPDATE_CHECK=1 or {"updateCheck":false} in');
    console.log('                    ' + homeLabel('config.json') + ')');
    console.log('  --version         print the version and exit');
    console.log('  --inspect-schema  print observed record schema and exit');
    console.log('  env NIGHTGLASS_HOME  settings/history folder (default ~/.burnglass — the');
    console.log('                    data folder keeps its Burnglass name; a v1 ~/.pulse is');
    console.log('                    copied there once, and kept as a backup).');
    console.log('                    Every NIGHTGLASS_* variable also answers to BURNGLASS_*');
    console.log('                    and PULSE_*.');
    console.log('  env CLAUDE_DIR    override ~/.claude location');
    console.log('  env CODEX_DIR     override ~/.codex location (OpenAI Codex CLI logs,');
    console.log('                    ingested automatically when present)');
    return;
  }
  if (args.version) { console.log(BRAND_SLUG + ' v' + PULSE_VERSION); return; }
  if (args.modeHook) { runModeHook(); return; }
  if (args.summary) { runSummary(); return; }
  if (args.statusline) { runStatusline(); return; }
  if (args.statuslineSetup) { statuslineSetup(); return; }
  if (args.effortSetup) { effortSetup(); return; }
  if (args.inspectSchema) { inspectSchema(); return; }
  if (args.installShortcuts) { installShortcuts(); return; }
  if (args.startup) { startupCli(args.startup); return; }
  if (args.install) { installApp(); return; }
  if (args.uninstall) { uninstallApp(); return; }
  const port = resolvePort(args);
  const host = resolveHost(args);
  if (args.stop) { stopRunning(port); return; }
  if (args.daemonChild) IS_DAEMON_CHILD = true;
  if (args.afterUpdate) IS_AFTER_UPDATE = true;
  // Detached processes (hidden daemon, post-update relaunch on any platform)
  // have no console — their output must land in <home>/burnglass.log. While
  // the ~/.pulse → ~/.burnglass move is still pending the file is opened only
  // after it (listen callback, with the lines so far backfilled), so the
  // first v2 boot never litters the old folder with a log it abandons.
  if (args.daemonChild || args.afterUpdate) {
    if (homeMigrationPending()) logOpenDeferred = true;
    else openLogFile();
  }
  if (shouldDaemonize(args)) { daemonize(args, port, host); return; }
  startServer(port, host, serverOpts(args));
}

if (require.main === module) main();

// Exported for tests / self-check harnesses.
module.exports = {
  phonePrivateAddress, phoneCookieValue, phonePortFor, phoneLegacyHomeReason,
  PRICING, priceFor, costForEntry, normalize, dedupKey,
  computeBlocks, floorToHour, aggregate, parseAll, tokensOf, localDateStr,
  psQuote, trayScript, summarizeTrayOutput, integrationTargetExists, sameEntry, discordClaudeArt, DISCORD_DEFAULT_CLAUDE_ART,
  discordProviderArt, discordAntigravityArt, DISCORD_DEFAULT_CODEX_ART, DISCORD_DEFAULT_ANTIGRAVITY_ART,
  festiveSeason, discordFestiveActive, discordIdleArt, discordImageDefaults, DISCORD_FESTIVE_ART_BASE, DISCORD_FESTIVE_PINNED, PHONE_EDIT_ROUTES,
  DISCORD_FESTIVE_CLAUDE_ART, DISCORD_FESTIVE_CODEX_ART, DISCORD_FESTIVE_ANTIGRAVITY_ART, DISCORD_FESTIVE_IDLE_ART,
  parseFile, parseEffortArgs, parseEffortStdout, mergeModes, annotateModes, discordIpcCandidates,
  fmtMoney, parseEcbXml, currencyInfo, usableCurrency, statusLineToolName, statusLineScriptToken, statusLineForwardsToUs, newLoginLatch, loginLatchHolds,
  sqliteOpen, sqliteTable, pbFields, parseAntigravityFile, antigravityModel,
  readConfiguredUltracode, readConfiguredEffort, readModes, formatStatusline, statuslineObservations,
  parseCodexFile, mergeCodexRate, codexMetersFromSnapshot, codexLimitFamily, normalizeCodexLimits,
  normalizeCodexUsage, codexWindowIsWeekly, parseContinueFile,
  sealHistory, aapiBilledRecords, aapiEstimateRecords, aapiCentsToUsd, aapiEstimateCost, validAapiStore, API_SOURCE,
  compactAapiStore, anthropicApiCoverage, mergeDayRecord, buildSummary,
  identityFromOauthAccount, maskEmail, accountSplitBucket, addAccountSplit, cleanCellAccounts,
  BRAND, BRAND_SLUG, FORMER_BRAND, FORMER_BRANDS, EXE_BASES, STRIP_NAMES, envv,
  platformAssetNames, instanceName, legacyExeName, cleanBrand,
};
