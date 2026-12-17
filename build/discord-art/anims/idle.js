/* idle — no agent running: the Nightglass mark, dressed for the holidays. A fine string of
 * gold and red lights winds around the violet ring (passing behind and in front of it) and
 * twinkles in a slow chase, a small Santa hat sits on the ring's upper left, the mint point
 * breathes, snow falls. Calm. 4 s. */
(function () {
  const { C, MARK, TAU, clamp, lerp, frac, wave, pulse, bump, circle, lin, rad, glow, rgba } = NG;
  const S = 13, CX = 256, CY = 272; // mark scale (24-unit grid -> 312 px box; ring 286 px) and centre
  const OX = CX - 12 * S, OY = CY - 12 * S;
  const RM = 10 * S, AMP = 1.62 * S; // wire: ring mid radius, helix amplitude
  const TH0 = (52 / 180) * Math.PI, TH1 = (368 / 180) * Math.PI, WRAPS = 13; // skip the bite at ~30 deg
  const paths = {};
  const P = (k) => paths[k] || (paths[k] = new Path2D(MARK[k]));

  function wireAt(u) { // u 0..1 along the string -> {x, y, depth}
    const th = lerp(TH0, TH1, u), ph = TAU * WRAPS * u, r = RM + AMP * Math.sin(ph);
    return { x: CX + Math.cos(th) * r, y: CY + Math.sin(th) * r, depth: Math.cos(ph) };
  }
  function wire(ctx, front) {
    const n = 900;
    ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.strokeStyle = front ? 'rgba(26,22,36,0.95)' : 'rgba(26,22,36,0.8)';
    ctx.beginPath(); let on = false;
    for (let i = 0; i <= n; i++) {
      const u = i / n, w = wireAt(u), vis = front ? w.depth >= -0.02 : w.depth <= 0.02;
      if (vis) { if (!on) { ctx.moveTo(w.x, w.y); on = true; } else ctx.lineTo(w.x, w.y); } else on = false;
    }
    ctx.stroke();
  }

  NG.register({
    name: 'idle', seconds: 4, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: CX, gy: CY, gr: 250, ga: 0.20, floor: false });
      NG.snowBack(ctx, t, info, { seed: 71, density: 0.9 });

      wire(ctx, false);
      // the mark: lens (radial graphite), ring, facet, mint point
      ctx.save(); ctx.translate(OX, OY); ctx.scale(S, S);
      ctx.fillStyle = rad(ctx, 8.2, 8.2, 0, 11, [[0, C.lensHi], [0.55, C.lensMid], [1, C.lensRim]]); ctx.fill(P('lens'));
      ctx.fillStyle = C.violet; ctx.fill(P('ring')); ctx.fill(P('facet'));
      ctx.restore();
      const pb = pulse(t, 1, 0.75);
      const [px, py, pr] = MARK.point;
      glow(ctx, OX + px * S, OY + py * S, 58, C.mintRGB, 0.18 + 0.06 * pb);
      ctx.fillStyle = C.mint; circle(ctx, OX + px * S, OY + py * S, pr * S); ctx.fill();

      // Santa hat on the ring's upper left (up = outward)
      const ha = (-126 / 180) * Math.PI, hr = 11 * S - 11;
      ctx.save(); ctx.translate(CX + Math.cos(ha) * hr, CY + Math.sin(ha) * hr); ctx.rotate(ha + Math.PI / 2); ctx.scale(0.74, 0.74);
      NG.santaHat(ctx, { bend: 1.95, side: -1, w: 150 });
      ctx.restore();

      // front of the string + the bulbs: a slow chase, two passes per loop
      wire(ctx, true);
      const n = WRAPS, chase = frac(t * 2);
      for (let i = 0; i <= n; i++) {
        const u = i / n; if (u > 0.999) continue;
        const w = wireAt(u);
        // saturated festive bulbs (~1.5x the first cut): gold, every third one red; the chase
        // peak swells the bulb and its halo so it reads at 80 px
        // (only the bulbs the chase is passing change: a GIF stores just those pixels)
        const pk = bump(chase, 1 - u, 0.16), b = 0.3 + 0.7 * pk;
        const red = i % 3 === 1, rgb = red ? C.redRGB : C.goldRGB, r = 9.6 + 1.6 * pk;
        glow(ctx, w.x, w.y, 30, rgb, 0.5); // static soft halo
        // the chase peak: FLAT halo discs (a breathing gradient re-dithers ~6k px per bulb per
        // frame and doubled the GIF; two flat discs cost a few hundred)
        if (pk > 0.02) {
          ctx.fillStyle = rgba(rgb, 0.16 * pk); circle(ctx, w.x, w.y, 22); ctx.fill();
          ctx.fillStyle = rgba(rgb, 0.26 * pk); circle(ctx, w.x, w.y, 15); ctx.fill();
        }
        ctx.fillStyle = red ? C.redDeep : C.goldDeep; circle(ctx, w.x, w.y, r); ctx.fill();
        ctx.fillStyle = rgba(red ? '255,110,114' : C.goldRGB, 0.55 + 0.45 * b); circle(ctx, w.x - 0.8, w.y - 0.8, r - 1.6); ctx.fill();
        ctx.fillStyle = `rgba(255,255,255,${0.3 + 0.6 * b})`; circle(ctx, w.x - 2.8, w.y - 3, 2.8); ctx.fill();
      }
      NG.snowFront(ctx, t, info, { seed: 71, density: 0.9 });
    },
  });
})();
