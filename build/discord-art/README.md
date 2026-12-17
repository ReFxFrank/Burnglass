# Discord art generator (build-time only)

This folder renders the holiday Discord Rich Presence art: looping, **transparent animated
WebP** files in `.github/assets/discord/festive/` (`<name>-512.webp`, 512 × 512, and
`<name>.webp`, 160 × 160 — the 160 is RENDERED at 160, not scaled down). Every frame is drawn as
vector art in headless Edge, stepped deterministically (no wall clock), then encoded with
ffmpeg's libwebp_anim. Nothing here ships with Nightglass, and `server.js` gains no dependency
from it.

There is no backdrop: the art has real alpha and sits on whatever Discord paints behind it —
the dark themes (`#111214` … `#313338`), the light theme (`#ffffff` / `#f2f3f5` / `#ebedef`) and
the coloured profile themes (e.g. `#5865f2`, `#eb459e`, `#1f6f43`). v3.0.3's GIFs (graphite
backdrop, violet ambient glow, vignette, floor glow) stay in git history at commit
`74e05a9923ff9940d423be1574e9209840a91be3`.

```
build/discord-art/
  lib/ng.js        the shared style kit: palette, snow, cel shading, Clawd, Santa hat, the
                   Nightglass mark, sparkles/stars, the outline (rim), the render API, the sheets
  lib/codex.js     NG.codex (the monitor)       lib/topper.js  NG.topper (the Antigravity star)
  anims/<name>.js  one animation per file; registers itself with NG.register(...)
  render.html      the page capture.mjs drives (open it with ?anims=<name>&play=<name> to watch one)
  capture.mjs      headless Edge over CDP (Node's global WebSocket, no npm deps) -> RGBA PNG
                   frames -> ffmpeg libwebp_anim -> check-webp.mjs
  check-webp.mjs   RIFF check of an animated WebP (also a CLI: node check-webp.mjs [files])
```

## Rebuild

```sh
# from the repo root; needs Node >= 22 (global WebSocket), Microsoft Edge and an ffmpeg
# built with libwebp (libwebp_anim encoder). A full run takes ~12 min (method 6).
FFMPEG=/path/to/ffmpeg node build/discord-art/capture.mjs --sheets /some/review/dir
FFMPEG=/path/to/ffmpeg node build/discord-art/capture.mjs --only idle,claude-idle
FFMPEG=/path/to/ffmpeg node build/discord-art/capture.mjs --method 4 --out /tmp/try   # quick look
node build/discord-art/capture.mjs --only idle --preview 0,0.5 --out /tmp/look         # single PNG frames
node build/discord-art/check-webp.mjs                                                  # re-check the committed files
```

Options:
- `--out <dir>`: where the WebPs go. The default is `.github/assets/discord/festive`.
- `--sheets <dir>`: contact sheets made from the ENCODED files, decoded in Edge with WebCodecs'
  `ImageDecoder` (so they show the real lossy colour, alpha and frame timing):
  - `<name>-512.png`: 8 evenly spaced frames of the 512 file, one row per backdrop —
    Discord dark `#1e1f22`, light `#ffffff`, blurple `#5865f2`, pink `#eb459e` (`NG.BACKDROPS`).
  - `<name>-80.png`: the same frames at 80 px inside a 16 %-radius rounded square, which is how
    Discord shows the large image. `<name>-160.png`: the 160 file.
  - The run also prints what the decoder saw (frame count, loop = infinite, frame durations,
    alpha min/max) per file.
- `--sheets-only`: re-make the sheets from the files already in `--out` (no render, no encode).
- `--peek 9,20`: with `--sheets`, also write `<name>-peek<i>.png`: frame i of the 512 file at
  full size over the four backdrops (2 × 2) — the close look for fringes and outlines.
- `--quality <0..100>` (default 70 or the animation's `webp.quality`), `--method <0..6>`
  (default 6; 4 is ~3× faster and ~3 % larger), `--alpha-step <n>` (default 8, see below).
- `--fps <n>` / `--snow-every <n>`: override every animation's frame rate / snow step (trials).
- `--gif [--gif-ground #1e1f22]`: ALSO write the old-style GIFs, flattened onto that solid
  ground (a GIF has only 1-bit transparency; nothing uses them now).
- `--debug nosnow,norim`: switch the snow or the outline off (to measure what they cost).
- `--keep-frames` / `--work <dir>`: keep the PNG frames. By default they go to a temp folder
  that is deleted afterwards.

Environment: `FFMPEG` (default: `ffmpeg` on PATH), `NIGHTGLASS_ART_EDGE` (default:
`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`). Edge runs with its own
throwaway `--user-data-dir` (and its own TEMP) inside the work folder; every Edge process that
names that profile is stopped on exit, also on failure or Ctrl+C.

Each run prints, per animation: frame count and rate, loop length, the **seam diff** (the
largest RGBA difference between t = 0 and t = 1; 0 means a perfect loop) and both sizes. Every
file is RIFF-checked: `RIFF/WEBP`, a `VP8X` chunk with the animation AND alpha flags and the
right canvas size, `ANIM` with loop count 0 (forever) and a background colour of
`0x00000000`, one `ANMF` per frame each holding image data. A failed check, a 512 file over 800 KB or a 160 file over 150 KB fails the run; a 512
file over 450 KB gets a note.

## Transparency: what is drawn, what is not

- **Dropped:** the graphite backdrop, the violet ambient glow behind the subject, the vignette,
  the floor glow and the floor shadows (`tree`/`clawd`/`codex.monitor` default `shadow:false`;
  the monitor's mint spill `glowA: 0`). A wide soft haze turns into a grey/violet smear on a
  light theme.
- **Kept:** characters, props and effects — snow, sparkles, ring waves, z's, thought dots,
  glitter, bulbs. A glow stays only where it is the thing's own light and small: the tree star
  (r 44), the idea star (r 58), the Antigravity star's breathing aura (r 84, alpha ≤ 0.14),
  the ice/gold glints. idle's bulbs and mint point have NO glow (a bulb halo was an orange/pink
  smudge on white).
- **Glows (`NG.glow`)** are a stack of concentric anti-aliased discs added with `'lighter'`
  (a profile that eases out to 0 at r), not a canvas radial gradient: the browser dithers
  gradients, and that noise lands in the lossless alpha plane.
- **Float16 layers:** where the browser has them (Edge/Chrome: `colorType: 'float16'`; the run
  logs which), every render layer is a half-float canvas. An 8-bit canvas stores colour
  premultiplied, so a gold pixel at alpha 2/255 came back olive/brown — the faint tail of a
  glow read as a dull disc on Discord dark.
- **The outline (`NG.rim`):** after an animation draws its main layer, every SOLID pixel (alpha
  ≥ 0.5) grows a soft 2.5 px outline (`NG.RIM`, alpha 0.85, smooth falloff from 1.25 px) under
  the art. Its colour is taken from the nearest solid pixel: a darker tone of it (× 0.5) for
  colours brighter than luma 0.28, a lighter tone (toward white, 0.42) for very dark colours
  (luma < 0.10), blended between. So a white hat trim gets a grey-blue edge on white, a
  graphite monitor gets a lifted edge on Discord dark, and terracotta Clawd a deep-red line on
  pink. Translucent things (glows, the idle wire, sparkle halos) are below the threshold and
  get no outline. `register({ rim: false })` or `rim: { … }` per animation; `rim: { darkIn: [[x, y, r]] }`
  makes the outline only DARKEN inside those circles (idle: the cut around the mint point).
- **Snow** draws on its own back/front layers (not outlined by `NG.rim`) with its own cool-grey
  rim (`NG.SNOW_RIM`: `104,114,150`, 1.5 px, 62 % of the flake's alpha) under a white disc, so
  it shows on `#ffffff` and still reads as white snow on dark. `NG.snowDot` draws the same for
  thought dots; codex-thinking's crystal snowflake has a THIN cool-grey under-stroke and is
  drawn on `NG.overlay(ctx)` (the front layer, which `NG.rim` never outlines — the outline
  filled the gaps between its arms with grey on white).
- **Layers:** `drawAt` renders the animation natively at the target size (512 or 160) into a
  main layer plus snow back/front layers, outlines the main layer, then composes
  back + main + front.

## Encoding (capture.mjs)

1. **Frames:** RGBA PNG, rendered at 512 and at 160. `NG.frameStable` quantises translucent
   alpha (`quantA`): steps of 2 below alpha 32, 4 below 96, and 8 above (`--alpha-step`,
   `webp: { alphaStep }`; 255 and 0 stay exact). Coarse steps roughly halve the lossless alpha
   plane; the FINE steps at low alpha keep a glow's tail from ending in a hard 3 % edge (one
   step of 8 everywhere made the idea star, the tree star and the auras sit in banded discs).
   It also zeroes the colour of fully transparent pixels, and a temporal stabiliser keeps a
   pixel at its previous RGBA value unless a channel moved by more than 4/255 — breathing glows
   then stop changing every frame.
2. **ffmpeg:** `-framerate <fps> -i f%04d.png -c:v libwebp_anim -lossless 0 -quality 70
   -compression_level 6 -pix_fmt bgra -loop 0 -f webp`, then `clearAnimBackground` patches the
   ANIM background-colour hint (ffmpeg writes opaque white `0xFFFFFFFF`) to `0x00000000`: most
   decoders ignore it, but one that honours it would paint white boxes where frames dispose to
   background. `bgra` (not `yuva420p`) lets libwebp
   do the RGB → YUV conversion itself, alpha-weighted, so no dark fringe bleeds into an edge.
   The alpha plane is lossless. `-loop 0` is the webp MUXER's option (default 1 = play once).
3. **Why frames cost so much:** WebPAnimEncoder stores one changed rectangle per frame, and its
   "blend" mode can only ADD coverage. Snow that moves away from a pixel lowers its alpha, so
   every frame with moving snow is a full-canvas, no-blend keyframe (measured: claude-idle
   ~460 × 495 per frame). A GIF on an opaque backdrop never had that problem. Hence:

### Frame rate

| Rate | Animations | Why |
|---|---|---|
| 25 fps, snow every 2nd frame (`snowEvery: 2`) | claude-working, codex-idle, codex-waiting, codex-working | the subject moves fast or the scene is small; the snow steps at 12.5 fps, so the in-between frames store only what the subject changed |
| 12.5 fps (80 ms) | antigravity-thinking / -waiting / -working, claude-thinking, claude-waiting, codex-thinking | every frame is a full frame; 25 fps would be 900–1100 KB at 512 |
| 10 fps (100 ms) | idle, claude-idle, antigravity-idle | calm sleeping loops with the most snow / bulbs; the slowest motion |

Frame counts must be whole (`fps × seconds`; register throws otherwise). At 12.5 fps keep
motion at or under ~3 cycles per second: claude-thinking's typing is 8 taps per loop (was 16),
and the blinks are `bump(…, 0.05)` wide (were 0.03, i.e. one frame at 12.5 fps).

## Style rules (shared by every animation)

| | |
|---|---|
| Canvas | 512 × 512 (and 160 × 160, drawn natively), transparent. Keep the subject inside a ~60 px margin and let it fill ~55–65 % of the frame, centred slightly low. Discord shows it at ~80 px, cropped to a rounded square. Nothing may depend on a backdrop colour: check every change on the four sheet rows. |
| Palette (`NG.C`) | graphite `#22222c` / `#2e2e3b` / `#17171f`; violet `#8f7dff`; mint `#4fe0a6` (sparingly); red `#e5484d` / deep red `#b4232f`; pine `#2fa27a` / `#1f7a5a`; gold `#ffc861` / deep gold `#e2a23f`; snow `#f2f4ff` / shade `#d3d7ec`; Clawd terracotta `#d97757` / shade `#c4623f` / glint `#e58f70`; eyes `#1c1620`. No text, no real-company logos. (`bgTop`/`bgBottom` stay in the palette for `--gif`'s flat ground only.) |
| Shading | Moving parts are **cel shaded**: a flat base, ONE hard-edged shade shape and ONE highlight shape, all solid colours (`NG.cel`). Avoid gradients on things that move (every pixel changes every frame). Keep shade edges straight on a face, because a curve across Clawd's lower body reads as a mouth. |
| Clawd (`NG.clawd`) | Body 234 × 154 r30 — LANDSCAPE, ~1.5:1 like the reference Clawd (`../../.github/assets/discord/working-512.gif`); a square or tall body reads as a gingerbread/toast mascot. Tall pill eyes (19 × 40) with a catch-light, stubby arms at mid height (pivot at the shoulder), four SHORT legs (`NG.LEG` = 26 px below the body; outer pair flush with the body edges), small blush ovals, a Santa hat (`NG.santaHat`: flat red cone with a deep-red shade side and a highlight stripe, snow trim and pompom; `bend` sets how far the tip droops, `side` sets which way). Options: pose (`armL/armR`, `look`, `blink`, `sleep`, `sx/sy` squash about `pivot`), `legs:false` when lying down, `sleepW` (closed-eye line width, 9; 11.5 in claude-idle so it reads at 80 px), `tint` for a flat light wash, `shadow` (off by default now). |
| Santa hat (everyone) | The family's festive cue: Clawd, the Codex monitor, the mark AND the Antigravity star (`NG.topper({ hat })`, a tiny hat on its top point) all wear `NG.santaHat`. Option `swing` (-1..1) scales only the tip's sideways reach, so a hat on a star turning about its vertical axis swings its tip round with `cos(yaw)` and is back in place after a full turn. |
| Waiting = ring waves | Every `*-waiting` animation rings with `NG.ringWaves(ctx, t, x, y, { starts, r0, r1, spread, w, life, gap })`: two symmetric arcs per side (left + right), SOLID gold `#ffc861` over a thin deep-gold edge (`176,112,24`, 1.4 px), fading by thinning and only at the very end by alpha — a translucent wash went muddy olive on Discord dark and nearly vanished on white. Eased out, wrapped in the loop. |
| Tree | One tree for the family: `NG.tree(ctx, t, { x, ground, s, star, dim })` — three scalloped pine tiers, a gold garland, 9 twinkling lights (gold / red / mint / snow) and a faceted gold star (`star:false` when the topper sits on the tip). Used by claude-idle and antigravity-idle. Its lights have a STATIC soft halo and a flat twinkle disc. |
| Snow | The ONLY snow: soft round flakes, never crystal snowflake glyphs. `NG.snowBack` (far + mid layers, behind the subject) and `NG.snowFront` (near layer, in front). 10 / 7 / 4 round flakes (r 1.6–2.2 / 2.6–3.4 / 4–5, alpha .32 / .55 / .78, 16 / 28 / 44 px/s), each with the cool-grey rim. Each flake lives exactly one loop and fades in and out, so any loop length is seamless. `density` scales the counts. Keep it sparse: snow is now the most expensive thing in a frame. |
| Motion | `draw(ctx, t, info)` gets the loop phase `t` in [0, 1) (`info.size` = 512 or 160; draw in 512 units, the canvas is scaled). Use only periodic functions of it: `NG.wave(t, k)`, `NG.pulse(t, k)`, `NG.bump(t, centre, width)` with INTEGER `k`, `NG.seg(t, a, b)` windows that start and end at rest, `NG.frac(t * n)` for n beats per loop. Ease everything (`NG.ease.inOut / out / in / outBack`). Prefer **holds**: big shapes stay still between beats and small parts move. No flashing or strobing. See "Frame rate" for the rates. |
| Seamless check | `capture.mjs` draws t = 0 and t = 1 at both sizes and reports the max RGBA difference. A rotating five-point star loops on a 72° turn (`NG.facetStar` draws lit then shaded halves, in the same order for every point, so its anti-aliasing loops too). |

## Adding an animation

Create `anims/<name>.js` (lowercase, digits, dashes):

```js
(function () {
  const { C, TAU, ease, seg, wave, pulse, bump } = NG;
  NG.register({
    name: 'codex-working', seconds: 3.2, fps: 12.5, // snowEvery: 2, webp: { quality: 70 }, rim: {}
    draw(ctx, t, info) {                          // t in [0, 1) — never read a clock; no background
      NG.snowBack(ctx, t, info, { seed: 5 });
      // ... your subject: cel-shaded, periodic in t ...
      NG.snowFront(ctx, t, info, { seed: 5 });
    },
  });
})();
```

Then check it with `--preview 0,0.25,0.5,0.75` and render it with
`--only <name> --sheets <dir> --peek 0`; look at all four backdrop rows. To see it at speed,
open `render.html?anims=<name>&play=<name>` in a browser.

## Claude set + the idle mark (`anims/claude-*.js`, `anims/idle.js`)

| Animation | Loop | Idea |
|---|---|---|
| claude-working | 3.2 s | Clawd wraps presents on a little production line: a box eases in over 8 frames, the ribbon goes on while Clawd tugs both ends, the bow pops with a gold/snow sparkle burst, Clawd hops, the box eases out over 8 frames. Two presents per loop. |
| claude-thinking | 3.2 s | Clawd types on a laptop (lid lifted toward the rail grey, a bright 3 px violet screen rim); the claws reach down to the keyboard behind the lid edge and tap in turn. A gold idea-star turns 72° above, fed by thought dots. |
| claude-waiting | 2.4 s | A gold bell hangs on a red ribbon from a holly sprig and swings; it rings at each end (the shared ring waves). Clawd looks up and lifts both claws on every ring; his body holds still. |
| claude-idle | 3.2 s | Clawd asleep (thick closed-eye lines) in front of the shared tree; the pair is centred and fills ~60 % of the frame. One breath per loop, two "z"s (the newest the largest). |
| idle | 4 s | The Nightglass mark in a Santa hat, with a string of gold and red bulbs (r 9.6) on a solid deep-violet wire that waves along the ring face and never leaves it (loose loops outside the ring read as grey thorns on white); the hat sits over the string. A slow chase swells and brightens each bulb and flashes a small snow sparkle — no halos. The mint point breathes as a solid lighter core (no glow), and the cut around it gets a darker outline only (`rim.darkIn`), so no grey hairline circle. |

## Codex set (`lib/codex.js` + `anims/codex-*.js`)

`lib/codex.js` (loaded by `render.html` right after `lib/ng.js`) adds `NG.codex`, the Codex
character. It is a generic little computer monitor with a face, not anyone's logo:
- **Monitor:** a 264 × 196 r38 bezel, flat `#383849` with an L-shaped `#2c2c39` shade, one `#4a4a5e`
  highlight dash and a 2.4 px violet rim (alpha 0.42) — lifted a step from v3.0.3's graphite so it
  separates from Discord's dark theme with no ground behind it.
- **Glass:** a 220 × 142 r22 teal screen (`#123a31` → `#0d2722` → `#081613`, static), with a faint
  diagonal gleam and an inner edge. (The mint light that used to spill around the monitor is off: `glowA: 0`.)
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
entire monitor re-encodes ~90k pixels per frame (in v3.0.3's GIF it pushed codex-waiting from
407 to 663 KB).

## Antigravity set (`lib/topper.js` + `anims/antigravity-*.js`)

`lib/topper.js` (loaded by `render.html` after `lib/ng.js`) adds `NG.topper`, the Antigravity
tree-topper star (a GENERIC four-point star, never Google's logo), plus `NG.snowflake` (kept for
the laptop sticker style; not used as snow) and
`NG.ornament`. It only adds names; nothing the other animations draw changes.

- **The star** is a 3D double pyramid (four tips, a raised centre front and back) drawn as flat
  facets. Each facet's colour comes from a blue -> violet ramp (`#2d4bc2`-`#9cc2ff` blue,
  `#4a37b5`-`#b9adff` violet), picked by its position (top-left blue, bottom-right violet)
  and lit by one key light from the upper left. Tones are quantised (14 light steps, 6 hue
  steps), so a turning star reuses a few exact colours (kept from the GIF days; it still compresses better).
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
- **Glows** on these sit behind the star and stay small (the wide 190–200 px violet/ice hazes
  are gone). An additive glow over moving facets turned them back into gradients and grew the
  files by about 40 %.
