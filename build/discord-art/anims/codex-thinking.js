/* codex-thinking — the Codex monitor ponders: its eyes look up at a slowly turning snowflake
 * (an eased 60 degree turn per loop, then a hold: six-fold, so it loops seamlessly) fed by rising thought dots, the
 * ">_" cursor blinks, and once per loop a snow-globe shimmer passes over the glass while
 * glitter drifts down inside the screen. 3.2 s. */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, seg, wave, pulse, bump, rrect, circle, glow, sparkle, rgba, rng } = NG;
  const X = NG.codex, G = 452, MS = 1.06, MX = 222, MY = G - X.BASE * MS;
  const FX = 404, FY = 96; // the snowflake

  function snowflake(ctx, x, y, r, rot) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3, c = Math.cos(a), s = Math.sin(a);
      const P = (px, py) => [px * c - py * s, px * s + py * c];
      const m = (p, q) => { const A = P(p[0], p[1]), B = P(q[0], q[1]); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); };
      m([0, 0], [0, -r]);
      m([0, -r * 0.52], [-r * 0.27, -r * 0.76]); m([0, -r * 0.52], [r * 0.27, -r * 0.76]);
      m([0, -r * 0.24], [-r * 0.17, -r * 0.38]); m([0, -r * 0.24], [r * 0.17, -r * 0.38]);
    }
    // a THIN cool-grey under-stroke (the snow's rim colour, ~0.8 px each side) so the white
    // flake reads on a light theme; it is drawn on NG.overlay (no NG.rim outline on top of it),
    // so the gaps between the arms stay open
    ctx.strokeStyle = rgba(NG.SNOW_RIM.rgb, 0.7); ctx.lineWidth = 6.6; ctx.lineCap = 'round'; ctx.stroke();
    ctx.strokeStyle = C.snow; ctx.lineWidth = 5; ctx.stroke();
    ctx.fillStyle = C.snow; circle(ctx, 0, 0, 4.2); ctx.fill();
    ctx.restore();
  }

  // glitter inside the screen (snow-globe): flakes drift down over one loop, fade in and out
  const R = rng(911), GLITTER = Array.from({ length: 5 }, () => ({ x: R(), y: R(), ph: R(), r: 3 + 3 * R(), gold: R() < 0.35, sw: R() }));
  function globe(ctx, S, t, shimmer) {
    for (const f of GLITTER) {
      const u = frac(t + f.ph), a = Math.pow(Math.sin(Math.PI * u), 0.8);
      const x = S.x + 18 + f.x * (S.w - 36) + 6 * Math.sin(TAU * (t + f.sw)), y = S.y + 10 + (f.y * 0.45 + u * 0.55) * (S.h - 20);
      const tw = 0.35 + 0.65 * Math.max(pulse(t, 2, f.sw), shimmer * 1.2);
      sparkle(ctx, x, y, f.r * (0.7 + 0.5 * shimmer), 0, f.gold ? C.gold : C.snow, clamp(a * tw * 0.9));
    }
  }

  NG.register({
    name: 'codex-thinking', seconds: 3.2, fps: 12.5, // 12.5 fps: see README "Frame rate"
    draw(ctx, t, info) {
      NG.snowBack(ctx, t, info, { seed: 29, density: 0.75 });

      // the snow-globe shimmer: a soft band sweeps across the glass, t 0.32 -> 0.56
      const sh = seg(t, 0.32, 0.56), shimmer = Math.sin(Math.PI * sh);
      // eyes: up at the snowflake, a small drift down to the cursor and back, one blink
      const down = ease.inOut(seg(t, 0.70, 0.78)) * (1 - ease.inOut(seg(t, 0.90, 0.98)));
      const look = [lerp(9, 0, down), lerp(-9, 3, down)];
      const blink = bump(t, 0.16, 0.05);
      const cursor = 0.15 + 0.85 * clamp(1.6 * wave(t, 4, 0.25) + 0.5); // 4 soft blinks per loop
      X.monitor(ctx, {
        x: MX, y: MY, s: MS,
        lights: (i) => 0.45 + 0.55 * pulse(t, 1, i / 7),
        screen: (g, S) => {
          globe(g, S, t, shimmer);
          X.face(g, S, { look, blink, cursor });
          if (sh > 0 && sh < 1) { // the sweeping band
            const bx = lerp(S.x - 120, S.x + S.w + 60, ease.inOut(sh));
            g.save(); g.globalCompositeOperation = 'lighter';
            g.beginPath(); g.moveTo(bx, S.y + S.h); g.lineTo(bx + 60, S.y); g.lineTo(bx + 96, S.y); g.lineTo(bx + 36, S.y + S.h); g.closePath();
            g.fillStyle = rgba('200,255,235', 0.16 * shimmer); g.fill();
            g.restore();
          }
        },
      });

      // thought dots rising from the monitor's top right to the snowflake
      const dots = [[MX + 118, MY - 118, 4.2, 0], [MX + 132, MY - 144, 5.4, 0.33], [MX + 144, MY - 170, 6.6, 0.66]];
      for (const [x, y, r, ph] of dots) {
        const a = 0.35 + 0.6 * bump(t, ph, 0.3);
        NG.snowDot(NG.overlay(ctx), x, y, r, a); // own thin rim, so not under NG.rim's heavier outline
      }
      // the snowflake: glow, gentle bob, 60 degrees per loop
      const fy = FY + 5 * wave(t, 1, 0.25);
      glow(ctx, FX, FY, 42, C.snowRGB, 0.22);
      const turn = ease.inOut(seg(t, 0.02, 0.6)); // turns 60 degrees, then holds; a full turn draws as 0 (six-fold) so the hold is pixel-identical to t = 0
      snowflake(NG.overlay(ctx), FX, fy, 34, turn >= 1 ? 0 : Math.PI / 3 * turn);
      for (const [x, y, c, r] of [[FX + 46, FY - 26, 0.12, 8], [FX - 46, FY - 18, 0.45, 7], [FX + 30, FY + 42, 0.78, 6]]) {
        const b = bump(t, c, 0.16); sparkle(ctx, x, y, r * b, 0, C.snow, b); glow(ctx, x, y, 16, C.violetRGB, 0.35 * b);
      }
      NG.snowFront(ctx, t, info, { seed: 29, density: 0.75 });
    },
  });
})();
