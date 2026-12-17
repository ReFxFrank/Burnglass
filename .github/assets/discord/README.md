# Clawd GIFs for Discord Rich Presence

Animated art for Burnglass's Discord Rich Presence, one GIF per live Claude Code
state. Discord only animates a large image that is an `https://` link (uploaded
Art Assets are stills). **Since v2.0.1 these are the built-in defaults:** an empty
Claude slot links to the `-512.gif` files here through
`https://raw.githubusercontent.com/ReFxFrank/Burnglass/v2.0.0/.github/assets/discord/`,
pinned to the `v2.0.0` tag so the links never change. To use your own copies, host them
anywhere public and paste each link into the matching slot: **System → Discord images**
in the dashboard, or the config key in `~/.burnglass/config.json`.

> Maintainers: the built-in links point at the **v2.0.0 tag**, never at `main`, so
> moving or re-rendering files here can't break anyone's presence. Never delete or move
> the `v2.0.0` tag. A new art set ships under a new pinned base in `server.js`
> (`DISCORD_DEFAULT_ART_BASE`).

| State | README size (160 px) | Full size (512 px) | Dashboard slot | Config key |
|---|---|---|---|---|
| working | `working.gif` | `working-512.gif` | Claude — working | `discordClaudeWorkingImage` |
| thinking | `thinking.gif` | `thinking-512.gif` | Claude — thinking | `discordClaudeThinkingImage` |
| waiting on you | `waiting.gif` | `waiting-512.gif` | Claude — waiting on you | `discordClaudeWaitingImage` |
| idle | `idle.gif` | `idle-512.gif` | Claude Code | `discordClaudeImage` |

`discordClaudeImage` is also the fallback for any state slot left empty. Use the
512 px files for Discord; the 160 px copies are the ones shown in the README.

All eight are transparent, loop forever and are sampled at 25 fps. Each file is
exactly one loop: working 1 s, thinking 12 s, waiting 4 s, idle 18 s. The pixel art is
drawn at the same scale in every state (5 px per art pixel at 160 px, 16 px at
512 px). Transparency is 1-bit, so the soft ground shadows in the source SVGs
are left out.

`clawd-pixel.gif` (512 px) is a separate, hand-drawn pixel Clawd made for
Burnglass: it blinks, shuffles its legs and throws both claws up (3.6 s loop).

## Codex set

`codex-working.gif`, `codex-thinking.gif`, `codex-waiting.gif` and `codex-idle.gif`
(160 px), each with a `-512.gif` copy, are pixel art drawn for Burnglass: a small
terminal with a face on its screen. It types on a keyboard while working, looks up at a
trail of dots while thinking, hops under a yellow "!" while waiting on you, and sleeps
while idle. They follow the same rules as the Clawd set: transparent, loop forever,
sampled at 25 fps, 5 px per art pixel at 160 px and 16 px at 512 px. Loops: working
1.2 s, thinking 2.4 s, waiting 2 s, idle 3 s.

They are the built-in art for an empty **Codex** slot (`discordCodexImage`), linked
through the commit that added them
(`https://raw.githubusercontent.com/ReFxFrank/Burnglass/6ded8285b7f84b7098ebdee062d5c4aec42eb6b5/.github/assets/discord/`),
so never move or delete them. Codex shows `codex-waiting` while one of its Plan-mode
questions (`request_user_input`) is open. Codex doesn't log approval requests, so a pending
approval still shows working.

## Antigravity set

`antigravity-working.gif`, `antigravity-thinking.gif`, `antigravity-waiting.gif` and
`antigravity-idle.gif` (160 px), each with a `-512.gif` copy, are pixel art drawn for
Burnglass: a four-pointed star in the Gemini colours. It floats over a filling code bar
while working, watches a trail of dots while thinking, waits beside an amber "!" while
waiting on you, and sleeps with its colours dimmed while idle. Same rules and loop
lengths as the Codex set.

They are the built-in art for an empty **Antigravity** slot (`discordAntigravityImage`)
when no Idle image is set, linked through the same commit. Burnglass reads only
"working" and "idle" from Antigravity, so the thinking and waiting GIFs only complete the
set.

## Source and licence

The four state GIFs are rendered from the animated SVGs in
[marciogranzotto/clawd-tank](https://github.com/marciogranzotto/clawd-tank)
at commit `a8942d140eeb8bcf549857ad599f7d62fd29eb01`, which is MIT-licensed. The
full licence text is in [`LICENSE-clawd-tank.txt`](LICENSE-clawd-tank.txt).

| GIF | clawd-tank SVG |
|---|---|
| working | `clawd-working-building.svg` |
| thinking | `clawd-working-typing.svg` |
| waiting | `clawd-notification.svg` |
| idle | `clawd-sleeping.svg` |

Clawd is Anthropic's character. All the Clawd GIFs in this folder, `clawd-pixel.gif`
included, are unofficial fan art and are not affiliated with or endorsed by
Anthropic.

The Codex and Antigravity sets are unofficial too and are not affiliated with or
endorsed by OpenAI or Google.

## Holiday set (festive/)

`festive/` holds the holiday art for all four presences: `claude-<state>`, `codex-<state>`,
`antigravity-<state>` (working, thinking, waiting, idle) and `idle` (the Nightglass lens,
for when no tool is active), each as a 160 px preview (`<name>.webp`, rendered at 160, not scaled down) and a 512 px
`<name>-512.webp` that Discord gets. Since v3.0.4 they are **animated WebP with a real alpha
channel** (transparent background: only the character, its props and the effects, so they sit
on any Discord theme; Discord animates an `https://` link to a GIF or an animated WebP). Loops
forever, one file = exactly one loop. The v3.0.3 GIF set (graphite backdrop) is gone from the
working tree but stays at commit `74e05a9923ff9940d423be1574e9209840a91be3` forever.

From Dec 1 to Jan 6 (local time) these replace the built-in defaults of an empty slot
(`discordFestive` in config turns that off; a slot the user filled in always wins). The
links in `server.js` (`DISCORD_FESTIVE_ART_BASE`) are pinned to the FULL commit that
first held these files, so never move, rename or delete them there; a new holiday set
gets a new pinned base. The release guard (`build/check-release-slug.mjs`) refuses to
build while the `__FESTIVE_SHA__` placeholder is still in `server.js`, and checks (`--verify-git`)
that the pinned commit holds all thirteen `-512.webp` files. A copy that still has the placeholder offers
no holiday art.

The Nightglass lens, the Codex terminal and the Antigravity star are original Nightglass
art; the Clawd frames are unofficial fan art, like the sets above, and are not
affiliated with or endorsed by Anthropic (the Codex and Antigravity sets likewise for OpenAI
and Google). Everything is generated by the scripts in `build/discord-art` (Node only:
headless Edge renders the frames, ffmpeg encodes the WebP files) rather than drawn by hand, so the
set can be re-rendered.
