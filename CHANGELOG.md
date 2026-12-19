# Changelog

## v3.0.7 — Accounts used only in the desktop app

- **An account you use only in the Claude desktop app is now listed.** Before, an account
  had to sign in to Claude Code once to show up, and until then its usage counted under
  *Claude Desktop*, or under whichever account you had picked for that. It now has its own
  row, spend and plan value, including for past sessions still in your logs.
- Desktop sessions record no name or email, so such an account shows as *Account 3* (say)
  until you give it a **Label** or sign in to it once in Claude Code.

## v3.0.6 — Blank dashboard fix

- **The dashboard no longer goes blank when Discord Rich Presence is on.** Since v3.0.3 the
  Discord images panel used a value that was never set up, and the error took the whole page
  down in any window wider than a phone. The server kept running; only the page was hit.
- **If your copy is blank now:** make the browser window as narrow as a phone and reload. The
  dashboard then loads, and you can install the update from System.
- The test suite now fails on any undefined name in the web app's source.

## v3.0.5 — Claude accounts follow the desktop app

- **Switching accounts in the Claude desktop app is now noticed.** The desktop app signs in
  on its own and doesn't touch Claude Code's login files, the only place Nightglass looked,
  so the dashboard stayed on the old account. Each desktop session records the account it
  runs with, and Nightglass now reads that: the switch shows up with the next session or
  message in the app. The top bar and the Plan value card follow the account in use.
- **Claude Desktop usage counts under the account that ran it**, in *By account* and in each
  account's plan value, for every session still in your logs that recorded one. Before, all
  of it went to the one account you had picked. That setting is now **Count Claude Desktop
  usage with no recorded account here** and covers only what is left.
- When Claude Code and Claude Desktop are on different accounts, each account's badge says
  which app it belongs to.
- **The plan name under each account is right.** Ultra showed as *Max* and an upgraded
  account could keep its old plan, because the name came from a word saved at sign-in. It
  now comes from Claude Code's account profile. A name saved by an older version is dropped,
  so a signed-out account shows none until you next sign in to it in Claude Code.
- **Unchanged:** limits can be read only for Claude Code's own login, so Account limits, the
  tray, the strip and the alerts stay on that account. To see another account's limits live,
  run `claude auth login` in a terminal and sign in with it.
- API (additive): `accounts.desktopCurrent`, `desktopSince`, `active`,
  `accounts.list[].desktopCurrent`, `planValue.accounts[].desktopSeen`.

## v3.0.4 — Transparent holiday art

- **The holiday Discord art now has a transparent background**, so it sits cleanly on any
  Discord theme: dark, light or a coloured profile theme. The graphite backdrop, the glow
  behind the character and the floor shadow are gone; the character, its props and the
  effects (snow, sparkles, ring waves, Zs, thought dots) stay, and the snow keeps a faint
  cool rim so it shows on a light theme too.
- Animated **WebP** with a real alpha channel instead of GIF (a GIF has only one-bit
  transparency; Discord animates an https link to either). Clawd, Codex, Antigravity and the
  idle Nightglass lens, every state: the same thirteen animations, 512 px for Discord and a
  160 px preview each.
- Unchanged: the same Dec 1 – Jan 6 season (local time), the switch in System → Discord
  images, and your own images always win. 3.0.3 copies keep showing their GIFs from the
  frozen commit.

## v3.0.3 — Holiday art for Discord

- **Festive Discord art, automatically, from December 1 to January 6** (your computer's
  local time, both days included, every year). The built-in animated art for all four
  presences puts on its holiday look in every state: Clawd, the Codex terminal, the
  Antigravity star and the idle Nightglass lens. It switches on and off by itself, no
  restart needed.
- **Your images always win.** A slot you filled in (a state slot, Claude Code, Codex,
  Antigravity or Idle) keeps showing your image; the festive art only replaces what an
  empty slot shows. `discordShowState: false` still means static art.
- **Switch it off** in **System → Discord images → Holiday art (Dec 1 – Jan 6)**, or with
  `{"discordFestive": false}`. There is no "always on". New additive route
  `POST /api/discord/festive` (`{enabled: boolean}`, loopback only, write verified), and the
  payload gains `discord.festive` (`{enabled, active, season, from, to}`; `active` = holiday art is really
  in force, so it is false with `discordShowState: false`); `discord.images.defaults`
  shows what an empty slot shows right now (the static keys with `discordShowState: false`).
  A copy run from source that has no pinned art commit yet keeps the usual art instead of
  publishing links that would 404.
- The festive GIFs are links to files in this repository pinned to one commit, loaded by
  Discord's media proxy; Nightglass makes no new request. They are generated by
  `build/discord-art` (Node, headless Edge, ffmpeg). Maintainers: the release guard now also
  refuses the `__FESTIVE_SHA__` placeholder in `server.js` (only a full 40-hex commit is accepted)
  and a new `release.yml` step (`--verify-git`) checks that the pinned commit exists and holds all
  13 festive GIFs — pin it to the commit that holds the art before dispatching, and push the art
  and the pin together.

## v3.0.2 — Claude Desktop counts under its account

- **By account (Breakdown) now counts Claude Desktop spend under the account you set for
  Claude Desktop** (the Desktop switch under Limits → Plan value), the same way the plan value
  already did. Before, Desktop spend sat on its own row and the account you use looked almost
  unused. The row is marked *incl. Claude Desktop* and a note under the table says so; without
  that setting Desktop stays its own row, with a pointer to the switch. Display only: the payload
  and exports are unchanged.

## v3.0.1 — Keep the Claude login fresh

- **Opt-in: Keep the Claude login fresh.** When the account meters find the saved Claude
  Code login rejected (it expired, and the Claude desktop app's Code tab, which keeps its
  own login, never renewed it), Nightglass can now ask **Claude Code** to renew it instead
  of waiting for you to run `claude` in a terminal. Turn it on in **System → Integrations**
  (config `claudeLoginRenew: true`). It runs `claude auth status` first and, only if that
  didn't renew the login, one short `claude -p` request on Haiku (with
  `--strict-mcp-config`, `--no-session-persistence`, `--disable-slash-commands` and
  `--safe-mode` when your Claude Code lists them in `--help`), then checks the meters once.
  If the login is still rejected, the card asks you to sign in again.
- **Nightglass still never touches the login.** It doesn't refresh a token (refresh tokens
  rotate, so a refresh behind Claude Code's back would sign its sessions out) and writes
  nothing under `~/.claude`: it starts Claude Code's own CLI, which renews its own login.
  No new network call of Nightglass's own; the CLI's requests are Claude Code's. What
  `auth status` and the request print is never read or logged (only the exit code;
  `claude --help` is scanned in memory for flag names). It runs in the empty folder
  `~/.burnglass/claude-renew` (a private temp folder per run when the data folder is the
  old `~/.pulse`), without the variables that mark a nested session and without
  `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `CLAUDE_CODE_OAUTH_TOKEN` /
  `ANTHROPIC_BASE_URL` / the Bedrock, Vertex and Foundry switches / model overrides, so it
  uses the saved claude.ai login and never bills an API key or calls a proxy. At most
  once per rejected login (a successful check allows the next expiry its own run), never
  while the usage check is rate-limited, and at most 6 times a day (4 of them reaching
  the request); the tried logins and the caps survive a restart
  (`~/.burnglass/claude-renew.json`). A check after renewing that is rate-limited sends
  nothing more and ends without a verdict; a failure clears once the meters work again.
- **Which CLI:** `claudeCliPath` (absolute, used as given) when set; otherwise `claude.exe`
  (preferred) or npm's `claude.cmd` on Windows, `claude` elsewhere, from `PATH`,
  `~/.local/bin` or `%APPDATA%\npm`. A `.cmd` shim runs through `cmd.exe` with fixed
  arguments only. Not found: the switch says *Claude Code CLI not found*.
- **API (additive):** `payload.meters.renew` = `{enabled, supported, status, at, method,
  cli, error, runs24h}`; POST `/api/meters/renew/enable` and `/api/meters/renew/disable`.
  The meters' check journal names the new trigger `renew`.
- New suite `test/meters-renew.test.sh` (a fake CLI, never the real one) and the test hooks
  `NIGHTGLASS_CLAUDE_CLI_TEST_SCRIPT` and `NIGHTGLASS_CLAUDE_RENEW_STATUS_MS`.

## v3.0.0 — Nightglass

Burnglass is now **Nightglass**, with a redesigned dashboard, the **Observatory**. Update
in one click from the dashboard as usual: nothing moves, and nothing needs setting up again.

**The rename**

- **New name, same everything else.** The product, the window title, the installer, the
  shortcuts, the tray tooltip, the status line, `--summary`, the pairing page and the
  Discord presence button (*Get Nightglass*) all say Nightglass. The wordmark is lowercase
  *nightglass*, the new mark replaces the Burnglass one (app icon, favicon, tray icons,
  Strip popover footer, README lockups), and the sub-line reads *Every agent, under one
  glass*. The repository is `ReFxFrank/Nightglass`; the owner renames it before the release
  is built, and GitHub keeps redirecting the old name.
- **What did not change.** The data folder is still **`~/.burnglass`** (no copy, no
  migration, `burnglass.log` and every file name in it unchanged), so your settings,
  budget, plan cost, history, Meshy cache, Claude accounts, Discord timer and **paired
  phones** are exactly where they were. Port 4747, every CLI flag, every `/api` route and
  response shape, the `X-Pulse: 1` header (`X-Burnglass` and `X-Nightglass` are accepted
  too), the Windows start-with-sign-in entry (value name `Pulse`), the installer's upgrade
  identity and task names, the `pulse-*` browser preferences and the Discord application
  and its `pulse` idle art key stay as they were. A one-time notice on the dashboard says
  so (14 days at most, dismissible; a fresh install shows nothing), recorded by a
  `renamed-to-nightglass.json` marker in the data folder and an additive `rename` field in
  the payload.
- **One-click updates keep working from every old name.** A copy running as
  `burnglass.exe`, `burnglass-linux`, `burnglass-macos`, `pulse.exe`… updates in place and
  keeps its file name and path, so hooks, status lines, shortcuts and start with Windows
  need nothing. The updater looks for its own file name first, then `nightglass-*`, then
  `burnglass-*`, then `pulse-*`, and refreshes the `nightglass.exe` / `burnglass.exe` /
  `pulse.exe` twins and the strip under its own name that already exist in the folder.
- **New file names, 14 release assets.** `nightglass.exe`, `nightglass-linux`,
  `nightglass-macos`, `nightglass-strip.exe` and `NightglassSetup.exe`, each with
  byte-identical `burnglass-*` / `BurnglassSetup.exe` and `pulse-*` aliases, so old
  download links, Burnglass 2.x updaters and Pulse 1.x updaters all keep working. The
  workflow compares every alias with its twin before publishing and after.
- **Environment variables.** `NIGHTGLASS_*` is the documented spelling; `BURNGLASS_*` and
  `PULSE_*` stay permanent aliases (`NIGHTGLASS_` wins, then `BURNGLASS_`, then `PULSE_`; an
  empty value never hides a real one). `install.sh` reads the same three.
- **Windows install.** `NightglassSetup.exe` (also published as `BurnglassSetup.exe` for old links) over a Burnglass or Pulse install converges on
  that folder (a new install goes to `Programs\Nightglass`), installs `nightglass.exe`,
  re-points the sign-in entry, and replaces the old shortcuts and Add/Remove Programs
  entry with Nightglass ones, only where they point into its own folder. `--install` /
  `--uninstall` follow the same rules. Because Windows Firewall keys on the program file,
  phone access may ask once more after an installer upgrade (a one-click update does not).
  Nightglass Strip keeps its popover storage, so it does not start over.
- **VPS and launchers.** New `nightglass.sh` / `nightglass.cmd`; `burnglass.*` and
  `pulse.*` remain as shims. `install.sh` reuses an existing `~/burnglass` or `~/pulse`
  checkout and its `burnglass.service` / `pulse.service` unit; only new installs get
  `~/nightglass` and `nightglass.service`.
- **Release slug guard.** `server.js` hard-codes the repository slug (update check, reach
  counters, strip refresh, Discord art links), and the new slug only resolves once the
  GitHub repository is renamed. The release workflow now runs
  `build/check-release-slug.mjs` before building anything and stops if the slug in `server.js` isn't the
  repository being built, so a release can't ship copies whose update check 404s.
- **Small things.** Exports download as `nightglass-…csv` / `nightglass-export-….json`;
  `/api/health` adds `brand`; the console log tag is `[nightglass]` (the tray still
  recognises older `[burnglass]` / `[pulse]` lines); the docs gain
  [Upgrading from Burnglass](docs/upgrading-from-burnglass.md).

**The Observatory redesign**

- **A new frame.** A slim **icon rail** (section icons with tooltips, the alert count on
  Limits & budget, Mini view, Stop and the signed-in account) replaces the wide left rail.
  The **period** (7D…180D plus a Month menu) and the **sources** (one toggle chip each,
  with its spend; double-click or *only* keeps one) moved into a **controls bar** at the
  top of the page. Below 1024 px the compact header and bottom sheets are unchanged.
- **A Live panel.** Whether an agent is working, thinking or waiting on you (model,
  effort, subagents, sessions), the current 5-hour block with its countdown, alerts, the
  account limits and the newest sessions now sit in one panel on the right at 1280 px and
  wider, and inline under the headline tiles on narrower windows.
- **Reworked sections**, in page order: Overview (headline spend tiles), Live, Spend, Limits
  & budget, Breakdown, Activity, Meshy, System. **Spend** gets a **Daily / Cumulative**
  chart (the running total against your budget), a by-source **donut** beside the table and
  an **Economics** panel (cache savings, fast mode, daily pattern). Limits use new gauge
  (**Arc**) and figure (**Stat**) primitives.
- **Segmented meters** (a 20-segment bar with threshold ticks and the hatched projection at
  reset) on the dashboard, the Mini view and the Strip popover.
- **New look and type.** A graphite-and-violet palette for dark and light themes with six
  source colours, Inter for text, Space Grotesk for display figures and JetBrains Mono for
  numbers (all bundled, nothing fetched). Still no content cap up to 4K, no
  `backdrop-filter`, nothing that animates forever.
- **Strip and tray** follow the new palette, mark and wordmark.
- **Wide screens (since rc.1).** On 2560–3840 px windows, Breakdown (effort, top projects,
  models, a per-account share beside *By account*) and Limits (plan-value months, Claude
  accounts as cards) use the width instead of leaving empty bands. The budget-pace label
  moved into the chart axis, so it no longer covers the bars, on a phone or anywhere else.

## v2.7.5 — Claude meters stop retrying a stale login

- **No more 401 loop.** When the saved Claude login was expired (typical if you mostly use
  the Claude desktop app's Code tab, which does not refresh `~/.claude/.credentials.json`
  for Burnglass), every check every 5 minutes was a guaranteed 401. Those repeats used up
  Anthropic's per-account limit on the usage check, so Burnglass then sat in a 429 backoff
  for an hour, and Claude Code itself was affected too. Now, after one 401 / 403 Burnglass
  stops asking until the credentials change: it only looks at the file's time and size (no
  request), and checks again by itself as soon as any Claude Code session on this machine
  refreshes the login, or on **Recheck now**, meters off/on, or an account switch. A
  restart with the same rejected file stays quiet. The macOS Keychain, which has no file to
  watch, waits 5 minutes and doubles up to an hour. The Codex account calls use the same
  latch, keyed on `~/.codex/auth.json`. The message now says Burnglass won't keep asking.
- **No false blame on your status line.** After a 429 the Why? panel no longer names a
  status line when readings from one reached Burnglass in the last 24 hours, or when the
  script just hands off to Burnglass's own `--statusline` (read-only check of the script,
  never logged or sent).
- **Desktop app note.** The Why? panel now says Claude Code sends limit readings to status
  lines only in terminal sessions; the Claude desktop app's Code tab does not run them.

## v2.7.4 — Both plan values at once

- **Both plan values at once.** With two or more Claude accounts that each have a plan
  cost, the Plan value card shows them together: the combined multiple (all their usage
  against the plan costs added up, month bars included), then one line per account with
  its own multiple, spend and plan cost, the signed-in one marked and a pencil to edit
  each. With one such account the card still follows the signed-in account.

## v2.7.3 — Prices re-checked, missing OpenAI models added

- **Prices re-checked (2026-12-13).** No published rate moved at OpenAI, Anthropic,
  Google, DeepSeek, Z.ai or Kimi. Added the OpenAI models that were missing (they used
  to price at the logged default): the GPT-6.3 Astra, GPT-6.1 Terra and GPT-6 Luna
  Healthcare configurations (2026-12-11, at their base models' rates, Fast 2×, 30-minute
  cache write 1.25×) and GPT-Rosalind Research / Discovery ($5/$25, $0.50 cached).

## v2.7.2 — Edit from your phone, plan value follows the signed-in account

- **Edit from your phone (opt-in, per phone).** Phone access is still view only by
  default. On the PC, **System → Phone access → Pair a phone that can edit** shows a
  one-time QR code (one phone, 10 minutes). That phone can then change the budget, the
  plan cost, per-account plan costs and labels, and the display currency, and check for
  and install updates — its System section becomes a small **Settings** panel. Stop, API
  keys, integrations, the meters and phone access itself stay on the PC. The PC lists
  each edit phone with **Revoke editing**; **New code** and turning phone access off
  revoke them all.
- **The Plan value card follows the signed-in Claude account.** When the account signed
  in to Claude Code has its own plan cost, the main card shows that account (e.g.
  *Plan value · Max*) and switches when you log in to another one; a line under it keeps
  the all-sources figure. Without one, the card is unchanged.
- **Claude accounts card tidied.** One meta line per account (plan · email · last seen),
  the **Plan** button beside **Label** and **Forget**, even spacing between lines, and a
  saved limits reading lined up with the text above it.

## v2.7.1 — Plan value per Claude account

- **Plan value per Claude account.** In **Limits & budget → Claude accounts**, each
  account can have its own plan cost (**Set plan cost**, in your display currency). The
  row then shows that account's last 30 days of list-priced usage as a multiple of its
  plan, plus this month so far.
  - Claude Desktop signs in on its own, so Burnglass can't tell its account: switch on
    **Claude Desktop signs in with this account** on one account and Desktop's spend counts
    toward that account's plan value. Without it, a note says how much Desktop spend
    counts toward no account.
  - The **Plan value** card (one plan cost against every source) is unchanged.
  - New route POST `/api/accounts/plan`; additive `planValue.accounts[]`,
    `accounts.desktopAccount`, `accounts.list[].planCost` / `desktop`. Stored in
    `accounts.json`. **Forget** clears an account's plan cost too.
- Tests: the migration suite's fixture dates no longer collide on a DST-change day late
  in the evening (it stepped back in 24-hour blocks instead of calendar days).

## v2.7.0 — Several Claude accounts

- **Two Claude accounts, one Claude Code.** If you switch accounts with `/logout` and
  `/login`, Burnglass now notices which account is signed in (read-only, from the account
  block in Claude Code's `.claude.json` and the change time of `.credentials.json`) and
  keeps them apart. Totals are unchanged.
  - **Breakdown → By account** splits each period's Claude Code spend by the account that
    was signed in at the time, plus *Unattributed* (before Burnglass first saw an account,
    or a switch while it wasn't running), *Claude Desktop* (it signs in on its own) and
    *Other models via Claude Code*. The rows add up to the Claude Code spend. Sealed days
    keep the split in the history archive.
  - **Limits & budget → Claude accounts** lists every account: the signed-in one live, the
    others with their last good limits reading and *last seen …*. The tray, strip, status
    line, `--summary` and alerts follow the signed-in account, as before.
  - After a switch the meters never show the previous account's numbers as the new one's:
    a check still running is dropped, the saved reading is tagged with its account,
    status-line readings from the old login's sessions are ignored, and the 429 backoff
    belongs to the account that earned it.
  - Give accounts a name (**Label**, up to 32 characters) or **Forget** one's saved reading.
    The signed-in account's name shows in the top bar.
  - Stored in `~/.burnglass/accounts.json`: an opaque id, display name, masked email,
    plan word, labels, the switch times and percentages. Never a token or a raw email.
    `"accountTracking": false` turns it off.
  - Limits: the split is learned from now on; on a Mac a session already running can keep
    the old login for a while after a switch; when the Claude desktop app rewrites the
    account block without a login change, Burnglass keeps the current account.

## v2.6.0 — Your Anthropic API usage, from the Admin API

- **Anthropic API usage (opt-in).** Calls you make with your own Anthropic API keys now
  show up as their own source, *Anthropic API*: turn on **System → Integrations →
  Anthropic API usage** and paste an **Admin API key** (`sk-ant-admin01-…`; an
  organization admin creates one in the Console under Settings → Admin keys — an
  individual account needs to set up an organization first). It appears in the totals,
  the spend chart, By source, the exports and history.
  - Billed figures come from Anthropic's cost report and arrive 4–24 hours late. The hours
    after them are estimated from the hourly usage report at list price (marked *est*) and
    replaced by the billed figure once it arrives, never counted twice.
  - Claude Code usage on the organization is left out (this PC's logs already count it),
    and so is usage Anthropic can't attribute or that can't be told apart from Claude Code
    yet. The dashboard says how much was left out. `"anthropicApiIncludeClaudeCode": true`
    counts everything, for an organization whose Claude Code runs elsewhere.
  - Not part of plan value (an API bill isn't paid by your subscription), the 5-hour
    block, sessions or the effort and project breakdowns.
  - The key is kept in `config.json`, sent only to `api.anthropic.com`, and never logged
    or shown back. Turning it off deletes the stored usage; the key stays until you remove
    it. `--summary` shows the API's share of the 30 days.
  - Calls Cline, Roo Code, Continue or a custom source make with the organization's keys
    are already counted by that source: list those key ids in `anthropicApiExcludeKeys`
    to leave them out (the dashboard shows how much).
  - Review fixes before release: a sealed day follows the stored billed rows (a revised
    figure or the Claude Code switch no longer leaves the old amount in history), turning
    it off or a new key keeps sealed days, and the key can be removed while it's off. If
    `config.json` can't be saved, off and Remove key say so (and stop for the session)
    instead of reporting success. A read cut short keeps the months it finished, stops at
    once when you turn it off, and never takes billed figures past this PC's clock. The
    hourly report refusing the key no longer locks out the billed read. Priority Tier
    estimates no longer count tokens at list price; Claude Security's own work counts;
    hours neither billed nor estimated are shown as a gap; an oversized store is
    compacted instead of failing to save; `config.json` is tightened to user-only on
    Linux and macOS when a key is saved. The *est* badge only appears for periods that
    reach the estimated hours.

## v2.5.0 — Phone access, and prices, models and limits brought up to date

- **Phone access.** Open the dashboard on your phone over your home Wi-Fi: turn on
  **System → Integrations → Phone access** and scan the QR code once per phone. It's a
  second, view-only listener (port 4748 by default) next to the usual one, which stays on
  `127.0.0.1`, so the tray icon, the strip and every setting work as before. Only paired
  phones get in: the code travels in the part of the link a browser never sends, the
  phone keeps a cookie made from it, and other devices on the network get a "not paired"
  page with no data. A paired phone can look and download exports, but every setting,
  Stop and Update is refused, and its dashboard hides them. **New code** unpairs every
  phone; turning it off does too. Only home-network addresses are answered (and
  Tailscale's). Windows Firewall asks once: allow it on Private networks.
  - The dashboard can tell when the QR code it shows is out of date (after **New code** or
    turning phone access off in another window): the server shares a short fingerprint of
    the code, never the code.
  - If `config.json` can't be saved (read-only, or locked by antivirus or OneDrive), **New
    code** and **off** say so instead of reporting the phones as unpaired.
  - `"phoneAccess": false` set by hand in `config.json` shuts phones out at once. It keeps the
    code, so `true` again by hand lets the same phones back in (the listener comes back by
    itself); turning it on from the dashboard after such an edit makes a new code.
  - A copy started while the one it replaces is still exiting waits a few seconds for the
    phone port instead of reporting it as taken.
  - A `phonePort` changed by hand is used from the next **Pair a phone**, toggle or restart;
    until then the dashboard keeps showing the port actually in use. With the main port at
    65535, the phone port is 65534.
  - Not available while Burnglass still runs from the old Pulse folder (`~/.pulse`), so
    the pairing code is never stored there.
  - A phone whose browser didn't keep the pairing cookie is told to allow cookies for that
    address.

**Claude**

- **Microsoft Foundry fast mode priced.** Foundry's fast-mode model ids
  (`claude-opus-5-5-fast`, `claude-fable-5-2-fast`, `claude-mythos-5-2-fast`) now price at
  that model's fast rate ($8/$40, $16/$80), count as fast-mode spend and show as, for
  example, "Opus 5.5 Fast". Before, they were billed at the standard rate (half the real
  cost) and logged as unknown models. A speed the entry records still wins.
- **Amazon Bedrock regional endpoints cost 10% more.** A `us.`, `eu.`, `apac.`, `jp.` or
  `au.` model id is billed at 1.1× on Claude 4.5 and later, as Anthropic and AWS price it.
  This applies to every token type, never web search, and cache savings scale with it.
  `global.` ids, AWS GovCloud (`us-gov.`), ids with no prefix and Vertex ids stay at the
  list price. Claude Code usually logs Bedrock's plain model name, so the premium only
  shows when the log names the regional id.
- **Refusal fallback: a model that declined partway through is billed too.** When a model
  stops mid-answer and another model takes over, the declined attempt's tokens now count
  at its own rates and under its own name, as Anthropic bills them. A decline before any
  output is still not counted (only some refusal categories are billed, and the log
  doesn't say which applied), and the Discord line keeps showing the model that answered.
- **Opus 4.8 fast mode has ended.** Anthropic removed it on 2026-11-30. Earlier fast Opus
  4.8 entries keep their $10/$50 price. Anthropic prices were re-checked on 2026-12-11;
  nothing else changed.
- **Ultra: no 5-hour window.** Anthropic renamed Max 20x to Ultra on 2026-10-30, and a
  verified Ultra account has no 5-hour limit, only the weekly ones. When Anthropic's usage
  check reports a weekly window and no 5-hour one, Burnglass says so instead of making one
  up:
  - the 5-hour tile reads *No limit* and *Block ends in*: it only groups this machine's
    Claude usage into 5-hour blocks for pacing;
  - the status line drops its `5h` segment, and `--summary` prints `5h none`;
  - the Account limits header says *no 5-hour limit on this account*;
  - the tray icon follows your weekly % instead of staying at rest, and its tooltip adds
    *(no 5h limit)*;
  - Burnglass Strip shows the weekly % over a small `wk` tag instead of putting it where
    the 5-hour % normally sits.

  An account that isn't verified yet keeps its temporary 5-hour limit and shows it as
  usual. The verdict comes only from Anthropic's answer and survives a restart.
  (`meters.noFiveHour`, `currentBlock.noLimit`, `/api/statusline` `block.noLimit` +
  `meters.claudeNoFiveHour`, all additive.)
- **Status-line readings on Ultra.** A weekly reading alone now keeps the meters current
  on an account without a 5-hour window, so Burnglass asks Anthropic's usage endpoint
  every 15 minutes there too instead of every 2. `meters.observed.freshKeys` lists the
  windows that are fresh, and the header names only those (*Weekly live from Claude
  Code*).
- **Limit refills show at once.** The status line now tags each reading with a hash of the
  session id and Claude Code's API-time counter, so Burnglass can tell a new reading from
  a redraw. A reading right after a Claude Code reply replaces the meter even when it is
  lower: a limit reset refills both windows while the weekly reset time stays the same.
  An idle Claude Code window redrawing an old reading can no longer hold a meter up or
  pull it down. The session id itself never leaves the status line.
- **Usage credits aren't a limit.** Anthropic's usage answer also carries your
  usage-credit spend (`extra_usage`). It appeared as a *Claude · extra usage* bar and
  could fire 80% / 95% limit alerts; it is now left out, including from an older
  `meters-cache.json`.
- **New limit rows show up.** A row in Anthropic's `limits[]` list with a kind Burnglass
  has no rule for now gets its own bar (hidden at 0% with no reset). A `session` /
  `weekly_all` row fills in for a missing 5-hour / weekly reading. Scope names lose control
  and bidi characters.
- **Plan value and fast mode.** A Claude subscription pays for fast mode from usage
  credits, never from the plan. The plan card now says how much of the 30-day spend was
  Claude fast mode (`planValue.fastCredits30`, `months[].fastCredits`, for days still in
  your logs). The multiple still includes it. Codex Fast counts against the ChatGPT plan
  and is not part of that amount.
- **Gateway spend limit in the status line.** Behind a Claude apps gateway with a spend
  limit, the status line adds `spend $used/$limit month`, or `spend N%` until Claude Code
  has the dollar figures. It is the gateway's own estimate, read from Claude Code's input
  only and never added to your spend.
- **Effort hook.** `--mode-hook` changes:
  - it prefers the level Claude Code resolved (`$CLAUDE_EFFORT`) over the raw
    `CLAUDE_CODE_EFFORT_LEVEL`;
  - `auto` / `unset` record nothing (they used to put an *auto* chip on every message of
    such a session; old lines are fixed when read);
  - it stops trusting a top-level `effortLevel` once Claude Code saves effort per model
    (`modelSettings`, 2.1.251+).
- **Ultracode from settings.** With the effort hook installed, a session that starts with
  `"ultracode": true` in a Claude Code settings file, or in its file-based managed policy,
  is flagged ULTRA from its start. That doesn't happen when workflows are turned off or the
  model has no `xhigh`. Later prompts don't end it; `/effort ultracode off` does.
  `--effort ultracode`, `--settings` and MDM / server-managed policies still leave no trace
  Burnglass can read.
- **Copy.**
  - Plan names follow Anthropic's rename (Max 20x → Ultra); a plan label you typed is
    kept.
  - The limits info says Claude Duet's background work (the morning brief, check-ins)
    counts toward the weekly limit only, and the 5-hour tile no longer says it opens a
    window.
  - The status-line tip says Claude Code passes its readings only on claude.ai Pro, Max
    and Ultra plans, after a session's first reply, and explains when the Burnglass status
    line sends none.
  - The 5-hour tile asks you to turn on account meters only when they are off.

**Codex & OpenAI**

- **GPT-6.2 Sol, GPT-6.2 Astra, GPT-6.3 Astra and GPT-6.1 Terra priced.** `gpt-6.2-sol`
  ($2/$10, cached input $0.10; Codex's default model since 0.171.0), `gpt-6.2-astra` and
  `gpt-6.3-astra` ($8/$40, cached $0.40) and `gpt-6.1-terra` ($1/$5, cached $0.05) now
  have their own rows. Each row has the 30-minute cache-write price, the long-context tier
  for prompts over 272K tokens, and Fast mode at 2×. Until now they were logged as unknown
  models and priced at the $1.25/$10 default.
- **Ultrafast on GPT-6.1 Sol and GPT-6.2.** GPT-6.1 Sol Ultrafast (available since
  2026-10-08) is priced at 6× the standard rates; until now it was priced as standard.
  GPT-6.2 Astra and Sol Ultrafast use OpenAI's 3× launch promotion through February 28,
  2027 and 6× from March 1, 2027 (Pacific time), with each turn priced by its own date.
- **GPT-5.6 Sol back to $5/$30.** OpenAI's $4/$20 promotion has ended. Usage from
  December 1 on (`gpt-5.6-sol`, the `gpt-5.6` alias and `gpt-daybreak-blue-latest`) is
  priced at $5/$30, cached input $0.50, and earlier usage keeps the promotional rate.
  OpenAI never published the promotion's last day; the November 30 end comes from trackers
  that quoted OpenAI's pricing page.
- **Specialized OpenAI models priced.** GPT-6 Cyber ($20/$100, long context $40/$150),
  `gpt-5.5-cyber-preview` ($12.50/$75; the id OpenAI's API actually uses for GPT-5.5
  Cyber), the Law and Healthcare configurations and GPT-6 Rosalind. The Law, Healthcare
  and Rosalind prices are promotional ("at least through December 31, 2026") and stay as
  listed until OpenAI publishes regular ones.
- **Older OpenAI rows corrected.** GPT-5.5 Pro and GPT-5.4 Pro bill a prompt over 272K
  tokens at the long-context rates ($60/$270). Fast turns on gpt-4.1 and gpt-4.1-mini
  (1.75×), gpt-4o (1.7×) and gpt-4o-mini (5/3×) are priced at OpenAI's published Fast
  rates instead of standard.
- **Codex "ultra" reasoning effort.** Codex's `ultra` level (above `max`) shows under its
  own name, with five bars and the top colour of the effort ramp, in By model, By effort
  and the sessions table. Until now it showed as "Ultracode", which is a different Claude
  Code feature.
- **Codex turns are no longer counted twice.** Codex writes a usage line again when only
  its rate limits change: on every request up to Codex 0.130, and still after local
  compaction and on limit errors. Burnglass now counts what the session total actually
  grew by, so those repeats add nothing and an interrupted response counts what it really
  used. Days already archived keep their earlier total.
- **Codex forks count only their own turns.** `/fork`, `codex fork` and forked agents copy
  the parent's history into the new session, and that copy is no longer counted a second
  time. This needs a fork made by Codex 0.152 or later; older forks still count it, also
  after a newer Codex resumes them.
- **Codex auto-review usage.** Codex 0.175 records reviews, review compaction and
  classifier requests on the session that asked for them. Each is now counted once, under
  its own model, at standard speed (reviewer requests carry no service tier).
- **Codex session titles are back.** Sessions started with Codex 0.147 or later show their
  first prompt again in Recent sessions and the sessions CSV, instead of just the project
  and id.
- **Archived and compressed Codex sessions.** Threads you archive in Codex
  (`~/.codex/archived_sessions`) stay counted. Rollouts that Codex's optional compression
  stored as `.jsonl.zst` are read too: the packaged executables can read them, and from
  source it takes Node 22.15 or later (otherwise they're skipped with one log line). An
  archived thread never shows as live.
- **Codex limits use the right quota and keep each window.** Only your plan's general
  Codex windows feed the Codex meters. Another model's quota that Codex happened to log
  last no longer shows up as your 5-hour or weekly limit, and neither does a custom
  provider's. A turn that reports only one window keeps the other from an earlier turn
  until it resets. Windows are named by their length, so a weekly window in the first slot
  shows as weekly on the dashboard, the status line and `--summary`.
- **Codex plan, credits and blocked reason.** When Codex reports them, the Limits header
  names your Codex plan and credits (credits are their own unit, never money). A note
  explains in Codex's own words when it stopped serving requests because a workspace ran
  out of credits or hit a spend cap. Both show even when Codex reported no usage window.
- **Codex plan limits from your account (opt-in).** With Account meters on, Burnglass also
  reads your plan's Codex limits from `chatgpt.com` (`/backend-api/wham/usage`, the same
  reading as Codex's `/status`), using the same login and consent as the Codex token
  totals. Each window shows whichever is fresher, the account reading or your last local
  turn, so the meters stay current when you use Codex on another device. Nothing else
  from the reply is kept.
- **Codex token card.** It now shows the date the statistics are from, a note when part of
  them is unavailable, and your best streak and thread count. When chatgpt.com sends no
  daily history, the day totals show as unknown instead of 0.
- **Codex "waiting on you".** An open Plan-mode question now shows Codex as waiting, in
  the top bar and on Discord. Approval prompts still show as working, because Codex
  doesn't log them.
- **Codex fast mode is counted honestly.** The tier Codex records is the one the session
  asked for, and Codex drops it on models that don't offer it. A turn now counts as Fast
  or Ultrafast only on models with a published Fast or Ultrafast price. Costs don't
  change.
- **Codex web searches.** Each web search on an OpenAI model adds OpenAI's web-search
  price of $10 per 1,000 searches. On a DeepSeek model it follows DeepSeek's own fee (see
  below).
- **Local models cost $0.** Models served locally through `codex --oss` (Ollama, LM
  Studio) or through Continue with Ollama, LM Studio, llama.cpp or another local provider
  are no longer priced at a paid default rate or logged as unknown models.

**Gemini**

- **Gemini prices follow the date.** Google prices now apply on each turn's own date, as
  Claude and OpenAI prices already do. **Gemini 4 Carbon** and **Argon** cost $4/$20 per
  million tokens (cached input $0.20) from December 1, 2026. Turns through November 30 keep
  the $2/$10 introductory price; v2.4.0 kept that price for every date. Argon is
  deprecated, and from December 15 Google answers it with Carbon at the same price.
- **Gemini 3.6 and 3.8 Flash double on January 1, 2027.** $0.75/$3.75 (cached $0.075)
  becomes $1.50/$7.50 (cached $0.15), and earlier turns keep the lower price. Google
  retired Gemini 3.7 Flash, answers it with 3.8 Flash and never published a regular price
  for it, so it stays at $0.75/$3.75.
- **Gemini 2.5 Pro after its shutdown.** Since December 1, 2026 Google answers
  `gemini-2.5-pro` with Gemini 3.8 Flash and bills it at 3.8 Flash rates, and Burnglass
  now prices it the same way: $0.75/$3.75 this month, $1.50/$7.50 from 2027. Earlier
  turns keep $1.25/$10.
- **New Gemini models priced.** Gemini 4 Neon ($3/$15, cached $0.15), Gemini 3.5
  Flash-Lite ($0.30/$2.50) and Gemini 3.1 Pro's custom-tools endpoint
  (`gemini-3.1-pro-preview-customtools`, at 3.1 Pro's price) now have their own rows.
  Before, they fell to the logged $1.25/$10 default. Gemma 4 (`gemma-4-31b-it`,
  `gemma-4-26b-a4b-it`) is free on the Gemini API and now costs $0.
- **Gemini 3.1 Pro's long-prompt price.** A request whose prompt is over 200,000 tokens
  (cached input included) is billed at $4/$18 (cached $0.40) for every token type, the
  way Google bills it. The cache-savings figure uses the same rates.
- **Gemini 4 cache writes.** From January 12, 2027 Google charges 1.25× the input rate
  for Gemini 4 cache writes. Neither the Gemini CLI nor Antigravity records how many
  tokens were written, so Burnglass counts them at the plain input rate, and Gemini 4
  spend can read a little low from then on.
- **`GEMINI_CLI_HOME` read the way Gemini CLI reads it.** The variable names the home
  folder Gemini CLI uses, and its data lives in `<GEMINI_CLI_HOME>/.gemini`. Burnglass
  read it as the `.gemini` folder itself, so a relocated Gemini CLI was never found.
  Antigravity no longer follows it: its folder is `ANTIGRAVITY_DIR`, else under
  `GEMINI_DIR`, else `~/.gemini/antigravity`.
- **Gemini CLI sessions in the macOS sandbox.** Gemini CLI 0.61 and later keeps the chats
  of a Seatbelt-sandboxed session in `~/.cache/.gemini/tmp`. Burnglass now reads them as
  well, except when `GEMINI_DIR` is set.
- **Antigravity's effort levels show.** The reasoning level in an Antigravity model name
  (`-low`, `-high`, and now Gemini 4 Hydrogen and Neon's `-xhigh`) shows as the effort;
  until now it was dropped before the dashboard saw it. Hydrogen at Extra is priced at its
  own rate instead of the $1.25/$10 default.
- **Forked Antigravity conversations count once.** Antigravity 2.39.0 can fork a
  conversation into a new one. A model call copied into the fork is now recognised and not
  counted again, also when it has no response id.

**Other providers**

- **DeepSeek off-peak knows 2027's Chinese public holidays.** The State Council published
  the 2027 list on 2026-11-05. DeepSeek bills those days at its off-peak half price all
  day. Without the list, New Year's Day (Fri 2027-01-01) and the other holiday weekdays
  would have priced at peak during peak hours, which is twice the real rate.
- **DeepSeek's web-search fee window.** From 2026-10-31 16:00 to 2026-11-18 04:00 UTC,
  DeepSeek charged $0.75 per 1,000 for the web searches Claude Code and Codex run on it.
  Before and after that window, a search costs nothing per call and only its result tokens
  bill. Searches in the window now carry the fee, and off-peak does not halve it. Claude
  Code's count includes failed searches, which DeepSeek didn't bill, so the figure is
  slightly high. Fetch calls were billed too, but Claude Code's count doesn't include them.
- **New Z.ai GLM models priced.** GLM-5.4 and GLM-5.3 ($1.40/$4.40), GLM-5.3-Flash
  ($0.15/$0.50; not free, unlike the GLM-4.x Flash models), GLM-5.3-FlashX and
  GLM-5.3-FlashX-Legal ($0.37/$1.25), and GLM-4.6V-FlashX ($0.04/$0.40). The GLM-5.3 and
  5.4 models used to bill as GLM-5 ($1/$3.20) with nothing in the server log, and
  GLM-4.6V-FlashX billed as free.
- **GLM cache prices.** GLM cache reads now cost Z.ai's published cached-input price,
  about 0.14–0.20× of input (for example $0.26 on GLM-5.1 and 5.2), instead of Claude's
  0.10×. Before this, GLM spend was understated and its cache savings overstated. Z.ai has
  no cache-write charge, so GLM cache writes now bill as plain input instead of 1.25× or
  2×. A GLM id written in display case ("GLM-5.3-Flash") now prices as its own model.
- **Kimi through Claude Code.** Kimi K3 ($3/$15), K3.1 Pro ($2/$10) and K3.1 Pro Highspeed
  ($4/$20), used through Kimi's Anthropic-compatible endpoint, now price at Kimi's list
  rates. Cache writes follow Kimi's per-TTL prices: 5-minute writes at the input price,
  1-hour writes at twice it. Rows for K2.6 and K2.7 Code cover older sessions. These
  models used to fall to the $3/$15 default. The dashboard names them "Kimi K3.1 Pro" and
  gives them their own family mark.
- **Unpriced GLM and Kimi models are logged.** A new `glm-*` or `kimi-*` id without its
  own row still borrows the closest row, but the server log now says so, as it already
  did for Claude models.

**Fixes and tests**

- **A malformed request can no longer stop the server.** A raw request from this PC whose
  target was a broken absolute address (such as `GET http://[::1/api`) made Burnglass
  exit; it now answers 400.
- **Pricing tests no longer use today's date for promotional prices.** The GPT-5.6 Sol
  checks are pinned to months on both sides of the promotion. Six new suites
  (`test/refresh-*.test.sh`) check every change above at fixed dates.

## v2.4.0 — Gemini 4, animated Codex and Antigravity on Discord, and a safe test suite on Windows

- **Gemini 3.6–3.8 and Gemini 4 priced.** `gemini-4-carbon` and `gemini-4-argon` ($2/$10,
  cached input $0.10), `gemini-4-hydrogen` ($1.50/$7.50, cached $0.075) and
  `gemini-3.6/3.7/3.8-flash` ($0.75/$3.75) now have their own rows, reached through the
  Gemini CLI and Antigravity. Gemini 4 Carbon/Argon and 3.7/3.8 Flash are introductory
  prices; they stay as listed here until Google publishes the regular ones.
- **Running subagents on Discord.** The model line adds "· N subagents" while subagents
  are running for the tool on show.
- **Codex and Antigravity get animated Discord art.** With their image slot empty, Codex
  now shows the animated terminal and Antigravity the animated Gemini star, and the image
  follows the live state the way Clawd does. A link you set still wins, and an empty
  Antigravity slot still uses your Idle image first. The GIFs are linked at a fixed commit,
  so they can't change under you.
- **Subagent counts stay with their tool.** The Discord line and `activeNow.subagents`
  added Claude Code's running subagents to Codex or Antigravity when one of those was the
  active tool.
- **`test/run-all.sh` keeps away from real Codex sessions.** It pointed every other agent
  at an empty folder but not Codex, so `currency` failed on a machine with Codex logs.
- **A file named `.burnglass` is never deleted (Windows).** If something that isn't a folder
  already sits at `~/.burnglass`, the move from `~/.pulse` now stops and Burnglass keeps
  running from `~/.pulse`, as designed. On Windows the move used to replace that file
  with the new folder.
- **Custom sources on Windows.** A custom source that points at a folder Burnglass already
  reads (for example `~/.claude/projects` spelled with different capitals or slashes) is now
  recognised and refused with a warning instead of being counted twice. The same file named
  two ways by two custom sources is read once.
- **The test suite is safe to run on Windows.** Every suite keeps to its own temporary folder
  there (the Windows profile folder comes from `USERPROFILE`, which the suites now set), and
  checks that don't apply to Windows (file permission bits, links that Git Bash can't make)
  are skipped with a reason.

## v2.3.0 — New Claude models, Claude Duet, and Antigravity

- **New Claude models priced.** **Fable 5.2** and **Mythos 5.2** ($8/$40, cache reads
  $0.20 per million, fast mode $16/$80) and **Haiku 5.5** ($0.10/$0.50) now have their
  own rows. Until now Fable 5.2 borrowed Fable 5's $10/$50 with a warning, and Haiku 5.5
  fell to the $3/$15 default, which overstated it about 30× (6× for prompts over 100,000
  tokens).
- **Haiku 5.5's long-prompt price.** A request whose prompt is over 100,000 tokens
  (cached reads and cache writes count toward it) is billed at $0.50/$2.50, every token
  type included, the way Anthropic bills it. Each request is judged on its own.
- **Sonnet 5.5's cheaper cache reads.** Anthropic halved them to $0.10 per million on
  October 7, 2026. Usage from that day on is priced at the new rate; earlier usage keeps
  the $0.20 it was billed at. The announcement gives no time of day, so the change
  starts at midnight UTC.
- **Which past days are re-priced.** Every day still in your Claude Code logs picks up
  these prices. A day whose logs Claude Code has already pruned (after about 30 days)
  keeps the cost it was archived with, because the archive keeps no token counts to
  re-price from.
- **Claude Duet in the limits.** Claude Duet runs entirely in Anthropic's cloud, with no
  log on your computer and no API, so its tokens can't be priced. Its usage, background
  checks included, draws on the same 5-hour and weekly limits, so it's already in your
  account meters, and their info text now says so. If Anthropic reports a separate Duet
  allowance, it shows as its own **Claude · weekly · Duet** row: the meters now read
  limits scoped to a product as well as to a model. A product allowance at 0% with no
  reset time is hidden until it carries usage.
- **Antigravity as a source (zero setup).** Burnglass now reads Google Antigravity's
  conversations from `~/.gemini/antigravity/conversations/`: every model call with its
  input, cached input and output tokens, the model Antigravity used (Claude, Gemini or
  GPT, priced at that provider's list rates) and its reasoning level as the effort.
  Antigravity keeps them in SQLite, so Burnglass gained a small built-in, read-only
  SQLite reader (still no dependencies; it never writes, locks or checkpoints the
  files, and reads the `-wal` file's committed transactions so live conversations are
  current). Antigravity-only model names without a public price use the logged Google
  default. Override the folder with `ANTIGRAVITY_DIR`.
- **Antigravity in Discord and the live status.** A running Antigravity conversation
  shows as *Antigravity · working*, with the model on the second line. Its image is the
  new **Antigravity** slot (`discordAntigravityImage`); empty, it shows the idle art.

## v2.2.0 — 7- and 14-day periods, and fewer 429s

- **Last 7 days and Last 14 days** join the period list (above Last 30 days), each with
  its comparison to the previous window. The overview's *Last 7 days* tile and
  `--summary`'s 7-day row now use the same 7 calendar days, so they always agree with the
  period. Exports without a period still cover the last 30 days.
- **Account meters stay live from Claude Code's status line.** Claude Code hands its
  status line the 5-hour and weekly readings with every reply; Burnglass's status line now
  passes them on, so those meters update without asking Anthropic, keep moving while
  Anthropic is rate-limiting the usage check, and Burnglass checks the endpoint only every
  15 minutes (for the per-model rows) while they're fresh.
- **Why rate-limited?** Anthropic limits the usage check per account, so Claude Code and
  every other tool signed in to it count too. The card's new **Why?** shows how often
  Burnglass itself asked (with Anthropic's answers and the wait it asked for), names
  another status-line tool if Claude Code runs one, flags a still-running OpenUsage tray,
  and explains how to let Claude Code's status line feed the meters.

## v2.1.0 — Your currency

- **Show every amount in your own currency.** Pick it in **System → Appearance →
  Currency**: US dollars plus the 29 currencies in the European Central Bank's daily
  reference rates (euro, pound, yen, Swiss franc, Canadian and Australian dollar, rupee,
  real and more). The whole dashboard and mini view, the status line, `--summary`, Discord
  presence, the tray tooltip and Burnglass Strip switch together, with the right symbol
  and decimals (no cents for yen).
- **Rates:** the ECB's public daily rates, downloaded about twice a day only while a
  non-USD currency is in use, and kept on disk so a restart or an offline day keeps
  working. Nothing about you is sent, and with US dollars Burnglass never makes the
  request. Prefer no download at all? Tick **Use a fixed rate** and type your own. Any
  other currency works with a typed rate too.
- **Budgets and plan cost in your currency:** enter them in the display currency and they
  stay in it (a €400 budget reads €400 every day), while the comparison runs at today's
  rate.
- Costs are still computed at the providers' US-dollar list prices. The API, the history
  archive and CSV / JSON exports stay in US dollars; the payload adds a `currency` block
  with the rate.

## v2.0.2 — New models: Sonnet 5.5, GPT-6.1 Sol, DeepSeek

- **Claude Sonnet 5.5** (released 2026-09-28, now Claude Code's default Sonnet) has its
  own price row: $2 / $10, the same as Sonnet 5. It already cost the right amount, but it
  was logged as an unknown model.
- **GPT-6.1 Sol** (released 2026-09-29, now Codex's default model) is priced at $2 / $10,
  with cached input at $0.10 (5%) and cache writes at $2.50. Its Fast mode and
  long-context rates are included. Before this it fell back to the default price.
- **Ultrafast mode** for GPT-6 Astra (`service_tier: "ultrafast"`) is priced at 6× the
  standard rates and counts toward fast-mode spend. It used to be priced as standard.
  GPT-5.3-Codex's Fast price (2×) is now included too.
- **DeepSeek** is priced, whether you use it through Claude Code (DeepSeek's
  Anthropic-compatible endpoint) or as a Codex model provider: `deepseek-flash`
  (V4.1-Flash), `deepseek-v4-pro`, and the legacy `deepseek-v4-flash`, `deepseek-chat` and
  `deepseek-reasoner` names. Before this they fell back to a default price that was
  several times too high.
  - **Off-peak half price** is applied per message. Peak is 01:00–04:00 and 06:00–10:00
    UTC, Monday to Friday, except Chinese public holidays (2026 is listed).
  - Cache hits are priced at DeepSeek's own rate, with no cache-write charge.
  - Older DeepSeek messages keep the price that applied on their date.
- **Refusal fallback:** when Claude Code lets another model answer a request that the
  requested model declined, the turn is now billed and listed under the model that
  answered.
- **Ultracode toggle** (Claude Code 2.1.284+): `/effort ultracode off` now turns the ULTRA
  chip off (it used to turn it on), and changing the effort level no longer ends
  Ultracode. The new picker messages are read too. Older transcripts keep their old
  meaning, where choosing another level ended Ultracode.
- **Discord presence on Linux and macOS** also looks for Discord's socket under `$TMP` and
  `$TEMP`, following Discord's documented search order.

## v2.0.1 — Animated Clawd built in

- **Discord Rich Presence now shows an animated Clawd out of the box.** While you use
  Claude Code, the large image follows what it's doing: Clawd hammering while it works,
  typing while it thinks, jumping with a "!" when it's waiting on you, and asleep between
  turns. Nothing to host or paste: Discord loads the GIFs straight from the Burnglass
  repository, pinned to the v2.0.0 release so the links never change (Burnglass itself
  makes no request).
- Your own images still win. A link in a state slot is used for that state, and a Claude
  Code image you set also covers any state you leave empty, as before. Clear a slot to
  get the built-in back. `"discordShowState": false` shows the static Claude art.
- System → Discord images now says what each empty Claude slot shows.

## v2.0.0 — Pulse is now Burnglass

**Pulse is now Burnglass**, with a redesigned dashboard and a new look. Your
settings, history and integrations come with you. Here is what you need to
know when you update from Pulse 1.x:

- **Your settings are copied, not moved.** The first time the v2 server
  starts, it copies your config, budget and plan cost, history archive,
  Meshy task cache, effort sidecar, Discord timer and strip state from
  `~/.pulse` into the new home folder `~/.burnglass`. The copy only runs once
  the new server owns its port (so a v2 that can't start while v1 is still
  running copies nothing). It is staged in a temporary folder and published
  with one rename, and a `migrated-from-pulse.json` marker records what was
  copied. **`~/.pulse` is kept as a backup and is never moved or deleted.**
  After the copy Burnglass writes there only to keep older companions alive
  (a mirrored `server.json`, a refreshed `tray.ps1`) and to remove the Meshy
  API key from the old `config.json`. If the copy fails (for example, a
  locked file on Windows), Burnglass keeps running on `~/.pulse`, says so on
  the dashboard, and retries at the next start. History that a Pulse 1.x
  copy seals into `~/.pulse/history` later is still read (the new folder
  wins a tie). The dashboard shows a one-time notice with both paths.
- **Nothing you set up breaks.** A one-click update keeps the executable's
  file name and path, so a self-updated `pulse.exe` stays `pulse.exe` and now
  runs Burnglass. The installer upgrades a Pulse install in place
  (`%LOCALAPPDATA%\Programs\Pulse`, including installs made with
  `pulse.exe --install`), adds `burnglass.exe` and keeps an identical
  `pulse.exe` next to it. Your Claude Code **status line and effort hook**
  (which point at the old path) keep working, and every later update
  refreshes both copies. If one of them points at a file that no longer
  exists, the dashboard, the server log and `--statusline-setup` /
  `--effort-setup` now tell you. Burnglass still never edits `~/.claude`.
- **Start with Windows** keeps its registry value name (`Pulse`), so the
  toggle, the installer and `--install` still share one sign-in entry and you
  never get two. The installer points it at `burnglass.exe`.
- **Environment variables:** every `PULSE_*` variable now also answers to
  `BURNGLASS_*` (which wins); the old names keep working. `BURNGLASS_HOME`
  (or `PULSE_HOME`) pins the home folder, and a pinned folder is never
  migrated.
- **Discord:** the presence now says "Get Burnglass" and the idle hover text
  reads "Burnglass — idle". The Discord application keeps its client id and
  art keys; it is renamed to Burnglass and its art replaced on release day,
  which also changes what Pulse 1.x users' presence shows.
- **Release assets** are now `burnglass.exe`, `burnglass-linux`,
  `burnglass-macos`, `burnglass-strip.exe` and `BurnglassSetup.exe`. Every
  2.x release also carries byte-identical `pulse.exe`, `pulse-linux`,
  `pulse-macos` and `pulse-strip.exe`, so Pulse 1.x installs can update in
  one click. The GitHub repository moves to `ReFxFrank/Burnglass`; old links
  redirect.
- **Kept on purpose:** port 4747, every CLI flag, every `/api` route and
  response shape (apart from the retired OpenUsage toggle, see below), the `X-Pulse: 1` request header (`X-Burnglass: 1` is also
  accepted), your browser preferences, the tray and strip lock names, and the
  Discord client id. The log file is now `burnglass.log`.

**Command Center redesign.** The dashboard is rebuilt from the ground up:

- A **left rail** with section navigation, the period list (rolling 30 / 90 /
  180 days and every calendar month, each with its total) and source
  checkboxes with their spend, plus all-time totals, Mini view and Stop. Under
  1024 px it becomes a compact header with bottom sheets for period, sources
  and the menu. It works from 360 px up with no sideways scrolling.
- **Overview** leads with the period's spend (delta against the previous
  window and a sparkline) and Today / Last 7 days / Burn rate / 5-hour block
  tiles.
- **Limits & budget** puts every Claude and Codex meter in one grid with
  alert-threshold ticks, a projection at reset and a live countdown, next to a
  budget gauge with a pace marker and the plan-value card. Clicking a month in
  plan value selects that month.
- **Spend** has a rebuilt daily chart (daily-average line, tap-to-pin
  tooltips, arrow-key reading), a By-source table and a cache / fast-mode /
  daily-pattern strip. **Breakdown** has By model (provider marks and an
  effort-mix bar), By effort and By project. **Activity** has the heatmap
  (spend or messages) and recent sessions. **Meshy credits** and **System**
  (server facts, update, Stop, theme and graphics, every integration switch,
  Discord images and the log) complete the page.
- A **light theme** alongside dark (System / Dark / Light, remembered in your
  browser), no blur and nothing that animates forever, so lite mode and
  reduced motion stay calm.
- **Mini view** shows each limit as % used on the same meter bars as the
  dashboard.
- **Wide screens and 4K:** the dashboard now fills the whole window at any
  width. It used to stop at 1600 px and hug the left edge, leaving an empty
  band on the right of a 4K screen. The top bar lines up with the content,
  heatmap cells grow a little taller instead of stretching into slivers, and
  the rail's source list fits "Claude Desktop" next to a four-figure amount.
- The frontend dropped framer-motion and Radix; the server still has zero
  runtime dependencies.

**The Glass identity.** A burning-glass mark (rays focused through a lens
onto an ember), an ice-cyan accent, and the "Burn**glass**" wordmark across
the dashboard, the favicon, the installer and exe icons, the strip popover
and the Discord art. Amber and red still mean only "near a limit". The tray
now uses dedicated icons at 16 / 20 / 24 / 32 px chosen by DPI: an ice dot
at rest, then a green dot, a yellow ring or a red "no entry" disc for your
5-hour usage. They follow your `alertThresholds` (80 / 95 by default)
instead of the old fixed 60 / 85.

**Burnglass Strip matches the dashboard, and updates with it.**

- **The taskbar numbers now show % used**, the same number as the
  dashboard, so they count **up** where Pulse 1.x counted down (% left).
  They turn amber at your first alert threshold and red at the last (80 / 95
  by default, your `alertThresholds`). Prices are unchanged.
- The popover's limits use the dashboard's meter bars: "N% used", a tick for
  each alert threshold, amber and red at those thresholds, the projection at
  reset ("→ N% at reset") and the reset countdown.
- The spend donut and its legend are by **source**, in the dashboard's source
  colors and labels (your custom-source labels too). With more than six
  sources it shows the top five plus "Other". Daily trend bars are neutral,
  with today in the accent.
- **A one-click update now updates the strip too.** Until now only the
  server exe was replaced, so the strip stayed on its old version. The first
  start after the update checks `burnglass-strip.exe` / `pulse-strip.exe` next
  to the server exe and in `~/.burnglass/bin` against the same release. A
  file that differs is replaced from one download of the release's strip,
  checked for size and sha256 (no published checksum, no replacement), under
  its own name, with the old file kept as `.old` until the next start. If
  Burnglass starts the strip for you (`"strip": true`), the old strip is
  closed and the new one started once. A strip that exists only in
  `~/.pulse/bin` is not touched: a current copy goes into `~/.burnglass/bin`
  and is used from then on. Nothing happens with `--no-update-check` /
  `"updateCheck": false` or when `stripPath` points at your own strip.
- **The popover opens like a Windows 11 flyout.** It appears at full size
  with its data already in place and rises 12 px into position while its
  content fades in from the top. It no longer grows out of a corner with
  text cut off at the edge. On Windows 11 the corners are rounded by Windows,
  with its own border and shadow. Closing is still instant, and with
  Windows' "Animation effects" turned off the popover simply appears. A click
  on another window in the first quarter second after opening now closes it
  too, right after it has risen (it used to be ignored, and the popover then
  stayed open until you clicked the strip again).

**Fixed: the tray icon never appeared when Burnglass started it.** Burnglass
launched PowerShell with no console at all, and Windows PowerShell 5.1 ended
before running the first line of the tray script. The same script run from a
terminal showed its icon. The tray now gets a hidden console. It also closes
together with Burnglass (Stop, update), so no dead icon is left behind. The
icon is now sharp on scaled displays: PowerShell ignored the Windows scale,
so a 4K screen at 150% got a stretched 16 px icon instead of the 24 px one.
An unexpected error inside the tray is logged and the tray closes quietly,
instead of showing .NET's "Unhandled exception" dialog.

**The tray icon says why it isn't there.** When the icon can't start,
System > Integrations now shows why: the exit code, PowerShell's own message
(for example a Group Policy or antivirus block), a hint for the likely cause,
where the logs are, and a **Retry** button. The row reads *Icon running*,
*Starting…* or *Not running* instead of just "On". The tray's output goes to
`~/.burnglass/tray-error.log`, and the server log gets one line saying how it
ended. The tray's relaunch after an update now starts PowerShell by full path,
and taking over the icon from a tray that crashed no longer depends on an
ignored error. When *Open dashboard* or the mini view can't start a browser,
the tray now says so in `burnglass.log` and keeps running.

**Removed: the OpenUsage launcher.** Burnglass Strip replaces it. The System
toggle, the `openusage` / `openusagePath` config keys and POST
`/api/openusage/…` are gone. If you had `"openusage": true`,
OpenUsageTray.exe is no longer started with Burnglass. A copy that is already
running is left alone, and the old keys stay in your `config.json`, ignored.
An `/api/…` address Burnglass doesn't know now answers a JSON 404 instead of
the dashboard page. The strip is still credited as a port of
openusage-windows (MIT).

**Fixes and smaller changes**

- **Account limits no longer go blank after a restart or an update.** The
  last good Claude reading and any active HTTP 429 backoff are kept in
  `~/.burnglass/meters-cache.json` (percentages and reset times, never your
  login token) and shown right away with their real age ("as of 4m ago").
  The new process waits for the normal refresh interval, or for the saved
  backoff (at most an hour), instead of asking Anthropic again at once.
  Readings older than 12 hours, and windows that have reset since, are not
  shown. **Recheck now** still checks at once, and turning the meters off
  deletes the file. This starts working from the first restart after the
  update to 2.0.0: Pulse 1.x never saved the reading.
  A saved window whose reset time passes while no fresh reading arrives is
  marked stale everywhere (dimmed on the dashboard, no alert, left out of the
  status line, tray and strip) instead of looking current.
- **The "rate-limited — retrying in ~Nm" note counts down** (Claude limits
  and Codex account tokens). It used to repeat the wait from the moment the
  429 arrived, so it could say "~51m" long after most of that had passed.
- **A strip update that fails is retried**: at the next start and, while the
  server keeps running, after 30 minutes (doubling, at most five attempts per
  version). System shows the failure and when it will try again, then a link
  to the release page. Turning the strip off while it is being restarted now
  keeps it off.
- On Windows, the built-in tools Burnglass runs (tasklist, taskkill, reg,
  PowerShell) are started from `System32` by full path, so a file with the
  same name in the current folder can never be run instead.

- A second copy started at sign-in with `--no-open` no longer opens a
  browser window when another instance is already running.
- The updater picks the asset matching its own file name first, and a
  `2.0.0-rc.1` build is ranked below `2.0.0`, so release-candidate testers
  are offered the final release. Release candidates are published as
  prereleases and never become the latest release.
- `--install` reuses the installer's folder (or an existing
  `Programs\Pulse`), and `--install` / `--uninstall` only touch Run values,
  shortcuts and Add/Remove Programs entries that point into their own folder.
- The strip is started with the server's home folder, looks for
  `burnglass-strip.exe` before `pulse-strip.exe`, and doesn't start a second
  copy while the old one runs.
- `--statusline` and `--summary` find the running server through whichever
  `server.json` belongs to a live process and was written most recently.
- The dashboard never shows a hard-coded `~/.pulse`: paths come from the
  server's real home folder, and help copy uses the running exe's own name.

**Hardened before release.** A review before release found these, now fixed:

- If `~/.pulse` and `~/.burnglass` are the same folder (a symlink or
  junction either way, or a linked `config.json`), Burnglass now treats them
  as one. It no longer deletes your only copy of the Meshy API key at start
  or right after you save it.
- The copy keeps the old folder's permissions. A private `~/.pulse` (700,
  files 600) stays private in `~/.burnglass`, and the old `config.json` stays
  600 after the Meshy key is removed from it.
- History that Pulse 1.x sealed into `~/.pulse/history` no longer brings back
  a custom source you have since renamed, so those days are not counted
  twice.
- A `~/.pulse` that Pulse never wrote (PulseAudio uses the same name) is not
  copied, written to or reported. The "your settings were copied" notice only
  appears when something was copied.
- The tray starts even when your user folder name contains a typographic
  apostrophe (O’Neill).
- On Windows, a status line or hook set up with a Git Bash path (`/c/Users/…`)
  is checked as `C:\Users\…`. A path Burnglass can't check is no longer
  reported as missing.
- A missing status-line or hook file shows one warning, with a Dismiss
  button, instead of repeated bars. Fix-it commands say `node server.js` when
  you run from source and `./burnglass-linux` / `./burnglass-macos` on Linux
  and macOS.
- The version in the side rail and the mobile header is no longer cut off
  (`v2.0.0-rc.1`).
- The strip never deletes anything under `~/.pulse`. When it runs there, it
  unpacks its popover to a temp folder, and it only ever removes files it
  unpacked itself.
- A failed strip or installer build no longer blocks a release. The
  executables and their `pulse-*` copies still publish.

## v1.34.0

- **Discord art that follows what Claude is doing.** Three new image fields
  in the Server panel — *Claude — working*, *thinking* and *waiting on you*
  — so the presence can show a different (animated) image while Claude runs
  a tool, while the model is thinking, and while a permission prompt or a
  question is waiting for you. An empty field falls back to the Claude Code
  image; the tooltip reads e.g. "Claude Code · working". Pulse reads the
  live status from **Claude Code's own session file**
  (`~/.claude/sessions/<pid>.json`, busy / waiting / idle — read-only, only
  the `status` field, and only while that Claude Code process is alive),
  and tells working from thinking by whether the transcript has a tool call
  still waiting for its result. Waiting on you is something transcripts
  alone never show (a pending permission prompt isn't logged), and it now
  keeps the Claude art up even after 15 quiet minutes. Running subagents
  count as working. Older Claude Code builds without that file fall back to
  the transcript (prompt / tool call / reply; an open `AskUserQuestion` or
  `ExitPlanMode` = waiting). Codex gets working / thinking / idle from its
  rollouts (Codex never records approval prompts, so it has no "waiting").
  Working ↔ thinking flip every few seconds, so once one is showing the
  other must last 45 s before the image changes (waiting and idle switch at
  once) — fewer GIF reloads for your viewers. `{"discordShowState": false}`
  turns it off. New `payload.agentState` = `{provider, state, sessions,
  source, byProvider}`; the panel shows what it currently detects.
  Hardened before release (review): parallel or back-to-back tool calls stay
  *working* until the LAST one returns; a long Agent/Task run whose main
  thread has been quiet for 15+ minutes stays working while its subagents
  write; a `!` shell command counts as a prompt (Claude answers its output
  by default since Claude Code 2.1.186) unless Claude Code marked it
  context-only, and `#` memory lines are not prompts; a status file left
  behind by a crash, a closed terminal or a reboot is ignored even when the
  OS has reused its process id — on Linux by the process's real start time,
  on Windows and macOS by checking that the pid still runs Claude Code
  (`tasklist` / `ps`, both built in, cached), plus an age cap (busy 6 h,
  waiting 24 h without a sign of life) — and a crashed record can't stay
  alive by borrowing a resumed session's activity; clock steps (NTP, a VM
  waking from sleep) no longer make live sessions look like leftovers; a
  Codex call orphaned by a killed turn is dropped when the next turn starts;
  with Claude and Codex both mid-turn the art no longer hops between them
  every update, and the 45 s hold never carries a state from one provider
  to the other.

## v1.33.0

- **Set the Discord images from the dashboard.** With Discord presence on,
  the Server panel now has three fields — *While using Claude Code*, *While
  using Codex*, *When idle* — so you can paste an `https://` link to a GIF or
  animated WebP (the only way Discord animates an image) or an uploaded
  art-asset key without editing `config.json`. An empty field goes back to
  the built-in art. Saving re-publishes the presence immediately instead of
  on the next 15 s tick. Links must start with a real `https://`, have no
  spaces, backslashes or embedded username/password (the presence is
  public), and be at most 256 characters (Discord's limit); asset keys are
  lowercased the way Discord stores them; one bad value rejects the whole
  save and nothing is written. The form sends only the fields you changed,
  so a value someone set by hand in `config.json` is never overwritten or
  re-validated behind your back, and it locks while a save is in flight. The panel deliberately shows no preview: rendering the link
  would make the dashboard fetch it, and Pulse makes no network calls
  beyond its documented list — Discord's own image proxy is what fetches
  it. New `POST /api/discord/images` (JSON body `{claude?, codex?, idle?}`)
  and `payload.discord.images`.

## v1.32.0

- **Discord presence shows what you're running.** While you're active, a
  second line reads **"Opus 5.5 · Extra High · 3 sessions"**: the model and
  effort of your MAIN conversation (a newer subagent or advisor line never
  flips it to a Haiku explorer or the advisor model; Codex's background
  auto-reviewer is skipped too), and how many sessions had activity in the
  last 15 minutes (subagents share their parent's session, so a busy
  workflow still counts as one). Idle → the line disappears and the
  activity is one line again. Friends can see presence, so
  `{"discordShowModel": false}` turns the line off. New `payload.activeNow`
  = `{provider, model, effort, ultracode, sessions}`. The same holds for
  Codex: rollouts of spawned agents, the auto-reviewer and `/review` are
  recognised as subagents (`session_meta.source.subagent` /
  `parent_thread_id`), helper calls never count as a session, and legacy
  (< 0.144) subagent rollouts — which carried only their own thread id —
  now group under their parent session, as current Codex does itself. During
  a long workflow whose main thread has been quiet for over 15 minutes while
  its subagents work, the line keeps the main model. Dated snapshot ids read
  cleanly ("GPT-5", not "GPT-5 2025 08 07"). The Server panel's description
  of what presence shows now lists the new line.
- **Animated presence images.** Discord animates a GIF / animated WebP only
  when it's given as an https **link** (uploaded Art Assets are always
  stills). `discordClaudeImage` / `discordCodexImage` / `discordLargeImage`
  already pass straight through, so a link works with no other change — now
  documented in the README, and covered by a test.
- **Fix: Discord status stuck on "error".** If Discord rejected one activity
  (e.g. a bad image link), the Server panel kept showing the error until
  Pulse reconnected, even after later updates went through. An accepted
  update now clears it on the same connection.

## v1.31.0

- **Subagent spend was under-counted — often by ~99% of its output.** Claude
  Code 2.1.281 writes a subagent's message as several transcript lines that
  share one `message.id`, and the FIRST line carries a partial streaming
  count (e.g. 8 output tokens where the final line says 297). Pulse kept the
  first copy. It now keeps the fullest copy (at the first line's timestamp).
  On this machine's own transcripts, first-wins counted 2,559 output tokens
  where the truth was 274,036. Anyone using subagents or workflows on
  2.1.281+ will see their spend rise to the real number.
- **Advisor calls are now counted.** Claude Code's advisor runs a separate
  server-side inference whose usage appears ONLY in the message's
  `usage.iterations[]` (type `advisor_message`, with its own model) and is
  excluded from the top-level usage. Each one is now its own entry at the
  advisor model's price (falling back to the entry's `advisorModel`).
- **Account meters: utilization is a 0–100 percentage.** Pulse treated any
  value ≤ 1 as a 0–1 fraction and multiplied it by 100, so a real 0.9% at the
  start of a window showed as **90%** — and could fire a false 80% limit
  alert. Claude Code's own schema documents both `utilization` and
  `limits[].percent` as 0–100 (the 0–1 fractions some tools show come from
  the rate-limit response HEADERS, not the usage endpoint).
- **Claude Opus 5.5** (2026-09-22, Claude Code's default Opus since 2.1.280):
  $4/$20, cache reads 0.05× ($0.20/M), fast mode $8/$40. It had silently
  prefix-matched Opus 5's $5/$25. Such fallbacks are now **visible**: an
  unpriced `claude-*` point release (Sonnet 5.5 / Haiku 5.5 are announced but
  unpriced) still borrows its parent's rate but is logged once, naming the
  row it borrowed.
- **OpenAI (verified 2026-09-24 against the developers.openai.com pricing
  page):** new **GPT-6 Sol** ($2 / $0.20 / $10) and **GPT-6 Luna** ($0.10 /
  $0.01 / $0.50), both with the long-context tier; **gpt-5.2**, **gpt-5.2-codex**
  and **gpt-5.2-pro** rows (they were missing); the **Daybreak aliases**
  `gpt-daybreak-blue-latest` / `-red-latest` (→ 5.6 Sol / 5.6 Cyber).
- **Codex Fast mode is priced — where the rollout records it.** Codex
  persists a `thread_settings_applied` event whose `service_tier` is the
  tier the session actually runs, including a model default (GPT-6 Sol and
  Luna run on `priority` = Fast in the Codex TUI by default, which Pulse
  billed at half price). Each row carries its published Fast multiplier (2×
  for most, **2.5×** for gpt-5.5, 1.8× for gpt-5-mini; none published →
  standard), and the fast premium now appears in the fast-spend note for
  Codex too. **Limitation:** Codex does not persist that snapshot for a
  brand-new session until it is resumed, compacted, or its settings change,
  so the early turns of a fresh session still price at standard — Pulse
  never guesses the tier from the model default (`codex exec` doesn't apply
  it, so guessing would double-bill those runs). It can under-count, never
  over-count.
- **Codex cache writes are priced.** Rollouts carry
  `cache_write_input_tokens` (a subset of input); rows with a published
  cache-write price (GPT-6 family, 5.6 family, 5.6 Cyber — 1.25× input) now
  bill those tokens at that rate, and the cache-savings strip nets it off.
- **Effort chips:** `effort` (the level actually sent) stays the source;
  Claude Code 2.1.281's new `perTurnEffort` is ignored — it is always written
  but only sent when a beta is active, and taking it would also block a real
  `/effort` echo from filling that message. `auto`/`default` never become
  chips.
- Pre-release review caught a memory regression in this release's own parser
  change (never shipped): temporary per-entry marks were added then deleted,
  which flips V8 objects into slow dictionary mode — +50% process heap on a
  50k-entry fixture. The marks now live in a side array; heap is back at the
  v1.30.0 baseline. A version-stamped Vertex id
  (`claude-3-5-sonnet-v2@20241022`) no longer logs a false unknown-model
  warning.
- Tests: new `transcript-format.test.sh` (fails on v1.30.0: its fixture
  totals $4.50 there vs the true $70.50); pricing, effort and meters suites
  extended; four meter-fixture suites moved to 0–100 values (every asserted
  percentage unchanged).

## v1.30.0

- **Anthropic pricing refresh (verified 2026-09 against platform.claude.com):**
  **Sonnet 5** — the $2/$10 launch price was made permanent on 2026-08-11
  (the scheduled 2026-09-01 step-up to $3/$15 never happened; announced
  2026-08-10); Pulse had been billing September usage at $3/$15 — fixed.
  **Fable 5.1 / Mythos 5.1** (2026-09-01): own rows — same $10/$50, but cache
  READS bill at $0.25/M (0.025×, not the standard 0.10×) via a new per-row
  `cacheReadMult`; previously prefix-matched to the Fable 5 row, over-billing
  cache reads 4×. **Mythos 5** now prices at the Fable tier and **Mythos
  Preview** at its official Project Glasswing price of **$25/$125** — both
  had fallen to the $3/$15 unknown-model default. **Retired Opus 4 / Sonnet
  4 dated ids** (`claude-opus-4-20250514`, `claude-4-opus-20250514`,
  `claude-sonnet-4-20250514`, `claude-4-sonnet-20250514`) get explicit rows:
  no prefix key covered them, so Opus 4 history was billed 5× under.
  **Partner-cloud ids** as Claude Code logs them on Bedrock / Vertex
  (`[us.]anthropic.<id>-v1:0`, `<id>@YYYYMMDD`) now price via the canonical
  id instead of the unknown-model default.
- **OpenAI pricing refresh (verified 2026-09-06 against developers.openai.com):**
  new **GPT-6 Astra** row ($10 / $1 cached / $50; Codex's bundled default
  since 0.153.4, plus its `-wm` daybreak variant). The **5.6 family price
  cuts** — Terra $2/$12 and Luna $0.20/$1.20 (2026-07-30), Sol $4/$20
  (2026-08-21, promotional at least through 2026-11-21) — are **dated**: a
  new `history` step on a row keeps the price that was actually in force
  for entries before a cut, so July Codex sessions still bill at July rates.
  Bare **`gpt-5.6`** is an official alias for Sol (Pulse priced it as
  Terra). New **`gpt-5.6-cyber` / `gpt-5.5-cyber`** rows ($12.50/$75).
  **Long-context tier:** Astra, the 5.6 family, gpt-5.5 and gpt-5.4 bill a
  request whose prompt exceeds 272K tokens at 2× input/cached and 1.5×
  output — applied per entry off the rollout's prompt size. Bedrock-routed
  Codex ids (`[us.]openai.<id>`) price via the bare id. Not modelled (no
  signal in Codex rollouts): OpenAI fast/priority mode and the new 1.25×
  cache-WRITE surcharge on the API.
- **US-only inference surcharge:** `usage.inference_geo === "us"` bills every
  token category at 1.1× on 4.6+ models (Claude Code applies it in `/cost`
  since 2.1.239); Pulse now applies it too — to token terms only, never to
  per-call web search — and scales cache savings / write premiums alike.
- **Effort chips from the transcript itself:** Claude Code ≥ 2.1.212 records
  the reasoning-effort level on each assistant entry; Pulse reads it directly
  (authoritative per message) and falls back to the `/effort` echo and hook
  join only for entries without it. Ultracode is still detected from events.
- **Account meters — undisclosed buckets hidden:** Anthropic's usage endpoint
  now carries rotating, undocumented codename keys (`nimbus_quill`,
  `cinder_cove`, …) that sit at 0% with no reset. Pulse no longer renders
  them as "Claude · nimbus quill" 0% rows; an undisclosed bucket appears only
  once it carries real usage. New documented key `seven_day_cowork` gets a
  proper "weekly · Cowork" label.
- **A price change now reaches already-sealed days** (found by the pre-release
  adversarial review, and it would have silently defeated most of this
  release): the live/archive merge broke an equal-message tie by keeping the
  DEARER row, so a day already sealed into `~/.pulse/history` at the old
  inflated price beat the freshly re-priced live entries — and the
  non-shrinking re-seal made that permanent. Ties now go to the live /
  freshly-sealed side, whose cost was just computed from the current table, so
  every correction above applies to days still in your logs and the month file
  heals on the next seal. An archived cell with MORE messages still wins (the
  non-shrinking guarantee is intact), and a day whose logs have already pruned
  keeps its sealed cost — the archive stores no token breakdown to re-price
  from.
- Partner-cloud ids with a hyphenated region prefix (`us-gov.anthropic.…` on
  AWS GovCloud, `au.…`) reduce to the canonical id too — they had been
  falling to the $3/$15 unknown-model default (a 3× over-bill on Haiku, 5×
  under on Opus). The region prefix is now matched generically for both
  Anthropic and OpenAI ids, so a new AWS region can't silently mis-price.
- Model-family classifier recognizes bare `mythos-*` ids as Anthropic.
- Meshy suite: the fixture now clamps its week tasks to the current calendar
  month, so it no longer fails when run on the 1st–7th (its month == week
  self-check tripped on a task that fell into the previous month).

## v1.29.0

- **Custom sources — bring your own agent.** Declare `customSources` in
  `~/.pulse/config.json` (`{ name, path, label? }`) and Pulse ingests a JSONL
  usage log written by your OWN tooling — a local model harness, a homemade
  agent — as a first-class source: filter chip, stable color, By-source bar,
  sessions, CSV column, archive retention. `path` is a `.jsonl` file or a
  directory of them (rotation just works); records are
  `{ts, id?, model?, input, output, cached?, sessionId?, project?, cost?,
  estimate?}` with `cached` a subset of `input`. Dedup is id-keyed
  last-write-wins (replays never double-count), else file position. Cost: a
  record-level `cost` is trusted verbatim (Cline pattern); otherwise the
  source is tokens-only at **$0** — Pulse won't invent a rate for a model it
  doesn't know. Custom entries never enter the Claude 5h block, never trip
  selfCheck, and never make Discord claim "Using Claude Code" (new
  `nonClaudeEntry` gate). `label` (e.g. `FOREMAN`) flows through a new
  `payload.sourceMeta` to every UI surface — chips, legends, bars, sessions
  table, chart tooltips, mini overview — while keys stay raw in filters/CSV.
  Names are validated (lowercase slug, built-in names reserved, max 8
  sources); labels are control-char-stripped and length-capped. As always,
  the log is read READ-ONLY. Known limitation: the Windows taskbar strip
  folds custom sources into its Claude card for now.
- **Custom-sources hardening** (from the pre-release adversarial review —
  all confirmed against the real code, each with a regression test):
  archived custom rows carry a `c` identity mark so a renamed source's old
  rows are retired from live-covered days and healed out of the month file
  (no permanent double-count); the parse cache is route-tagged so a config
  rename/add/remove re-attributes immediately without touching the JSONL;
  a custom path that another source already ingests is refused (warned
  once); the same record `id` across rotated files keeps the newest record;
  files >50 MB are skipped with a warning instead of blocking the server;
  per-record `estimate` marks now persist through the archive (`est` on
  sealed rows) so the badge survives log pruning — this also applies to
  Continue; record-supplied strings can no longer prototype-pollute the
  accumulators (null-prototype maps); labels that impersonate built-ins or
  collide with other sources fall back to the name; `mixed` is reserved;
  dropped config rows warn once with the reason.
- **Tray suite fixed on Linux:** `startTray` now checks the
  `PULSE_NO_TRAY_SPAWN` test hook before the win32 gate, so the v1.28.0
  boot-path regression guard actually runs on Linux (production Windows
  behavior unchanged).

## v1.28.0

- **Meshy.ai support** (opt-in). Meshy has no local log, so this is the first
  source Pulse reaches over the network with a key **you** give it — modelled
  on the account meters, not the transcript parsers. It reads your credit
  balance and pages your generation history (`consumed_credits` per task) into
  a card showing credits left, credits used today / 7d / 30d, a daily bar row
  and a by-task-type split.
  - **Credits stay credits.** They never enter `totals.cost`, any period's
    spend, or the subscription-value card. There is no credit→dollar rate and
    Pulse will not invent one — the suite asserts your dollar figures are
    provably unchanged by Meshy data.
  - **Your key is treated as a secret.** It is never logged, never in any
    payload at any depth, never in a URL or query string (it is set via a POST
    body), and only ever sent to `api.meshy.ai`. The payload exposes
    `hasKey: true` and nothing more; the test suite greps the whole payload,
    the server log, and every file under `~/.pulse` except `config.json` to
    prove it.
  - Polite by construction: nothing is fetched unless you opt in *and* a key
    exists; history is cached in `~/.pulse/meshy.json` and paged
    incrementally, so a refresh stops as soon as it reaches tasks it already
    has. 401 latches (a bad key is not retried), 429/5xx back off and keep
    last-good. Only the `text-to-3d` list endpoint is documented by Meshy, so
    the other task families are probed defensively and the card reports which
    ones actually answered rather than implying full coverage.
- **The tray now says why it disappeared.** Every way the icon can vanish was
  silent, so the dashboard would report the tray as enabled with nothing on
  screen and nothing anywhere explaining it. The tray is spawned detached with
  its output discarded, so it now writes to `~/.pulse/pulse.log` — which is
  exactly what the Server panel tails — on all four paths: it lost the
  single-instance race to an existing icon (normal after a restart, and the
  line says how to clear a stale owner), it was turned off in the dashboard,
  the server went unreachable for ~3 minutes, or it is relaunching after a
  version change. It also logs once when the icon is shown, including the
  reminder that Windows hides new tray icons behind the `^` chevron.
- **The tray icon is Pulse now.** It used to be a flat coloured circle with a
  number — no brand anywhere — and when meters were off it fell back to
  `ExtractAssociatedIcon`, which on the packaged build is **node's** logo, not
  Pulse's. The icon is now drawn from the real mark
  (`.github/assets/logo.svg`): the rounded square with the `#8F7FF5 → #B3A5FF`
  gradient, carrying the white heartbeat stroke when idle, and the 5-hour
  percentage over a bottom bar **filled to that same percentage** when meters
  are on. Colour and bar width encode the same value deliberately, so it still
  reads as a gauge at sizes where two digits don't. It is also painted at 32px
  instead of 16 — Windows asks for 20/24/32 on scaled displays, and upscaling
  a 16px source was why the old badge looked chunky on high-DPI screens.
- **Fixed: the tray icon silently disappeared after any server restart.**
  `tray: true` is a persisted preference, but the icon was only ever spawned
  for the `--tray` *flag* — so a restart dropped it while the dashboard toggle
  and `payload.tray` both kept reporting it as enabled. It now launches from
  config on boot, exactly as Pulse Strip and the OpenUsage companion already
  did, with a regression test on both the on and off paths.

## v1.27.0

- **A real installer.** `PulseSetup.exe` is now the headline Windows download —
  a normal double-click wizard built with Inno Setup and shipped as a 5th
  release asset. It installs **for the current user only**
  (`%LOCALAPPDATA%\Programs\Pulse`, **no admin, no UAC prompt**), adds Start
  Menu and optional Desktop shortcuts, and registers in Add/Remove Programs.
  Two opt-in checkboxes: **start Pulse when you sign in** and **include Pulse
  Strip**. The portable `pulse.exe` still works exactly as before — nothing
  about it changed.
- **Uninstalling keeps your data.** The uninstaller removes the binaries,
  shortcuts, registry entries and the startup entry, and deliberately leaves
  `~/.pulse` — your config, budget, plan cost and sealed history archive —
  untouched. Both the wizard and `--uninstall` say so on screen.
- **Run at startup, as a toggle you own.** A new **Start with Windows** switch
  in the Server panel (plus `pulse --startup on|off|status`) writes a single
  per-user entry to `HKCU\…\CurrentVersion\Run` pointing at
  `"<pulse.exe>" --no-open`, so Pulse comes up silently at sign-in with no
  browser popup. It is off unless you ask for it, removable from the same
  toggle (or Task Manager → Startup), and never needs admin. **This is the one
  thing Pulse writes outside `~/.pulse`** — that is inherent to a startup
  entry, and it is documented as a deliberate, opt-in exception.
- **`--install` / `--uninstall`** do the same job from the terminal for people
  who prefer the portable binary: copy into place, shortcuts, Add/Remove
  Programs entry, and a plain summary of everything that changed.
- The binaries remain **unsigned**, so SmartScreen still warns on the
  installer — an installer doesn't change that, and the release notes say so
  rather than implying otherwise.

## v1.26.0

- **What your subscription is actually worth.** Pulse has always known your
  API-equivalent spend; now it tells you what that's worth against what you
  pay. Set your monthly plan cost (inline on the new card, or `"planCost"` +
  optional `"planLabel"` in config) and the dashboard leads with the
  multiplier — *"14.2× your plan"* — plus the 30-day figure behind it and a
  six-month history with a break-even line. A month under 1× is stated
  neutrally, not as a failure: it just means the plan covered more than you
  drew on it. `payload.planValue`, POST `/api/plan/set`.
- **Cache savings, honestly netted.** Prompt caching is not free: reads cost
  10% of input, but *writes* cost 1.25× (5-minute) or 2× (1-hour). Pulse now
  reports what caching saved you **net of what the writes cost** — the true
  number, not the flattering one — with the gross saving and write premium
  broken out beside it. A write-heavy window reports a negative net rather
  than being clamped to zero. `period.cacheSavings`.
- **What fast mode costs you.** Following v1.25.0's fast-mode pricing, the
  by-model card now shows the figure that actually matters: how much the
  `/fast` premium cost *above standard rates* for the period. Hidden entirely
  when you haven't used fast mode. `period.speedSpend`.
- **`pulse --summary`** — a terminal readout with no browser: today / 7-day /
  30-day spend and tokens, live meter percentages with reset countdowns, your
  plan multiplier, and the top models by spend. Talks to a running server when
  there is one and computes locally when there isn't; respects `NO_COLOR`, and
  always exits 0 so it is safe in a prompt or a script.
- **`totals.bySource`** — all-time spend per source (live + archive), which is
  what the Pulse Strip's per-provider *All Time* tab needed.
- **Honesty fixes from the adversarial review** (10 confirmed; the arithmetic
  was verified correct by hand — every one of these was about a true number
  being *presented* misleadingly):
  - Cache and fast-mode figures are computed from live entries while the
    period's spend includes the sealed archive. On a mostly-archived window
    they could cover a sliver of the headline with nothing saying so (one
    repro: a `−$4.10` cache line under a **$5,055** total). They now state
    their coverage — *"covers $X of this period's $Y still in your logs"* —
    whenever it is materially below the total, and stay silent when it isn't.
  - The plan chart no longer scores the **current, partial** month against a
    full month's cost. It is marked partial, rendered distinctly, worded
    "so far", and can never be styled as failing to break even.
  - `planLabel` is stripped of control characters: a crafted label could
    inject raw ANSI into `pulse --summary` (a `\x1b[2J` clears your terminal)
    even under `NO_COLOR=1`, and was replayed into `~/.pulse/pulse.log`.
  - `planCost` is range-checked (0.01–1e6); a denormal produced an infinite
    multiplier that serialised to `null` and rendered as "—×" beside a
    confident dollar figure.
  - Cline/Roo entries carry their own recorded cost, so Pulse no longer
    re-prices them for cache savings — with an unresolvable model they fell to
    the `__default__` row and invented savings unrelated to the cost shown
    beside them.
  - Zero-priced models (`<synthetic>`, the free `glm-*-flash` rows) no longer
    pad the "off N cached read tokens" denominator with tokens that saved $0.
  - The plan card states it covers **all sources** (it is account-level and
    deliberately ignores the source filter), and the "you'd have paid $X more"
    line is gone — it was false for the providers a Claude subscription never
    covered.

## v1.25.0

- **Claude Opus 5 support** (released 2026-07-21). `claude-opus-5` prices at
  its list rate of **$5 / $25** per MTok. Without the row it fell through to
  `__default__` ($3/$15), so Opus 5 sessions were under-costed by 40% and
  logged an unknown-model warning on every start.
- **Fast mode is now priced.** Pulse has always *recorded* `usage.speed`
  (Claude Code's `/fast`) but billed everything at standard rates — so a fast
  Opus session read half its true cost. Fast requests on **Opus 5 and Opus
  4.8** now price at the published **$10 / $50** premium, with cache
  multipliers stacking on top of the fast rate as Anthropic documents. Opus
  4.7 rejects the flag and Opus 4.6 runs standard, so neither gets a fast
  row; `priceFor` takes the entry's own speed, so historical standard-speed
  entries are unaffected.

- **Pulse Strip — the taskbar experience is now built in.** A new optional
  Windows companion, `pulse-strip.exe` (4th release asset): the taskbar
  strip + popover from
  [openusage-windows](https://github.com/CheesyPoofs346/openusage-windows)
  (MIT, © 2026 Robin Ebers — thank you!), ported into this repo (`strip/`,
  C#/WinForms + WebView2) and fed entirely by **your local Pulse server**
  instead of the upstream Swift engine. What that buys:
  - **One source of truth.** Meters, pricing, budget and per-source spend
    come from `/api/summary` — the same numbers as the dashboard, including
    Gemini CLI / Cline / Roo / Continue, which the upstream engine doesn't
    fold in. No second credential reader, no separate pricing tables, no
    engine crashes.
  - **Synced values.** Opening the popover triggers a foreground fetch, so
    the meters match Claude Code's `/usage` panel within Pulse's cache;
    the strip's passive numbers refresh every 5 minutes without hammering
    Anthropic's shared usage endpoint.
  - **Pulse's look.** The popover is restyled with the dashboard's design
    tokens (dark panel/cards, purple accent, Pulse's meter green→amber→red,
    the dashboard's per-source donut palette). Dark-only. The pace ticks and
    "~N% left at reset" projections are gone.
  - **High-DPI correct from day one** — the upstream DPI bugs (bitmap
    Graphics inherit screen DPI while pixel constants don't; fixed-width
    popover window vs scaled WebView2 content) are fixed in the port.
  - **Single file.** The popover UI ships embedded in the exe (extracted to
    `~/.pulse/strip-web`); drop `pulse-strip.exe` next to `pulse.exe` (or
    `~/.pulse/bin/`) and flip **Pulse Strip** on in the Server panel.
    Config: `"strip": true` + optional `"stripPath"`; POST
    `/api/strip/enable|disable`; the statusline feed carries `stripEnabled`
    so a disabled strip exits itself. Stale-while-revalidate everywhere: a
    failed fetch never blanks the strip or the popover.
  - **Hardening from the adversarial review** (6 confirmed findings, all
    fixed): strip money is parsed with the invariant culture (a
    culture-sensitive parse read `$2,263.58` as **226358** on comma-decimal
    locales like de-DE/pt-BR, and failed outright on fr-FR); carried-forward
    meters are dropped once their reset time has passed (an expired window was
    otherwise chained through every refresh and across restarts, showing a dead
    percentage as "Resets in 1m" forever); the persisted payload is
    re-serialized through the JSON parser before it can reach a script string;
    the embedded UI re-extracts from a clean slate and survives one unwritable
    file; and `--shots` writes under `~/.pulse` like everything else.
  - **Note on windows:** the strip's per-provider *Last 7 Days* is the last 7
    calendar days (so it agrees with its own donut and rows), while the
    dashboard's *Past 7 days* tile is a rolling 168 hours. They can differ by
    up to a partial day; everything else matches the dashboard exactly.

## v1.24.0

- **The taskbar strip is retired — Pulse now launches the real OpenUsage
  instead.** Recreating OpenUsage's strip + popover in generated PowerShell
  (v1.22–v1.23.2) never reached the reliability of the original app, so that
  entire implementation is removed. In its place: an opt-in **OpenUsage
  companion** — enable it and Pulse starts
  [CheesyPoofs346/openusage-windows](https://github.com/CheesyPoofs346/openusage-windows)'s
  `OpenUsageTray.exe` together with the server (skipped when it's already
  running, so you never get doubles). Pulse only *launches* the app: it never
  downloads, installs, updates, or kills it — install it once from its
  GitHub releases, unzip anywhere. Config: `"openusage": true` + optional
  `"openusagePath"` (auto-detection probes a few conventional folders);
  dashboard: the new "OpenUsage launch" toggle in the Server panel
  (POST `/api/openusage/enable|disable`, `?path=` persists the location).
- The `trayStyle` config key, `?style=` on `/api/tray/enable`, and the
  `trayStyle` statusline field are gone with the strip. The notification-area
  **tray icon** (live 5h-% badge, mini-panel click) stays, now a plain
  on/off toggle. Old configs with `trayStyle` are ignored harmlessly; an old
  running strip exits on its own the next time it polls a server that no
  longer advertises it.

## v1.23.2

- **Strip: a real popover, styled like OpenUsage's.** Clicking the taskbar
  strip now opens a native card-style panel: **Total Spend** in its own
  rounded card with pill tabs (Today / 7 Days / 30 Days / All Time), a
  per-source spend **donut** with legend, then a card per provider —
  **Claude** and **Codex** each with their official meter bars ("% left",
  `~N% left at reset` projection, reset countdown), **Today / Last 7 Days /
  Last 30 Days** spend rows (7-day split computed from your daily history),
  and a 30-day **Usage Trend** bar chart. Dismissed by clicking away or
  Escape; "Open dashboard →" at the bottom. All WinForms + GDI, zero deps,
  DPI-scaled.
- **Popover polish from live 4K testing:** the click-vs-drag threshold now
  scales with DPI (clicks on a 150%-scaled taskbar no longer get eaten as
  micro-drags), tab labels can't be clipped by neighboring controls, and all
  money renders as `$1,234.56`-style fixed two-decimal (invariant culture —
  no locale surprises).
- **Fixed mojibake in the strip ("Codex Â· weekly").** Windows PowerShell 5.1
  decodes HTTP responses as Latin-1 when no charset is declared. The strip
  now fetches with a forced-UTF-8 client, and the server declares
  `charset=utf-8` on `/api/summary` and `/api/statusline` so any client
  decodes them correctly.
- **Hardening from the adversarial review** (5 finder lenses, 3 independent
  refuters per finding; 13 confirmed, all fixed):
  - The 9s usage↔spend flip (and 30s data refresh) no longer rebuilds the
    strip mid-interaction — rebuilding disposed the very label your mouse was
    captured on, killing drags (position never saved, strip snapped back) and
    silently swallowing clicks that spanned a tick.
  - The popover's summary fetch now has a 5s timeout (WebClient's
    DownloadString had a 100-second default and ran on the UI thread — a
    wedged server could freeze the whole strip).
  - Trend charts no longer clip today's bar at 100% display scaling
    (PowerShell's `[int]` rounds-to-nearest; 290/30 rounded up and pushed the
    last bar exactly off the panel).
  - The 7 Days donut is now a real per-source split over the same calendar
    days as the providers' "Last 7 Days" rows (it previously showed the
    rolling-168h `week.cost`, which disagreed with the rows by design).
  - Token counts scale B/M/K instead of always dividing by 1e9 (small
    accounts saw "0.00B tokens").
  - The Claude card's empty-meters message now tells the truth per
    `meters.status`: opt-in off, no login, expired token, or genuinely
    warming up/rate-limited — and stale retained meters are labeled.
  - Exit/handoff decisions made by the first poll (which runs before the
    message loop, where `Application::Exit()` is a no-op) are honored —
    no more ~30s zombie strip after a quick off-toggle, no doomed
    mutex-blocked sibling on a version handoff at startup.
  - The crash-relaunch loop only re-spawns when the strip actually ran
    (guards against an infinite spawn loop under Constrained Language Mode,
    where Add-Type/New-Object fail before a window ever exists).

## v1.23.1

- **Strip: stable at last — ported the technique from openusage-windows.**
  Two failed approaches taught us what that project already knew: parenting
  into the taskbar window doesn't work on Windows 11 (the XAML taskbar paints
  over legacy child windows — v1.23.0, reverted), and a normal topmost form
  keeps vanishing because WinForms' `TopMost` reassert **activates** the
  window, causing constant focus churn (v1.22, the "disappears occasionally"
  bug). The strip now uses openusage-windows' exact recipe: a floating pill
  in the taskbar band with **`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`** (it can
  never take focus — clicks work without stealing focus from your game, and
  it stays out of activation z-order battles), plus a 2-second
  **`SetWindowPos(HWND_TOPMOST, NOACTIVATE)`** keep-on-top that reasserts
  z-order without activating anything. The fullscreen-hide heuristic is gone
  — exclusive-fullscreen apps cover the overlay naturally, same as
  openusage. Credit: CheesyPoofs346/openusage-windows for the working
  StripForm design.
- **Strip: the transparent openusage look.** No more dark pill box — the
  background is fully transparent (color-keyed against the dark taskbar), so
  what you see is just the content drawn onto the taskbar: an
  Anthropic-orange dot with stacked **5h / wk "% left"** lines for Claude, an
  OpenAI-green dot with the Codex weekly, flipping to **today's spend** every
  9 seconds (their usage↔price roll). The strip sizes itself to its content
  and grows leftward from a persisted right-edge anchor, exactly like their
  `_anchorRight`.
- **Fresher meters when the tray is on:** the strip/icon is a
  permanently-visible gauge, so with the tray enabled the background
  account-meters trickle tightens from 15 minutes to 5 (the dashboard-driven
  cadence and 429 backoff behavior are unchanged). Without usage data — e.g.
  during a rate-limit backoff — the strip shows today's spend and picks the
  percentages up automatically once the meters recover.

## v1.23.0

- **The strip is now part of the taskbar, not an overlay.** v1.22's strip was
  an always-on-top window, so it floated over everything — including
  fullscreen games. It is now **parented into the taskbar itself**
  (`Shell_TrayWnd`): it hides when a fullscreen app hides the taskbar,
  follows auto-hide, and clips into the band like a native element. The
  script is DPI-aware (correct position and size on 4K / scaled monitors),
  survives Explorer restarts (the destroyed child window relaunches itself),
  and when taskbar parenting isn't possible it falls back to a floating pill
  that **hides itself while a fullscreen app is foreground** instead of
  drawing over it. Dragging inside the taskbar persists as a right-edge
  offset so your spot survives resolution changes.

## v1.22.1

- **Taskbar-strip polish** from a live debugging session: the first run no
  longer emits a (harmless) missing-position-file error, and the strip
  reasserts always-on-top on every data tick so an Explorer restart — which
  rebuilds the taskbar above existing topmost windows — can't leave the pill
  hidden behind it.

## v1.22.0

- **Taskbar strip — the openusage-windows look.** A new tray style: instead of
  a notification-area icon, Pulse draws a slim, always-on-top **pill right on
  your taskbar** that rotates through your numbers every few seconds —
  *Claude 5h 85% left* → *Claude wk 17% left* → *Codex wk 37% left* →
  *$99.61 today* — with a status dot colored by how hot each window is
  (green → amber → red). **Drag it** anywhere along the taskbar (position
  remembered); **click it** to pop the mini overview open as an app window
  anchored above it; right-click for dashboard / refresh / stop. Switch
  styles from the Server panel — the tray button now cycles
  **off → icon → strip** — or set `{"trayStyle": "strip"}`. A running tray
  hands off to the new style within ~30 seconds (same relaunch mechanism as
  version updates), and settings changes now reach the tray immediately (the
  statusline feed no longer serves a stale memo after a config write).

## v1.21.0

- **Tray icon, now actually visible and useful.** Three fixes from real-world
  feedback ("I don't see it in the Windows tray"):
  - **One-click enable** — a **Tray icon: off/on** toggle in the Server panel
    (Windows only, `POST /api/tray/enable|disable`); no terminal or config
    editing. Turning it off makes the running tray exit by itself within ~30s.
    Note: Windows hides NEW tray icons behind the `^` overflow chevron — drag
    the Pulse icon onto the taskbar once to pin it (apps cannot self-pin).
  - **Live badge on the icon** — the Claude 5-hour used-% is painted onto the
    icon itself (green → amber ≥60% → red ≥85%, `!` at 100%), so the number is
    on your taskbar without hovering. GDI icon handles are destroyed on every
    repaint (no handle leak at the 30s cadence), and the badge falls back to
    the app icon when meters are off.
  - **Left-click opens a real panel** — the mini overview now opens as a
    chromeless Edge app window (380×800) instead of a browser tab, falling
    back to the default browser when Edge is absent. First tooltip/badge paint
    happens immediately, not 30 seconds in.

## v1.20.1

- **Long lists collapse:** the By model / By source / By project bars now show
  their **top 8** with a *"show all N ▾"* expander (and *"show less ▴"* to
  fold back). With v1.20.0's content-sized cards, a 17-project list towered
  next to a 3-row By-effort card and left the page lopsided with empty space —
  now the columns stay balanced regardless of how many projects or models you
  have, and the long tail is one click away.

## v1.20.0

- **Mini overview v2:** the `#mini` panel grew into a full at-a-glance
  overview. A **Total Spend** card with Today / Yesterday / 30-Days tabs, a
  per-source **donut** (same colors as the dashboard) with a dollar legend,
  and Today / Yesterday / Last-30-Days rows with token counts. Meter bars now
  carry a **"~N% left at reset"** projection — a straight-line extrapolation
  of your recent burn rate (sampled from the account-meter refreshes Pulse
  already makes; needs ~10 minutes of observation before it appears, clears
  itself when a window rolls over, and never invents a trend from a flat
  line).
- **Windows tray icon (opt-in):** run `pulse --tray` (or set
  `{"tray": true}`) and Pulse lives in the notification area — tooltip with
  today's spend and 5h/weekly percentages (refreshed from the local
  statusline feed; the tray never talks to any provider), left-click opens
  the mini overview, right-click offers Open dashboard / Open mini / Stop
  Pulse / Exit tray. Hand-rolled with zero dependencies: Pulse writes a
  PowerShell script to `~/.pulse` and spawns it detached; it is
  single-instance per port and exits by itself when the server stops.
- **~40% less memory.** Three changes cut the server's footprint (measured
  205 MB → 128 MB on a 50k-entry synthetic history): repeated strings
  (model / source / project / session ids) are interned so each distinct
  value is stored once; two per-entry id strings that were only ever used to
  build the dedup key are no longer retained; and unfiltered summary builds
  are memoized for 2.5 s, so the dashboard poll, Discord tick, and status
  line stop rebuilding identical payloads back-to-back (config changes bust
  the memo instantly). The Server panel now shows live **memory** (RSS +
  heap) so you can see it.

## v1.19.0

- **Mini side overview:** a compact, always-glanceable panel at
  `localhost:4747/#mini` — stacked provider cards showing your official
  **Claude** and **Codex** windows as **"% left"** bars with true reset
  countdowns, plus today / last-30-days spend and a 30-day trend strip.
  Designed for a narrow docked browser window: click the new **◧ mini**
  button in the dashboard header to pop it open at side-panel size, or use
  your browser's "install as app" for a chromeless panel that lives on the
  edge of your screen. Same data, same 10-second refresh, no new endpoints,
  lite-graphics safe. (Claude meters appear when account meters are enabled;
  Codex windows come free from the local rollout snapshots.)

## v1.18.0

- **Roo Code as a source (zero setup):** Pulse now ingests **Roo Code** — the
  widely-used Cline fork — straight from its VS Code task history
  (`globalStorage/rooveterinaryinc.roo-cline` or `….roo-code`, across Code /
  Insiders / VSCodium / Cursor / Windsurf and remote installs; `ROO_DIR`
  override for testing). Like Cline, Roo records its **own per-request cost**,
  which Pulse trusts verbatim. The model column uses the request's own
  `modelId` when Roo recorded one; otherwise it falls back to the task
  metadata timeline, or a coarse `unknown` label (Roo keeps precise model
  state in a SQLite DB, which Pulse deliberately doesn't read — zero-dep
  rule). Roo usage is excluded from the Claude 5-hour block like every other
  agent source, even when it ran a Claude model.
- **Spend-anomaly alert (opt-in):** set `{"anomalyAlerts": true}` in
  `~/.pulse/config.json` and Pulse flags a day whose spend blows past your own
  baseline — *"today $62.40 — 3.1× your recent daily average ($20.10)"* — at
  the top of the alerts banner, with the same one-click desktop notification
  as the limit alerts (fired once per day). The baseline is the average of
  your **active** days (spend > 0) in the trailing 30, so quiet weekends
  don't skew it; it needs at least 5 active days of history and at least $5
  of spend today before it will ever fire, and the trigger ratio is tunable
  via `anomalyMultiplier` (default 3, floor 1.5). Respects the master
  `"alerts": false` switch.

## v1.17.0

- **Export your data — CSV and JSON:** a new **⇩ export** menu next to the
  period selector downloads the selected window as CSV — daily spend (with a
  cost column per source), by model, by source, by project, or the
  recent-sessions table — or the entire summary payload as JSON. Downloads
  respect the active source filter and period, so a file always matches exactly
  what's on screen. CSVs are RFC-4180 quoted with a UTF-8 BOM (Excel-friendly);
  the `GET /api/export` route sits behind the same DNS-rebinding guard as every
  other read, and nothing leaves the machine — it's your browser downloading
  from your own loopback server.
- **Budget: "on pace for ~$X":** the budget card now projects your month-end
  spend from the fraction of the month elapsed — e.g. *$30 of $100 · on pace
  for ~$47* — colouring the pace amber as it approaches your target and red
  when you're projected to blow through it, so an overrun warns you weeks
  before it happens. Month budgets only (a rolling 7-day window has no fixed
  end to project to); suppressed in the first hours of a new month where the
  math would be meaningless noise.

## v1.16.1

- **Gemini pricing guard — a tier suffix can never silently mis-price.** The
  Google table matched by longest prefix alone, so a lite-tier model id with no
  row of its own (e.g. a future `gemini-3.5-flash-lite`) would have priced
  **silently at the parent flash rate** — roughly 6× a lite rate — with no
  warning, because a prefix match suppressed the unknown-model log. Prefix
  fallback is now allowed only for snapshot-style suffixes —
  `-preview`/`-latest`/`-exp`/`-thinking`, each optionally followed by one
  date/build stamp, or a bare stamp like `-001` — the same rule the OpenAI
  table already applies to `-mini`/`-pro`. Any other remainder (a tier like
  `-lite`/`-8b`, a modality like `-image` or `-preview-tts`) falls through to
  default pricing **with** the unknown-model warning, so a gap in the table is
  always visible, never silent. The table itself was verified complete against
  Google's July-2026 lineup — no currently-shipping model was affected.
- **Pricing locked with tests:** the pricing suite now asserts the full Gemini
  table at exact list rates (plus the dated-variant fallback and the new
  guard), the Claude cache-write/read multipliers at exact rates
  (×1.25 / ×2.0 / ×0.10), and both sides of Sonnet 5's introductory-price date
  boundary (2/10 through 2026-08-31, 3/15 after — keyed on each entry's own
  date, asserted via pinned calendar months so the suite stays valid whenever
  it runs).

## v1.16.0

- **Friendlier account connect (no terminal required):** when account meters are
  on but no Claude Code login is found, the meters card now shows a clear
  **"Connect your Claude account"** panel — log in from *any* Claude Code surface
  (the desktop app, an IDE extension, or `claude` in a terminal) and hit
  **Recheck now** to have Pulse pick up the login on the spot, no restart. Pulse
  still only ever *reads* the token (read-only, never sees your password, never
  writes credentials) — there's no OAuth or credential handling in Pulse itself.
  New endpoint `POST /api/meters/recheck` drives the button.
- **Discord presence reconnects fast after a restart:** a Pulse restart while
  Discord is already running could briefly show "discord-not-found" and then
  take up to 30s to recover (a startup race on the IPC pipe). Pulse now
  re-sweeps quickly (~4s) for the first few misses before backing off, so it
  reconnects in seconds; it also tries both Windows pipe forms (`\\.\pipe\` and
  `\\?\pipe\`), guards against a bad-path throw, and the not-found message now
  notes the common fix (run Discord and Pulse at the same privilege level).

## v1.15.1

Hardening pass (adversarial review of the recent features):

- **Fix: a corrupt Cline log could 500 the whole dashboard.** Cline read its
  timestamp as a raw number, so an out-of-range epoch from a hand-edited/corrupt
  `ui_messages.json` slipped through and made the activity heatmap throw
  (`new Date(bad).getDay()` → NaN index), returning HTTP 500 for every request.
  Now the timestamp is range-checked at parse time, and the heatmap skips any
  out-of-range entry defensively — a corrupt file in a read-only dir can never
  take down the dashboard.
- **Comparison baseline is now exact.** The period-delta's "previous window" is
  computed through the same code path as a period's own cost, so the two figures
  always use an identical live/archive merge (a month's previous window simply
  references the prior month's already-computed total).
- **Discord timer anchor sanity-bounded.** A corrupt persisted anchor that's
  absurdly old (or zero) is now rejected, so the elapsed timer can't show a
  nonsense multi-year age.

## v1.15.0

- **Budget goals:** set a monthly or weekly spend target and watch a progress
  bar fill toward it, right at the top of the dashboard. It colours ok → amber
  (≥80%) → red (over), shows what's left (or how far over) and when it resets,
  and you set/change/clear it inline — no config file editing. Stored as
  `budget` + `budgetPeriod` in `~/.pulse/config.json`; month = calendar month
  (resets on the 1st), week = trailing 7 days.
- **Period-over-period comparison:** the spend header now shows how the selected
  window compares to the one before it — e.g. **▲ 211% vs prev 30 days** (or vs
  the previous calendar month). Hidden when there's no prior data to compare
  against, so your first period doesn't show a meaningless jump.
- **Cleaner bars:** the by-model / by-source bar tracks are now fully
  transparent — a shorter (lower-spend) bar simply looks shorter, with no faint
  trailing trough.

## v1.14.0

- **More agents, no setup:** Pulse now ingests three more coding agents straight
  from their own on-disk logs — nothing for you to export or configure. Each
  shows up as its own **source** (in the source filter, by-source/by-model
  breakdowns, and totals), and only when its logs are actually on the machine:
  - **Gemini CLI** — reads `~/.gemini/tmp/*/chats/session-*.jsonl`; per-turn
    model + tokens, priced at Google Gemini API list rates (new pricing table:
    Gemini 3 Pro/Flash, 3.5 Flash, 3.1 Pro/Flash-Lite, 2.5 Pro/Flash/Flash-Lite).
  - **Continue** — reads `~/.continue/dev_data/*/tokensGenerated.jsonl`. These
    are Continue's **own local estimates**, not provider billing, so the source
    is badged **est** and priced from the model. (`CONTINUE_GLOBAL_DIR` honored.)
  - **Cline** — reads the VS Code extension's task history
    (`globalStorage/saoudrizwan.claude-dev/tasks/*/ui_messages.json`), across
    Code / Insiders / VSCodium / Cursor / Windsurf and remote installs. Uses
    Cline's **own recorded per-request cost**; model from its task metadata.
  - Overrides for testing/relocation: `GEMINI_DIR`/`GEMINI_CLI_HOME`,
    `CONTINUE_DIR`/`CONTINUE_GLOBAL_DIR`, `CLINE_DIR`.
- Everything stays local and read-only — these logs are only ever read, never
  written.
- The **Claude 5-hour block** counts only Claude Code usage — the newly-ingested
  agents (and a Cline/Continue turn that happens to run a Claude model) don't
  touch that subscription window, so they're excluded from the block and its
  "vs heaviest block" comparison. The `est` badge on estimated sources also
  survives log pruning (it persists once the source is only in the archive).

## v1.13.3

- **Discord presence timer no longer resets on update:** the elapsed-time
  counter on your Discord activity ("Pulse — for 3h") was anchored to the
  process start, so every self-update relaunch reset it to 0s. The anchor is now
  persisted to `~/.pulse` and reused across the relaunch, so the timer keeps
  counting through an update. It also survives a quick manual restart (within a
  10-minute grace window); a cold start after a long gap still begins fresh, so
  the counter never shows a misleading multi-day age.

## v1.13.2

- **Reverted to per-model bar colors** — the by-model bars are distinctly
  colored per model again (the provider-family coloring from v1.13.1 is undone).
- **Softened the empty track** — the unfilled part of a bar's track was a fairly
  prominent light rectangle, so a lower-spend row (e.g. a model at 75% of the
  top spender) looked like a bar followed by "extra space". The track trough is
  now very faint, so a shorter bar simply reads as a shorter bar. Bar length
  still encodes spend.

## v1.13.1

- **By-model bars are colored by provider now:** the bar fill for each model
  uses its provider-family color (matching the logo on the row) — so every
  Claude model shares one color, every OpenAI model another, and so on. Before,
  bars used an arbitrary per-model palette, which put two different colors on
  two Claude models and read as a random rainbow. Bar length still encodes
  spend; by-source bars are unchanged (their colors match the source filter).

## v1.13.0

- **Community reach on the dashboard:** a small header pill shows how far Pulse
  has spread — total release downloads and GitHub stars — pulled from GitHub's
  **public** API. This is the privacy-preserving version of a "who's using Pulse
  now" counter: **nothing about you is sent**, there's no backend and no
  phone-home. It rides the *same* network call and opt-out as the update check
  (`--no-update-check` / `{"updateCheck": false}` turns it off too) and is
  cached for hours, so it never approaches GitHub's rate limit.
- **By-model / by-source bars now say what they measure:** a caption — *"bar
  length = spend · numbers show $ · tokens"* — makes explicit that the bar
  encodes **spend**, not tokens. Previously a low-token but costly model (or the
  reverse) could look mis-sized next to its own numbers; the bars were always
  correct (sorted and sized by cost), this just removes the ambiguity.

## v1.12.2

- **Limit alerts drop maxed-out windows:** a window that's already at 100% is a
  limit you've *hit*, not one you're *approaching* — so it no longer appears in
  the alerts banner (and stops firing "approaching" desktop notifications). This
  keeps a reached limit from sitting stacked next to windows that are genuinely
  creeping up. The window still shows, at 100%, in the Account-limits gauges;
  it's only removed from the warning banner. (Supersedes v1.12.1's "Limit
  reached" wording, which is no longer reachable.)

## v1.12.1

- **Limit-alerts wording at 100%:** when the most-urgent window is maxed out the
  banner now reads **"Limit reached —"** instead of "Approaching a limit —"
  (you're not *approaching* a limit you've already hit). The headline follows
  the worst window shown, so it stays consistent with the percentages listed.

## v1.12.0

- **Limit alerts:** Pulse now flags every usage window that crosses a warning
  threshold — Claude account meters (5-hour, weekly, model-scoped weekly like
  Opus/Fable) *and* Codex rate-limit snapshots — in an amber banner at the top
  of the dashboard, most-urgent first, each labelled with its provider and reset
  time. Because the Claude meters are account-wide, this covers all your
  surfaces (Claude Code, claude.ai, Cowork, every device), not just this
  machine. Optional **desktop notifications**: click *Enable desktop alerts*
  once and Pulse fires a browser notification when a new window crosses a
  threshold (de-duplicated per threshold+reset, so you're not re-pinged for the
  same event). Thresholds default to 80% and 95% and are configurable via
  `alertThresholds` in `~/.pulse/config.json`; set `"alerts": false` to turn the
  whole feature off.
- **"When you work" activity heatmap:** a 7×24 grid (day-of-week × hour, your
  local time) shaded by spend, so you can see at a glance when your usage
  actually happens. Hover any cell for its exact cost, tokens, and message
  count. Live data only (the historical archive keeps no per-hour detail); the
  panel hides itself until there's something to show.

## v1.11.2

- **Meters stop background-polling the usage endpoint (fewer HTTP 429s):** the
  account-meters refresh used to fire from *any* summary build — including the
  status line (invoked constantly by Claude Code) and the Discord tick — so
  Pulse hit Anthropic's shared, rate-limited `/usage` endpoint every ~2 minutes
  around the clock even with the dashboard closed. Now the dashboard drives the
  refresh at the normal cadence while background consumers only **trickle** it
  (at most every 15 minutes), cutting Pulse's background footprint on that
  endpoint by ~7×. The same trickle applies to the Codex token-usage call
  (chatgpt.com). Meters still refresh promptly whenever the dashboard is open;
  the status line shows the last-known figures between dashboard views.

## v1.11.1

- **Zhipu / Z.ai GLM support:** GLM is commonly driven *through* Claude Code via
  Z.ai's Anthropic-compatible endpoint, so `glm-*` model ids already land in the
  `~/.claude` logs Pulse reads. Pulse now recognizes them — a Z.ai hexagon mark
  and "Z.ai GLM" label in the By-model list and Recent sessions — and prices
  them at Z.ai list rates (GLM-5/5.1/5.2, GLM-4.7/4.6/4.5 and the -air/-airx/-x/
  -flash/-v variants), so GLM usage stops falling back to default pricing.
  Longest-prefix matching keeps the variants distinct (`glm-4.5-air` ≠
  `glm-4.5` ≠ `glm-4.5-x`).

## v1.11.0

- **Model-family recognition — provider logos on every model:** each model now
  shows a small provider mark (Anthropic, OpenAI, Google, DeepSeek, Meta, xAI,
  Qwen, Mistral, Cohere, plus a generic fallback) in the **By model** list and
  the **Recent sessions** table, colored and labeled by family. Marks are simple
  original glyphs in brand colors — no heavyweight assets — and a family only
  ever appears when one of its models is actually in your logs. The classifier
  is unit-tested (`test/model-families.test.sh`).
  - Note: this recognizes any model that reaches Pulse. Seeing usage from other
    agent CLIs (Gemini CLI, Cursor, Aider, …) still requires ingesting their own
    logs — a separate, per-tool step.

## v1.10.1

- **Discord logo follows what you're using:** the large presence image now
  switches to Claude's logo while you're actively using Claude Code, Codex's
  while you're on Codex, and the Pulse logo when idle (no activity in the last
  15 minutes). Upload art keyed `claude` / `codex` / `pulse` under your Discord
  app's Rich Presence assets (overridable via `discordClaudeImage` /
  `discordCodexImage` / `discordLargeImage`); a missing key just shows no image.
  The summary payload gains `activeProvider` (`claude` | `codex` | null).

## v1.10.0

- **Spend by effort and by project:** the spend section gains two breakdowns
  that re-scope with the selected window. **By effort** groups your spend by the
  reasoning-effort level in force — `low → max`, `ultracode`, or `default` when
  none was set — with bars colored to match the effort chips, so you can finally
  see what ultracode actually costs versus plain runs. **By project** groups by
  working directory (folder name shown, full path on hover), top 30 by cost with
  the long tail folded into “(other)”. Both are computed from sessions still in
  your logs (the long-window archive keeps day/model totals, not per-entry
  effort or project) and each carries a `liveCost` so the coverage is honest.

## v1.9.0

- **Status line for Claude Code:** a compact line via `pulse --statusline` —
  `◉ Opus · ctx 25% · today $4.20 · 5h $1.10 2h24m · wk 41%`. Model and
  context come from Claude Code's own status-line payload; today's cross-tool
  spend, the current 5-hour block, and the official meter percentages come
  from the running Pulse server over loopback. Because the server is the
  single throttled poller, the line reflects **all** your usage (cli +
  desktop + Codex) and never calls a provider endpoint itself — so it can't
  add to the rate-limit pressure a naive per-render `/usage` call would. Runs
  in a few ms (the feed is memoized), respects `NO_COLOR`, and is fail-open:
  with Pulse stopped it still shows model + context, and it always exits
  cleanly so a status-line error can never blank the row. `pulse
  --statusline-setup` prints the settings.json snippet to paste (Pulse never
  writes under `~/.claude`).

## v1.8.0

- **Durable history — long windows survive log pruning:** Claude Code deletes
  transcripts after ~30 days (`cleanupPeriodDays`), which used to blank the
  90/180-day views and understate all-time totals for older data. Pulse now
  archives each sealed (fully past) day's totals — cost/tokens/messages per
  day, source and model — to `~/.pulse/history` (one small JSON file per
  month), and merges them back into the spend chart, by-model/by-source
  rollups, month entries, and all-time totals. Writes only to `~/.pulse`;
  sources stay strictly read-only. On by default — disable with
  `{"history": false}`; the Server panel shows how many days are archived.
- **Merge is per (day, source, model) cell.** Because `~/.claude` and
  `~/.codex` prune independently (and Claude prunes per session file), a single
  past day can go *partial* in the live logs while the archive still holds the
  pruned parts. Pulse keeps, for every cell, the more-complete of the live and
  archived observation — so a day is never undercounted, a re-seal never
  shrinks an already-archived day, and nothing double-counts. Month files are
  written atomically (temp + rename) so a crash can't corrupt them. Hardened
  after an adversarial review that caught a partial-prune undercount; the
  recovery, non-shrinking re-seal, dedup, and disable cases are covered by
  `test/history.test.sh`.

## v1.7.3

- **Cleaner presence:** removed the 5-hour/weekly meter line from the Discord
  activity — it's now a single rotating line (Today / Past 7 days / All-time
  tokens + spend), nothing else.

## v1.7.2

- **Rotating presence pages:** instead of cramming every number into two
  lines, the Discord activity now alternates — "Today: 80.0M tokens · $136" →
  "Past 7 days: …" → "All-time: …" — flipping every 45 s (configurable
  15–300 s via `discordRotateSecs`). Elapsed time stays continuous across
  pages. With account meters on, the second line carries the live windows
  ("Claude 5h 38% · wk 67% · Codex wk 71%"); session count is gone.

## v1.7.1

- **Discord presence now works out of the box:** Pulse ships with the official
  Pulse Discord application ID built in, so enabling Rich Presence is a single
  click in the Server panel — no registration, no config. (Application IDs are
  public identifiers; every rich-presence tool ships one.) Your own app can
  still be used instead via `discordClientId` in `~/.pulse/config.json`.

## v1.7.0

- **Discord Rich Presence (opt-in):** show your usage as a Discord activity —
  "Today 1.2M tokens · $4.20" / "All-time 812M tokens · $904 · 61 sessions",
  live window meters in the hover text, elapsed time, and a "Get Pulse"
  button. Pulse speaks the Discord desktop client's local IPC socket directly
  (named pipe on Windows, Unix socket elsewhere — snap/flatpak paths
  included): no SDK, zero new dependencies, and no network traffic from Pulse.
  Setup: create a free Discord application, drop its ID in
  `~/.pulse/config.json` (`discordClientId`), and flip **Discord presence**
  in the Server panel. Off by default — presence is visible to anyone who can
  see your profile, so it's a deliberate choice. Updates at most every 15 s
  and only when the numbers change; reconnects automatically when Discord
  restarts; disabling clears the activity instantly.

## v1.6.1

- **Effort chips from the interactive `/effort` picker:** typing bare
  `/effort` (the default in the desktop app) opens a level picker, and the
  transcript's command record then carries **no arguments** — so Pulse saw
  nothing and the session showed a "–" where the effort chip belonged. The
  chosen level does appear in the CLI's confirmation echo ("Set effort level
  to high (this session only)…"), which Pulse now parses: picker selections,
  "Kept effort level as …", and "… set to auto" (clears the chip) all count.
  Retroactive — existing sessions gain their chips on the next refresh.
  Only CLI-written stdout is matched, anchored, so quoting those words in a
  prompt can't forge a chip.

## v1.6.0

- **Real account-wide token counts for Codex (opt-in):** the Account-limits
  card now shows your ChatGPT account's true token usage — today, past 7 days,
  lifetime, plus a 30-day daily mini-chart — fetched from the same endpoint
  that powers Codex's own usage chart. This covers every device, not just
  this machine's logs. Uses the ChatGPT login Codex already stores in
  `~/.codex/auth.json` (read-only, never logged, sent only to chatgpt.com),
  behind the same Account-meters switch as the Claude meters, polled once
  per 10 minutes with 429 backoff and expired-login handling. Consent stays
  explicit: the dashboard toggle enables both providers going forward, but a
  pre-existing meters opt-in (which named only api.anthropic.com) does NOT
  silently start the ChatGPT call — re-toggle once to add it.
- **Hardening (from an adversarial review of this feature):** a corrupted
  `~/.codex/auth.json` with header-invalid characters can no longer 500 the
  dashboard or wedge the fetch guard (sync throws inside fetches now route
  to the normal error path — this also hardens every other outbound call);
  malformed daily-bucket dates are dropped instead of polluting the 7/30-day
  sums; a brand-new account's empty stats read as "0 tokens", not an error;
  disabling meters mid-fetch can't resurrect cleared state.
- **Why there's no Claude equivalent:** Anthropic's usage API reports only
  utilization percentages — no token counts exist for individual accounts
  (verified against the endpoint schema; the token-denominated Admin API is
  organizations-only). The card says so honestly.

## v1.5.3

- **Pricing for the current Codex lineup:** added exact rows for
  `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.5-pro`, `gpt-5.4`,
  `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5.4-pro` and `gpt-5.3-codex` at
  OpenAI's July-2026 list prices, so these models stop falling back to
  default pricing (and stop warning in the server log). `codex-auto-review`
  — Codex's sandbox auto-reviewer, which runs GPT-5.4 — is priced at
  gpt-5.4 rates. Corrected the stale `gpt-5.6-sol` row ($1.25/$10 →
  $5/$30 per MTok); spend for Sol usage will read higher and more accurate
  after updating.

## v1.5.2

- **Per-model weekly meters (Fable & friends):** newer accounts report
  model-scoped weekly windows — the "Weekly · Fable" row in Claude Code's
  `/usage` panel — in a `limits[]` array instead of dedicated `seven_day_*`
  keys, so Pulse never showed them. The Account-limits card now renders every
  model-scoped weekly window the API emits ("Claude · weekly · Fable", …),
  deduplicated against the legacy keys, ordered 5-hour → overall weekly →
  scoped windows.

## v1.5.1

- **Codex meters no longer vanish at 100%:** when a window hits its limit,
  Codex can write a rate-limit snapshot without any `used_percent` fields;
  that newer-but-empty snapshot used to displace the last good one and the
  Codex rows disappeared from the Account-limits card right when they
  mattered most. Snapshots now only win if at least one window actually
  carries a parseable percentage.
- **Provider labels on every meter row:** with both providers on one card,
  rows now say whose limit they are — "Claude · 5-hour session",
  "Claude · weekly (all models)", "Codex · session (5h)", "Codex · weekly" —
  so a pinned Codex bar can't be mistaken for a Claude one (or vice versa).

## v1.5.0

- **The 5h-block tile syncs to Anthropic's official clock:** when account
  meters are enabled and report a live five-hour reset, the Current-5h-block
  window becomes [official reset − 5h → official reset] — the exact timer
  from /usage, covering usage on every device — with this machine's Claude
  cost/tokens scoped to that true window. A green "official" badge and a
  "synced to Anthropic's clock" footer mark the provenance; with meters off
  (or a stale reset) the tile falls back to the log-based reconstruction,
  labeled "reconstructed". The official reset keeps working during
  rate-limit backoffs — it's an absolute timestamp, not a countdown.

## v1.4.4

- **Account meters survive rate limiting (HTTP 429):** the card keeps showing
  your last good numbers with an honest age note ("showing numbers from 4m
  ago") instead of replacing them with an error. Pulse now honors the API's
  Retry-After header and otherwise backs off exponentially (10m doubling to
  1h) instead of retrying every minute; base polling relaxes to once per two
  minutes. Rate-limiting renders as a quiet note, not an alarm — and hints
  that something else on the machine (e.g. a statusline script) may be
  hammering the shared usage endpoint if it persists.

## v1.4.3

- **macOS account meters:** Claude Code stores its login in the macOS Keychain
  rather than a file — Pulse now reads it there too (via `/usr/bin/security`,
  asynchronously so a Keychain permission dialog can never block the server;
  results cached 5 minutes so the dialog never nags). Approve with "Always
  Allow" once and the Claude meters work on Macs out of the gate.
- **Codex-only machines:** the "no Claude Code login" state now renders as a
  neutral note with platform-appropriate guidance instead of an alarming
  macOS-flavored warning on every OS.

## v1.4.2

- **Effort chips redesigned — every level unique:** one heat ramp across both
  providers (minimal · dashed → low · teal → medium · blue → high · violet →
  xhigh · amber → max · red) plus two signature gradients: Claude's ultracode
  keeps its warm violet→pink→amber ULTRA, and Codex's ultra gets an equally
  premium cool green→blue→violet ULTRA. The fast chip moves to its own cyan.
  Sort order now covers minimal and ultra.

## v1.4.1

- **Lite graphics mode — fixes heavy CPU use without hardware acceleration:**
  the glassmorphism `backdrop-filter` blur re-renders on the CPU on every
  repaint when the browser has no GPU compositing, which could peg a core and
  lag other windows (worst around the chart, which repaints constantly).
  Pulse now detects software rendering (SwiftShader/llvmpipe via the WebGL
  renderer string) and switches to a solid-surface look automatically: no
  blur, no entrance/hover animations, counters jump instead of tweening, and
  the header pulse/grain effects are disabled. Override any time with the
  **Graphics: auto/lite/rich** button in the Server panel (persisted).
  Number tweens also pause in background tabs now.

## v1.4.0

- **Official Codex meters (automatic):** the Account-limits card now also shows
  your ChatGPT plan's Codex allowance — session and weekly windows with true
  reset countdowns — parsed from the rate-limit snapshots Codex already writes
  into its local rollout logs on every turn. No login, no network call, nothing
  leaves the machine. Rows are labeled with snapshot freshness ("as of Xm ago");
  a window that rolled over since the last turn shows as stale instead of a
  stale percentage. Handles both absolute (ISO / epoch-seconds) and legacy
  relative reset formats.

## v1.3.1

- **Account meters no longer trust the local expiry stamp:** Pulse attempts the
  usage call regardless of the token file's `expiresAt` (odd units, clock skew
  or out-of-band refreshes must never brick the card) and reports "expired"
  only on a real 401/403 — with guidance to start a Claude Code **CLI** session
  (`claude` in a terminal), since the desktop app keeps its own login and may
  not refresh `~/.claude/.credentials.json`. Seconds-unit expiry stamps are
  now normalized too.

## v1.3.0

- **Official account meters (opt-in):** a new card shows Anthropic's own
  account-wide usage — 5-hour and weekly utilization with TRUE reset
  countdowns — via the same endpoint as Claude Code's `/usage`. Because
  Pro/Max limits are unified, the bars include claude.ai chats, browser-only
  cloud sessions, and other devices that local logs can never show. Off by
  default; toggle in the Server panel. The Claude OAuth token is read
  read-only, never logged, and sent only to api.anthropic.com (at most once
  a minute while the dashboard is open). Expired logins degrade to a
  re-login hint — Pulse never writes credentials.

## v1.2.2

- **Longer rolling windows:** the period dropdown now offers **Last 90 days**
  and **Last 180 days** alongside Last 30 — the whole spend section (chart,
  totals, by-model, by-source) re-scopes to the longer window. Chart axis
  labels and bar spacing adapt to the density. Reminder: Claude Code prunes
  transcripts after ~30 days by default — raise `cleanupPeriodDays` to keep
  long windows fully populated.

## v1.2.1

- **Source filter:** chips above the dashboard scope EVERYTHING (spend, models,
  sessions, block, burn rate) to any combination of sources — e.g. only
  `claude-desktop`, or `cli` + `claude-desktop` for Claude-only. Multi-select,
  persisted locally, colors stay stable.
- **Chart tooltip fix:** the spend-chart hover tooltip was positioned with
  viewport coordinates under a CSS-transformed ancestor, landing far from the
  cursor. Now positioned container-relative — verified with a real-browser
  hover test.
- **No more `gpt-unknown`:** Codex usage recorded before the turn context is
  buffered and back-attributed to the right model (and re-priced) once known.

## v1.2.0

- **macOS binary:** releases now include `pulse-macos` (Apple Silicon), and the
  self-updater fetches the right asset per platform. Paths resolve per-user at
  runtime on every OS (`~/.claude` / `CLAUDE_CONFIG_DIR`, `~/.codex` / `CODEX_HOME`).
- **OpenAI Codex support:** Pulse now ingests Codex CLI session logs
  (`~/.codex/sessions`, override with `CODEX_DIR`) automatically — `gpt-*` model
  rows, a `codex` source, session titles, per-turn reasoning-effort chips, and
  costs at OpenAI list prices with the cached-input discount. Rollout parsing
  was validated against real files written by codex 0.144.3, replay-safe
  deduplication included. The Current-5h-block tile remains Claude-only (Codex
  has separate limit windows). ChatGPT web/mobile writes no local logs and is
  out of scope.

## v1.1.2

- **Docs:** professionalized README — logo, badges, demo screenshots (generated from
  synthetic data, no real usage), feature list, API/layout tables; added this changelog.
- **Current 5h block:** added an ⓘ explainer on the tile — the countdown is
  reconstructed from this machine's logs; usage on other surfaces (claude.ai, mobile,
  another computer) anchors Claude's *real* window, which can therefore reset earlier
  than shown. Claude Code does not persist the true reset time anywhere readable.

## v1.1.1

- **Easy start/stop:** Stop button in the dashboard header (confirm-on-second-click)
  with a dedicated "Pulse is stopped" page; `--stop` flag stops the running instance
  from any terminal or shortcut; `--install-shortcuts` (Windows) creates
  **"Pulse"** / **"Pulse — Stop"** Desktop buttons.

## v1.1.0

- **Background mode (Windows):** double-clicking `pulse.exe` no longer leaves a
  console window; a hidden process serves the dashboard and logs to `~/.pulse/pulse.log`.
  Double-clicking a newer exe over a running older one replaces it automatically.
  `--no-daemon` opts out.
- **Server panel in the dashboard:** version, uptime, mode, live server-log tail,
  Stop button, and update controls.
- **Self-update:** GitHub release check (the only network call Pulse makes;
  `--no-update-check` disables) with one-click install — sha256-verified download,
  atomic executable swap with rollback, automatic relaunch.
- **Hardening from an adversarial review (18 confirmed findings):** fail-closed
  update verification, DNS-rebinding guards on all API routes, double-callback crash
  fix, log-stream error handling and live rotation, correct handling of pre-1.1.0
  instances during takeover, no silent downgrades, and more.

## v1.0.3

- **Effort chips with zero setup:** `/effort <level>` commands are parsed straight
  from session transcripts — retroactive, every model, no hook required. Mid-session
  changes apply from that point on; switching turns the previous state off.

## v1.0.2

- **Effort logging for all models:** the optional hook reads the persisted
  `effortLevel` from settings (the hook payload doesn't carry effort), fixing missing
  chips on Fable.
- **`<synthetic>` hidden:** Claude Code's internal placeholder is priced at $0 and
  removed from the by-model list, session chips, and pricing view.

## v1.0.1

- **Pricing:** dated model variants (e.g. `claude-haiku-4-5-20251001`) price as their
  base model instead of falling back to default pricing.

## v1.0.0

- Initial release: zero-dependency local server, React dashboard (Vite + Radix +
  Framer Motion), 5-hour blocks with reset countdown, burn rate, daily/period spend,
  per-model/per-source breakdowns with speed and effort chips, recent sessions,
  mtime-cached parsing with global dedup, single-file executables for Windows and
  Linux, one-command Ubuntu VPS installer.
