/* codex-waiting — "waiting on you": the Codex monitor's screen shows a gold bell with a red
 * notification badge. Twice per loop the bell rings (a damped shake, gold ring waves on
 * both sides, the badge pops) and the garland brightens; between rings everything holds
 * still. The monitor itself never moves (a whole-monitor hop doubled the GIF size). 2.4 s. */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, seg, wave, pulse, bump, smooth, rrect, circle, glow, sparkle, rgba } = NG;
  const X = NG.codex, G = 452, MS = 1.14, MX = 256, MY = G - X.BASE * MS;
  const RINGS = [0.04, 0.54]; // burst starts
  const LEN = 0.32;           // burst length (loop phase)

  function bellGlyph(ctx, ang, clap, badge) {
    ctx.save(); ctx.rotate(ang);
    // clapper (behind the lip, lags the bell)
    ctx.save(); ctx.rotate(clap); ctx.fillStyle = C.goldDeep; circle(ctx, 0, 76, 9.5); ctx.fill(); ctx.restore();
    // body
    ctx.beginPath();
    ctx.moveTo(0, 8);
    ctx.bezierCurveTo(-24, 8, -32, 26, -32, 42); ctx.lineTo(-32, 50);
    ctx.bezierCurveTo(-32, 57, -42, 59, -44, 66); ctx.lineTo(44, 66);
    ctx.bezierCurveTo(42, 59, 32, 57, 32, 50); ctx.lineTo(32, 42);
    ctx.bezierCurveTo(32, 26, 24, 8, 0, 8); ctx.closePath();
    NG.cel(ctx, C.gold, (g) => {
      g.beginPath(); g.moveTo(10, 0); g.bezierCurveTo(22, 20, 22, 46, 18, 80); g.lineTo(60, 80); g.lineTo(60, 0); g.closePath(); g.fillStyle = C.goldDeep; g.fill();
      g.beginPath(); g.moveTo(-16, 18); g.bezierCurveTo(-24, 26, -25, 36, -25, 48); g.lineTo(-18, 48); g.bezierCurveTo(-18, 38, -17, 28, -11, 20); g.closePath(); g.fillStyle = '#ffe3a6'; g.fill();
    });
    rrect(ctx, -46, 63, 92, 10, 5); NG.cel(ctx, C.goldDeep, (g) => { g.fillStyle = '#c98a2e'; g.fillRect(-50, 69, 100, 6); });
    // knob
    ctx.fillStyle = C.goldDeep; circle(ctx, 0, 6, 7); ctx.fill();
    // badge: red dot cut out of the glass, pops on each ring
    if (badge > 0) {
      ctx.save(); ctx.translate(30, 16); ctx.scale(badge, badge);
      ctx.fillStyle = X.K.scr; circle(ctx, 0, 0, 16); ctx.fill();
      circle(ctx, 0, 0, 12); NG.cel(ctx, C.red, (g) => { g.fillStyle = C.redDeep; g.fillRect(-14, 4, 28, 12); g.fillStyle = '#ff8a8d'; circle(g, -4, -4.5, 3.4); g.fill(); });
      ctx.restore();
    }
    ctx.restore();
  }

  NG.register({
    name: 'codex-waiting', seconds: 2.4, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: 256, gy: 280, gr: 250, ga: 0.16 });
      NG.snowBack(ctx, t, info, { seed: 61, density: 0.85 });

      let ang = 0, clap = 0, ring = 0;
      for (const c of RINGS) {
        const u = seg(t, c, c + LEN);
        if (u <= 0 || u >= 1) continue;
        const env = Math.pow(1 - u, 2) * smooth(u * 6);
        ang += 0.30 * env * Math.sin(TAU * 4.5 * u);
        clap += -0.22 * env * Math.sin(TAU * 4.5 * u - 0.9);
        ring = Math.max(ring, env);
      }
      const badge = 1 + 0.28 * Math.max(...RINGS.map((c) => bump(t, c + 0.03, 0.04)));

      X.monitor(ctx, {
        x: MX, y: MY, s: MS,
        lights: (i) => 0.5 + 0.5 * Math.max(pulse(t, 2, i / 7) * 0.6, ring),
        screen: (g, S) => {
          const bx = S.cx, by = S.cy - 40;
          glow(g, bx, by + 42, 80, C.goldRGB, 0.16 + 0.14 * ring);
          // ring waves (the shared NG.ringWaves): two arcs per side leave the bell on every ring
          NG.ringWaves(g, t, bx, by + 40, { starts: RINGS.map((c) => c + 0.02) });
          g.save(); g.translate(bx, by); bellGlyph(g, ang, clap, badge); g.restore();
        },
      });
      // a little sparkle off the bell top on each ring
      for (const c of RINGS) { const b = bump(t, c + 0.06, 0.06); if (b > 0) sparkle(ctx, MX - 46 * MS, MY - 58 * MS, 11 * b, 0.3, C.snow, b); }
      NG.snowFront(ctx, t, info, { seed: 61, density: 0.85 });
    },
  });
})();
