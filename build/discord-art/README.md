# Discord art generator (build-time only)

This folder renders the animated GIFs used as Discord Rich Presence art. It writes them to
`.github/assets/discord/festive/`. Every frame is drawn as vector art on a 512 × 512 canvas
in headless Edge. Frames are stepped deterministically (no wall clock), then encoded with
ffmpeg. Nothing here ships with Nightglass, and `server.js` gains no dependency from it.

```
build/discord-art/
  lib/ng.js        the shared style kit: palette, background, snow, cel shading, Clawd,
                   Santa hat, the Nightglass mark, sparkles/stars, the render API
  anims/<name>.js  one animation per file; registers itself with NG.register(...)
  render.html      the page capture.mjs drives (open it with ?anims=<name>&play=<name> to watch one)
  capture.mjs      headless Edge over CDP (Node's global WebSocket, no npm deps) -> PNG frames -> ffmpeg
```

## Rebuild

```sh
# from the repo root; needs Node >= 22 (global WebSocket), Microsoft Edge and ffmpeg
FFMPEG=/path/to/ffmpeg node build/discord-art/capture.mjs                 # every anims/*.js
FFMPEG=/path/to/ffmpeg node build/discord-art/capture.mjs --only idle,claude-idle
node build/discord-art/capture.mjs --only idle --preview 0,0.5 --out /tmp/look   # single PNG frames, no GIF
node build/discord-art/capture.mjs --sheets /some/review/dir             # + contact sheets
```

Options:
- `--out <dir>`: where the GIFs go. The default is `.github/assets/discord/festive`.
- `--sheets <dir>`: per animation, writes `<name>-512.png` (8 evenly spaced frames taken from
  the ENCODED 512 GIF, so you see the real palette and dither) and `<name>-80.png` (the same
  frames at 80 px inside a rounded-square mask on a Discord-dark card, which is how Discord
  shows them).
- `--keep-frames` / `--work <dir>`: keep the PNG frames. By default they go to a temp folder
  that is deleted afterwards.

Environment:
- `FFMPEG` (default: `ffmpeg` on PATH).
- `NIGHTGLASS_ART_EDGE` (default: `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`).

Edge runs with its own throwaway `--user-data-dir` (and its own TEMP) inside the work folder.
Every Edge process that names that profile is stopped on exit, also on failure or Ctrl+C.

Each run prints, per animation: frame count, loop length, the **seam diff** (the largest
channel difference between t = 0 and t = 1; 0 means a perfect loop) and both GIF sizes. A
512 GIF over 450 KB gets a note. Over 800 KB (512) or 150 KB (160) fails the run.

## Style rules (shared by every animation)

| | |
|---|---|
| Canvas | 512 × 512, square, full bleed. Keep the subject inside a ~60 px margin and let it fill ~55–65 % of the frame, centred slightly low. Discord shows it at ~80 px, cropped to a rounded square. |
| Background | `NG.background()`: vertical graphite `#16161f` → `#0b0b0f`, a faint lift up top, a violet `#8f7dff` ambient glow behind the subject (alpha ~0.13–0.20), an optional faint snowy floor glow, and a black vignette (alpha 0.5 at the corners). It is static, so it costs bytes only once. |
| Palette (`NG.C`) | graphite `#22222c` / `#2e2e3b` / `#17171f`; violet `#8f7dff`; mint `#4fe0a6` (sparingly); red `#e5484d` / deep red `#b4232f`; pine `#2fa27a` / `#1f7a5a`; gold `#ffc861` / deep gold `#e2a23f`; snow `#f2f4ff` / shade `#d3d7ec`; Clawd terracotta `#d97757` / shade `#c4623f` / glint `#e58f70`; eyes `#1c1620`. No text, no real-company logos. |
| Shading | Moving parts are **cel shaded**: a flat base, ONE hard-edged shade shape and ONE highlight shape, all solid colours (`NG.cel`). Never put a gradient on something that moves: every pixel becomes unique and the GIF size explodes. Gradients are fine on static things (background, fixed glows, the tree). Keep shade edges straight on a face, because a curve across Clawd's lower body reads as a mouth. |
| Clawd (`NG.clawd`) | Body 234 × 154 r30 — LANDSCAPE, ~1.5:1 like the reference Clawd (`../../.github/assets/discord/working-512.gif`); a square or tall body reads as a gingerbread/toast mascot. Tall pill eyes (19 × 40) with a catch-light, stubby arms at mid height (pivot at the shoulder), four SHORT legs (`NG.LEG` = 26 px below the body; outer pair flush with the body edges), small blush ovals, a Santa hat (`NG.santaHat`: flat red cone with a deep-red shade side and a highlight stripe, snow trim and pompom; `bend` sets how far the tip droops, `side` sets which way). Options: pose (`armL/armR`, `look`, `blink`, `sleep`, `sx/sy` squash about `pivot`), `legs:false` when lying down, `sleepW` (closed-eye line width, 9; 11.5 in claude-idle so it reads at 80 px), `tint` for a flat light wash. |
| Santa hat (everyone) | The family's festive cue: Clawd, the Codex monitor, the mark AND the Antigravity star (`NG.topper({ hat })`, a tiny hat on its top point) all wear `NG.santaHat`. Option `swing` (-1..1) scales only the tip's sideways reach, so a hat on a star turning about its vertical axis swings its tip round with `cos(yaw)` and is back in place after a full turn. |
| Waiting = ring waves | Every `*-waiting` animation rings with `NG.ringWaves(ctx, t, x, y, { starts, r0, r1, spread, w, life, gap })`: two symmetric arcs per side (left + right), full gold `#ffc861` with a soft halo (a wide faint stroke under the core, no gradient), eased out, wrapped in the loop. |
| Tree | One tree for the family: `NG.tree(ctx, t, { x, ground, s, star, dim })` — three scalloped pine tiers, a gold garland, 9 twinkling lights (gold / red / mint / snow) and a faceted gold star (`star:false` when the topper sits on the tip). Used by claude-idle and antigravity-idle. Its lights have a STATIC soft halo and a flat twinkle disc. |
| Snow | The ONLY snow: soft round flakes, never crystal snowflake glyphs. `NG.snowBack` (far + mid layers, before the subject) and `NG.snowFront` (near layer, after it). 10 / 7 / 4 flat round flakes (r 1.6–2.2 / 2.6–3.4 / 4–5, alpha .32 / .55 / .78, 16 / 28 / 44 px/s). Each flake lives exactly one loop and fades in and out, so any loop length is seamless. `density` scales the counts. Keep it sparse. |
| Motion | 25 fps (a whole 4 cs GIF delay; 30 fps would be 3.33 cs and jitter), loops of 2.4–4 s. `draw(ctx, t, info)` gets the loop phase `t` in [0, 1). Use only periodic functions of it: `NG.wave(t, k)`, `NG.pulse(t, k)`, `NG.bump(t, centre, width)` with INTEGER `k`, `NG.seg(t, a, b)` windows that start and end at rest, `NG.frac(t * n)` for n beats per loop. Ease everything (`NG.ease.inOut / out / in / outBack`). Prefer **holds**: big shapes stay still between beats and small parts move. That reads crisper and keeps the GIF small. No flashing or strobing. |
| Seamless check | `capture.mjs` draws t = 0 and t = 1 and reports the max difference. A rotating five-point star loops on a 72° turn (`NG.facetStar` draws lit then shaded halves, in the same order for every point, so its anti-aliasing loops too). |

## GIF encoding (capture.mjs)

1. The frames are rendered at 512, and again at 160 (two high-quality halvings in the canvas).
2. **Temporal stabiliser** (`NG.frameStable`, tolerance 4/255 by default; per animation:
   `gif: { stabilize }`): a pixel keeps its previous output value unless some channel moved by
   more than the tolerance. Soft glows that breathe by a level or two then stop flipping
   palette indices every frame. The maximum error is 4/255, which is invisible.
3. ffmpeg: `palettegen=max_colors=192:stats_mode=diff:reserve_transparent=1` (ONE global
   palette) → `paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, `-loop 0`.
   - `stats_mode=diff` weights the palette to what MOVES (the static ground is stored once) and
     192 colours + `bayer_scale=5` compress better: with the old 256 / full / 4 seven files were
     over 450 KB. Checked: the graphite shows no visible banding at a 2.5× brightness lift.
     claude-waiting and antigravity-working use `colors: 128` (a bell swinging the whole loop,
     a turning faceted star) to stay under 450,000 bytes.
   - Bayer is an ordered dither, so it stays still frame to frame: the graphite stays smooth
     with no shimmer. A contrast-boosted check showed rings in the glows with `dither=none`.
   - The reserved transparent slot is what lets ffmpeg's GIF encoder store only the pixels
     that changed (`transdiff`). With `reserve_transparent=0` every frame was written in full
     and the files were about 2.5× larger. The first frame is fully opaque, so every decoded
     frame is opaque (checked: alpha min 255 on every frame of every file).
   - Per animation overrides: `gif: { dither, bayerScale, colors, stats, stabilize }`.
4. **What costs bytes:** a soft gradient glow whose brightness changes re-dithers its whole
   disc every frame (the first cut of idle's chase halos: 886 KB). Keep glows static and let a
   FLAT disc or the bulb itself do the twinkling. Moving a whole big figure (a hop of Clawd, a
   bob of the star, a hop of the monitor) re-encodes it every frame: keep bodies still and move
   arms, eyes, hats and props.

## Adding an animation

Create `anims/<name>.js` (lowercase, digits, dashes):

```js
(function () {
  const { C, TAU, ease, seg, wave, pulse, bump } = NG;
  NG.register({
    name: 'codex-working', seconds: 3.2, fps: 25, // gif: { stabilize: 4 }
    draw(ctx, t, info) {                          // t in [0, 1) — never read a clock
      NG.background(ctx, { gx: 256, gy: 280, ga: 0.16 });
      NG.snowBack(ctx, t, info, { seed: 5 });
      // ... your subject: cel-shaded, periodic in t ...
      NG.snowFront(ctx, t, info, { seed: 5 });
    },
  });
})();
```

Then check it with `--preview 0,0.25,0.5,0.75` and render it with `--only <name> --sheets <dir>`. To see it at speed, open `render.html?anims=<name>&play=<name>` in a browser.

## Claude set + the idle mark (`anims/claude-*.js`, `anims/idle.js`)

| Animation | Loop | Idea |
|---|---|---|
| claude-working | 3.2 s | Clawd wraps presents on a little production line: a box eases in over 8 frames, the ribbon goes on while Clawd tugs both ends, the bow pops with a gold/snow sparkle burst, Clawd hops, the box eases out over 8 frames. Two presents per loop. |
| claude-thinking | 3.2 s | Clawd types on a laptop (lid lifted toward the rail grey, a bright 3 px violet screen rim); the claws reach down to the keyboard behind the lid edge and tap in turn. A gold idea-star turns 72° above, fed by thought dots. |
| claude-waiting | 2.4 s | A gold bell hangs on a red ribbon from a holly sprig and swings; it rings at each end (the shared ring waves). Clawd looks up and lifts both claws on every ring; his body holds still. |
| claude-idle | 3.2 s | Clawd asleep (thick closed-eye lines) in front of the shared tree; the pair is centred and fills ~60 % of the frame. One breath per loop, two "z"s (the newest the largest). |
| idle | 4 s | The Nightglass mark in a Santa hat, wound with a string of gold and red bulbs (r 9.6, a static halo each) and a slow chase whose peak swells the bulb and adds flat halo discs. The mint point breathes. |

## Codex set (`lib/codex.js` + `anims/codex-*.js`)

`lib/codex.js` (loaded by `render.html` right after `lib/ng.js`) adds `NG.codex`, the Codex
character. It is a generic little computer monitor with a face, not anyone's logo:
- **Monitor:** a 264 × 196 r38 bezel, flat `#2e2e3b` with an L-shaped `#25252f` shade, one `#3d3d4e`
  highlight dash and a 2 px violet rim (alpha 0.28), so it separates from the graphite ground.
- **Glass:** a 220 × 142 r22 teal screen (`#123a31` → `#0d2722` → `#081613`, static), with a faint
  diagonal gleam and an inner edge. A mint light (`#4fe0a6`) spills around the monitor.
- **Stand, LED, garland, hat:** a graphite neck and foot; a mint power LED on the chin; a garland of
  7 tiny bulbs (gold / red / warm white `255,233,190`) on three swags along the top edge; a Santa
  hat (`NG.santaHat`, scale 0.58) on the top-left corner.
- `NG.codex.monitor(ctx, { x, y, s, sx, sy, screen(ctx, S), dim, glowA, led, lights(i), hat, ... })`
  draws it. The foot's bottom sits at `y + 146 * s`.
- `NG.codex.face(ctx, S, { look, blink, sleep, cursor, prompt, a, ... })` draws the mint face: two tall
  rounded eyes with a catch-light, and a `>_` prompt for a mouth.

| Animation | Loop | Idea |
|---|---|---|
| codex-working | 3.2 s | The monitor, centred, builds a present ON its screen (one idea, like codex-waiting's bell): mint bits drop in, the box rises, the lid drops, the ribbon wraps, the bow pops, two bounces, then a sparkle as it is delivered. |
| codex-thinking | 3.2 s | The eyes look up at a snowflake that makes an eased 60° turn and holds, fed by thought dots. The `>_` cursor blinks, and a snow-globe shimmer and glitter pass over the glass. |
| codex-waiting | 2.4 s | The screen shows a gold bell with a red badge. It rings twice per loop: a damped shake, the shared gold ring waves, the badge pops and the garland brightens. |
| codex-idle | 3.2 s | The dimmed screen shows a sleeping face, the LED breathes like a sleep light, the lights twinkle slowly and two "z"s drift up. |

The monitor never moves as a whole; only its screen, lights and props do. A hop or squash of the
entire monitor re-encodes ~90k pixels per frame: in codex-waiting it pushed the 512 GIF from 407
to 663 KB.

## Antigravity set (`lib/topper.js` + `anims/antigravity-*.js`)

`lib/topper.js` (loaded by `render.html` after `lib/ng.js`) adds `NG.topper`, the Antigravity
tree-topper star (a GENERIC four-point star, never Google's logo), plus `NG.snowflake` (kept for
the laptop sticker style; not used as snow) and
`NG.ornament`. It only adds names; nothing the other animations draw changes.

- **The star** is a 3D double pyramid (four tips, a raised centre front and back) drawn as flat
  facets. Each facet's colour comes from a blue -> violet ramp (`#2d4bc2`-`#9cc2ff` blue,
  `#4a37b5`-`#b9adff` violet), picked by its position (top-left blue, bottom-right violet)
  and lit by one key light from the upper left. Tones are quantised (14 light steps, 6 hue
  steps), so a turning star reuses a few exact colours that the GIF palette holds exactly.
- **The rim light** is gold `#ffc861` on the silhouette edges that face the light and deep gold
  `#e2a23f` (60 %) on the others. It is stroked before the facets at twice its width, so only
  the outer half shows.
- **The eyes** are Clawd-style ink pills (`#141634`) with a catch-light. They sit on whichever
  side faces the viewer, squash with the turn and hide when edge-on.
- **Options:** `yaw` (turn about the vertical axis; the star is identical after a half turn,
  so spins loop on multiples of PI), `rot`, `sx/sy`, `dim` (idle), `rim`, `eyes`
  ('open' | 'closed' | null), `look`, `blink`, `eyeScale`, `steps`, `hat` (santaHat options:
  the tiny Santa hat on the top point, scale R/245; its tip swings with `cos(yaw)`), `hatTilt`.
- **Seam safety:** `yaw` is wrapped into [0, 2 PI) and the depth sort uses rounded z, so the
  float noise in `sin(2 PI)` cannot reorder tied facets. Orbit and particle phases use `frac()`
  for the same reason.
- **The animations:**
  - `antigravity-working` (3.2 s): two eased half turns (a full turn per loop) with a lift; at
    the fastest moment of each it flings gold glitter off its side tips that arcs out and
    sprinkles down, twinkling — the star is decorating.
  - `antigravity-thinking` (3.2 s): the star holds still, its glow breathes, its eyes drift, and
    three baubles (25 px, ~1.6× the first cut) orbit on a brighter tilted ring.
  - `antigravity-waiting` (2.4 s): two chimes per loop: the hat jolts, two glints flash and the
    shared ring waves leave the star; between chimes it glances, blinks and the hat tip sways.
  - `antigravity-idle` (4 s): the star, dimmed and asleep, on the shared tree (`NG.tree`,
    star:false), lights low, one "z".
- **Glows** on these sit behind the star and stay still. An additive glow over moving facets
  turned them back into gradients and grew the GIFs by about 40 %.
