/* idle — no agent running: the Nightglass mark, dressed for the holidays. A string of gold
 * and red lights winds along the violet ring (a deep-violet wire that dips under the ring
 * band and stays INSIDE it — loops outside the ring read as grey thorns on a light theme) and
 * twinkles in a slow chase, a small Santa hat sits on the ring's upper left, the mint point
 * breathes, snow falls. Calm. 4 s. No halos: on a transparent canvas a bulb halo is an
 * orange/pink smudge on white and a banded disc on dark. */
(function () {
  const { C, MARK, TAU, clamp, lerp, frac, wave, pulse, bump, circle, lin, rad, rgba } = NG;
  const S = 13, CX = 256, CY = 272; // mark scale (24-unit grid -> 312 px box; ring 286 px) and centre
  const OX = CX - 12 * S, OY = CY - 12 * S;
  const RM = 10 * S, AMP = 0.62 * S; // wire: ring mid radius, wave amplitude (the band is 2 units = 26 px wide)
  const TH0 = (52 / 180) * Math.PI, TH1 = (368 / 180) * Math.PI, WRAPS = 13; // skip the bite at ~30 deg
  const paths = {};
  const P = (k) => paths[k] || (paths[k] = new Path2D(MARK[k]));

  function wireAt(u) { // u 0..1 along the string -> {x, y}; the bulbs sit at sin = 0 (mid band)
    const th = lerp(TH0, TH1, u), ph = TAU * WRAPS * u, r = RM + AMP * Math.sin(ph);
    return { x: CX + Math.cos(th) * r, y: CY + Math.sin(th) * r };
  }
  function wire(ctx) {
    // one continuous solid deep-violet line waving along the ring face from bulb to bulb. It
    // never leaves the ring, so NG.rim() has nothing to outline and no backdrop shows through.
    const n = 900;
    ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#4f3fb8';
    ctx.beginPath();
    for (let i = 0; i <= n; i++) { const w = wireAt(i / n); if (i) ctx.lineTo(w.x, w.y); else ctx.moveTo(w.x, w.y); }
    ctx.stroke();
  }

  NG.register({
    name: 'idle', seconds: 4, fps: 10, webp: { quality: 70 }, // a calm idle: 10 fps
    // the cut around the mint point: the dark lens's edge there gets a DARKER outline (a lifted
    // grey one read as a hairline circle around the point)
    rim: { darkIn: [[OX + MARK.point[0] * S, OY + MARK.point[1] * S, 3.1 * S + 4]] },
    draw(ctx, t, info) {
      NG.snowBack(ctx, t, info, { seed: 71, density: 0.9 });

      // the mark: lens (radial graphite), ring, facet, mint point
      ctx.save(); ctx.translate(OX, OY); ctx.scale(S, S);
      ctx.fillStyle = rad(ctx, 8.2, 8.2, 0, 11, [[0, C.lensHi], [0.55, C.lensMid], [1, C.lensRim]]); ctx.fill(P('lens'));
      ctx.fillStyle = C.violet; ctx.fill(P('ring')); ctx.fill(P('facet'));
      ctx.restore();
      const pb = pulse(t, 1, 0.75);
      const [px, py, pr] = MARK.point;
      // the point breathes as a SOLID shape (no glow): a lighter mint core swells and fades
      const PX = OX + px * S, PY = OY + py * S;
      ctx.fillStyle = C.mint; circle(ctx, PX, PY, pr * S); ctx.fill();
      ctx.fillStyle = rgba('170,246,214', 0.35 + 0.5 * pb); circle(ctx, PX - 4, PY - 4, 8 + 6 * pb); ctx.fill();

      // the string + the bulbs (under the hat): a slow chase, two passes per loop
      wire(ctx);
      const n = WRAPS, chase = frac(t * 2);
      for (let i = 0; i <= n; i++) {
        const u = i / n; if (u > 0.999) continue;
        const w = wireAt(u);
        // saturated festive bulbs: gold, every third one red; the chase peak swells the bulb,
        // brightens it and flashes a sparkle (only the bulbs the chase is passing change)
        const pk = bump(chase, 1 - u, 0.16), b = 0.3 + 0.7 * pk;
        const red = i % 3 === 1, r = 9.6 + 1.6 * pk;
        ctx.fillStyle = red ? C.redDeep : C.goldDeep; circle(ctx, w.x, w.y, r); ctx.fill();
        ctx.fillStyle = rgba(red ? '255,110,114' : C.goldRGB, 0.55 + 0.45 * b); circle(ctx, w.x - 0.8, w.y - 0.8, r - 1.6); ctx.fill();
        ctx.fillStyle = `rgba(255,255,255,${0.3 + 0.6 * b})`; circle(ctx, w.x - 2.8, w.y - 3, 2.8); ctx.fill();
        // the chase peak: a small solid snow sparkle on the bulb (reads on every backdrop)
        if (pk > 0.25) NG.sparkle(ctx, w.x + 1, w.y + 1, 15 * NG.ease.out((pk - 0.25) / 0.75), 0, C.snow, Math.min(1, (pk - 0.25) * 2.5));
      }
      // Santa hat on the ring's upper left (up = outward), OVER the string
      const ha = (-126 / 180) * Math.PI, hr = 11 * S - 11;
      ctx.save(); ctx.translate(CX + Math.cos(ha) * hr, CY + Math.sin(ha) * hr); ctx.rotate(ha + Math.PI / 2); ctx.scale(0.74, 0.74);
      NG.santaHat(ctx, { bend: 1.95, side: -1, w: 150 });
      ctx.restore();

      NG.snowFront(ctx, t, info, { seed: 71, density: 0.9 });
    },
  });
})();
