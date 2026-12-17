/* claude-idle — Clawd asleep, curled up in front of the family's festive tree (NG.tree) whose
 * lights twinkle softly; one slow breath per loop, a "z" drifting up, snow falling. The pair
 * is centred and fills ~60 % of the frame. 3.2 s. */
(function () {
  const { C, TAU, frac, wave, rgba } = NG;
  const GROUND = 444, TX = 354, TS = 1.2;  // tree: trunk base, centre, scale
  const CX = 202, CS = 0.81;               // Clawd: centre, scale

  NG.register({
    name: 'claude-idle', seconds: 3.2, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: 262, gy: 320, gr: 250, ga: 0.14 });
      NG.snowBack(ctx, t, info, { seed: 53, density: 1 });

      // --- the shared tree (behind Clawd; the lights are the only moving part) ---
      NG.tree(ctx, t, { x: TX, ground: GROUND, s: TS });

      // --- Clawd, asleep: curled low on the ground, one slow breath per loop ---
      const br = wave(t, 1, -0.25); // -1 .. 1
      const sy = 0.84 + 0.035 * br, sx = 1.09 - 0.015 * br;
      NG.clawd(ctx, {
        x: CX, y: GROUND - NG.BH / 2 * CS, s: CS, sx, sy, pivot: NG.BH / 2, rot: -0.03,
        legs: false, armL: -0.95, armR: -1.0, sleep: true, sleepW: 11.5,
        hat: { bend: 2.55, side: -1, len: 0.95 }, hatTilt: -0.30, hatDx: -18,
        shadowA: 0.42,
      });

      // --- the drifting "z" (two of them, half a loop apart; the newest is the biggest) ---
      for (const ph of [0, 0.5]) {
        const u = frac(t + ph), a = Math.pow(Math.sin(Math.PI * u), 1.1) * 0.92;
        if (a < 0.02) continue;
        const x = CX + 74 + 34 * u + 8 * Math.sin(TAU * (u + ph)), y = 296 - 118 * u, z = 15 - 4 * u;
        ctx.save(); ctx.translate(x, y); ctx.rotate(-0.15);
        ctx.beginPath(); ctx.moveTo(-z, -z); ctx.lineTo(z, -z); ctx.lineTo(-z, z); ctx.lineTo(z, z);
        ctx.strokeStyle = rgba('214,208,255', a); ctx.lineWidth = 6 - 1.6 * u; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
        ctx.restore();
      }
      NG.snowFront(ctx, t, info, { seed: 53, density: 1 });
    },
  });
})();
