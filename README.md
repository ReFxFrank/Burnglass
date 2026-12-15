<div align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/logo-light.svg" />
    <img src=".github/assets/logo.svg" alt="Nightglass" width="315" height="80" />
  </picture>

# Nightglass

<sub>formerly <b>Burnglass</b> and <b>Pulse</b> · every agent, under one glass</sub>

**A live, local, zero-dependency usage dashboard for [Claude Code](https://claude.com/claude-code), [OpenAI Codex](https://github.com/openai/codex) and other coding agents.**

See what you're spending, which models you're spending it on, how close you are to
your 5-hour and weekly limits, when you work, and which sessions ran at which
reasoning effort. Nightglass reads the logs already on your machine: Claude Code, Codex,
Gemini CLI, Antigravity, Continue, Cline, Roo Code, or your own tool's JSONL. It ships as one
small executable, needs no configuration, and your usage data never leaves your computer.

[![Release](https://img.shields.io/github/v/release/ReFxFrank/Nightglass?color=8f7dff&label=release)](https://github.com/ReFxFrank/Nightglass/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/ReFxFrank/Nightglass/total?color=8f7dff&label=downloads)](https://github.com/ReFxFrank/Nightglass/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-22b892.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-4a9bf5)](https://github.com/ReFxFrank/Nightglass/releases/latest)
[![Runtime deps](https://img.shields.io/badge/runtime%20deps-0-e0a132)](package.json)

<picture>
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero-light.png" />
  <img src=".github/assets/hero.png" alt="The Nightglass dashboard: an icon rail, a controls bar with the period and five source chips, the headline spend tiles, the daily spend chart, and the Live panel on the right with the current agent, the 5-hour block, an alert card and account limits" width="920" height="575" />
</picture>

**[Quick start](#-quick-start)** · [Features](#-features) · [Tour](#-tour-of-the-dashboard) · [Beyond the browser](#-beyond-the-browser) · [Docs](#-documentation) · [Changelog](CHANGELOG.md)

<sub>All screenshots use made-up sample data.</sub>

</div>

---

> [!NOTE]
> **New in v3.0: Burnglass is now Nightglass.** A new name and a redesigned dashboard,
> the **Observatory**: an icon rail, a controls bar for the period and sources, a **Live**
> panel on the right, segmented meters and a new graphite-and-violet look. Nothing else
> moves: the data folder is still `~/.burnglass`, your settings, history and paired phones
> carry over, and a copy running as `burnglass.exe` or `pulse.exe` updates in one click and
> keeps its name. See [Upgrading from Burnglass](#-upgrading-from-burnglass) and the
> [CHANGELOG](CHANGELOG.md).
## ✨ Features

**Track your spend**
- **Live spend**: today, the last 7 days, the burn rate, the current 5-hour block with its
  reset countdown, and a 30-day chart stacked by source. The page refreshes every 10 seconds.
- **Any period**: rolling 7 / 14 / 30 / 90 / 180 days or any calendar month, compared with the
  previous window of the same length (*▲ 18% vs the previous 30 days*).
- **Breakdowns** by model, source, reasoning effort and project, a *When you work*
  heatmap and your recent sessions. Source chips narrow the spend figures to any
  mix of tools.
- **Honest extras**: what prompt caching saved you *net* of cache-write costs, what fast
  mode cost above standard rates, and **CSV / JSON export** of whatever you're looking at.
- **Anthropic API usage** (opt-in): your Console organization's billed API spend as its own
  source, with the last hours estimated at list price and Claude Code usage left out so
  nothing counts twice.
- **Meshy 3D credits** (opt-in): your balance and credit use, kept in credits and never
  mixed into dollars.

**Know your limits**
- **Official account meters**: Anthropic's 5-hour, weekly and per-model limits (opt-in) and
  your ChatGPT plan's Codex windows (automatic), with true reset times and, for Claude, a
  projection of where each limit will be at reset.
- **Limit alerts** at 80% / 95% by default, with optional desktop notifications, plus an
  opt-in **spend-anomaly** alert.
- **Budget goals** (monthly or weekly, with a month-end projection) and **plan value**:
  your usage as a multiple of what your subscription costs.

**Every agent on the machine**
- **Claude Code and OpenAI Codex**, read automatically, subagents and advisor calls included.
- **Gemini CLI, Antigravity, Continue, Cline and Roo Code**, read from their own local logs.
- **Custom sources**: point Nightglass at a JSONL log your own agent writes.
- **Current list prices** for Anthropic, OpenAI, Google Gemini, Z.ai GLM, Kimi and DeepSeek,
  including cache reads and writes, fast mode, long context, US-only inference and
  DeepSeek's off-peak discount.
- **Your currency**: show every amount in euros, pounds, yen or any of 30 currencies at the
  European Central Bank's daily rates, or at a fixed rate you type
  ([details](docs/configuration.md#display-currency)).

**See it anywhere**
- A **mini view** for a narrow docked window, and a layout that works from a phone to a 4K monitor.
- **Nightglass Strip** on the Windows taskbar and a **tray icon** whose shape follows your
  5-hour limit.
- **Discord Rich Presence** with animated art that follows what Claude is doing.
- A **Claude Code status line** and `nightglass --summary` for the terminal.

**Built to be trusted**
- **Local-first**: binds to `127.0.0.1`, reads every agent's logs strictly read-only, and
  keeps its own files in `~/.burnglass`. Each network call is [listed](docs/privacy-security.md)
  and can be turned off.
- **Durable history**: past days are archived, so long windows survive Claude Code's
  ~30-day transcript pruning.
- **Zero runtime dependencies**: one Node process using built-ins only, shipped as a
  single-file executable for Windows, Linux and macOS, with sha256-verified one-click updates.

## 🧭 Tour of the dashboard

The **Observatory** is one scrolling page in three parts. A slim **icon rail** on the
left jumps to each section (hover for its name; an alert count sits on *Limits & budget*)
and holds **Mini view**, **Stop** and the signed-in Claude account. The **top bar** shows
the current section, the project's public download and star counts, an update pill when a
release is out and the theme switch. Under it, the **controls bar** sets what every
section shows: the **period** (7D / 14D / 30D / 90D / 180D, or any calendar month from a
menu) and one **chip per source** with its spend (remembered in your browser; double-click
or *only* keeps one). At 1280 px and wider, the **Live** panel on the right shows what is
happening right now: whether an agent is working, thinking or waiting on you and with which
model and effort, the current **5-hour block** with its countdown (it follows Anthropic's
official clock when account meters are on), your alerts, account limits and newest
sessions. On a narrower window the Live panel moves inline under the headline tiles.
The **Overview** leads with the period's spend, its change against the previous window and
a sparkline, then Today, Last 7 days, All time and Tokens (the 5-hour block and burn rate live in the Live panel).
Themes are **System**, **Dark** or **Light**. Graphics can be **auto**, **lite** or
**rich**: lite drops the hover transitions, and auto picks it on machines without GPU
acceleration. Nothing on the page blurs or animates forever.

### Limits & budget

<img src=".github/assets/limits.png" alt="Limits and budget: a budget gauge at 64 percent with a month-end pace warning, a plan value of 4.0 times across two Claude accounts with a multiple-by-month chart, and the Claude accounts list" width="996" height="954" />

A **budget** gauge with a pace marker and month-end projection, and the **plan value**
card (per Claude account when you have several), both set inline. Every Claude and
Codex limit, as **% used** on segmented meters with tick marks at your alert thresholds,
a striped **projection at reset** and a live reset countdown, sits in the **Live** panel.
A limit that crosses a threshold raises an alert card there and, if you allow it, a
desktop notification (once per threshold per window). Claude's limits need the
opt-in [account meters](#account-meters-opt-in); Codex's come from its own logs.
Details: [Limits, alerts and budgets](docs/limits-and-budgets.md).

### Spend

<img src=".github/assets/spend.png" alt="Spend: daily spend bars stacked by source with a daily average line and a budget pace line, a full-width By source donut and table with shares and tokens, and an Economics panel with prompt-cache savings, fast-mode premium and throughput" width="996" height="1422" />

A **Daily** chart stacked by source with a daily-average line, or a **Cumulative** running
total against your budget; hover, tap or use the arrow keys to read a day. Below it,
a **donut and table by source** show each source's spend, share and tokens (Continue's
local estimates are badged `EST`). The **Economics** panel shows what prompt caching
saved you after the cost of cache writes, what fast mode cost above standard rates, and your daily pattern.
**Export** downloads CSV or JSON for the selected period and sources.

### Breakdown

<img src=".github/assets/breakdown.png" alt="Breakdown: spend by model with provider marks, effort mix and fast-mode counts, spend by reasoning effort, top projects, and spend by Claude account" width="996" height="1092" />

**By model** with provider marks, an effort-mix bar and a fast-mode count; **By effort**
from `low` to `max`, plus ultracode and default; **By project** by working directory.
Effort levels are read from your transcripts with no setup (see
[How it works](docs/how-it-works.md#reasoning-effort)).

### Activity

<img src=".github/assets/activity.png" alt="Activity: a weekday by hour heatmap of spend, and a recent sessions table with project, source, model, effort, cost, tokens, messages and last activity" width="996" height="1166" />

**When you work** shades a weekday × hour grid by spend or by messages, so your busiest
hours stand out. **Recent sessions** lists each session with its project and first prompt,
source, models, effort, cost, tokens, messages and when it was last active.

### Meshy credits (opt-in)

<img src=".github/assets/meshy.png" alt="Meshy credits: credits left, credits used today, in 7 and 30 days and in total, credits per day, and a split by task type" width="996" height="342" />

For [Meshy](https://www.meshy.ai) 3D generation: credits left, credits used today and over
7 and 30 days, a daily row and a split by task type. Credits stay credits and never mix
into your dollar totals. Turn it on in **System** and paste an API key; the key is sent
only to `api.meshy.ai` and is never shown back.

### System

<img src=".github/assets/system.png" alt="System section: server facts with Check now and Stop server, theme, currency and graphics settings, and a grid of integration toggles for account meters, Discord, Meshy, the Anthropic API, startup, tray, strip, phone access and desktop alerts" width="996" height="1193" />

Everything you'd otherwise need a console for: version and update status, uptime,
memory, the data folder, which exe your Claude Code status line and effort hook run,
**Check now**, one-click **Update**, **Stop server** and the live log. It's also where
every opt-in lives: account meters, Discord presence and its images, Meshy, desktop
alerts, and on Windows start with Windows, the tray icon and Nightglass Strip. Updates
are sha256-verified, swapped in with rollback, and reload the page on the new version.

### Full width, all the way to 4K

<img src=".github/assets/wide.png" alt="The dashboard at 2560 pixels wide: sections spread across the full width with no empty band" width="920" height="518" />

The page fills the window at every width, with no content column and no empty band on a
wide or 4K screen. Sections spread across a 12-column grid, the Live panel keeps its place
on the right and the heatmap cells grow with the space.

### Mini view and phones

<img src=".github/assets/mini.png" alt="The mini view in dark and light: an alert chip, Claude and Codex limits as percent-used bars with projections and reset countdowns, and the start of the spend tabs" width="784" height="760" />

**Mini view** (the rail's mini button, or `/#mini`) shows each limit as **% used** on the same
bars as the dashboard, with a Today / Yesterday / 30 days spend donut by source and a
daily trend. It's sized for a narrow docked window, the tray's app window or a browser
side panel.

<img src=".github/assets/mobile.png" alt="The dashboard at phone width in dark and light: a compact header with live status, period and source pickers, the alert card and the spend tiles" width="804" height="844" />

**Phone access** (System → Integrations, off by default) opens the dashboard on your phone
over your home Wi-Fi. Scan a QR code once per phone; it's view only, and other devices on
the network get nothing. See [Privacy & security](docs/privacy-security.md#phone-access).

Under 1024 px the icon rail and controls bar give way to a compact header, and the period, source and menu buttons
open bottom sheets. The layout works down to 360 px with no sideways scrolling.

## 🪟 Beyond the browser

### Nightglass Strip

<table>
  <tr>
    <td align="center"><img src=".github/assets/strip-open.gif" alt="Animation: the Nightglass Strip on the Windows taskbar, showing Claude and Codex percent used, is clicked and its popover rises into place" width="408" /></td>
    <td align="center"><img src=".github/assets/strip-popover.png" alt="The Nightglass Strip popover: total spend donut by source, Claude and Codex limits as percent-used bars, spend rows and daily trend bars" width="372" height="1088" /></td>
  </tr>
</table>

A slim transparent strip on the Windows taskbar with each provider's **% used**
(alternating with its 30-day spend), turning amber at your first alert threshold and red
at the last (80% / 95% by default). Click it for a popover in the dashboard's look: limit bars with threshold ticks, projections and
reset countdowns, a spend donut by source and daily trend bars. It opens like a Windows 11
flyout, and a one-click update of Nightglass updates the strip too. Opt-in: tick it in the
installer or download `nightglass-strip.exe`, then switch it on in **System**.
Details: [Windows guide](docs/windows.md#nightglass-strip).

### Tray icon

<img src=".github/assets/tray.png" alt="The four tray icon states on a dark and a light taskbar: idle or no data, OK below the first threshold, a yellow ring at 80 percent and a red barred disc at 95 percent, with the real icons at taskbar size" width="790" height="612" />

An opt-in Windows notification-area icon whose status follows your Claude 5-hour window
(the weekly one on an account without a 5-hour limit).
**Shape carries the state**, so it reads without colour: an ice dot at rest or without
data, a solid green dot below your first alert threshold, a yellow ring from the first
threshold and a red barred disc from the second (your `alertThresholds`, 80 / 95 by
default). The tooltip shows today's spend and your 5-hour and weekly %; left-click opens
the mini view. If the icon can't start, **System** says why and offers **Retry**.
Details: [Windows guide](docs/windows.md#tray-icon).

### Discord Rich Presence

Show your usage as a Discord activity that rotates through **Today**, **Past 7 days** and
**All-time** (tokens and spend), with a second line such as *Opus 5.5 · Extra High ·
3 sessions* while you work. The large image follows what Claude Code is doing, and it can
be an **animated GIF**. Out of the box it's an animated Clawd, one per state:

| Working | Thinking | Waiting on you | Idle |
| :-: | :-: | :-: | :-: |
| <img src=".github/assets/discord/working.gif" alt="Clawd in a hard hat, hammering, the working state" width="160" height="160" /> | <img src=".github/assets/discord/thinking.gif" alt="Clawd typing at a laptop, the thinking state" width="160" height="160" /> | <img src=".github/assets/discord/waiting.gif" alt="Clawd with a red exclamation mark, jumping, the waiting on you state" width="160" height="160" /> | <img src=".github/assets/discord/idle.gif" alt="Clawd asleep with floating Zs, the idle state" width="160" height="160" /> |
| [512 px GIF](.github/assets/discord/working-512.gif) | [512 px GIF](.github/assets/discord/thinking-512.gif) | [512 px GIF](.github/assets/discord/waiting-512.gif) | [512 px GIF](.github/assets/discord/idle-512.gif) |

| Clawd | Shown when | System → Discord images | Config key |
| --- | --- | --- | --- |
| Working | Claude is running a tool, or its subagents are | Claude — working | `discordClaudeWorkingImage` |
| Thinking | The model is generating | Claude — thinking | `discordClaudeThinkingImage` |
| Waiting on you | A permission prompt or a question is open | Claude — waiting on you | `discordClaudeWaitingImage` |
| Idle | Claude Code is your active tool but not mid-turn (a Claude Code image you set also fills any state slot you leave empty) | Claude Code | `discordClaudeImage` |

<img src=".github/assets/discord/clawd-pixel.gif" alt="A hand-drawn pixel Clawd that blinks, shuffles and throws both claws up" width="160" height="160" align="right" />

The sleeping Clawd goes in the **Claude Code** slot. The dashboard's separate **Idle**
slot (`discordLargeImage`) is shown once neither Claude Code nor Codex has been active
for 15 minutes; the hand-drawn **pixel Clawd** made for Nightglass (right) suits it, or
any other slot.

**Built in since v2.0.1:** turn on presence and these animate with no setup. Discord
animates an image only when it's an `https://` link (uploaded art assets are always
stills), so Discord loads them straight from this repository, pinned to the v2.0.0 release
so the links never change. **Use your own** by pasting an `https://` link into any slot
in **System → Discord images** and clicking **Save images**; an empty slot goes back to the
built-in. Presence is opt-in and needs the Discord desktop app; Nightglass talks to it over
its local socket. Step-by-step: [Discord guide](docs/discord.md).

<sub>The four state GIFs are rendered from [clawd-tank](https://github.com/marciogranzotto/clawd-tank)
by marciogranzotto (MIT, [licence](.github/assets/discord/LICENSE-clawd-tank.txt)). Clawd is
Anthropic's character; all of these GIFs, the pixel Clawd included, are unofficial fan art, not affiliated with or endorsed by Anthropic.</sub>

### Claude Code status line

<img src=".github/assets/statusline.png" alt="A Claude Code status line: Opus 5.5, context 38 percent, today 42.29 dollars, the 5-hour block at 7.53 dollars with 1h55m left, weekly 66 percent, Codex 62 percent" width="633" />

The model and context come from Claude Code; today's spend across every tool, the
current 5-hour block and your limit percentages (`cx` = Codex weekly) come from the
running Nightglass server, so the status line never calls a provider itself. In return it
hands the server the 5-hour and weekly readings Claude Code gives it (on Pro, Max and Ultra
plans), which keeps the
dashboard's account meters current without asking Anthropic. Run
`nightglass --statusline-setup` and paste the printed snippet into
`~/.claude/settings.json` (Nightglass never edits it for you):

```json
{
  "statusLine": {
    "type": "command",
    "command": "…/nightglass --statusline",
    "padding": 0,
    "refreshInterval": 30
  }
}
```

It's fail-open: if Nightglass isn't running, the line still shows the model and context,
and it always exits cleanly (a status-line command that errors would blank the line).
`NO_COLOR=1` turns the colours off.

### Terminal summary

<img src=".github/assets/summary.png" alt="Output of nightglass --summary: spend and tokens for today, 7 days and 30 days, 5-hour, weekly and Codex weekly limits with reset times, plan value and top models" width="498" />

`nightglass --summary` prints today / 7-day / 30-day spend and tokens, your limits with
reset countdowns, your plan multiple and your top models, then exits. It reads the
running server when there is one and computes locally when there isn't, respects
`NO_COLOR`, and always exits 0, so it's safe in a prompt or a script.

## 📡 What it reads

### Claude Code and Codex

Claude Code's transcripts (`~/.claude/projects`) and Codex's rollouts (`~/.codex/sessions`, archived threads included)
are read automatically. Claude Code usage is split by where it ran (CLI, VS Code,
JetBrains, Claude Desktop, SDK), and Codex subagents, the auto-reviewer and `/review` are
grouped under their parent session. Each entry is priced at its provider's list price on
the entry's own date. Codex's own limit windows appear in the **Live** panel's account limits without any login.
Details: [How it works](docs/how-it-works.md).

### Account meters (opt-in)

Your Pro / Max / Ultra limits are shared by every surface: claude.ai, the mobile apps, other
computers. Local logs can't see those, but Anthropic's account-wide meter can. Turn on
**Account meters** in **System** and Nightglass shows the same bars as `/usage`, with
true reset times; with a Codex login it also shows your ChatGPT account's real token
counts across all devices. The login token is read read-only and sent only to its own
provider. Details: [Limits, alerts and budgets](docs/limits-and-budgets.md#account-meters).

### More agents

| Agent | What Nightglass reads | Cost |
| --- | --- | --- |
| **Gemini CLI** | `~/.gemini/tmp/*/chats/session-*.jsonl` (+ `~/.cache/.gemini/tmp/…` for macOS-sandboxed sessions) | Google Gemini API list prices |
| **Continue** | `~/.continue/dev_data/*/tokensGenerated.jsonl` | Continue's own **local token estimates**, badged `est` |
| **Cline** | the extension's task history (`globalStorage/saoudrizwan.claude-dev/tasks/`) | Cline's own recorded cost |
| **Roo Code** | the same layout under `rooveterinaryinc.roo-cline` / `.roo-code` | Roo's own recorded cost |
| **Antigravity** | each conversation's database in `~/.gemini/antigravity/conversations/` (read-only, built-in SQLite reader) | API list prices for the model behind each call |

Each appears as its own source only when its logs exist. Cline and Roo are found in
VS Code, Insiders, VSCodium, Cursor and Windsurf, plus `~/.vscode-server` on Linux.
Antigravity keeps its usage in SQLite databases; Nightglass reads them with its own small
read-only reader (no dependency, never writes or locks them). Other SQLite-only agents
(Crush, Goose, opencode ≥ 1.16) aren't supported yet.

### Custom sources

Running your own model or agent? Have it append one JSON line per request to a file and
declare it in `~/.burnglass/config.json`:

```json
{
  "customSources": [
    { "name": "foreman", "label": "FOREMAN", "path": "/home/you/.foreman/usage.jsonl" }
  ]
}
```

It becomes a first-class source with its own filter, colour, chart series, export column
and history. Records without a `cost` count tokens at $0. Full schema:
[Custom sources](docs/custom-sources.md).

## 🔒 Privacy

- Nightglass binds to `127.0.0.1` and only ever **reads** `~/.claude`, `~/.codex`, the
  other agents' logs and your custom-source files. Opt-in **phone access** adds a
  view-only listener on your home network for paired phones.
- It writes only to `~/.burnglass`, plus the Windows entries you ask for (installer,
  shortcuts, start with Windows) and its own executables when you update. After an
  upgrade from Pulse 1.x, `~/.pulse` is kept as a backup with a few compatibility writes.
- **No usage data ever leaves your machine.** The only default network calls are the
  GitHub update check and the public download and star counters, which read public data
  and send nothing about you. `--no-update-check` turns them off. Account meters, Anthropic
  API usage, Meshy and Discord are opt-in.

The full list of files and network calls: [Privacy & security](docs/privacy-security.md).

## 🚀 Quick start

### Download (no Node required)

Grab the latest release from **[Releases](https://github.com/ReFxFrank/Nightglass/releases/latest)**:

| Platform | Get running |
| --- | --- |
| **Windows (installer)** | Run `NightglassSetup.exe`: a per-user install (**no admin**) with Start Menu and optional Desktop shortcuts, an Add/Remove Programs entry, and opt-in boxes for **start at sign-in** and **include Nightglass Strip**. It upgrades a Burnglass or Pulse install in place, and uninstalling keeps your settings and history. |
| **Windows (portable)** | Put `nightglass.exe` in a permanent folder and double-click it. Nightglass starts in the background and opens `http://localhost:4747`. Optional: `nightglass.exe --install-shortcuts` adds **Nightglass** and **Nightglass - Stop** to your Desktop. |
| **Linux** (x64) | `chmod +x nightglass-linux && ./nightglass-linux` |
| **macOS** (Apple Silicon) | `chmod +x nightglass-macos && xattr -d com.apple.quarantine nightglass-macos; ./nightglass-macos` (the `xattr` clears Gatekeeper's quarantine on the unsigned binary) |
| **Nightglass Strip** (Windows) | `nightglass-strip.exe`, next to `nightglass.exe` (or tick it in the installer). |

The binaries are unsigned, so SmartScreen may warn on Windows: click **More info → Run
anyway**. Starting again while Nightglass runs just opens the dashboard.

Nightglass finds each tool's logs for whoever runs it (`~/.claude` or `CLAUDE_CONFIG_DIR`,
`~/.codex` or `CODEX_HOME`, and the other agents' default locations). There's nothing to
configure.

> Every release also carries byte-identical copies under the old names: `burnglass.exe`,
> `burnglass-linux`, `burnglass-macos`, `burnglass-strip.exe` and `BurnglassSetup.exe`
> (old download links and one-click updates keep working), plus `pulse.exe`, `pulse-linux`,
> `pulse-macos` and `pulse-strip.exe` for Pulse 1.x installs. New installs should take the
> `nightglass-*` names.
### Run from source

Node ≥ 18, zero runtime dependencies; the built frontend is committed:

```sh
git clone https://github.com/ReFxFrank/Nightglass && cd Nightglass
node server.js          # → http://localhost:4747
```

Building the frontend and executables: [Development](docs/development.md).

### Ubuntu VPS (one command)

```sh
curl -fsSL https://raw.githubusercontent.com/ReFxFrank/Nightglass/main/install.sh | bash
```

This installs a systemd service bound to `127.0.0.1` that restarts on failure and starts
on boot. The dashboard exposes usage metadata, so it's deliberately **not**
internet-facing; reach it over an SSH tunnel:

```sh
ssh -N -L 4747:localhost:4747 <you>@<your-vps-ip>
```

Manage it with `sudo systemctl status|restart nightglass` and `journalctl -u nightglass -f`.
Re-running the installer updates and restarts it. Overrides: `NIGHTGLASS_PORT`,
`NIGHTGLASS_HOST`, `NIGHTGLASS_DIR`, `NIGHTGLASS_BRANCH`, `CLAUDE_DIR` (the old `BURNGLASS_*`
and `PULSE_*` names still work). A server first installed as Burnglass or Pulse keeps its
`~/burnglass` or `~/pulse` checkout and its `burnglass.service` or `pulse.service` name, so
use that name in those commands there.

## 🔁 Upgrading from Burnglass

Click **Update to v3.0.0** (System → Server → Updates) in Burnglass, or run `NightglassSetup.exe` over a Burnglass install,
and everything carries over:

- **Nothing moves.** The data folder keeps its name, `~/.burnglass`, on purpose, so your
  settings, budget, history, paired phones and Discord timer are exactly where they were.
- A copy running as `burnglass.exe` (or `pulse.exe`) updates in one click and **keeps its
  name and path**, so your Claude Code status line and effort hook, start with Windows and
  shortcuts keep working. The installer converges on your existing install folder.
- Port 4747, every CLI flag, the `/api` routes, the `X-Pulse` header and every
  `BURNGLASS_*` / `PULSE_*` variable still work (`NIGHTGLASS_*` wins when several are set).
  The dashboard shows a one-time "Burnglass is now Nightglass" notice.

What happens to each file and setting: [Upgrading from Burnglass](docs/upgrading-from-burnglass.md).
Coming from Pulse 1.x: [Upgrading from Pulse](docs/upgrading-from-pulse.md).
## 📚 Documentation

| Guide | What's in it |
| --- | --- |
| [Configuration](docs/configuration.md) | Every `config.json` key, command-line flag and environment variable. |
| [Limits, alerts and budgets](docs/limits-and-budgets.md) | Account meters, Codex meters, limit and anomaly alerts, budget goals, plan value. |
| [Discord Rich Presence](docs/discord.md) | Setup, the image slots, live Claude states, hosting animated GIFs, the Clawd gallery. |
| [Windows guide](docs/windows.md) | Installer, `--install`, start with Windows, background mode, the tray icon and its diagnostics, Nightglass Strip. |
| [Custom sources](docs/custom-sources.md) | Bring your own agent: config, the record schema, rotation and dedup. |
| [How it works](docs/how-it-works.md) | Parsing, pricing and accuracy, reasoning effort, 5-hour blocks, history, what Nightglass can and can't see. |
| [Privacy & security](docs/privacy-security.md) | What's read, what's written, every network call, request hardening. |
| [HTTP API](docs/api.md) | Every route, the export formats and the request rules. |
| [Upgrading from Burnglass](docs/upgrading-from-burnglass.md) | What the v3.0 rename changes and what it keeps. |
| [Upgrading from Pulse](docs/upgrading-from-pulse.md) | What the v2.0 rename changes and what it keeps. |
| [Development](docs/development.md) | Running from source, building, tests and the repository layout. |

## 📝 License and credits

[MIT](LICENSE): do what you like, no warranty. Not affiliated with Anthropic.

Nightglass Strip is ported from [openusage-windows](https://github.com/CheesyPoofs346/openusage-windows)
(MIT, see [`strip/LICENSE-openusage`](strip/LICENSE-openusage)); their strip design is
excellent. The Discord Clawd GIFs are rendered from
[clawd-tank](https://github.com/marciogranzotto/clawd-tank) (MIT, see
[`LICENSE-clawd-tank.txt`](.github/assets/discord/LICENSE-clawd-tank.txt)).
