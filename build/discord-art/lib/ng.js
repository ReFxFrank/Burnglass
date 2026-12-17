/* Nightglass Discord art — the shared style kit (build-time only).
 *
 * Every animation in ../anims/ draws onto a 512 x 512 canvas through these helpers, so the
 * whole set shares ONE look: the graphite ground, the violet ambient glow, the snow, the
 * vector Clawd and his Santa hat, the lights and sparkles.
 *
 * TIME. An animation never reads a clock. Its draw(ctx, t, info) gets the loop PHASE
 * t in [0, 1); frame i of n is drawn at t = i / n, so frame n would equal frame 0 and the
 * GIF loops seamlessly — as long as everything you draw is periodic in t. Use the helpers
 * below for that: wave(t, k) / pulse(t, k) with an INTEGER k, seg(t, a, b) windows, and the
 * snow, which fades each flake in and out over one loop. capture.mjs checks the seam
 * (draws t = 0 and t = 1 and compares pixels).
 *
 * Coordinates are always the 512 px frame. Keep the subject inside a ~60 px margin:
 * Discord shows the image at ~80 px, cropped to a rounded square.
 */
(function () {
  'use strict';
  const W = 512, H = 512, TAU = Math.PI * 2;

  // ---- palette (the ONLY colours the art uses; see README.md "Style rules") --------------
  const C = {
    bgTop: '#16161f', bgBottom: '#0b0b0f', vignette: 'rgba(0,0,0,0.5)',
    violet: '#8f7dff', violetRGB: '143,125,255', mint: '#4fe0a6', mintRGB: '79,224,166',
    red: '#e5484d', redDeep: '#b4232f', redRGB: '229,72,77',
    pine: '#1f7a5a', pineLight: '#2fa27a', pineDark: '#175f46',
    gold: '#ffc861', goldDeep: '#e2a23f', goldRGB: '255,200,97',
    snow: '#f2f4ff', snowShade: '#d3d7ec', snowRGB: '242,244,255',
    clay: '#d97757', clayShade: '#c4623f', clayLightRGB: '255,214,192',
    eye: '#1c1620', ink: '#1c1620',
    graphite: '#22222c', graphiteLight: '#2e2e3b', graphiteDark: '#17171f', wire: '#1a3d31',
    lens: '#121218', lensHi: '#1f1a38', lensMid: '#110f1c', lensRim: '#08080b',
    trunk: '#6a4634',
  };

  // ---- math / time helpers -------------------------------------------------------------
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, u) => a + (b - a) * u;
  const frac = (x) => x - Math.floor(x);
  const smooth = (u) => { u = clamp(u); return u * u * (3 - 2 * u); };
  const ease = {
    inOut: (u) => { u = clamp(u); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; },
    inOutSine: (u) => -(Math.cos(Math.PI * clamp(u)) - 1) / 2,
    out: (u) => 1 - Math.pow(1 - clamp(u), 3),
    in: (u) => Math.pow(clamp(u), 3),
    outBack: (u, s = 1.9) => { u = clamp(u) - 1; return 1 + (s + 1) * u * u * u + s * u * u; },
    outElastic: (u) => { u = clamp(u); if (u === 0 || u === 1) return u; return Math.pow(2, -9 * u) * Math.sin((u * 10 - 0.75) * (TAU / 3)) + 1; },
  };
  /** 0..1 progress of t through the window [a, b] (no wrap). */
  const seg = (t, a, b) => clamp((t - a) / (b - a));
  /** sin with an integer number of cycles per loop -> loop-safe. */
  const wave = (t, k = 1, phase = 0) => Math.sin(TAU * (k * t + phase));
  /** 0..1..0 smooth pulse, k cycles per loop. */
  const pulse = (t, k = 1, phase = 0) => 0.5 - 0.5 * Math.cos(TAU * (k * t + phase));
  /** a narrow bump around phase c (0..1, wraps), width w — for chases / twinkles. */
  const bump = (t, c, w) => { let d = Math.abs(frac(t - c + 0.5) - 0.5); return d >= w ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d / w); };
  function rng(seed) { // mulberry32 — deterministic layouts
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const rgba = (rgb, a) => `rgba(${rgb},${clamp(a)})`;

  // ---- shape helpers ---------------------------------------------------------------------
  function rrect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function circle(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, TAU); }
  function lin(ctx, x0, y0, x1, y1, stops) { const g = ctx.createLinearGradient(x0, y0, x1, y1); for (const [o, c] of stops) g.addColorStop(o, c); return g; }
  function rad(ctx, x, y, r0, r1, stops, x1, y1) { const g = ctx.createRadialGradient(x, y, r0, x1 == null ? x : x1, y1 == null ? y : y1, r1); for (const [o, c] of stops) g.addColorStop(o, c); return g; }

  /** Soft additive glow (a radial falloff), for lights, stars, screens. */
  function glow(ctx, x, y, r, rgb, a) {
    if (a <= 0 || r <= 0) return;
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = rad(ctx, x, y, 0, r, [[0, rgba(rgb, a)], [0.35, rgba(rgb, a * 0.45)], [1, rgba(rgb, 0)]]);
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r); ctx.restore();
  }
  /** A soft ground shadow ellipse. */
  function shadow(ctx, x, y, rx, ry, a = 0.45) {
    ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx);
    ctx.fillStyle = rad(ctx, 0, 0, 0, rx, [[0, `rgba(0,0,0,${a})`], [0.6, `rgba(0,0,0,${a * 0.5})`], [1, 'rgba(0,0,0,0)']]);
    ctx.fillRect(-rx, -rx, 2 * rx, 2 * rx); ctx.restore();
  }
  /** A four-point sparkle (concave star), r = tip radius. */
  function sparkle(ctx, x, y, r, rot, color, a = 1) {
    if (a <= 0 || r <= 0.2) return;
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.globalAlpha *= clamp(a);
    const k = r * 0.18;
    ctx.beginPath(); ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(k, -k, r, 0); ctx.quadraticCurveTo(k, k, 0, r);
    ctx.quadraticCurveTo(-k, k, -r, 0); ctx.quadraticCurveTo(-k, -k, 0, -r);
    ctx.closePath(); ctx.fillStyle = color; ctx.fill(); ctx.restore();
  }
  /** A rounded five-point star (the gold tree/idea star). */
  function star(ctx, x, y, r, rot, fill, inner = 0.48, round = 0.22) {
    const pts = [];
    for (let i = 0; i < 10; i++) { const a = rot - Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * inner : r; pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]); }
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const p = pts[i], prev = pts[(i + 9) % 10], next = pts[(i + 1) % 10];
      const a = [lerp(p[0], prev[0], round), lerp(p[1], prev[1], round)], b = [lerp(p[0], next[0], round), lerp(p[1], next[1], round)];
      if (i === 0) ctx.moveTo(a[0], a[1]); else ctx.lineTo(a[0], a[1]);
      ctx.quadraticCurveTo(p[0], p[1], b[0], b[1]);
    }
    ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  }
  /** A faceted five-point star: each point split into a lit half (gold) and a shaded half
   * (deep gold) — flat colours, and identical again after a 72 degree turn. */
  function facetStar(ctx, x, y, r, rot, inner = 0.47) {
    const P = (i, rr) => { const a = rot - Math.PI / 2 + i * Math.PI / 5; return [x + Math.cos(a) * rr, y + Math.sin(a) * rr]; };
    // all lit halves first, then all shaded halves: the draw order is then the same for every
    // point, so the anti-aliased seams look identical after a 72 degree turn (seamless loop)
    for (const half of [0, 1]) {
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const tip = P(2 * k, r), side = half ? P(2 * k + 1, r * inner) : P(2 * k - 1, r * inner);
        ctx.moveTo(x, y); ctx.lineTo(side[0], side[1]); ctx.lineTo(tip[0], tip[1]); ctx.closePath();
      }
      ctx.fillStyle = half ? C.goldDeep : C.gold; ctx.fill();
    }
  }
  /** A tapered ribbon along a cubic Bezier: width(u) gives the half width. Returns the path
   * (already begun) so the caller can fill / clip it. Used by the hat, ribbons, the bell strap. */
  function ribbonPath(ctx, p0, p1, p2, p3, width, n = 40) {
    const P = (u) => { const v = 1 - u; return [v * v * v * p0[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0], v * v * v * p0[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1]]; };
    const D = (u) => { const v = 1 - u; return [3 * v * v * (p1[0] - p0[0]) + 6 * v * u * (p2[0] - p1[0]) + 3 * u * u * (p3[0] - p2[0]), 3 * v * v * (p1[1] - p0[1]) + 6 * v * u * (p2[1] - p1[1]) + 3 * u * u * (p3[1] - p2[1])]; };
    const L = [], R = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n, p = P(u), d = D(u), len = Math.hypot(d[0], d[1]) || 1, nx = -d[1] / len, ny = d[0] / len, w = width(u);
      L.push([p[0] + nx * w, p[1] + ny * w]); R.push([p[0] - nx * w, p[1] - ny * w]);
    }
    ctx.beginPath(); ctx.moveTo(L[0][0], L[0][1]);
    for (let i = 1; i < L.length; i++) ctx.lineTo(L[i][0], L[i][1]);
    for (let i = R.length - 1; i >= 0; i--) ctx.lineTo(R[i][0], R[i][1]);
    ctx.closePath();
    return { at: P, tangent: D };
  }

  // ---- background ------------------------------------------------------------------------
  const bgCache = new Map();
  /** Full-bleed graphite ground: vertical + radial graphite, a violet ambient glow behind the
   * subject (gx, gy, gr), a soft vignette. Cached per option set. */
  function background(ctx, o = {}) {
    const opt = Object.assign({ gx: 256, gy: 270, gr: 230, ga: 0.15, floor: true }, o);
    const key = JSON.stringify(opt);
    let cv = bgCache.get(key);
    if (!cv) {
      cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const g = cv.getContext('2d');
      g.fillStyle = lin(g, 0, 0, 0, H, [[0, C.bgTop], [1, C.bgBottom]]); g.fillRect(0, 0, W, H);
      g.fillStyle = rad(g, 256, 200, 0, 400, [[0, 'rgba(30,30,42,0.55)'], [1, 'rgba(30,30,42,0)']]); g.fillRect(0, 0, W, H);
      g.fillStyle = rad(g, opt.gx, opt.gy, 0, opt.gr, [[0, rgba(C.violetRGB, opt.ga)], [0.5, rgba(C.violetRGB, opt.ga * 0.4)], [1, rgba(C.violetRGB, 0)]]);
      g.fillRect(0, 0, W, H);
      if (opt.floor) { // a faint snowy floor glow under the subject
        g.save(); g.translate(256, 470); g.scale(1, 0.16);
        g.fillStyle = rad(g, 0, 0, 0, 330, [[0, rgba(C.snowRGB, 0.075)], [0.7, rgba(C.snowRGB, 0.03)], [1, rgba(C.snowRGB, 0)]]);
        g.fillRect(-330, -330, 660, 660); g.restore();
      }
      g.fillStyle = rad(g, 256, 256, 170, 380, [[0, 'rgba(0,0,0,0)'], [1, C.vignette]]); g.fillRect(0, 0, W, H);
      bgCache.set(key, cv);
    }
    ctx.drawImage(cv, 0, 0);
  }

  // ---- snow ------------------------------------------------------------------------------
  // Three depth layers of flat, round flakes. Each flake lives exactly one loop: it drifts
  // down `speed * seconds` px and fades in and out, so the loop seam is invisible whatever the
  // loop length. Kept sparse on purpose (negative space, and every moving pixel costs GIF bytes).
  const SNOW_LAYERS = [
    { name: 'far', n: 10, r: [1.6, 2.2], a: 0.32, speed: 16, sway: 4 },
    { name: 'mid', n: 7, r: [2.6, 3.4], a: 0.55, speed: 28, sway: 7 },
    { name: 'near', n: 4, r: [4.0, 5.0], a: 0.78, speed: 44, sway: 10 },
  ];
  function snowLayer(ctx, t, info, L, seed, density) {
    const R = rng(seed);
    const n = Math.round(L.n * density), travel = L.speed * info.seconds;
    for (let i = 0; i < n; i++) {
      const x0 = 24 + R() * (W - 48), y0 = -10 + R() * (H + 10), ph = R(), r = lerp(L.r[0], L.r[1], R()), sw = R();
      const u = frac(t + ph);
      const a = L.a * Math.pow(Math.sin(Math.PI * u), 0.7); // 0 at both ends of the life
      if (a < 0.02) continue;
      const y = y0 + (u - 0.5) * travel, x = x0 + L.sway * Math.sin(TAU * (t + sw));
      ctx.fillStyle = rgba(C.snowRGB, a); circle(ctx, x, y, r); ctx.fill();
    }
  }
  /** Far + mid layers: draw BEFORE the subject. */
  function snowBack(ctx, t, info, o = {}) {
    const seed = o.seed || 7, d = o.density == null ? 1 : o.density;
    snowLayer(ctx, t, info, SNOW_LAYERS[0], seed * 31 + 1, d);
    snowLayer(ctx, t, info, SNOW_LAYERS[1], seed * 31 + 2, d);
  }
  /** Near layer: draw AFTER the subject (parallax depth). */
  function snowFront(ctx, t, info, o = {}) {
    snowLayer(ctx, t, info, SNOW_LAYERS[2], (o.seed || 7) * 31 + 3, o.density == null ? 1 : o.density);
  }

  // ---- cel shading -----------------------------------------------------------------------
  // Moving parts are cel shaded: a flat base, ONE hard-edged shade shape and ONE highlight
  // shape, all solid colours. (Gradients on moving parts make every pixel unique and blow the
  // GIF budget; static parts — the background, fixed glows — may use gradients freely.)
  /** Fill the current path with `base`, then clip to it and run `inside(ctx)` for the shade /
   * highlight shapes. */
  function cel(ctx, base, inside) {
    ctx.fillStyle = base; ctx.fill();
    if (inside) { ctx.save(); ctx.clip(); inside(ctx); ctx.restore(); }
  }

  // ---- Santa hat -------------------------------------------------------------------------
  /** Draws a Santa hat whose trim is centred on (0, 0), up = -y, in the current transform.
   *  o.bend: how far the tip falls to the side (radians from straight up; ~1.9 = drooping)
   *  o.side: +1 tip falls right, -1 left.  o.len: cone length.  o.w: trim width.
   *  o.swing: -1..1 scales the tip's sideways reach only (the trim and cone stay put), so a
   *  hat on something turning about its vertical axis can swing its tip round (cos(yaw)). */
  function santaHat(ctx, o = {}) {
    const p = Object.assign({ bend: 1.85, side: 1, len: 1, w: 156, trimH: 34, swing: 1 }, o);
    ctx.save(); ctx.scale(p.side, 1);
    const L = p.len, half = p.w / 2 - 12;
    // centreline: base -> knee -> tip
    const b0 = [0, -10], k = [10 * L * p.swing, -86 * L];
    const th = p.bend, dir = [Math.sin(th) * p.swing, -Math.cos(th)];
    const tip = [k[0] + dir[0] * 62 * L, k[1] + dir[1] * 62 * L];
    const c1 = [0, -58 * L], c2 = [k[0] + 4 - dir[0] * 4, k[1] - 22 * L * (1 - clamp(th - 1.2, 0, 1))];
    const width = (u) => 4.5 + (half - 4.5) * Math.pow(1 - u, 1.25);
    // shade = the whole cone in deep red; the lit face = a narrower copy shifted to the left
    ribbonPath(ctx, b0, c1, c2, tip, width, 40); ctx.fillStyle = C.redDeep; ctx.fill();
    ctx.save(); ctx.clip();
    ribbonPath(ctx, [b0[0] - 14, b0[1]], [c1[0] - 14, c1[1]], [c2[0] - 8, c2[1] - 4], [tip[0] - 4, tip[1] - 6], (u) => width(u) * 0.86, 40);
    ctx.fillStyle = C.red; ctx.fill();
    // highlight: a slim stripe down the left flank
    ribbonPath(ctx, [b0[0] - half * 0.62, b0[1] - 8], [c1[0] - half * 0.5, c1[1] + 4], [c1[0] - 14, c1[1] - 24 * L], [k[0] - 12, k[1] + 6], (u) => 4 * (1 - u) + 1, 20);
    ctx.fillStyle = '#ef6b70'; ctx.fill();
    ctx.restore();
    // pompom: flat snow + a shade crescent
    const pr = 18;
    circle(ctx, tip[0], tip[1], pr);
    cel(ctx, C.snowShade, (g) => { circle(g, tip[0] - 4, tip[1] - 5, pr - 2); g.fillStyle = C.snow; g.fill(); });
    // fluffy trim: flat snow, a shade band along the bottom, a highlight dash
    const tw = p.w, th2 = p.trimH;
    rrect(ctx, -tw / 2, -th2 / 2, tw, th2, th2 / 2);
    cel(ctx, C.snow, (g) => { g.fillStyle = C.snowShade; g.fillRect(-tw, th2 / 2 - 9, tw * 2, 12);
      g.fillStyle = '#ffffff'; rrect(g, -tw / 2 + 16, -th2 / 2 + 6, tw * 0.38, 5, 2.5); g.fill(); });
    ctx.restore();
    return { tip: [tip[0] * p.side, tip[1]] };
  }

  // ---- ring waves (the shared "waiting" bell note) ---------------------------------------
  /** Two symmetric arcs per side (left + right) leave (x, y) after every start in o.starts
   *  (loop phases), o.count of them a little apart. Full gold with a soft halo (a wide faint
   *  stroke under the core, no gradient), so they read on graphite at 80 px. Wraps, so any
   *  start is loop-safe. Used by every *-waiting animation. */
  function ringWaves(ctx, t, x, y, o = {}) {
    const p = Object.assign({ starts: [0], count: 2, gap: 0.07, life: 0.22, r0: 50, r1: 94, spread: 0.5, w: 6, rgb: C.goldRGB, a: 0.95, halo: 0.24, haloW: 2.3 }, o);
    ctx.save(); ctx.lineCap = 'round';
    for (const c of p.starts) {
      for (let j = 0; j < p.count; j++) {
        const k = frac(t - c - j * p.gap) / p.life;
        if (k <= 0 || k >= 1) continue;
        const r = p.r0 + (p.r1 - p.r0) * ease.out(k), a = p.a * Math.pow(1 - k, 1.3) * smooth(k * 8), w = p.w * (1 - 0.42 * k);
        for (const [lw, aa] of [[w * p.haloW, a * p.halo], [w, a]]) {
          ctx.strokeStyle = rgba(p.rgb, aa); ctx.lineWidth = lw;
          for (const sd of [-1, 1]) { const m = sd > 0 ? 0 : Math.PI; ctx.beginPath(); ctx.arc(x, y, r, m - p.spread, m + p.spread); ctx.stroke(); }
        }
      }
    }
    ctx.restore();
  }

  // ---- the festive tree (shared) ---------------------------------------------------------
  // Three scalloped pine tiers, a gold garland, twinkling lights (gold / red / mint / snow) and
  // an optional faceted gold star. The tiers are static (gradients are fine); only the lights
  // move. Local units: trunk base at (0, 0), tip at y = -210 (star centre -222), half width 84.
  const TREE_TOP = -210;
  function treeTier(ctx, cy, w, h, light) {
    ctx.beginPath();
    ctx.moveTo(0, cy - h);
    ctx.bezierCurveTo(w * 0.18, cy - h * 0.55, w * 0.38, cy - h * 0.25, w / 2, cy - 4);
    const n = 4;
    for (let i = 0; i < n; i++) { const x0 = w / 2 - (w / n) * i, x1 = x0 - w / n; ctx.quadraticCurveTo((x0 + x1) / 2, cy + 9, x1, cy - 4); }
    ctx.bezierCurveTo(-w * 0.38, cy - h * 0.25, -w * 0.18, cy - h * 0.55, 0, cy - h);
    ctx.closePath();
    ctx.fillStyle = lin(ctx, -w / 2, cy - h, w / 2, cy, [[0, light ? '#38b98b' : C.pineLight], [0.55, C.pineLight], [1, C.pine]]); ctx.fill();
    ctx.save(); ctx.clip();
    ctx.fillStyle = lin(ctx, 0, cy - 16, 0, cy + 8, [[0, 'rgba(10,50,35,0)'], [1, 'rgba(10,50,35,0.45)']]); ctx.fillRect(-w, cy - 16, w * 2, 30);
    ctx.restore();
  }
  const TREE_LIGHTS = [ // x, y, rgb, cycles per loop, phase
    [-52, -40, C.goldRGB, 1, 0.0], [-16, -34, C.redRGB, 1, 0.35], [24, -38, C.goldRGB, 2, 0.6], [58, -50, C.mintRGB, 1, 0.15],
    [-38, -96, C.redRGB, 2, 0.8], [2, -92, C.goldRGB, 1, 0.5], [38, -104, C.snowRGB, 1, 0.9],
    [-20, -146, C.goldRGB, 2, 0.25], [20, -150, C.redRGB, 1, 0.7],
  ];
  /** NG.tree(ctx, t, { x, ground, s, star, dim }): the tree, trunk base on (x, ground).
   *  star: draw the gold star on top (false when something else sits there). dim: 0..1 lowers
   *  the lights (idle). Returns the tip position in frame coordinates. */
  function tree(ctx, t, o = {}) {
    const p = Object.assign({ x: 256, ground: 450, s: 1, star: true, dim: 0, shadow: true }, o);
    ctx.save(); ctx.translate(p.x, p.ground); ctx.scale(p.s, p.s);
    if (p.shadow) shadow(ctx, 0, 2, 96, 10, 0.5);
    rrect(ctx, -12, -26, 24, 28, 5); ctx.fillStyle = lin(ctx, -12, 0, 12, 0, [[0, '#7d5440'], [1, '#553627']]); ctx.fill();
    treeTier(ctx, -20, 168, 92, false);
    treeTier(ctx, -78, 132, 84, false);
    treeTier(ctx, -132, 96, 78, true);
    ctx.lineCap = 'round';
    for (const [y, w, d] of [[-46, 128, 14], [-100, 98, 12], [-150, 66, 10]]) {
      ctx.beginPath(); ctx.moveTo(-w / 2, y - d); ctx.quadraticCurveTo(0, y + d, w / 2, y - d * 1.5);
      ctx.strokeStyle = 'rgba(255,200,97,0.6)'; ctx.lineWidth = 3; ctx.stroke();
    }
    const lo = 1 - 0.45 * p.dim;
    for (const [x, y, rgb, k, ph] of TREE_LIGHTS) {
      // static soft halo + a FLAT twinkle (a breathing gradient re-dithers the whole halo every
      // frame; a flat disc and bulb cost a few dozen pixels)
      const b = (0.35 + 0.65 * pulse(t, k, ph)) * lo;
      glow(ctx, x, y, 18, rgb, 0.36 * lo);
      ctx.fillStyle = rgba(rgb, 0.22 * b); circle(ctx, x, y, 10); ctx.fill();
      ctx.fillStyle = rgba(rgb, 0.55 + 0.45 * b); circle(ctx, x, y, 5.2); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${0.5 * b})`; circle(ctx, x - 1.4, y - 1.5, 1.8); ctx.fill();
    }
    if (p.star) {
      glow(ctx, 0, TREE_TOP - 12, 60, C.goldRGB, 0.32 * lo);
      facetStar(ctx, 0, TREE_TOP - 12, 22, 0);
    }
    ctx.restore();
    return [p.x, p.ground + TREE_TOP * p.s];
  }

  // ---- Clawd -----------------------------------------------------------------------------
  // Body 234 x 154 (r 30, ~1.5:1 LANDSCAPE like the reference Clawd), two tall pill eyes,
  // stubby side arms at mid height, four SHORT legs (26 px below the body). Local origin =
  // body centre; s scales the whole figure. The silhouette follows the pixel Clawd
  // (.github/assets/discord/working-512.gif / clawd-pixel.gif): a wide body, arms at mid
  // height, legs flush with the outer edges plus an inner pair. Cel shaded: terracotta base, one shade (the lower
  // right flank + bottom, #c4623f), one highlight (a soft-cornered glint, upper left).
  const BW = 234, BH = 154, BR = 30;
  const LEG = 26; // how far the legs reach below the body
  const FOOT = BH / 2 + LEG;
  function clawd(ctx, o = {}) {
    const p = Object.assign({
      x: 256, y: 300, s: 1, rot: 0, sx: 1, sy: 1, // squash about the feet (pivot = local y; default the feet)
      pivot: FOOT,
      armL: 0, armR: 0, // arm angle, radians; + = raised
      armLDy: 0, armRDy: 0,
      legs: true, legDy: [0, 0, 0, 0],
      look: [0, 0], blink: 0, sleep: false, sleepW: 9, eyeScale: 1,
      blush: true, shadow: true, shadowA: 0.42,
      hat: { bend: 1.85, side: 1 }, hatTilt: -0.06, hatDx: -4,
      tint: null, // { color, alpha } — a flat colour wash over the body (screen light …)
      before: null, after: null, // hooks in body space (for props held in front / behind)
    }, o);
    ctx.save();
    ctx.translate(p.x, p.y); ctx.scale(p.s, p.s);
    if (p.shadow) shadow(ctx, 0, p.pivot + 2, 150 * p.sx, 15, p.shadowA);
    ctx.translate(0, p.pivot); ctx.rotate(p.rot); ctx.scale(p.sx, p.sy); ctx.translate(0, -p.pivot);
    if (p.before) p.before(ctx);
    // legs (in the body's shade)
    if (p.legs) {
      const lx = [-103, -45, 45, 103];
      for (let i = 0; i < 4; i++) {
        const dy = p.legDy[i] || 0;
        rrect(ctx, lx[i] - 13, BH / 2 - 16 + dy, 26, LEG + 16 - dy, 10); ctx.fillStyle = C.clayShade; ctx.fill();
      }
    }
    // arms (behind the body, pivot at the shoulder)
    for (const sd of [-1, 1]) {
      const a = sd < 0 ? p.armL : p.armR, dy = sd < 0 ? p.armLDy : p.armRDy;
      ctx.save(); ctx.translate(sd * (BW / 2 - 14), 4 + dy); ctx.rotate(-sd * a);
      rrect(ctx, sd < 0 ? -54 : 4, -21, 50, 42, 16);
      cel(ctx, C.clay, (g) => { g.fillStyle = C.clayShade; g.fillRect(-60, 8, 120, 20); });
      ctx.restore();
    }
    // body
    rrect(ctx, -BW / 2, -BH / 2, BW, BH, BR);
    cel(ctx, C.clay, (g) => {
      // shade: an L along the right flank and the bottom (straight edges — a curve here reads as a mouth)
      g.fillStyle = C.clayShade; g.fillRect(BW / 2 - 30, -BH, 60, BH * 2); g.fillRect(-BW, BH / 2 - 20, BW * 2, 40);
      g.fillStyle = '#e58f70'; rrect(g, -BW / 2 + 18, -BH / 2 + 14, 54, 13, 6.5); g.fill();
      g.fillStyle = '#e58f70'; circle(g, -BW / 2 + 84, -BH / 2 + 20.5, 6.5); g.fill();
      if (p.tint) { g.fillStyle = p.tint.color; g.globalAlpha = p.tint.alpha; g.fillRect(-BW, -BH, BW * 2, BH * 2); g.globalAlpha = 1; }
    });
    // face
    const ex = 62, ey = -18, lx2 = p.look[0], ly2 = p.look[1];
    if (p.blush) {
      for (const sd of [-1, 1]) { ctx.beginPath(); ctx.ellipse(sd * (ex + 10) + lx2 * 0.4, ey + 38, 15, 8, 0, 0, TAU); ctx.fillStyle = '#e0685a'; ctx.fill(); }
    }
    for (const sd of [-1, 1]) {
      const x = sd * ex + lx2, y = ey + ly2;
      if (p.sleep) { // closed, content eyes: a downward arc
        ctx.beginPath(); ctx.arc(x, y + 2, 12, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.strokeStyle = C.eye; ctx.lineWidth = p.sleepW; ctx.lineCap = 'round'; ctx.stroke();
        continue;
      }
      const eh = 40 * p.eyeScale, ew = 19 * p.eyeScale, open = clamp(1 - p.blink);
      const h = Math.max(ew * 0.42, eh * open);
      rrect(ctx, x - ew / 2, y - h / 2, ew, h, ew / 2); ctx.fillStyle = C.eye; ctx.fill();
      if (open > 0.5) { ctx.fillStyle = '#ffffff'; circle(ctx, x + 2.6, y - h / 2 + 8, 3.4); ctx.fill(); }
    }
    if (p.after) p.after(ctx);
    // hat sits on the top edge
    if (p.hat) {
      ctx.save(); ctx.translate(p.hatDx, -BH / 2 - 4); ctx.rotate(p.hatTilt);
      santaHat(ctx, Object.assign({ w: 168 }, p.hat)); ctx.restore();
    }
    ctx.restore();
  }

  // ---- the Nightglass mark (master geometry, 24-unit grid; brand-final/BrandMark) ---------
  const MARK = {
    lens: 'M18.713 19.412A10 10 0 1 1 21.775 14.108A3.1 3.1 0 0 0 18.713 19.412Z',
    ring: 'M19.63 19.924A11 11 0 1 1 22.677 14.646A3.1 3.1 0 0 0 20.797 13.903A9 9 0 1 0 18.046 18.667A3.1 3.1 0 0 0 19.63 19.924Z',
    facet: 'M4.284 12.164A8.896 8.896 0 0 1 8.284 5.236A8.896 8.896 0 0 1 4.284 12.164Z',
    point: [20.66, 17, 2.2], centre: [12, 12], outer: 11, inner: 9,
  };

  // ---- registry + render API (used by render.html / capture.mjs) -------------------------
  const anims = {};
  function register(a) {
    const d = Object.assign({ fps: 25, seconds: 3, gif: {} }, a);
    d.frames = Math.round(d.fps * d.seconds);
    anims[d.name] = d;
  }
  let canvas = null;
  function canvasFor() {
    if (!canvas) { canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; }
    return canvas;
  }
  function drawAt(name, t) {
    const a = anims[name]; if (!a) throw new Error('no animation ' + name);
    const cv = canvasFor(), ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    a.draw(ctx, t, { seconds: a.seconds, fps: a.fps, frames: a.frames, W, H });
    return cv;
  }
  const frame = (name, i) => drawAt(name, i / anims[name].frames).toDataURL('image/png');
  const meta = (name) => { const a = anims[name]; return { name: a.name, fps: a.fps, seconds: a.seconds, frames: a.frames, gif: a.gif }; };
  // Temporal stabiliser for the GIF encoder: frames are rendered in order, and a pixel keeps
  // its value from the previous OUTPUT frame unless some channel moved by more than `tol` levels.
  // Soft glows that breathe by 1-3 levels then stop flipping palette indices every frame
  // (the GIF stores only what changed), at an error of at most `tol` levels — invisible on
  // the graphite ground. tol 0 = off. Frame 0 is always exact.
  // `size` < 512 renders the frame downscaled first (two high-quality halvings) and
  // stabilises at that size, so the small GIF gets the same treatment.
  const stabs = {};
  const scaled = {};
  function downscale(src, size) {
    let cur = src, w = src.width;
    while (w / 2 >= size * 1.001) {
      const nw = Math.max(size, Math.round(w / 2)), c = scaled[nw] || (scaled[nw] = document.createElement('canvas'));
      c.width = c.height = nw; const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.clearRect(0, 0, nw, nw); g.drawImage(cur, 0, 0, nw, nw); cur = c; w = nw;
    }
    if (w !== size) {
      const c = scaled['f' + size] || (scaled['f' + size] = document.createElement('canvas'));
      c.width = c.height = size; const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.clearRect(0, 0, size, size); g.drawImage(cur, 0, 0, size, size); cur = c;
    }
    return cur;
  }
  function frameStable(name, i, tol, size = W) {
    const a = anims[name];
    let cv = drawAt(name, i / a.frames);
    if (size !== W) cv = downscale(cv, size);
    const g = cv.getContext('2d'), key = name + '@' + size;
    if (tol > 0) {
      const img = g.getImageData(0, 0, size, size), d = img.data;
      const stab = stabs[key];
      if (i === 0 || !stab || stab.i !== i - 1) stabs[key] = { i, buf: d.slice() };
      else {
        const p = stab.buf;
        for (let k = 0; k < d.length; k += 4) {
          if (Math.abs(d[k] - p[k]) > tol || Math.abs(d[k + 1] - p[k + 1]) > tol || Math.abs(d[k + 2] - p[k + 2]) > tol) { p[k] = d[k]; p[k + 1] = d[k + 1]; p[k + 2] = d[k + 2]; }
          else { d[k] = p[k]; d[k + 1] = p[k + 1]; d[k + 2] = p[k + 2]; }
        }
        stab.i = i; g.putImageData(img, 0, 0);
      }
    }
    return cv.toDataURL('image/png');
  }
  /** max per-channel difference between t = 0 and t = 1 (should be ~0: a seamless loop). */
  function seam(name) {
    const a = drawAt(name, 0).getContext('2d').getImageData(0, 0, W, H).data.slice();
    const b = drawAt(name, 1).getContext('2d').getImageData(0, 0, W, H).data;
    let m = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) m = d; }
    return m;
  }
  /** How many pixels change between frames i and j (a size / stability diagnostic). */
  function changed(name, i, j) {
    const n = anims[name].frames;
    const A = drawAt(name, i / n).getContext('2d').getImageData(0, 0, W, H).data.slice();
    const B = drawAt(name, j / n).getContext('2d').getImageData(0, 0, W, H).data;
    let c = 0, big = 0; for (let k = 0; k < A.length; k += 4) { const d = Math.max(Math.abs(A[k] - B[k]), Math.abs(A[k + 1] - B[k + 1]), Math.abs(A[k + 2] - B[k + 2])); if (d) c++; if (d > 3) big++; }
    return { changed: c, over3: big, of: W * H };
  }
  /** Contact sheet at Discord size: n evenly spaced frames, each scaled to `px` with a
   * rounded-square mask (radius `rr` of the side), on a Discord dark card. */
  function sheetSmall(name, n = 8, px = 80, rr = 0.16) {
    const a = anims[name], pad = 16, cw = n * px + (n + 1) * pad, ch = px + 2 * pad;
    const out = document.createElement('canvas'); out.width = cw; out.height = ch;
    const g = out.getContext('2d'); g.fillStyle = '#232428'; g.fillRect(0, 0, cw, ch);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    for (let k = 0; k < n; k++) {
      const i = Math.round(k * a.frames / n), src = drawAt(name, i / a.frames);
      // two-step downscale (512 -> 2*px -> px) for a clean result
      const mid = document.createElement('canvas'); mid.width = mid.height = px * 2;
      const mg = mid.getContext('2d'); mg.imageSmoothingQuality = 'high'; mg.drawImage(src, 0, 0, px * 2, px * 2);
      const x = pad + k * (px + pad), y = pad;
      g.save(); rrect(g, x, y, px, px, px * rr); g.clip(); g.drawImage(mid, x, y, px, px); g.restore();
    }
    return out.toDataURL('image/png');
  }

  window.NG = {
    W, H, TAU, C, MARK, BW, BH, FOOT, LEG,
    clamp, lerp, frac, smooth, ease, seg, wave, pulse, bump, rng, rgba,
    rrect, circle, lin, rad, glow, shadow, sparkle, star, facetStar, ribbonPath,
    background, snowBack, snowFront, cel, santaHat, clawd, ringWaves, tree, TREE_TOP,
    anims, register, drawAt, frame, frameStable, meta, seam, changed, sheetSmall,
  };
})();
