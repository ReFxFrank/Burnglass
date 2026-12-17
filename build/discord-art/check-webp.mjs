#!/usr/bin/env node
// Nightglass Discord art — RIFF check for the animated WebP files (build-time only, no deps).
//
//   node build/discord-art/check-webp.mjs [file.webp ...]    (default: every .github/assets/discord/festive/*.webp)
//
// Checks what Discord (and a browser) need for a looping, transparent animation:
//   RIFF/WEBP header with the right size, a VP8X chunk with the ANIMATION and ALPHA flags,
//   an ANIM chunk with loop count 0 (= forever), ANMF frames (lossy VP8 + an ALPH chunk, or
//   VP8L), an ANIM background colour of 0x00000000 and the frame canvas size. Exits 1 when any file fails. capture.mjs runs it after
//   every encode.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const u24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

/** Parse + check one animated WebP. Returns { ok, problems[], width, height, frames, loop,
 *  flags: {animation, alpha}, framesWithAlpha, lossyFrames, losslessFrames, durations: {ms: count} }. */
export function checkWebp(buf, want = {}) {
  const problems = [], r = { ok: false, problems, width: 0, height: 0, frames: 0, loop: null, flags: {}, framesWithAlpha: 0, lossyFrames: 0, losslessFrames: 0, durations: {} };
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') { problems.push('not a RIFF/WEBP file'); return r; }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize + 8 !== buf.length) problems.push(`RIFF size ${riffSize + 8} != file size ${buf.length}`);
  let off = 12, sawVP8X = false, sawANIM = false;
  while (off + 8 <= buf.length) {
    const id = buf.toString('latin1', off, off + 4), size = buf.readUInt32LE(off + 4), body = off + 8;
    if (body + size > buf.length) { problems.push(`chunk ${id} runs past the end`); break; }
    if (id === 'VP8X') {
      sawVP8X = true;
      const f = buf[body];
      r.flags = { animation: !!(f & 0x02), alpha: !!(f & 0x10), icc: !!(f & 0x20), exif: !!(f & 0x08), xmp: !!(f & 0x04) };
      r.width = u24(buf, body + 4) + 1; r.height = u24(buf, body + 7) + 1;
    } else if (id === 'ANIM') {
      sawANIM = true; r.loop = buf.readUInt16LE(body + 4); r.bgcolor = buf.readUInt32LE(body);
    } else if (id === 'ANMF') {
      r.frames++;
      const fx = u24(buf, body) * 2, fy = u24(buf, body + 3) * 2, fw = u24(buf, body + 6) + 1, fh = u24(buf, body + 9) + 1, dur = u24(buf, body + 12);
      if (fx + fw > r.width || fy + fh > r.height) problems.push(`frame ${r.frames} (${fx},${fy} ${fw}x${fh}) outside the canvas`);
      r.durations[dur] = (r.durations[dur] || 0) + 1;
      let so = body + 16, alph = false, lossy = false, lossless = false;
      while (so + 8 <= body + size) {
        const sid = buf.toString('latin1', so, so + 4), ss = buf.readUInt32LE(so + 4);
        if (sid === 'ALPH') alph = true; else if (sid === 'VP8 ') lossy = true; else if (sid === 'VP8L') lossless = true;
        so += 8 + ss + (ss & 1);
      }
      if (lossy) r.lossyFrames++;
      if (lossless) r.losslessFrames++;
      if (alph || lossless) r.framesWithAlpha++;
      if (!lossy && !lossless) problems.push(`frame ${r.frames} has no VP8/VP8L bitstream`);
    }
    off = body + size + (size & 1);
  }
  if (!sawVP8X) problems.push('no VP8X chunk (a simple, non-animated WebP)');
  else {
    if (!r.flags.animation) problems.push('VP8X animation flag not set');
    if (!r.flags.alpha) problems.push('VP8X alpha flag not set');
  }
  if (!sawANIM) problems.push('no ANIM chunk');
  else {
    if (r.loop !== 0) problems.push(`ANIM loop count ${r.loop} (0 = forever is required)`);
    // the background-colour hint must be transparent: a decoder that honours it (most ignore it)
    // would otherwise paint the dispose-to-background areas in that colour
    if (r.bgcolor !== 0) problems.push(`ANIM background colour 0x${r.bgcolor.toString(16).padStart(8, '0')} (must be 0x00000000, transparent)`);
  }
  if (r.frames < 2) problems.push(`only ${r.frames} ANMF frame(s)`);
  if (r.framesWithAlpha === 0) problems.push('no frame carries alpha (ALPH / VP8L)');
  if (want.size && (r.width !== want.size || r.height !== want.size)) problems.push(`canvas ${r.width}x${r.height}, expected ${want.size}x${want.size}`);
  r.ok = problems.length === 0;
  return r;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  let files = process.argv.slice(2);
  if (!files.length) {
    const dir = path.resolve(HERE, '..', '..', '.github', 'assets', 'discord', 'festive');
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.webp')).sort().map((f) => path.join(dir, f));
  }
  let bad = 0;
  for (const f of files) {
    const m = /-512\.webp$/.test(f) ? 512 : 160;
    const r = checkWebp(fs.readFileSync(f), { size: m });
    const durs = Object.entries(r.durations).map(([ms, n]) => `${n}x${ms}ms`).join(' ');
    console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${path.basename(f)}  ${r.width}x${r.height}  VP8X anim=${!!r.flags.animation} alpha=${!!r.flags.alpha}  ANIM loop=${r.loop} bg=0x${(r.bgcolor >>> 0).toString(16).padStart(8, '0')}  ANMF=${r.frames} (lossy ${r.lossyFrames}, lossless ${r.losslessFrames}, with alpha ${r.framesWithAlpha})  ${durs}${r.ok ? '' : '  -> ' + r.problems.join('; ')}`);
    if (!r.ok) bad++;
  }
  if (bad) process.exitCode = 1;
}
