/* claude-working — Clawd wraps presents on a little production line: a plain box slides
 * in, the ribbon goes on while Clawd tugs both ends, the bow pops with a burst of sparkles,
 * Clawd hops, the present slides out and the next one comes in. Two presents per loop
 * (red/gold, then pine/red), 3.2 s. Big shapes hold still between beats (cheaper GIF frames,
 * crisper motion). */
(function () {
  const { C, TAU, clamp, lerp, frac, ease, seg, wave, rrect, circle, lin, rad, glow, sparkle, shadow, rgba, ribbonPath } = NG;

  const PRESENTS = [
    { box: C.red, boxShade: C.redDeep, lid: '#ea5a5f', lidHi: '#f07a7e', ribbon: C.gold, ribbonShade: C.goldDeep, ribbonRGB: C.goldRGB },
    { box: C.pineLight, boxShade: C.pine, lid: '#34ad84', lidHi: '#4fc39a', ribbon: C.red, ribbonShade: C.redDeep, ribbonRGB: C.redRGB },
  ];
  const GROUND = 456, BODY_H = 88, LID_H = 26, BOX_W = 150, LID_W = 164;
  const LID_TOP = GROUND - BODY_H - LID_H + 10; // 352
  const CS = 0.88; // Clawd's scale

  function box(ctx, x, P, vBand, hBand) {
    shadow(ctx, x, GROUND + 2, 104, 11, 0.5);
    // body
    rrect(ctx, x - BOX_W / 2, GROUND - BODY_H, BOX_W, BODY_H, 10);
    ctx.fillStyle = P.box; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.fillStyle = P.boxShade; ctx.fillRect(x + BOX_W / 2 - 34, GROUND - BODY_H, 40, BODY_H); // shade side
    ctx.fillStyle = P.boxShade; ctx.fillRect(x - BOX_W, GROUND - BODY_H, BOX_W * 2, 9); // lid shadow
    // ribbon: vertical band grows downward, horizontal band grows from the middle out
    if (vBand > 0) {
      const h = (BODY_H + 8) * vBand;
      ctx.fillStyle = P.ribbon; ctx.fillRect(x - 12, GROUND - BODY_H - 4, 24, h);
      ctx.fillStyle = P.ribbonShade; ctx.fillRect(x + 5, GROUND - BODY_H - 4, 7, h);
    }
    if (hBand > 0) {
      const w = (BOX_W / 2 + 2) * hBand, y = GROUND - BODY_H / 2 + 2;
      ctx.fillStyle = P.ribbon; ctx.fillRect(x - w, y - 11, w * 2, 22);
      ctx.fillStyle = P.ribbonShade; ctx.fillRect(x - w, y + 5, w * 2, 6);
    }
    ctx.restore();
    // lid
    rrect(ctx, x - LID_W / 2, LID_TOP, LID_W, LID_H, 9);
    ctx.fillStyle = P.lid; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.fillStyle = P.box; ctx.fillRect(x + LID_W / 2 - 36, LID_TOP, 40, LID_H);
    ctx.fillStyle = P.lidHi; ctx.fillRect(x - LID_W / 2, LID_TOP, LID_W, 6);
    if (vBand > 0) {
      ctx.fillStyle = P.ribbon; ctx.fillRect(x - 13, LID_TOP, 26, LID_H * clamp(vBand * 4));
      ctx.fillStyle = P.ribbonShade; ctx.fillRect(x + 6, LID_TOP, 7, LID_H * clamp(vBand * 4));
    }
    ctx.restore();
  }

  function bow(ctx, x, y, k, P, wob) {
    if (k <= 0.01) return;
    ctx.save(); ctx.translate(x, y); ctx.scale(k, k); ctx.rotate(wob);
    // tails
    for (const sd of [-1, 1]) {
      ribbonPath(ctx, [sd * 4, 0], [sd * 10, 12], [sd * 18, 22], [sd * 26, 34], () => 6, 12);
      ctx.fillStyle = sd < 0 ? P.ribbon : P.ribbonShade; ctx.fill();
    }
    // loops
    for (const sd of [-1, 1]) {
      ctx.save(); ctx.translate(sd * 22, -16); ctx.rotate(sd * 0.42);
      ctx.beginPath(); ctx.ellipse(0, 0, 25, 15, 0, 0, TAU);
      ctx.fillStyle = sd < 0 ? P.ribbon : P.ribbon; ctx.fill();
      ctx.beginPath(); ctx.ellipse(sd * 3, 2, 12, 6, 0, 0, TAU); ctx.fillStyle = P.ribbonShade; ctx.fill();
      ctx.restore();
    }
    // knot
    rrect(ctx, -11, -15, 22, 20, 7); ctx.fillStyle = P.ribbon; ctx.fill();
    ctx.fillStyle = P.ribbonShade; rrect(ctx, -11, -2, 22, 7, 3); ctx.fill();
    ctx.restore();
  }

  NG.register({
    name: 'claude-working', seconds: 3.2, fps: 25,
    draw(ctx, t, info) {
      NG.background(ctx, { gx: 256, gy: 300, gr: 240, ga: 0.16 });
      NG.snowBack(ctx, t, info, { seed: 11, density: 0.9 });

      const k = Math.floor(t * 2) % 2, q = frac(t * 2), P = PRESENTS[k];
      // box path: an eased conveyor — slides in over 8 frames (0 -> .2), holds, slides out
      // over 8 frames (.8 -> 1). Both ends ease (in-out), so it never snaps at the crop corners.
      const bx = q < 0.5 ? lerp(-150, 256, ease.inOut(seg(q, 0, 0.2))) : lerp(256, 256 + 406, ease.inOut(seg(q, 0.8, 1)));
      const vBand = ease.inOut(seg(q, 0.20, 0.32)), hBand = ease.inOut(seg(q, 0.30, 0.42));
      const tying = seg(q, 0.19, 0.52), tieEnv = Math.sin(Math.PI * tying); // 0 -> 1 -> 0
      const pop = seg(q, 0.52, 0.66), hop = Math.sin(Math.PI * seg(q, 0.54, 0.70));

      // Clawd: arms work the ribbon, then cheer at the pop
      const cheer = Math.sin(Math.PI * seg(q, 0.53, 0.78));
      const tug = wave(q, 4); // four tugs across one present (integer -> continuous)
      const armL = lerp(-0.12, -0.55 + 0.22 * tug, tieEnv) + 1.15 * cheer;
      const armR = lerp(-0.12, -0.55 - 0.22 * tug, tieEnv) + 1.15 * cheer;
      // eyes: follow the box in, look down while tying, follow it out, then back to the left
      const look = q < 0.2 ? [lerp(-7, 0, ease.inOut(seg(q, 0.0, 0.2))), 4] : (q > 0.8 ? [7 * ease.inOut(seg(q, 0.8, 0.9)), 3] : [0, 4 + 2 * ease.inOut(seg(q, 0.2, 0.26)) - 2 * ease.inOut(seg(q, 0.5, 0.56))]);
      const lookBack = q > 0.9 ? [lerp(7, -7, ease.inOut(seg(q, 0.9, 1))), lerp(3, 4, seg(q, 0.9, 1))] : null;
      const y = 312 - 16 * hop; // feet on the same line as before the wider, shorter-legged Clawd
      const squash = 1 - 0.05 * Math.sin(Math.PI * seg(q, 0.49, 0.55)) + 0.035 * hop;
      const cl = {
        x: 256, y, s: CS, armL, armR, sy: squash, sx: 1 / Math.sqrt(squash),
        look: lookBack || look, blink: 0,
        hat: { bend: 1.75 + 0.22 * hop, side: 1 }, hatTilt: -0.07 + 0.03 * hop,
        shadowA: 0.35 * (1 - 0.3 * hop),
      };
      NG.clawd(ctx, cl);

      // the box (in front of Clawd's legs)
      box(ctx, bx, P, vBand, hBand);

      // ribbon ends held by the claws while tying
      const knot = [bx, LID_TOP + 2];
      if (tieEnv > 0.02 && pop < 0.2) {
        for (const sd of [-1, 1]) {
          const a = sd < 0 ? armL : armR, s = CS;
          const px = 256 + sd * (NG.BW / 2 - 14) * s, py = y + 4 * s;
          const tip = [px + sd * 46 * s * Math.cos(a), py - 46 * s * Math.sin(a)];
          const sag = 10 * (1 - tieEnv);
          ctx.beginPath(); ctx.moveTo(knot[0], knot[1]);
          ctx.quadraticCurveTo((knot[0] + tip[0]) / 2, (knot[1] + tip[1]) / 2 + sag, tip[0], tip[1]);
          ctx.strokeStyle = P.ribbon; ctx.globalAlpha = clamp(tieEnv * 3) * (1 - clamp(pop * 5)); ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      // the bow pops on
      const bk = pop > 0 ? ease.outBack(pop, 2.2) : 0;
      const keep = q >= 0.52 ? 1 : 0;
      bow(ctx, bx, LID_TOP + 2, bk * keep, P, 0.08 * Math.sin(TAU * 1.5 * seg(q, 0.6, 0.8)) * (1 - seg(q, 0.6, 0.8)));

      // sparkle burst
      const sb = seg(q, 0.54, 0.79);
      if (sb > 0 && sb < 1) {
        const cols = [C.gold, C.snow, C.gold, C.gold, C.gold, C.snow, C.gold];
        const ANG = [-0.04, -0.13, -0.24, 0.5, -0.76, -0.87, -0.96]; // fan out to the sides, one straight up past the hat
        for (let i = 0; i < 7; i++) {
          const ang = Math.PI * ANG[i], d = (i === 3 ? 0 : 30 + 112 * ease.out(sb) * (i % 2 ? 0.8 : 1));
          const r = (i % 2 ? 9 : 14) * Math.sin(Math.PI * Math.min(1, sb * 1.1));
          sparkle(ctx, knot[0] + Math.cos(ang) * d, knot[1] - 12 + Math.sin(ang) * d, r, sb * 1.2, cols[i], 1);
        }
      }
      NG.snowFront(ctx, t, info, { seed: 11, density: 0.9 });
    },
  });
})();
