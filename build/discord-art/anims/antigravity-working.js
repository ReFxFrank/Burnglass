/* antigravity-working — the tree-topper star at work, decorating: two eased half turns per loop
 * about its vertical axis (a full turn per loop, so its Santa hat swings round and is back in
 * place at the seam), a little lift on each, and at the fastest moment of every turn it flings
 * gold glitter off its tips that arcs out and SPRINKLES down, twinkling, onto the snowy floor.
 * Snow = the shared soft round parallax flakes, like every other file. 3.2 s. */
(function () {
  const { C, TAU, clamp, frac, ease, seg, rng, glow, sparkle } = NG;
  const SX = 256, SY = 256, R = 118, FLOOR = 446;
  const SPINS = [[0.06, 0.36], [0.56, 0.86]]; // eased half turns
  const LIFE = 0.5; // a glitter fleck's life, in loops

  // the glitter of each turn: side, throw, fall, size, own spin (seeded, deterministic)
  const flecks = SPINS.map(([a, b], k) => {
    const R0 = rng(911 + k * 17), n = 8, list = [];
    for (let i = 0; i < n; i++) {
      const sd = i % 2 ? 1 : -1;
      list.push({
        birth: a + (b - a) * (0.40 + 0.2 * (i / n)), // around the fastest moment of the turn
        sd, out: 18 + 62 * R0(), up: 26 + 40 * R0(), y0: -14 + 28 * R0(), r: 8 + 5 * R0(),
        spin: (R0() < 0.5 ? -1 : 1) * (0.8 + 0.6 * R0()), tw: R0(),
      });
    }
    return list;
  }).flat();

  NG.register({
    name: 'antigravity-working', seconds: 3.2, fps: 25,
    gif: { colors: 128 }, // a turning faceted star: 465 -> ~433 KiB (under 450,000 bytes)
    draw(ctx, t, info) {
      NG.background(ctx, { gx: SX, gy: SY, gr: 250, ga: 0.18 });
      NG.snowBack(ctx, t, info, { seed: 41, density: 0.85 });

      let yaw = 0, lift = 0;
      for (const [a, b] of SPINS) { const u = seg(t, a, b); yaw += Math.PI * ease.inOut(u); lift += Math.sin(Math.PI * ease.inOutSine(u)); }
      const y = SY - 12 * lift;

      // steady glow behind the star (static: costs nothing per frame)
      glow(ctx, SX, SY, 190, NG.TOPPER.glowRGB, 0.20);
      glow(ctx, SX, SY, 90, C.goldRGB, 0.12);
      glow(ctx, SX, SY, R * 0.7, NG.TOPPER.iceRGB, 0.16); // inner light, seen around the facets
      NG.shadow(ctx, SX, FLOOR, 96 - 14 * lift, 9, 0.38 - 0.1 * lift);

      NG.topper(ctx, { x: SX, y, R, yaw, look: [0, -2], hat: { bend: 1.95 } });

      // glitter: flung off a side tip (ease out), then falls under gravity, twinkling; it fades
      // as it reaches the floor, with a last tiny glint where it lands
      for (const p of flecks) {
        const age = frac(t - p.birth);
        if (age >= LIFE) continue;
        const u = age / LIFE;
        const x = SX + p.sd * (R * 0.8 + p.out * ease.out(u));
        let yy = SY + p.y0 - p.up * Math.sin(Math.PI * Math.min(u, 0.5)) + 380 * Math.pow(Math.max(0, u - 0.25), 2);
        const landed = yy >= FLOOR - 6; if (landed) yy = FLOOR - 6;
        const a = NG.smooth(clamp(u / 0.06)) * (1 - NG.smooth(seg(u, 0.78, 1)));
        if (a <= 0.01) continue;
        const twinkle = 0.7 + 0.3 * Math.cos(TAU * (3 * u + p.tw)), r = p.r * twinkle * (landed ? 0.7 : 1);
        sparkle(ctx, x, yy, r, p.spin * u * 2.2, C.gold, a);
        sparkle(ctx, x, yy, r * 0.45, p.spin * u * 2.2, '#fff4d6', a);
      }
      NG.snowFront(ctx, t, info, { seed: 41, density: 0.85 });
    },
  });
})();
