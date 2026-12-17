#!/usr/bin/env node
// Nightglass Discord art — deterministic frame capture + animated WebP encode (build-time only).
//
//   node build/discord-art/capture.mjs [--only claude-working,idle] [--out <dir>]
//        [--sheets <dir>] [--preview 0,0.25,0.5] [--keep-frames] [--work <dir>]
//        [--quality 70] [--method 6] [--alpha-step 8] [--fps N] [--snow-every N]
//        [--sheets-only] [--peek 9,20] [--gif [--gif-ground #1e1f22]]
//
// Opens render.html in headless Edge over the DevTools protocol (Node's global WebSocket,
// no npm deps), steps every animation frame by frame (t = i / frames — never the wall
// clock), writes the PNG frames (RGBA, transparent) to a temp folder and encodes two
// looping, TRANSPARENT animated WebPs per animation with ffmpeg (libwebp_anim):
// <name>-512.webp and <name>.webp (160 px, rendered at 160). Every file is checked with
// check-webp.mjs (VP8X animation + alpha, ANIM loop 0, ANMF frames). --gif also writes the
// old-style GIFs, FLATTENED onto a solid ground (a GIF has no real alpha). See README.md.
//
// Env: FFMPEG (ffmpeg binary; default `ffmpeg` on PATH), NIGHTGLASS_ART_EDGE (msedge.exe).
// Everything it starts (Edge and its children) is stopped on the way out, also on failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkWebp } from './check-webp.mjs';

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
const SIZES = [512, 160];

function parseArgs(argv) {
  const o = { only: null, out: path.join(REPO, '.github', 'assets', 'discord', 'festive'), sheets: null, preview: null, keepFrames: false, work: null, quality: null, method: 6, gif: false, gifGround: '#1e1f22', sheetPx: 256 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (x == null) throw new Error(a + ' needs a value'); return x; };
    if (a === '--only') o.only = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') o.out = path.resolve(v());
    else if (a === '--sheets') o.sheets = path.resolve(v());
    else if (a === '--preview') o.preview = v().split(',').map(Number).filter((x) => x >= 0 && x <= 1);
    else if (a === '--keep-frames') o.keepFrames = true;
    else if (a === '--work') o.work = path.resolve(v());
    else if (a === '--quality') { o.quality = Number(v()); if (!(o.quality >= 0 && o.quality <= 100)) throw new Error('--quality is 0..100'); }
    else if (a === '--method') { o.method = parseInt(v(), 10); if (!(o.method >= 0 && o.method <= 6)) throw new Error('--method is 0..6'); }
    else if (a === '--gif') o.gif = true;
    else if (a === '--sheets-only') o.sheetsOnly = true;
    else if (a === '--peek') o.peek = v().split(',').map((x) => parseInt(x, 10)).filter((x) => x >= 0);
    else if (a === '--debug') o.debug = v();
    else if (a === '--snow-every') o.snowEvery = parseInt(v(), 10);
    else if (a === '--fps') { o.fps = Number(v()); if (!(o.fps > 0 && o.fps <= 50)) throw new Error('--fps is 0..50'); }
    else if (a === '--alpha-step') { o.alphaStep = parseInt(v(), 10); if (!(o.alphaStep >= 1 && o.alphaStep <= 64)) throw new Error('--alpha-step is 1..64'); }
    else if (a === '--gif-ground') { o.gifGround = v(); if (!/^#[0-9a-f]{6}$/i.test(o.gifGround)) throw new Error('--gif-ground is #rrggbb'); }
    else if (a === '--sheet-px') o.sheetPx = Math.max(64, Math.min(512, parseInt(v(), 10) || 256));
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

/** Encode one looping, transparent animated WebP from a folder of same-size RGBA PNG frames.
 * The frames go in as bgra (NOT yuva420p): libwebp then does the RGB -> YUV conversion itself,
 * weighting the chroma by alpha, so a transparent neighbour never bleeds a dark fringe into an
 * edge. Lossy colour (quality 70), the alpha plane lossless (libwebp default alpha quality 100,
 * after frameStable quantised it to steps of 8), method 6.
 * WebPAnimEncoder stores each frame as the sub-rectangle that changed (the stabiliser keeps
 * the rest byte-identical). `-loop 0` is a webp MUXER option (its default is 1 = play once).
 * Per animation: register({ webp: { quality } }); --quality overrides every animation. */
function encodeWebp(framesDir, fps, outFile, w = {}, qualityOverride = null, method = 6) {
  const q = qualityOverride != null ? qualityOverride : (w.quality == null ? 70 : w.quality);
  ffmpeg(['-framerate', String(fps), '-i', path.join(framesDir, 'f%04d.png'),
    '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', String(q), '-compression_level', String(method), '-pix_fmt', 'bgra',
    '-loop', '0', '-f', 'webp', outFile]);
  clearAnimBackground(outFile);
  return fs.statSync(outFile).size;
}

/** ffmpeg's muxer writes an OPAQUE WHITE background-colour hint (0xFFFFFFFF) into the ANIM
 * chunk, and many frames dispose to background. Chromium and libwebp ignore that hint (the
 * spec allows it), but a decoder that honours it — a proxy re-encode, a mobile image library —
 * would paint white boxes. Set it to 0x00000000 (transparent black). RIFF has no checksum, so
 * the 4 bytes are patched in place. */
function clearAnimBackground(file) {
  const b = fs.readFileSync(file);
  let off = 12;
  while (off + 8 <= b.length) {
    const id = b.toString('latin1', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'ANIM') { b.writeUInt32LE(0, off + 8); fs.writeFileSync(file, b); return; }
    off += 8 + size + (size & 1);
  }
  throw new Error(path.basename(file) + ': no ANIM chunk to patch');
}

/** Encode one GIF from a folder of same-size PNG frames (the --gif path: frames flattened
 * onto a solid ground first, so every pixel is opaque). One GLOBAL palette (so unchanged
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
  if (o.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split("\n").slice(1, 20).join('\n')); return; }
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
    const url = pathToFileURL(path.join(HERE, 'render.html')).href + '?anims=' + names.join(',') + (o.debug ? '&debug=' + encodeURIComponent(o.debug) : '');
    await cdp.send('Page.navigate', { url });
    for (let i = 0; i < 100; i++) { if (await cdp.eval('!!window.NG_READY').catch(() => false)) break; await sleep(100); }
    const errs = await cdp.eval('window.NG_ERRORS || ["page did not load"]');
    if (errs.length) throw new Error('render page: ' + errs.join('; '));
    log('render layers: ' + ((await cdp.eval('NG.F16')) ? 'float16 canvas' : '8-bit canvas (no float16 canvas in this browser: faint glow tails lose colour precision)'));

    fs.mkdirSync(o.out, { recursive: true });
    if (o.sheets) fs.mkdirSync(o.sheets, { recursive: true });
    for (const name of names) {
      const meta = await cdp.eval((o.fps || o.snowEvery) ? `NG.retime(${JSON.stringify(name)}, ${o.fps || 0} || NG.anims[${JSON.stringify(name)}].fps, ${o.snowEvery || 0})` : `NG.meta(${JSON.stringify(name)})`);
      const alphaStep = o.alphaStep || (meta.webp.alphaStep == null ? 8 : meta.webp.alphaStep);
      if (o.preview) { // quick look: single frames only
        for (const t of o.preview) {
          const d = await cdp.eval(`NG.drawAt(${JSON.stringify(name)}, ${t}).toDataURL('image/png')`);
          const f = path.join(o.out, `${name}@${t}.png`); fs.writeFileSync(f, Buffer.from(d.split(',')[1], 'base64')); log('preview ' + f);
        }
        continue;
      }
      if (o.sheetsOnly && !o.sheets) throw new Error('--sheets-only needs --sheets <dir>');
      const seam = o.sheetsOnly ? null : Math.max(...await Promise.all(SIZES.map((sz) => cdp.eval(`NG.seam(${JSON.stringify(name)}, ${sz})`))));
      // frames for each size, rendered at that size and stabilised there (see NG.frameStable)
      const tol = meta.webp.stabilize != null ? meta.webp.stabilize : (meta.gif.stabilize == null ? 4 : meta.gif.stabilize);
      const row = { name, frames: meta.frames, fps: meta.fps, seconds: meta.seconds, seam };
      const writeFrames = async (dir, size, flat) => {
        fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < meta.frames; i++) {
          const d = await cdp.eval(`NG.frameStable(${JSON.stringify(name)}, ${i}, ${tol}, ${size}, ${JSON.stringify(flat)}, ${flat ? 1 : alphaStep})`);
          fs.writeFileSync(path.join(dir, 'f' + String(i).padStart(4, '0') + '.png'), Buffer.from(d.split(',')[1], 'base64'));
        }
      };
      for (const size of (o.sheetsOnly ? [] : SIZES)) {
        const dir = path.join(work, name, String(size));
        await writeFrames(dir, size, null);
        const file = path.join(o.out, name + (size === 512 ? '-512' : '') + '.webp');
        const bytes = encodeWebp(dir, meta.fps, file, meta.webp, o.quality, o.method);
        const chk = checkWebp(fs.readFileSync(file), { size });
        row['bytes' + size] = bytes; row['kb' + size] = +(bytes / 1024).toFixed(1);
        row['riff' + size] = chk.ok ? `ok (VP8X anim+alpha, loop ${chk.loop}, ${chk.frames} ANMF, alpha in ${chk.framesWithAlpha})` : 'FAIL: ' + chk.problems.join('; ');
        if (!chk.ok) failures.push(path.basename(file) + ': ' + chk.problems.join('; '));
        if (chk.frames !== meta.frames) log(`  note: ${path.basename(file)} has ${chk.frames} ANMF frames for ${meta.frames} rendered (the encoder merged identical frames)`);
        if (bytes > BUDGET[size].hard) failures.push(path.basename(file) + `: ${(bytes / 1024).toFixed(1)} KB, over the ${BUDGET[size].hard / 1024} KB hard cap`);
        else if (bytes > BUDGET[size].soft) log(`  note: ${path.basename(file)} is over the ${BUDGET[size].soft / 1024} KB target`);
        if (o.gif) {
          const gdir = path.join(work, name, size + '-flat');
          await writeFrames(gdir, size, o.gifGround);
          row['gif' + size + 'kb'] = +(encodeGif(gdir, meta.fps, path.join(o.out, name + (size === 512 ? '-512' : '') + '.gif'), meta.gif) / 1024).toFixed(1);
        }
      }
      report.push(row);
      log(`${name}: ${meta.frames} frames @ ${meta.fps} fps = ${meta.seconds}s loop, seam diff ${seam}, 512 ${row.kb512} KB, 160 ${row.kb160} KB`);
      if (seam > 3) log(`  WARNING: ${name} loop seam differs by ${seam} (not seamless)`);
      if (o.sheets) {
        // every sheet decodes the ENCODED WebP (the real lossy colour + alpha) and lays 8 evenly
        // spaced frames over the four Discord backdrops (dark, light, blurple, pink), one row each
        const picks = Array.from({ length: 8 }, (_, k) => Math.round(k * meta.frames / 8));
        const sheetOf = async (file, px, rr, out) => {
          const b64 = fs.readFileSync(file).toString('base64');
          const r = await cdp.eval(`NG.sheet(${JSON.stringify(b64)}, ${JSON.stringify(picks)}, ${px}, ${rr}).then((x) => Object.assign(x, { repetitionCount: x.repetitionCount === Infinity ? 'infinite' : x.repetitionCount }))`, 120000);
          fs.writeFileSync(path.join(o.sheets, out), Buffer.from(r.png.split(',')[1], 'base64'));
          return r;
        };
        const big = path.join(o.out, name + '-512.webp'), small = path.join(o.out, name + '.webp');
        for (const fi of (o.peek || [])) {
          const d = await cdp.eval(`NG.peek(${JSON.stringify(fs.readFileSync(big).toString('base64'))}, ${fi})`, 120000);
          fs.writeFileSync(path.join(o.sheets, `${name}-peek${fi}.png`), Buffer.from(d.split(',')[1], 'base64'));
        }
        const d512 = await sheetOf(big, o.sheetPx, 0, name + '-512.png');
        await sheetOf(big, 80, 0.16, name + '-80.png');
        const d160 = await sheetOf(small, 160, 0, name + '-160.png');
        row.decoded = { frames512: d512.frameCount, loop512: d512.repetitionCount, alpha512: [d512.alphaMin, d512.alphaMax], frames160: d160.frameCount, loop160: d160.repetitionCount, frameMs: [...new Set(d512.durations.map((us) => us / 1000))] };
        log('  sheets -> ' + o.sheets + '  (decoded: ' + JSON.stringify(row.decoded) + ')');
      }
    }
  } finally {
    await cleanup();
  }
  if (report.length) console.log(JSON.stringify(report, null, 1));
  if (failures.length) throw new Error(failures.join('; '));
}

main().catch((e) => { console.error('[art] FAILED: ' + (e && e.stack || e)); process.exitCode = 1; });
