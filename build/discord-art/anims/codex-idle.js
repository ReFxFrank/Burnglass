/* codex-idle — the Codex monitor asleep: the screen dimmed to a sleeping face, the power LED
 * breathing like a sleep light, the garland twinkling slowly, two "z"s drifting up, snow.
 * Calm. 3.2 s. */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, seg, wave, pulse, bump, rrect, circle, glow, rgba } = NG;
  const X = NG.codex, G = 452, MS = 1.12, MX = 240, MY = G - X.BASE * MS;

  NG.register({
    name: 'codex-idle', seconds: 3.2, fps: 25, snowEvery: 2, webp: { quality: 67 }, // snow steps at 12.5 fps: see README "Frame rate"; q 67 keeps it under 450 KB
    draw(ctx, t, info) {
      NG.snowBack(ctx, t, info, { seed: 83, density: 1 });

      const br = pulse(t, 1, 0.75);           // one slow breath per loop
      X.monitor(ctx, {
        x: MX, y: MY, s: MS, dim: 0.62, led: 0.25 + 0.75 * br,
        hat: { bend: 2.35, side: -1, w: 150 }, hatTilt: -0.36,
        lights: (i) => 0.25 + 0.6 * pulse(t, 1, i * 0.37),
        screen: (g, S) => X.face(g, S, { sleep: true, look: [0, 2 + 2 * br], prompt: true, cursor: 0.45, a: 0.55 + 0.1 * br, glowA: 0.10 + 0.05 * br }),
      });

      // the drifting "z"s, half a loop apart
      for (const ph of [0, 0.5]) {
        const u = frac(t + ph), a = Math.pow(Math.sin(Math.PI * u), 1.2) * 0.85;
        if (a < 0.02) continue;
        const x = MX + 132 + 36 * u + 8 * Math.sin(TAU * (u + ph)), y = MY - 112 - 104 * u, z = 9 + 9 * u;
        ctx.save(); ctx.translate(x, y); ctx.rotate(-0.15);
        ctx.beginPath(); ctx.moveTo(-z, -z); ctx.lineTo(z, -z); ctx.lineTo(-z, z); ctx.lineTo(z, z);
        ctx.strokeStyle = `rgba(214,208,255,${a})`; ctx.lineWidth = 3.2 + 1.6 * u; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
        ctx.restore();
      }
      NG.snowFront(ctx, t, info, { seed: 83, density: 1 });
    },
  });
})();
