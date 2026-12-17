/* claude-thinking — Clawd types on a small laptop, lit by its screen, while a gold idea-star
 * above its head slowly turns (72 degrees per loop: the five-point star looks identical
 * again, so the turn loops seamlessly) and twinkles. 3.2 s. */
(function () {
  const { C, TAU, clamp, lerp, ease, seg, wave, pulse, bump, rrect, circle, lin, rad, glow, sparkle, star, rgba } = NG;

  const LID_TOP = 368;
  function snowflake(ctx, x, y, r, color) { // the little sticker on the lid
    ctx.save(); ctx.translate(x, y); ctx.strokeStyle = color; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -r);
      ctx.moveTo(0, -r * 0.55); ctx.lineTo(-r * 0.28, -r * 0.8); ctx.moveTo(0, -r * 0.55); ctx.lineTo(r * 0.28, -r * 0.8);
      ctx.stroke();
    }
    ctx.restore();
  }

  function laptop(ctx, glowA) {
    const cx = 256, deckY = 448, lidTop = LID_TOP, lidW = 272;
    // deck (keyboard base), seen edge-on
    rrect(ctx, cx - 166, deckY - 4, 332, 14, 7);
    ctx.fillStyle = lin(ctx, 0, deckY - 4, 0, deckY + 10, [[0, '#3a3a49'], [1, C.graphite]]); ctx.fill();
    // lid (back side towards us): lifted toward the rail grey so it separates from the ground
    ctx.beginPath();
    ctx.moveTo(cx - lidW / 2 + 8, deckY - 2); ctx.lineTo(cx - lidW / 2, lidTop + 12);
    ctx.quadraticCurveTo(cx - lidW / 2, lidTop, cx - lidW / 2 + 12, lidTop);
    ctx.lineTo(cx + lidW / 2 - 12, lidTop); ctx.quadraticCurveTo(cx + lidW / 2, lidTop, cx + lidW / 2, lidTop + 12);
    ctx.lineTo(cx + lidW / 2 - 8, deckY - 2); ctx.closePath();
    ctx.fillStyle = lin(ctx, cx - lidW / 2, 0, cx + lidW / 2, 0, [[0, '#3d3d4e'], [0.55, '#343443'], [1, '#2a2a37']]); ctx.fill();
    // the screen's light: a bright 3 px violet rim along the top edge
    ctx.save(); ctx.clip();
    ctx.fillStyle = rgba('180,168,255', 0.95 * glowA); ctx.fillRect(cx - lidW, lidTop, lidW * 2, 3.5);
    ctx.fillStyle = rgba(C.violetRGB, 0.35 * glowA); ctx.fillRect(cx - lidW, lidTop + 3.5, lidW * 2, 3);
    ctx.restore();
    snowflake(ctx, cx, (lidTop + deckY) / 2 - 2, 17, 'rgba(242,244,255,0.9)');
  }
  /** the screen light on Clawd: a thin violet rim just above the lid edge (not a face-wide glow) */
  function rimLight(ctx) {
    ctx.save(); ctx.translate(256, LID_TOP - 2); ctx.scale(1, 0.12);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = rad(ctx, 0, 0, 0, 120, [[0, rgba(C.violetRGB, 0.34)], [0.6, rgba(C.violetRGB, 0.14)], [1, rgba(C.violetRGB, 0)]]);
    ctx.fillRect(-120, -120, 240, 240); ctx.restore();
  }

  NG.register({
    name: 'claude-thinking', seconds: 3.2, fps: 12.5, // 12.5 fps: see README "Frame rate"
    draw(ctx, t, info) {
      NG.snowBack(ctx, t, info, { seed: 23, density: 0.85 });

      // typing: 8 taps per loop, alternating claws, with a soft rhythm (two bursts)
      const rhythm = 0.55 + 0.45 * pulse(t, 2, 0.25);
      const tapL = pulse(t, 8) * rhythm, tapR = pulse(t, 8, 0.5) * rhythm; // 8 taps per loop: 5 frames each at 12.5 fps
      const keyGlow = 0.85 + 0.15 * Math.max(tapL, tapR);
      const blink = bump(t, 0.68, 0.05);
      // arms reach DOWN behind the lid onto the keyboard; each tap dips a claw behind the edge
      NG.clawd(ctx, {
        x: 256, y: 296, s: 0.86, legs: false,
        armL: -0.82 + 0.16 * tapL, armR: -0.82 + 0.16 * tapR, armLDy: 34 - 16 * tapL, armRDy: 34 - 16 * tapR,
        look: [0, 8], blink,
        hat: { bend: 1.95, side: -1 }, hatTilt: 0.06, hatDx: 4,
      });
      laptop(ctx, keyGlow);

      // the idea star: gentle turn + bob + glow breathing
      const sx = 348, sy = 114 + 5 * wave(t, 1, 0.25), rot = TAU / 5 * t;
      const g = 1;
      glow(ctx, sx, sy, 58, C.goldRGB, 0.22 * g); // a warm halo of its own (no wide ambient haze: the art is transparent)
      glow(ctx, sx, sy, 40, C.goldRGB, 0.35 * g);
      ctx.save(); ctx.translate(sx, sy); ctx.rotate(rot);
      NG.facetStar(ctx, 0, 0, 40, 0);
      ctx.restore();
      // twinkles around it, staggered
      const tw = [[sx + 46, sy - 30, 0.10, 9], [sx - 44, sy - 22, 0.43, 7], [sx + 34, sy + 38, 0.76, 6]];
      for (const [x, y, c, r] of tw) { const b = bump(t, c, 0.16); sparkle(ctx, x, y, r * b, 0, C.snow, b); glow(ctx, x, y, 18, C.goldRGB, 0.35 * b); }
      // thought dots rising from the head to the star
      const dots = [[300, 200, 3.8, 0], [316, 176, 4.8, 0.33], [332, 152, 5.8, 0.66]];
      for (const [x, y, r, ph] of dots) {
        const a = 0.35 + 0.55 * bump(t, ph, 0.3);
        ctx.fillStyle = rgba(C.goldRGB, a); circle(ctx, x, y, r); ctx.fill();
      }
      NG.snowFront(ctx, t, info, { seed: 23, density: 0.85 });
    },
  });
})();
