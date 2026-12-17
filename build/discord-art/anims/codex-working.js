/* codex-working — the Codex monitor, centred, builds a present ON its screen (one idea, like
 * codex-waiting's bell): mint bits drop in and the box rises, the lid drops, the ribbon wraps,
 * the bow pops, it bounces twice and is delivered in a sparkle, then the next one starts.
 * The monitor itself never moves; only the glass contents and the garland do. 3.2 s. */
(function () {
  const { C, clamp, lerp, ease, seg, pulse, bump, rrect, circle, glow, sparkle, rgba } = NG;
  const X = NG.codex, G = 452, MS = 1.14, MX = 256, MY = G - X.BASE * MS;
  const PS = 1.22; // present scale on the glass

  function present(ctx, t, gx, gy) {
    const rise = ease.outBack(seg(t, 0.05, 0.16), 1.6);
    if (rise <= 0) return;
    const out = ease.in(seg(t, 0.86, 0.95));               // delivered: shrinks into a sparkle
    const lid = seg(t, 0.18, 0.28), lidY = -70 * (1 - ease.in(lid));
    const lidLand = bump(t, 0.285, 0.03);
    const rib = ease.inOut(seg(t, 0.32, 0.43));
    const bow = ease.outBack(seg(t, 0.46, 0.55), 2.2);
    // two bounces with a squash on each landing
    const h1 = seg(t, 0.60, 0.70), h2 = seg(t, 0.72, 0.79);
    const hop = 20 * Math.sin(Math.PI * h1) + 9 * Math.sin(Math.PI * h2);
    const land = bump(t, 0.70, 0.022) + 0.6 * bump(t, 0.79, 0.02) + 0.8 * lidLand;
    const sc = 1 - out, sy = rise * (1 - 0.12 * land) * sc, sx = (1 + 0.10 * land) * sc;
    // a flat shadow on the "floor" line of the glass
    if (sc > 0.01) { ctx.fillStyle = rgba('0,0,0', 0.35 * clamp(rise) * sc); ctx.beginPath(); ctx.ellipse(gx, gy + 1, 46 * PS * sc * (1 - hop / 70), 5, 0, 0, Math.PI * 2); ctx.fill(); }
    if (sc <= 0.01) return;
    ctx.save(); ctx.translate(gx, gy - hop); ctx.scale(sx * PS, sy * PS);
    const BW = 70, BH = 50;
    rrect(ctx, -BW / 2, -BH, BW, BH, 7);
    NG.cel(ctx, C.red, (g) => { g.fillStyle = C.redDeep; g.fillRect(BW / 2 - 18, -BH - 10, 30, BH + 20); g.fillStyle = '#ef6b70'; g.fillRect(-BW / 2 + 7, -BH + 7, 5, BH - 16); });
    if (rib > 0) { // a gold band wiping down the front of the box
      ctx.save(); rrect(ctx, -BW / 2, -BH, BW, BH, 7); ctx.clip();
      ctx.fillStyle = C.gold; ctx.fillRect(-7, -BH, 14, BH * rib); ctx.fillStyle = C.goldDeep; ctx.fillRect(3, -BH, 4, BH * rib);
      ctx.restore();
    }
    if (lid > 0) {
      ctx.save(); ctx.translate(0, -BH + lidY);
      ctx.globalAlpha = clamp(lid * 4);
      rrect(ctx, -BW / 2 - 6, -16, BW + 12, 18, 6);
      NG.cel(ctx, C.red, (g) => { g.fillStyle = C.redDeep; g.fillRect(BW / 2 - 14, -20, 30, 30); g.fillRect(-60, -3, 120, 8); });
      if (rib > 0) { ctx.fillStyle = C.gold; ctx.fillRect(-7, -16, 14, 18 * clamp(rib * 3)); }
      if (bow > 0) {
        ctx.save(); ctx.translate(0, -16); ctx.scale(bow, bow);
        for (const sd of [-1, 1]) {
          ctx.beginPath(); ctx.moveTo(0, 0);
          ctx.bezierCurveTo(sd * 8, -22, sd * 30, -24, sd * 26, -6); ctx.bezierCurveTo(sd * 24, 2, sd * 10, 2, 0, 0); ctx.closePath();
          NG.cel(ctx, C.gold, (g) => { g.fillStyle = C.goldDeep; g.fillRect(sd > 0 ? 0 : -40, -4, 40, 12); });
        }
        ctx.fillStyle = C.goldDeep; circle(ctx, 0, -2, 6); ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  NG.register({
    name: 'codex-working', seconds: 3.2, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: 256, gy: 280, gr: 250, ga: 0.16 });
      NG.snowBack(ctx, t, info, { seed: 41, density: 0.85 });

      X.monitor(ctx, {
        x: MX, y: MY, s: MS,
        lights: (i) => 0.45 + 0.55 * pulse(t, 2, i / 7),
        screen: (g, S) => {
          const gx = S.cx, gy = S.y + S.h - 16;
          glow(g, gx, gy - 36, 78, C.goldRGB, 0.10 + 0.10 * bump(t, 0.5, 0.12));
          // mint bits drop into the box at each build step (the "work")
          for (const c of [0.05, 0.18, 0.32, 0.46]) {
            for (let j = 0; j < 3; j++) {
              const u = seg(t, c - 0.05 + j * 0.016, c + 0.015 + j * 0.016);
              if (u <= 0 || u >= 1) continue;
              const e = ease.in(u), x = gx + (j - 1) * 20, y = lerp(S.y - 6, gy - 46, e);
              g.fillStyle = rgba(X.K.faceRGB, 0.95 * Math.sin(Math.PI * Math.min(1, u * 1.3))); rrect(g, x - 6, y - 6, 12, 12, 3); g.fill();
            }
          }
          present(g, t, gx, gy);
          // bow pop + delivery sparkles, on the glass
          for (const [c, dx, dy, r, rot] of [[0.52, -46, -118, 14, 0], [0.54, 46, -108, 11, 0.4],
            [0.92, 0, -40, 22, 0], [0.94, -34, -70, 12, 0.3], [0.955, 32, -62, 12, 0.6]]) {
            const b = bump(t, c, 0.05);
            if (b > 0) { glow(g, gx + dx, gy + dy, 26, C.goldRGB, 0.45 * b); sparkle(g, gx + dx, gy + dy, r * b, rot, C.snow, b); }
          }
        },
      });
      NG.snowFront(ctx, t, info, { seed: 41, density: 0.85 });
    },
  });
})();
