/* antigravity-waiting — waiting on you: the tree-topper star, in its Santa hat, chimes twice per
 * loop (its hat jolts, two glints flash) and the family's shared ring waves (NG.ringWaves: two gold arcs
 * per side) leave it like the note of a bell. Between chimes it stays gently alive: a glance and
 * a blink, the hat tip swaying. (A whole-star bob during the rest grew the GIF from 536 to 710 KB.) 2.4 s. */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, seg, wave, pulse, bump, circle, glow, sparkle, rgba } = NG;
  const SX = 256, SY = 262, R = 118;
  const CHIMES = [0.06, 0.56]; // when the star chimes (twice per loop, like the other *-waiting)

  NG.register({
    name: 'antigravity-waiting', seconds: 2.4, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: SX, gy: SY, gr: 250, ga: 0.17 });
      NG.snowBack(ctx, t, info, { seed: 61, density: 0.8 });

      const pop = Math.max(...CHIMES.map((c) => bump(t, c + 0.05, 0.09))); // the chime: a quick swell
      // the star holds its place (a lift + swell re-encoded the whole star twice a loop: 600+ KB);
      // the ring waves, the glints and the hat carry the chime
      const y = SY, s = 1;
      glow(ctx, SX, SY, 200, NG.TOPPER.glowRGB, 0.17);
      glow(ctx, SX, y, 96, C.goldRGB, 0.12);
      glow(ctx, SX, SY, R * 0.7, NG.TOPPER.iceRGB, 0.14);
      NG.shadow(ctx, SX, 456, 98, 9, 0.36);

      // ring waves (behind the star): two arcs per side, like every *-waiting animation
      NG.ringWaves(ctx, t, SX, SY, { starts: CHIMES.map((c) => c + 0.02), r0: R * 0.92, r1: R * 1.62, spread: 0.52, w: 7, life: 0.3, gap: 0.08 });

      NG.topper(ctx, {
        x: SX, y, R, sx: s, sy: s,
        look: [6 * NG.ease.inOut(NG.seg(t, 0.30, 0.40)) - 6 * NG.ease.inOut(NG.seg(t, 0.80, 0.90)), 2], blink: bump(t, 0.68, 0.035), eyeScale: 1.08,
        hat: { bend: 1.9 + 0.22 * pop + 0.08 * wave(t, 2, 0.25) }, hatTilt: -0.06 + 0.08 * pop,
      });
      // two glints at the chime, on the upper tips
      for (const [dx, dy, c, rr] of [[-R * 0.62, -20, 0.13, 12], [R * 0.62, -26, 0.19, 9], [-R * 0.62, -20, 0.63, 12], [R * 0.62, -26, 0.69, 9]]) {
        const b = bump(t, c, 0.09);
        sparkle(ctx, SX + dx, y + dy, rr * b, 0, '#ffffff', b);
      }
      NG.snowFront(ctx, t, info, { seed: 61, density: 0.8 });
    },
  });
})();
