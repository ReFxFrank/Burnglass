/* antigravity-thinking — the tree-topper star ponders: a slow breathing glow, a gentle sway
 * on its axis, eyes drifting from side to side, while three tiny baubles (red, gold, snow)
 * orbit it on a tilted ring, passing behind and in front. It wears the family's Santa hat.
 * One orbit per loop, 3.2 s. */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, wave, pulse, bump, glow, sparkle, rgba } = NG;
  const SX = 256, SY = 268, R = 112;
  const ORX = 176, ORY = 46, TILT = -0.16; // orbit ellipse + tilt
  const BAUBLES = [
    { ph: 0.0, base: C.red, shade: C.redDeep, hi: '#ff9a9d' },
    { ph: 1 / 3, base: C.gold, shade: C.goldDeep, hi: '#fff0c8' },
    { ph: 2 / 3, base: C.snow, shade: C.snowShade, hi: '#ffffff' },
  ];

  function orbitPos(t, ph) {
    const a = TAU * frac(t + ph), ex = Math.cos(a) * ORX, ey = Math.sin(a) * ORY;
    return { x: SX + ex * Math.cos(TILT) - ey * Math.sin(TILT), y: SY + 10 + ex * Math.sin(TILT) + ey * Math.cos(TILT), depth: Math.sin(a) };
  }
  function orbitArc(ctx, front) { // the faint orbit line: back half before the star, front half after
    ctx.save(); ctx.translate(SX, SY + 10); ctx.rotate(TILT);
    ctx.beginPath(); ctx.ellipse(0, 0, ORX, ORY, 0, front ? 0 : Math.PI, front ? Math.PI : TAU);
    ctx.strokeStyle = rgba('185,173,255', front ? 0.55 : 0.3); ctx.lineWidth = 2.6; ctx.stroke();
    ctx.restore();
  }
  function bauble(ctx, b, p) {
    const s = 0.8 + 0.2 * (p.depth + 1) / 2, r = 25 * s; // ~1.6x the first cut: reads at 80 px
    NG.ornament(ctx, p.x, p.y, r, b.base, b.shade, b.hi);
  }

  NG.register({
    name: 'antigravity-thinking', seconds: 3.2, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: SX, gy: SY, gr: 250, ga: 0.17 });
      NG.snowBack(ctx, t, info, { seed: 29, density: 0.8 });

      const breath = pulse(t, 1, 0.75); // 0..1, peaks mid-loop
      glow(ctx, SX, SY, 200, NG.TOPPER.glowRGB, 0.15 + 0.08 * breath);
      glow(ctx, SX, SY, 92, C.goldRGB, 0.06 + 0.08 * breath);
      NG.shadow(ctx, SX, 456, 96, 9, 0.34);

      const pos = BAUBLES.map((b) => ({ b, p: orbitPos(t, b.ph) }));
      orbitArc(ctx, false);
      for (const { b, p } of pos) if (p.depth < 0) bauble(ctx, b, p);

      // the star itself holds still (crisp, and cheap): only its eyes and its light move
      const bob = 0;
      NG.topper(ctx, {
        x: SX, y: SY + bob, R, yaw: 0.14,
        look: [7 * wave(t, 1, 0.05), -5], blink: bump(t, 0.42, 0.03), hat: { bend: 1.95 },
      });
      glow(ctx, SX, SY, R * 0.55, NG.TOPPER.iceRGB, 0.14);
      // a soft glint near the top tip as the glow peaks
      const g = bump(t, 0.55, 0.18);
      sparkle(ctx, SX - 22, SY + bob - R * 0.66, 11 * g, 0, '#ffffff', 0.9 * g);

      orbitArc(ctx, true);
      for (const { b, p } of pos) if (p.depth >= 0) bauble(ctx, b, p);
      NG.snowFront(ctx, t, info, { seed: 29, density: 0.8 });
    },
  });
})();
