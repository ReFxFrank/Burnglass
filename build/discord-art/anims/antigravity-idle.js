/* antigravity-idle — nothing running: the tree-topper star rests, dimmed and asleep (eyes
 * closed, Santa hat drooping), on top of the family's shared festive tree (NG.tree, the same one
 * claude-idle sleeps beside; here without its gold star, since the topper sits on the tip).
 * Its glow breathes once per loop, the tree lights glow low and slow, a "z" drifts up, snow
 * falls gently. 4 s. */
(function () {
  const { C, TAU, frac, pulse, glow, rgba } = NG;
  const TX = 256, BASE = 446, TS = 1.08;
  const SR = 72, SXs = TX, SYs = BASE + NG.TREE_TOP * TS - SR * 0.48; // the star sits on the tip

  NG.register({
    name: 'antigravity-idle', seconds: 4, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: TX, gy: 260, gr: 240, ga: 0.13 });
      NG.snowBack(ctx, t, info, { seed: 83, density: 0.9 });

      NG.tree(ctx, t, { x: TX, ground: BASE, s: TS, star: false, dim: 1 });

      // --- the star, asleep on the tip ---
      const breath = pulse(t, 1, 0.75);
      glow(ctx, SXs, SYs, 120, NG.TOPPER.glowRGB, 0.08 + 0.07 * breath);
      glow(ctx, SXs, SYs, 52, C.goldRGB, 0.05 + 0.05 * breath);
      NG.topper(ctx, { x: SXs, y: SYs, R: SR, rot: -0.12, dim: 0.64, rim: 0.65, eyes: 'closed', hat: { bend: 2.3 }, hatTilt: -0.1 });

      // the drifting "z" (one, slow)
      const u = frac(t), a = Math.pow(Math.sin(Math.PI * u), 1.2) * 0.8;
      if (a > 0.02) {
        const x = SXs + 66 + 30 * u + 6 * Math.sin(TAU * u), y = SYs - 26 - 70 * u, z = 10 + 4 * u;
        ctx.save(); ctx.translate(x, y); ctx.rotate(-0.15);
        ctx.beginPath(); ctx.moveTo(-z, -z); ctx.lineTo(z, -z); ctx.lineTo(-z, z); ctx.lineTo(z, z);
        ctx.strokeStyle = rgba('214,208,255', a); ctx.lineWidth = 4.2 - 1.2 * u; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
        ctx.restore();
      }
      NG.snowFront(ctx, t, info, { seed: 83, density: 0.9 });
    },
  });
})();
