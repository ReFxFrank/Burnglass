/* claude-waiting — a gold bell hangs from a holly sprig and swings; at each end of the swing
 * it rings (the shared gold ring waves). Clawd looks up at it and lifts both claws on every
 * ring: waiting on you. One full swing per loop (it rings twice), 2.4 s. */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, seg, wave, pulse, bump, rrect, circle, lin, rad, glow, sparkle, rgba } = NG;
  const PX = 256, PY = 48, BS = 1.0; // pivot (the holly sprig), bell scale

  function hanger(ctx) { // the red ribbon the sprig hangs from, running up out of frame
    rrect(ctx, PX - 4, -20, 8, PY + 14, 4); NG.cel(ctx, C.red, (g) => { g.fillStyle = C.redDeep; g.fillRect(PX + 1, -20, 4, PY + 20); });
  }
  function holly(ctx) {
    for (const sd of [-1, 1]) {
      ctx.save(); ctx.translate(PX + sd * 8, PY - 4); ctx.rotate(sd * 0.55 + (sd < 0 ? Math.PI : 0));
      // a holly leaf: pointed ellipse with soft lobes
      ctx.beginPath(); ctx.moveTo(0, 0);
      ctx.bezierCurveTo(10, -13, 30, -13, 44, 0); ctx.bezierCurveTo(30, 13, 10, 13, 0, 0); ctx.closePath();
      ctx.fillStyle = lin(ctx, 0, -12, 0, 12, [[0, C.pineLight], [1, C.pine]]); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(4, 0); ctx.lineTo(38, 0); ctx.stroke();
      ctx.restore();
    }
    for (const [x, y] of [[PX - 7, PY + 4], [PX + 7, PY + 4], [PX, PY - 5]]) {
      ctx.fillStyle = rad(ctx, x - 2, y - 2, 0.5, 8, [[0, '#ff7a7e'], [0.6, C.red], [1, C.redDeep]]); circle(ctx, x, y, 7); ctx.fill();
    }
  }

  function bell(ctx, ang, clap) {
    ctx.save(); ctx.translate(PX, PY); ctx.rotate(ang); ctx.scale(BS, BS);
    // ribbon strap
    rrect(ctx, -5, 0, 10, 34, 4); ctx.fillStyle = C.red; ctx.fill();
    ctx.translate(0, 34);
    // crown loop
    ctx.beginPath(); ctx.arc(0, 6, 8, Math.PI, 0); ctx.strokeStyle = C.goldDeep; ctx.lineWidth = 5; ctx.stroke();
    // clapper (swings a little behind the bell)
    ctx.save(); ctx.rotate(clap);
    ctx.strokeStyle = '#a8782c'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(0, 30); ctx.lineTo(0, 92); ctx.stroke();
    ctx.fillStyle = C.goldDeep; circle(ctx, 0, 96, 10); ctx.fill();
    ctx.restore();
    // bell body: dome -> waist -> flared lip
    ctx.beginPath();
    ctx.moveTo(-12, 8);
    ctx.bezierCurveTo(-40, 10, -42, 40, -44, 62);
    ctx.bezierCurveTo(-46, 76, -54, 84, -60, 88);
    ctx.quadraticCurveTo(0, 100, 60, 88);
    ctx.bezierCurveTo(54, 84, 46, 76, 44, 62);
    ctx.bezierCurveTo(42, 40, 40, 10, 12, 8);
    ctx.quadraticCurveTo(0, 4, -12, 8); ctx.closePath();
    NG.cel(ctx, C.gold, (g) => {
      // shade: the right flank, bounded by a curve that follows the bell's form
      g.beginPath(); g.moveTo(14, 0); g.bezierCurveTo(30, 30, 30, 62, 26, 100); g.lineTo(80, 100); g.lineTo(80, 0); g.closePath(); g.fillStyle = C.goldDeep; g.fill();
      // highlight: a slim curved glint on the left shoulder + a band
      g.beginPath(); g.moveTo(-24, 18); g.bezierCurveTo(-34, 30, -36, 46, -36, 60); g.lineTo(-27, 60); g.bezierCurveTo(-27, 44, -25, 30, -18, 20); g.closePath(); g.fillStyle = '#ffe3a6'; g.fill();
      g.fillStyle = '#d89a3a'; g.fillRect(-70, 70, 140, 6);
    });
    // lip
    ctx.beginPath(); ctx.ellipse(0, 89, 60, 9, 0, 0, TAU); ctx.fillStyle = C.goldDeep; ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 90, 50, 5.5, 0, 0, TAU); ctx.fillStyle = '#5a3b12'; ctx.fill();
    ctx.restore();
  }

  NG.register({
    name: 'claude-waiting', seconds: 2.4, fps: 25,
    gif: { colors: 128 }, // the bell swings the whole loop: 469 -> ~424 KiB (under 450,000 bytes)
    draw(ctx, t, info) {
      NG.background(ctx, { gx: 256, gy: 210, gr: 250, ga: 0.17 });
      NG.snowBack(ctx, t, info, { seed: 37, density: 0.85 });

      // pendulum: one swing per loop; it rings at each end (sin extremes, t = .25 and .75)
      const ang = 0.32 * Math.sin(TAU * t);
      const clap = -0.24 * Math.sin(TAU * t - 0.55);
      const ends = [0.25, 0.75];

      // ring waves (the shared NG.ringWaves): two arcs per side leave the bell at each ring
      NG.ringWaves(ctx, t, PX, PY + 88, { starts: ends.map((e) => e - 0.02), r0: 76, r1: 140, spread: 0.55, w: 6.5, life: 0.26, gap: 0.08 });
      glow(ctx, PX, PY + 90, 110, C.goldRGB, 0.12);
      hanger(ctx);
      bell(ctx, ang, clap);
      holly(ctx);

      // Clawd: looking up, eyes following the bell, claws up on every ring
      const bob = Math.max(bump(t, 0.28, 0.09), bump(t, 0.78, 0.09)); // both claws lift on each ring, hold between
      const sway = -Math.sin(TAU * t - 0.3); // eyes follow the bell mouth
      const blink = bump(t, 0.52, 0.03);
      NG.clawd(ctx, {
        x: 256, y: 364, s: 0.86, // the body holds (a hop re-encoded all of Clawd): arms, hat and eyes react
        armL: 0.25 + 0.42 * bob, armR: 0.25 + 0.42 * bob,
        look: [6 * sway, -9], blink, eyeScale: 1.04,
        hat: { bend: 2.0 - 0.14 * bob, side: 1 }, hatTilt: -0.10, hatDx: -2,
        shadowA: 0.38,
      });
      // a tiny sparkle off the bell's highlight at each ring
      for (let i = 0; i < ends.length; i++) { const b = bump(t, ends[i] + 0.02, 0.06); const sd = Math.sin(TAU * ends[i]) > 0 ? 1 : -1; if (b > 0) sparkle(ctx, PX + sd * 36, PY + 78, 12 * b, 0.3, C.snow, b); }
      NG.snowFront(ctx, t, info, { seed: 37, density: 0.85 });
    },
  });
})();
