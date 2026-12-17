#!/usr/bin/env node
// Nightglass Discord art — deterministic frame capture + GIF encode (build-time only).
//
//   node build/discord-art/capture.mjs [--only claude-working,idle] [--out <dir>]
//        [--sheets <dir>] [--preview 0,0.25,0.5] [--keep-frames] [--work <dir>]
//
// Opens render.html in headless Edge over the DevTools protocol (Node's global WebSocket,
// no npm deps), steps every animation frame by frame (t = i / frames — never the wall
// clock), writes the PNG frames to a temp folder and encodes two looping GIFs per
// animation with ffmpeg: <name>-512.gif and <name>.gif (160 px). See README.md.
//
// Env: FFMPEG (ffmpeg binary; default `ffmpeg` on PATH), NIGHTGLASS_ART_EDGE (msedge.exe).
// Everything it starts (Edge and its children) is stopped on the way out, also on failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const EDGE = process.env.NIGHTGLASS_ART_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[art +${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// Size budget (bytes). Over SOFT = a warning, over HARD = the run fails.
const BUDGET = { 512: { soft: 450 * 1024, hard: 800 * 1024 }, 160: { soft: 150 * 1024, hard: 150 * 1024 } };

function parseArgs(argv) {
  const o = { only: null, out: path.join(REPO, '.github', 'assets', 'discord', 'festive'), sheets: null, preview: null, keepFrames: false, work: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (x == null) throw new Error(a + ' needs a value'); return x; };
    if (a === '--only') o.only = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') o.out = path.resolve(v());
    else if (a === '--sheets') o.sheets = path.resolve(v());
    else if (a === '--preview') o.preview = v().split(',').map(Number).filter((x) => x >= 0 && x <= 1);
    else if (a === '--keep-frames') o.keepFrames = true;
    else if (a === '--work') o.work = path.resolve(v());
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error('unknown argument ' + a);
  }
  return o;
}

// ---- tiny CDP client --------------------------------------------------------------------
class Cdp {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', () => rej(new Error('CDP websocket failed')), { once: true }); });
    this.ws.addEventListener('message', (m) => {
      const d = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString());
      if (d.id && this.pending.has(d.id)) { const p = this.pending.get(d.id); this.pending.delete(d.id); clearTimeout(p.t); d.error ? p.rej(new Error(p.method + ': ' + d.error.message)) : p.res(d.result); }
    });
  }
  send(method, params = {}, timeout = 60000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(method + ' timed out')); }, timeout);
      this.pending.set(id, { res, rej, t, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, timeout) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeout);
    if (r.exceptionDetails) throw new Error('page: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function edgeProcsFor(profile) { // msedge.exe processes whose command line names OUR profile (read-only query)
  if (process.platform !== 'win32') return [];
  const r = spawnSync(path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
    "$p=$env:NG_ART_PROFILE; Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($p.ToLower()) } | ForEach-Object { $_.ProcessId }"],
  { env: Object.assign({}, process.env, { NG_ART_PROFILE: profile }), windowsHide: true, encoding: 'utf8', timeout: 20000 });
  return String(r.stdout || '').split(/\r?\n/).map((x) => parseInt(x, 10)).filter((x) => x > 0);
}
function killTree(pid) {
  if (process.platform === 'win32') spawnSync(path.join(SYS32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15000 });
  else { try { process.kill(pid, 'SIGKILL'); } catch (_) {} }
}

function ffmpeg(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error('ffmpeg: ' + r.error.message + ' (set FFMPEG=/path/to/ffmpeg)');
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + String(r.stderr).trim().slice(0, 800));
}

/** Encode one GIF from a folder of same-size PNG frames. One GLOBAL palette (so unchanged
 * pixels stay byte-identical frame to frame and the encoder only stores what moved), with one
 * slot reserved for transparency: ffmpeg's encoder needs it to mark unchanged pixels between
 * frames (every pixel of the first frame is opaque, so the art itself stays fully opaque).
 * Ordered (bayer) dithering is position-stable, so the graphite gradient never shimmers.
 * Defaults (the family's shared encode): 192 colours, stats_mode=diff (the palette is weighted
 * to what MOVES — the static ground is stored once), bayer_scale=5 (a finer, quieter pattern
 * that compresses better). Checked: no visible banding in the graphite at a 2.5x lift.
 * Per-animation overrides: meta.gif {dither, bayerScale, colors, stats, stabilize}. */
function encodeGif(framesDir, fps, outFile, g = {}) {
  const dither = g.dither || 'bayer', scale = g.bayerScale == null ? 5 : g.bayerScale;
  const use = dither === 'bayer' ? `paletteuse=dither=bayer:bayer_scale=${scale}:diff_mode=rectangle` : `paletteuse=dither=${dither}:diff_mode=rectangle`;
  ffmpeg(['-framerate', String(fps), '-i', path.join(framesDir, 'f%04d.png'),
    '-filter_complex', `[0:v]split[a][b];[a]palettegen=max_colors=${g.colors || 192}:stats_mode=${g.stats || 'diff'}:reserve_transparent=1[p];[b][p]${use}`,
    '-loop', '0', outFile]);
  return fs.statSync(outFile).size;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).join('\n')); return; }
  const all = fs.readdirSync(path.join(HERE, 'anims')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();
  const names = o.only || all;
  for (const n of names) if (!all.includes(n)) throw new Error('no anims/' + n + '.js');
  if (!fs.existsSync(EDGE)) throw new Error('Edge not found at ' + EDGE + ' (set NIGHTGLASS_ART_EDGE)');

  const MARK = '.nightglass-discord-art';
  const work = o.work || path.join(os.tmpdir(), 'nightglass-discord-art-' + process.pid);
  if (fs.existsSync(work) && fs.readdirSync(work).length && !fs.existsSync(path.join(work, MARK))) throw new Error('refusing to use non-empty ' + work);
  fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(work, MARK), '');
  const profile = path.join(work, 'edge-profile'), edgeTmp = path.join(work, 'edge-tmp');
  fs.mkdirSync(profile, { recursive: true }); fs.mkdirSync(edgeTmp, { recursive: true });

  let edge = null, cdp = null;
  const cleanup = async () => {
    if (cdp) { try { await cdp.send('Browser.close', {}, 3000); } catch (_) {} cdp.close(); cdp = null; }
    if (edge) {
      for (let i = 0; i < 30 && edge.exitCode == null && alive(edge.pid); i++) await sleep(100);
      if (alive(edge.pid)) killTree(edge.pid);
      let rest = edgeProcsFor(profile);
      for (let i = 0; i < 10 && rest.length; i++) { await sleep(300); rest = edgeProcsFor(profile); }
      for (const pid of rest) killTree(pid);
      rest = edgeProcsFor(profile);
      log(rest.length ? 'WARNING: leftover msedge pids ' + rest.join(',') : 'edge stopped');
      edge = null;
    }
    if (!o.keepFrames) { try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch (e) { log('could not remove ' + work + ': ' + e.message); } }
    else log('frames kept in ' + work);
  };
  process.on('SIGINT', () => { cleanup().finally(() => process.exit(130)); });

  const report = [], failures = [];
  try {
    edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
      '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
      '--allow-file-access-from-files', '--force-device-scale-factor=1', '--force-color-profile=srgb',
      '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
    { env: Object.assign({}, process.env, { TEMP: edgeTmp, TMP: edgeTmp }), stdio: 'ignore', windowsHide: true });
    let port = null;
    for (let i = 0; i < 100 && !port; i++) { try { port = parseInt(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0], 10) || null; } catch (_) {} if (!port) await sleep(150); }
    if (!port) throw new Error('Edge did not open a DevTools port');
    let target = null;
    for (let i = 0; i < 50 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'); } catch (_) {} if (!target) await sleep(150); }
    if (!target) throw new Error('no Edge page target');
    cdp = new Cdp(target.webSocketDebuggerUrl); await cdp.open();
    await cdp.send('Page.enable');
    const url = pathToFileURL(path.join(HERE, 'render.html')).href + '?anims=' + names.join(',');
    await cdp.send('Page.navigate', { url });
    for (let i = 0; i < 100; i++) { if (await cdp.eval('!!window.NG_READY').catch(() => false)) break; await sleep(100); }
    const errs = await cdp.eval('window.NG_ERRORS || ["page did not load"]');
    if (errs.length) throw new Error('render page: ' + errs.join('; '));

    fs.mkdirSync(o.out, { recursive: true });
    if (o.sheets) fs.mkdirSync(o.sheets, { recursive: true });
    for (const name of names) {
      const meta = await cdp.eval(`NG.meta(${JSON.stringify(name)})`);
      if (o.preview) { // quick look: single frames only
        for (const t of o.preview) {
          const d = await cdp.eval(`NG.drawAt(${JSON.stringify(name)}, ${t}).toDataURL('image/png')`);
          const f = path.join(o.out, `${name}@${t}.png`); fs.writeFileSync(f, Buffer.from(d.split(',')[1], 'base64')); log('preview ' + f);
        }
        continue;
      }
      const seam = await cdp.eval(`NG.seam(${JSON.stringify(name)})`);
      // frames for each size, stabilised at that size (see NG.frameStable)
      const tol = meta.gif.stabilize == null ? 4 : meta.gif.stabilize;
      const dirs = {};
      for (const size of [512, 160]) {
        const dir = dirs[size] = path.join(work, name, String(size)); fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < meta.frames; i++) {
          const d = await cdp.eval(`NG.frameStable(${JSON.stringify(name)}, ${i}, ${tol}, ${size})`);
          fs.writeFileSync(path.join(dir, 'f' + String(i).padStart(4, '0') + '.png'), Buffer.from(d.split(',')[1], 'base64'));
        }
      }
      const big = path.join(o.out, name + '-512.gif'), small = path.join(o.out, name + '.gif');
      const sBig = encodeGif(dirs[512], meta.fps, big, meta.gif), sSmall = encodeGif(dirs[160], meta.fps, small, meta.gif);
      const row = { name, frames: meta.frames, fps: meta.fps, seconds: meta.seconds, seam, kb512: +(sBig / 1024).toFixed(1), kb160: +(sSmall / 1024).toFixed(1) };
      report.push(row);
      log(`${name}: ${meta.frames} frames @ ${meta.fps} fps = ${meta.seconds}s loop, seam diff ${seam}, 512 ${row.kb512} KB, 160 ${row.kb160} KB`);
      if (sBig > BUDGET[512].hard || sSmall > BUDGET[160].hard) failures.push(name + ': GIF over the hard size cap');
      if (sBig > BUDGET[512].soft) log(`  note: ${name}-512.gif is over the ${BUDGET[512].soft / 1024} KB target`);
      if (seam > 3) log(`  WARNING: ${name} loop seam differs by ${seam} (not seamless)`);
      if (o.sheets) {
        // 512 strip: 8 frames taken from the ENCODED gif (shows the real palette / dither)
        const picks = Array.from({ length: 8 }, (_, k) => Math.round(k * meta.frames / 8));
        ffmpeg(['-i', big, '-vf', `select='${picks.map((p) => `eq(n\\,${p})`).join('+')}',tile=8x1:padding=8:color=0x232428`, '-frames:v', '1', '-fps_mode', 'passthrough', path.join(o.sheets, name + '-512.png')]);
        const d = await cdp.eval(`NG.sheetSmall(${JSON.stringify(name)}, 8, 80)`);
        fs.writeFileSync(path.join(o.sheets, name + '-80.png'), Buffer.from(d.split(',')[1], 'base64'));
        log('  sheets -> ' + o.sheets);
      }
    }
  } finally {
    await cleanup();
  }
  if (report.length) console.log(JSON.stringify(report, null, 1));
  if (failures.length) throw new Error(failures.join('; '));
}

main().catch((e) => { console.error('[art] FAILED: ' + (e && e.stack || e)); process.exitCode = 1; });
