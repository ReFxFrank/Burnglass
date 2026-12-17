/* Nightglass Discord art — the Antigravity tree-topper star (build-time only).
 *
 * Antigravity's presence art is a GENERIC four-point star (not any company's logo). The
 * festive set turns it into a faceted tree-topper star: a 3D double pyramid (four tips, a
 * raised centre in front and behind), every facet a FLAT colour picked from a blue -> violet
 * ramp by its position (top-left blue, bottom-right violet) and lit by one key light from the
 * upper left (Lambert, per facet). The silhouette gets a gold rim light: bright gold on the
 * edges that face the light, deep gold (fainter) on the others. Two small pill eyes, in the
 * same style as Clawd's, ride on whichever side faces the viewer.
 *
 * Because each facet is one flat colour, a static star costs nothing per frame and a spinning
 * one stays small (no gradients on moving parts — see README.md "Shading"). The star is
 * symmetric under a half turn about its vertical axis, so a spin loops on yaw = k * PI.
 *
 * Loaded by render.html after ng.js; it only ADDS NG.topper / NG.snowflake / NG.ornament /
 * NG.TOPPER and changes nothing the other animations use.
 */
(function () {
  'use strict';
  const { C, TAU, clamp, lerp, circle, rrect, cel } = NG;

  // the star's own colours (blue -> violet facets; eyes in Clawd's ink family)
  const TOPPER = {
    blueDark: [45, 75, 194], blueLight: [156, 194, 255], // #2d4bc2 -> #9cc2ff
    violetDark: [74, 55, 181], violetLight: [185, 173, 255], // #4a37b5 -> #b9adff
    eye: '#141634', glowRGB: '120,150,255', iceRGB: '156,194,255',
  };
  const LIGHT = (() => { const v = [-0.5, -0.72, 0.72], n = Math.hypot(...v); return v.map((x) => x / n); })();

  function facetColor(L, m) {
    const B = TOPPER, mix = (a, b, u) => a + (b - a) * u, out = [];
    for (let k = 0; k < 3; k++) {
      const blue = mix(B.blueDark[k], B.blueLight[k], L), vio = mix(B.violetDark[k], B.violetLight[k], L);
      out.push(Math.round(mix(blue, vio, m)));
    }
    return `rgb(${out[0]},${out[1]},${out[2]})`;
  }

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function inTri(x, y, [a, b, c]) {
    const s1 = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    const s2 = (c[0] - b[0]) * (y - b[1]) - (c[1] - b[1]) * (x - b[0]);
    const s3 = (a[0] - c[0]) * (y - c[1]) - (a[1] - c[1]) * (x - c[0]);
    return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
  }
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  /** Draw the topper star centred on (x, y).
   *  R: vertical tip length (side tips are 0.84 R).  yaw: turn about the vertical axis (rad).
   *  rot: 2D tilt.  sx/sy: squash.  dim: light multiplier (idle = dimmer).  rim: rim alpha.
   *  eyes: 'open' | 'closed' | null.  look: [dx, dy] px.  blink: 0..1.
   *  hat: null | santaHat options — a tiny Santa hat on the top point (the family's festive
   *  cue; Clawd, the Codex monitor and the mark wear it too). The trim is a ring about the
   *  vertical axis, so it looks the same at every yaw; only the drooping tip swings round
   *  (swing = cos(yaw)), so a full turn (2 PI) loops seamlessly. hatTilt: extra 2D tilt. */
  function topper(ctx, o = {}) {
    const p = Object.assign({ x: 256, y: 256, R: 120, yaw: 0, rot: 0, sx: 1, sy: 1, dim: 1, rim: 1, eyes: 'open', look: [0, 0], blink: 0, eyeScale: 1, steps: 14, hat: null, hatTilt: -0.06 }, o);
    p.yaw = ((p.yaw % TAU) + TAU) % TAU; // 0 and 2 PI give the SAME frame (loop seam)
    const R = p.R, Rh = R * 0.84, rv = R * 0.35, d = R * 0.30;
    const V = {
      F: [0, 0, d], B: [0, 0, -d],
      T0: [0, -R, 0], T1: [Rh, 0, 0], T2: [0, R, 0], T3: [-Rh, 0, 0],
    };
    for (let i = 0; i < 4; i++) { const a = -Math.PI / 2 + Math.PI / 4 + i * Math.PI / 2; V['V' + i] = [rv * Math.cos(a), rv * Math.sin(a), 0]; }
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    const P = {};
    for (const k in V) { const v = V[k]; P[k] = [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; }

    // faces: per side (front F / back B), per tip i: right half (T_i, V_i) and left half (V_{i-1}, T_i)
    const faces = [];
    for (const side of ['F', 'B']) {
      for (let i = 0; i < 4; i++) {
        faces.push([side, 'T' + i, 'V' + i]);
        faces.push([side, 'V' + ((i + 3) % 4), 'T' + i]);
      }
    }
    const info = faces.map((ids) => {
      const [a, b, cc] = ids.map((k) => P[k]);
      let n = norm(cross(sub(b, a), sub(cc, a)));
      const cen = [(a[0] + b[0] + cc[0]) / 3, (a[1] + b[1] + cc[1]) / 3, (a[2] + b[2] + cc[2]) / 3];
      if (dot(n, cen) < 0) n = [-n[0], -n[1], -n[2]]; // outward (the shape is star-shaped about its centre)
      // z rounded for the depth sort: ties (every front facet at rest) keep build order, so
      // float noise (yaw = 1e-16 vs 0) can never reorder them and change the anti-aliasing
      return { ids, n, cen, zs: Math.round(cen[2] * 1000), vis: n[2] > 1e-6 };
    });

    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(p.sx, p.sy);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';

    // facets, back to front (stable sort keeps ties in build order -> deterministic AA)
    const vis = info.filter((f) => f.vis).sort((a, b) => a.zs - b.zs);

    // gold rim light on the silhouette (edges between a visible and a hidden facet). Stroked
    // BEFORE the facets at twice its width: the facets cover the inner half, so only the outer
    // half shows and an edge that passes behind the body is hidden where it does.
    if (p.rim > 0) {
      const edges = new Map();
      info.forEach((f, fi) => {
        for (let j = 0; j < 3; j++) {
          const a = f.ids[j], b = f.ids[(j + 1) % 3], key = a < b ? a + '|' + b : b + '|' + a;
          if (!edges.has(key)) edges.set(key, { a, b, faces: [] });
          edges.get(key).faces.push(fi);
        }
      });
      const lit = [], unlit = [];
      for (const e of edges.values()) {
        const [f0, f1] = e.faces.map((i) => info[i]);
        if (!f1 || f0.vis === f1.vis) continue;
        const fv = f0.vis ? f0 : f1, A = P[e.a], Bq = P[e.b];
        let nx = -(Bq[1] - A[1]), ny = Bq[0] - A[0];
        const mx = (A[0] + Bq[0]) / 2 - fv.cen[0], my = (A[1] + Bq[1]) / 2 - fv.cen[1];
        if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
        const l = Math.hypot(nx, ny) || 1, facing = (nx * -0.6 + ny * -0.8) / l;
        // only the OUTER outline: a point just outside the edge must not lie on any visible
        // facet (a turned, concave star has visible-hidden edges that run across its face)
        const ox = (A[0] + Bq[0]) / 2 + nx / l * 2.5, oy = (A[1] + Bq[1]) / 2 + ny / l * 2.5;
        if (vis.some((f) => inTri(ox, oy, f.ids.map((k) => P[k])))) continue;
        (facing > -0.05 ? lit : unlit).push([A, Bq]);
      }
      const strokeSet = (list, color, alpha, w) => {
        if (!list.length) return;
        ctx.beginPath();
        for (const [A, Bq] of list) { ctx.moveTo(A[0], A[1]); ctx.lineTo(Bq[0], Bq[1]); }
        ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); ctx.globalAlpha = 1;
      };
      strokeSet(unlit, C.goldDeep, 0.6 * p.rim, R * 0.05);
      strokeSet(lit, C.gold, p.rim, R * 0.066);
    }

    for (const f of vis) {
      const lam = Math.max(0, dot(f.n, LIGHT));
      // quantised tones: a turning star reuses a small set of exact colours, which the GIF
      // palette holds exactly (no dither pattern crawling across a facet as it turns)
      const L = Math.round(clamp((0.16 + 0.84 * lam) * p.dim) * p.steps) / p.steps;
      const m = Math.round(clamp(0.5 + 0.62 * (f.cen[1] / R) + 0.22 * (f.cen[0] / R)) * 6) / 6;
      const col = facetColor(L, m);
      ctx.beginPath();
      f.ids.forEach((k, j) => { const q = P[k]; if (j) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
      ctx.closePath(); ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.stroke(); // closes the AA seams between facets
    }

    // eyes on the side that faces the viewer
    const facing = Math.abs(c);
    if (p.eyes && facing > 0.32) {
      const zf = (c >= 0 ? 1 : -1) * d * 0.62, ex = R * 0.205, ey = R * 0.07;
      for (const sd of [-1, 1]) {
        const mx = sd * ex, x = mx * c + zf * s + p.look[0], y = ey + p.look[1];
        const ew = R * 0.11 * p.eyeScale * (0.35 + 0.65 * facing), eh = R * 0.245 * p.eyeScale;
        if (p.eyes === 'closed') {
          ctx.beginPath(); ctx.arc(x, y - eh * 0.15, R * 0.085 * p.eyeScale * (0.4 + 0.6 * facing), 0.15 * Math.PI, 0.85 * Math.PI);
          ctx.strokeStyle = TOPPER.eye; ctx.lineWidth = R * 0.045; ctx.lineCap = 'round'; ctx.stroke();
          continue;
        }
        const open = clamp(1 - p.blink), h = Math.max(ew * 0.5, eh * open);
        rrect(ctx, x - ew / 2, y - h / 2, ew, h, ew / 2); ctx.fillStyle = TOPPER.eye; ctx.fill();
        if (open > 0.5 && facing > 0.6) { ctx.fillStyle = '#ffffff'; circle(ctx, x + ew * 0.16, y - h / 2 + ew * 0.5, ew * 0.2); ctx.fill(); }
      }
    }
    if (p.hat) {
      const k = R / 245;
      ctx.save(); ctx.translate(0, -R * 0.64); ctx.rotate(p.hatTilt); ctx.scale(k, k);
      NG.santaHat(ctx, Object.assign({ bend: 1.9, side: 1, w: 150, swing: c }, p.hat));
      ctx.restore();
    }
    ctx.restore();
  }

  /** A six-arm snowflake (stroked, round caps). */
  function snowflake(ctx, x, y, r, rot, color, a = 1, w = 2.2) {
    if (a <= 0 || r <= 0.3) return;
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.globalAlpha *= clamp(a);
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const an = i * Math.PI / 3, cx = Math.cos(an), sy = Math.sin(an);
      ctx.moveTo(0, 0); ctx.lineTo(cx * r, sy * r);
      const bx = cx * r * 0.58, by = sy * r * 0.58, b = r * 0.3;
      for (const sd of [-1, 1]) { const a2 = an + sd * 0.75; ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(a2) * b, by + Math.sin(a2) * b); }
    }
    ctx.stroke(); ctx.restore();
  }

  /** A small cel-shaded bauble (flat base, one shade crescent, one highlight dot, gold cap). */
  function ornament(ctx, x, y, r, base, shade, hi) {
    rrect(ctx, x - r * 0.32, y - r * 1.2, r * 0.64, r * 0.42, r * 0.1); ctx.fillStyle = C.goldDeep; ctx.fill();
    circle(ctx, x, y, r);
    cel(ctx, shade, (g) => {
      circle(g, x - r * 0.22, y - r * 0.24, r * 0.98); g.fillStyle = base; g.fill();
      g.fillStyle = hi; circle(g, x - r * 0.38, y - r * 0.38, r * 0.24); g.fill();
    });
  }

  NG.TOPPER = TOPPER;
  NG.topper = topper;
  NG.snowflake = snowflake;
  NG.ornament = ornament;
})();
