/* Nightglass Discord art — the Codex kit (build-time only).
 *
 * The Codex set's character: a generic little computer monitor with a face on its screen
 * (NOT anyone's logo). Festive version: a rounded graphite monitor, a softly glowing teal
 * screen with a mint face, a garland of tiny warm lights along the top edge and a small
 * Santa hat on the top-left corner. Same rules as lib/ng.js: flat cel shading on anything
 * that moves, gradients only where the shape holds still, everything periodic in t.
 *
 * NG.codex.monitor(ctx, o) draws the whole figure; o.screen(ctx, S) paints the screen
 * contents (clipped to the glass, in monitor space; S = the screen box, see SCREEN).
 * NG.codex.face(ctx, S, o) draws the standard face (eyes + ">_" prompt).
 * Loaded by render.html after lib/ng.js.
 */
(function () {
  'use strict';
  const { C, TAU, clamp, lerp, frac, rrect, circle, rad, glow, shadow, cel, rgba } = NG;

  // monitor geometry, local space: origin = the centre of the monitor body, y down
  const MW = 264, MH = 196, MR = 38;          // body (bezel)
  const SCREEN = { x: -110, y: -76, w: 220, h: 142, r: 22 };
  SCREEN.cx = SCREEN.x + SCREEN.w / 2; SCREEN.cy = SCREEN.y + SCREEN.h / 2;
  const BASE = 146;                            // the bottom of the foot (the squash pivot)

  const K = {
    // lifted a step from the v3.0.3 graphite (#2e2e3b / #25252f / #26262f): with no ground behind
    // it the monitor must separate from Discord's dark theme (#1e1f22 .. #313338) on its own
    bezel: '#383849', bezelShade: '#2c2c39', bezelHi: '#4a4a5e',
    stand: '#33333f', standShade: '#272731',
    scrHi: '#123a31', scr: '#0d2722', scrEdge: '#081613',
    face: C.mint, faceRGB: C.mintRGB, faceHi: '#c9fbe6',
    warmRGB: '255,233,190',
  };
  // the garland: 7 tiny bulbs, warm gold / red / warm white
  const BULBS = [C.goldRGB, C.redRGB, K.warmRGB, C.goldRGB, C.redRGB, K.warmRGB, C.goldRGB];

  function garlandAt(u) { // u 0..1 along the wire -> point (monitor space)
    const x0 = -98, x1 = MW / 2 - 12, top = -MH / 2 + 3;
    return [lerp(x0, x1, u), top + 12 * Math.sin(Math.PI * frac(u * 3 + 1e-9))];
  }
  /** lights(i) -> brightness 0..1 for bulb i. */
  function garland(ctx, lights) {
    ctx.beginPath();
    for (let i = 0; i <= 90; i++) { const p = garlandAt(i / 90); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }
    ctx.strokeStyle = '#15131c'; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
    for (let i = 0; i < BULBS.length; i++) {
      const p = garlandAt((i + 0.5) / BULBS.length), x = p[0], y = p[1] + 7, b = clamp(lights(i)), rgb = BULBS[i];
      glow(ctx, x, y, 20, rgb, 0.62 * b);
      ctx.fillStyle = '#3a3a48'; rrect(ctx, x - 3, y - 9, 6, 5, 1.5); ctx.fill();       // socket
      ctx.beginPath(); ctx.ellipse(x, y, 5.2, 6.4, 0, 0, TAU);
      ctx.fillStyle = rgba(rgb, 0.5 + 0.5 * b); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${0.25 + 0.55 * b})`; circle(ctx, x - 1.6, y - 2, 1.9); ctx.fill();
    }
  }

  function monitor(ctx, o = {}) {
    const p = Object.assign({
      x: 256, y: 300, s: 1, sx: 1, sy: 1, rot: 0,
      screen: null,          // (ctx, S) => paint the glass contents
      dim: 0,                // 0..1 screen dimming (sleep)
      glowA: 0,              // mint light the screen throws around the monitor (off: the art is transparent)
      led: 1,                // power LED brightness 0..1
      lights: () => 0.7,     // garland bulb brightness (i) => 0..1
      hat: { bend: 1.95, side: -1, w: 150 }, hatScale: 0.58, hatTilt: -0.34, hatAt: [-MW / 2 + 40, -MH / 2 + 1],
      shadow: false, shadowA: 0.45, // no floor shadow on transparent art
    }, o);
    ctx.save();
    ctx.translate(p.x, p.y); ctx.scale(p.s, p.s);
    if (p.shadow) shadow(ctx, 0, BASE + 1, 128 * p.sx, 13, p.shadowA);
    ctx.translate(0, BASE); ctx.rotate(p.rot); ctx.scale(p.sx, p.sy); ctx.translate(0, -BASE);
    if (p.glowA > 0) glow(ctx, 0, -6, 210, K.faceRGB, p.glowA * (1 - 0.6 * p.dim));

    // stand: neck + foot (flat graphite, one shade each)
    rrect(ctx, -24, MH / 2 - 8, 48, BASE - MH / 2 - 6, 8);
    cel(ctx, K.stand, (g) => { g.fillStyle = K.standShade; g.fillRect(8, 0, 40, 200); });
    rrect(ctx, -86, BASE - 18, 172, 18, 9);
    cel(ctx, K.stand, (g) => { g.fillStyle = K.standShade; g.fillRect(-100, BASE - 7, 200, 10); g.fillStyle = '#44444f'; rrect(g, -70, BASE - 15, 48, 3.5, 1.75); g.fill(); });

    // body (bezel): flat graphite, an L shade (right + bottom), one highlight dash, a violet rim
    rrect(ctx, -MW / 2, -MH / 2, MW, MH, MR);
    cel(ctx, K.bezel, (g) => {
      g.fillStyle = K.bezelShade; g.fillRect(MW / 2 - 14, -MH, 40, MH * 2); g.fillRect(-MW, MH / 2 - 14, MW * 2, 40);
      g.fillStyle = K.bezelHi; rrect(g, -MW / 2 + 40, -MH / 2 + 6, 58, 5, 2.5); g.fill();
    });
    rrect(ctx, -MW / 2, -MH / 2, MW, MH, MR);
    ctx.strokeStyle = rgba(C.violetRGB, 0.42); ctx.lineWidth = 2.4; ctx.stroke();

    // the glass
    const S = SCREEN;
    rrect(ctx, S.x, S.y, S.w, S.h, S.r);
    ctx.save(); ctx.clip();
    ctx.fillStyle = rad(ctx, S.cx - 10, S.cy - 16, 0, 160, [[0, K.scrHi], [0.6, K.scr], [1, K.scrEdge]]);
    ctx.fillRect(S.x, S.y, S.w, S.h);
    if (p.dim > 0) { ctx.fillStyle = `rgba(4,10,9,${0.62 * p.dim})`; ctx.fillRect(S.x, S.y, S.w, S.h); }
    if (p.screen) p.screen(ctx, S);
    // glass: a soft diagonal gleam (static) and an inner edge
    ctx.beginPath(); ctx.moveTo(S.x, S.y + 54); ctx.lineTo(S.x + 70, S.y); ctx.lineTo(S.x + 100, S.y); ctx.lineTo(S.x, S.y + 84); ctx.closePath();
    ctx.fillStyle = 'rgba(220,255,240,0.035)'; ctx.fill();
    ctx.restore();
    rrect(ctx, S.x, S.y, S.w, S.h, S.r); ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 3; ctx.stroke();

    // power LED on the chin
    const lx = MW / 2 - 34, ly = MH / 2 - 15;
    if (p.led > 0) glow(ctx, lx, ly, 12, K.faceRGB, 0.45 * p.led);
    ctx.fillStyle = rgba(K.faceRGB, 0.25 + 0.75 * p.led); circle(ctx, lx, ly, 3.2); ctx.fill();

    garland(ctx, p.lights);
    if (p.hat) {
      ctx.save(); ctx.translate(p.hatAt[0], p.hatAt[1]); ctx.rotate(p.hatTilt); ctx.scale(p.hatScale, p.hatScale);
      NG.santaHat(ctx, p.hat); ctx.restore();
    }
    ctx.restore();
  }

  /** The screen face: two tall rounded eyes and a ">_" prompt for a mouth.
   *  o.look [dx, dy], o.blink 0..1, o.sleep (closed eyes), o.cursor 0..1 (the "_"),
   *  o.prompt false hides ">_", o.a overall alpha (dimmed screen), o.eyeY / o.eyeH. */
  function face(ctx, S, o = {}) {
    const p = Object.assign({ look: [0, 0], blink: 0, sleep: false, cursor: 1, prompt: true, a: 1, eyeY: -20, eyeH: 44, eyeW: 30, glowA: 0.22 }, o);
    const lx = p.look[0], ly = p.look[1], ey = S.cy + p.eyeY + ly;
    for (const sd of [-1, 1]) {
      const x = S.cx + sd * 44 + lx;
      glow(ctx, x, ey, 46, K.faceRGB, p.glowA * p.a);
      if (p.sleep) {
        ctx.beginPath(); ctx.arc(x, ey - 4, 15, 0.12 * Math.PI, 0.88 * Math.PI);
        ctx.strokeStyle = rgba(K.faceRGB, p.a); ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.stroke();
        continue;
      }
      const open = clamp(1 - p.blink), h = Math.max(8, p.eyeH * open), w = p.eyeW;
      rrect(ctx, x - w / 2, ey - h / 2, w, h, Math.min(11, h / 2)); ctx.fillStyle = rgba(K.faceRGB, p.a); ctx.fill();
      if (open > 0.5) { ctx.fillStyle = `rgba(232,255,246,${0.85 * p.a})`; rrect(ctx, x - w / 2 + 5, ey - h / 2 + 5, 8, 10, 3.5); ctx.fill(); }
    }
    if (p.prompt) {
      const mx = S.cx - 16 + lx * 0.5, my = S.cy + 38 + ly * 0.5;
      ctx.beginPath(); ctx.moveTo(mx - 9, my - 10); ctx.lineTo(mx + 3, my); ctx.lineTo(mx - 9, my + 10);
      ctx.strokeStyle = rgba(K.faceRGB, p.a); ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
      if (p.cursor > 0) { rrect(ctx, mx + 10, my + 5, 24, 6.5, 3.25); ctx.fillStyle = rgba(K.faceRGB, p.a * clamp(p.cursor)); ctx.fill(); }
    }
  }

  NG.codex = { MW, MH, BASE, SCREEN, K, BULBS, monitor, face, garlandAt };
})();
