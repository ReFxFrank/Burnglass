# Configuration

Every setting Nightglass reads: the `config.json` keys, the command-line flags and the environment variables.

[← Back to the README](../README.md) · [All docs](README.md)

---

Everything is optional. Nightglass works with no configuration, and most settings have a
control in the dashboard (mostly in **System**), so you rarely need to edit anything by hand.

## The config file

Settings live in `~/.burnglass/config.json` (in the folder `NIGHTGLASS_HOME` names, if you
set it). On Windows that's `C:\Users\<you>\.burnglass\config.json`. The **System** section
shows the data folder in use.

- Changes made in the dashboard are saved to this file and apply at once.
- If you edit the file by hand, most settings apply on the next refresh. Restarting
  Nightglass (`nightglass --stop`, then start it again) always picks everything up.
- Keep it valid JSON. If the file doesn't parse, Nightglass runs on its defaults, and the
  next change you save from the dashboard rewrites the file with only that change.

Example:

```json
{
  "accountMeters": true,
  "codexAccountUsage": true,
  "alertThresholds": [75, 90],
  "budget": 400,
  "budgetPeriod": "month",
  "planCost": 200,
  "planLabel": "Ultra",
  "discordPresence": true
}
```

## Config keys

### General

| Key | Default | Effect |
| --- | --- | --- |
| `updateCheck` | on | `false` turns off the GitHub version check, the community download and star counters, and the strip refresh after a one-click update. Same as `--no-update-check`. |
| `accountTracking` | on | `false` stops Nightglass from noticing which Claude account is signed in to Claude Code: no Claude accounts panel, no spend split by account. See [Limits](limits-and-budgets.md#two-or-more-claude-accounts). |
| `history` | on | `false` stops archiving past days to `~/.burnglass/history/`. See [How it works](how-it-works.md#history). |
| `currency` | `USD` | The currency amounts are **shown** in, as an ISO code such as `"EUR"`, `"GBP"` or `"JPY"`. Costs are still computed in US dollars and converted for display. Set it in **System → Appearance → Currency**. See [Display currency](#display-currency). |
| `currencyRate` | unset | A fixed rate for `currency`: how many units of it one US dollar buys (e.g. `0.92` for EUR). Set, it replaces the ECB's daily rate and Nightglass fetches nothing. Required for a currency the ECB doesn't publish. |

### Limits, alerts and budgets

See [Limits, alerts and budgets](limits-and-budgets.md) for how each one behaves.

| Key | Default | Effect |
| --- | --- | --- |
| `accountMeters` | off | Anthropic's account-wide limit meters (`api.anthropic.com`). |
| `claudeLoginRenew` | off | `true` = **Keep the Claude login fresh**: when the account meters find the saved Claude Code login rejected, Nightglass runs Claude Code's own CLI so it renews its login (see [Limits, alerts and budgets](limits-and-budgets.md#keep-the-claude-login-fresh-opt-in)). Set by the dashboard switch. |
| `claudeCliPath` | unset | The Claude Code CLI that switch runs, as an absolute path, used exactly as given (no search when it is set; a wrong path shows *unavailable*). Unset = `claude.exe` (then `claude.cmd`) on Windows, `claude` elsewhere, found on `PATH`, in `~/.local/bin` and, on Windows, in `%APPDATA%\npm`. |
| `codexAccountUsage` | off | Your ChatGPT account's Codex token totals and plan limits (`chatgpt.com`). The dashboard's **Account meters** switch sets both keys; a config from before Pulse 1.6.0 with only `accountMeters` keeps this call off until you toggle the switch again. |
| `alerts` | on | `false` turns limit alerts off. |
| `alertThresholds` | `[80, 95]` | Alert thresholds in %, each above 0 and at most 100. They also set the tick marks on every limit bar, the tray icon's levels and the strip's amber and red. |
| `anomalyAlerts` | off | `true` turns on the spend-anomaly alert. |
| `anomalyMultiplier` | `3` | How many times your recent daily average today's spend must reach to count as an anomaly (minimum 1.5). |
| `budget` | unset | Spend target in USD. Unset or 0 means no budget. |
| `budgetCurrency` · `budgetAmount` | unset | Written by the dashboard when you enter the budget in another currency: the amount as you typed it and its currency. The budget then follows today's rate, and `budget` keeps the USD value from when you set it (used when no rate is available). |
| `budgetPeriod` | `month` | `month` (resets on the 1st) or `week` (trailing 7 days). |
| `planCost` | unset | What your subscription costs per month, in USD. |
| `planCurrency` · `planAmount` | unset | Same as for the budget: the plan price as entered in another currency. |
| `planLabel` | unset | A name for the plan, such as `"Ultra"`. |

### Sources

| Key | Default | Effect |
| --- | --- | --- |
| `customSources` | none | Your own JSONL usage logs, as an array of `{ "name", "path", "label" }`. See [Custom sources](custom-sources.md). |

### Discord Rich Presence

See [Discord Rich Presence](discord.md).

| Key | Default | Effect |
| --- | --- | --- |
| `discordPresence` | off | Publish your usage as a Discord activity. |
| `discordClientId` | Nightglass's app | Present as your own Discord application instead. |
| `discordRotateSecs` | `45` | Seconds per page (Today, Past 7 days, All-time), 15 to 300. |
| `discordShowModel` | on | `false` hides the model · effort · sessions line. |
| `discordShowState` | on | `false` turns off the images and hover text that follow Claude's live state. |
| `discordFestive` | automatic | Holiday art: from Dec 1 to Jan 6 (local time) the built-in Discord art is festive. Absent or `true` = seasonal; `false` = never. A slot you set always wins. See [Discord Rich Presence](discord.md#holiday-art). |
| `discordClaudeImage` | `claude` | The **Claude Code** image, also the fallback for an empty state slot. |
| `discordClaudeWorkingImage` | the Claude Code image | Shown while Claude is working. |
| `discordClaudeThinkingImage` | the Claude Code image | Shown while Claude is thinking. |
| `discordClaudeWaitingImage` | the Claude Code image | Shown while Claude is waiting on you. |
| `discordCodexImage` | `codex` | The **Codex** image. |
| `discordAntigravityImage` | the Idle image | The **Antigravity** image. |
| `discordLargeImage` | `pulse` | The **Idle** image, shown when none of Claude Code, Codex or Antigravity is active. |

Each image value is an art-asset key of the Discord application or an `https://` link
(at most 256 characters).

### Meshy credits

| Key | Default | Effect |
| --- | --- | --- |
| `meshy` | off | Track Meshy 3D credits. |
| `meshyApiKey` | unset | Your Meshy API key. Best set from the dashboard, which sends it in a request body; the dashboard never shows it back. |

### Anthropic API usage

Your Console organization's API usage as its own source, *Anthropic API* (see
[How it works](how-it-works.md#anthropic-api-usage)).

| Key | Default | Effect |
| --- | --- | --- |
| `anthropicApi` | off | Read the organization's usage and cost reports. Needs `anthropicAdminKey`. |
| `anthropicAdminKey` | unset | An **Admin API key** (`sk-ant-admin01-…`, created by an organization admin under Settings → Admin keys). Best set from the dashboard (**System → Integrations → Anthropic API usage**), which sends it in a request body; the dashboard never shows it back. |
| `anthropicApiIncludeClaudeCode` | off | `true` counts everything the organization reports, Claude Code included. Only for an organization whose Claude Code usage never runs on this PC; otherwise it is counted twice. |
| `anthropicApiExcludeKeys` | unset | An array of API key ids (`apikey_…`, shown in the Console) to leave out, billed and estimated. For keys another local agent uses — Cline, Roo Code, Continue or a custom source already counts their calls — so they aren't counted twice. At most 100. |

### Windows companions

See the [Windows guide](windows.md).

| Key | Default | Effect |
| --- | --- | --- |
| `tray` | off | The notification-area icon. Same as `--tray`. |
| `strip` | off | Start Nightglass Strip with Nightglass. |
| `stripPath` | unset | Full path of the strip exe, if you keep it somewhere Nightglass doesn't look. A path that doesn't exist is not replaced by a search. With `stripPath` set, Nightglass never updates the strip for you. |

Start with Windows is not a config key: it's a registry value, set with the **System**
toggle, the installer or `--startup on`.

### Phone access

See [Privacy & security](privacy-security.md#phone-access).

| Key | Default | Effect |
| --- | --- | --- |
| `phoneAccess` | off | The view-only listener for paired phones on your home network. Set it with the **System** toggle, which also creates the pairing code. Set by hand, `false` shuts phones out at once but keeps the code; `true` again re-opens the listener the next time the dashboard (or the tray, strip or status line) refreshes, or at the next start, and lets the same phones back in. Turning it on with the dashboard's switch after such an edit makes a new code instead. Not available while the data folder is the old `~/.pulse`. |
| `phonePort` | main port + 1 | Port of that listener (4748 with the default port; the main port − 1 when the main port is 65535). A change made while the listener runs takes effect when you next turn phone access on, press **Pair a phone**, or restart Nightglass; until then the dashboard keeps showing the port in use. |
| `phoneToken` | unset | The pairing code. Written by Nightglass; **New code** replaces it and turning phone access off deletes it. If `phoneAccess` is on without a valid code, Nightglass makes a new one. Treat it like a password. |
| `phoneEditors` | unset | Phones allowed to change settings and install updates: an id, a hash of each phone's edit code and when it was made / scanned. Written by Nightglass; **Revoke editing**, **New code** and turning phone access off remove entries. |

## Display currency

Every cost Nightglass computes is at the providers' list prices in **US dollars**. Picking
another currency in **System → Appearance → Currency** converts what you *see* — the
dashboard and mini view, the status line, `--summary`, Discord presence, the tray tooltip
and Nightglass Strip:

- **ECB daily rates (default for a listed currency).** The picker lists US dollars plus the
  29 currencies in the European Central Bank's daily reference rates. While one of them is
  in use, the server downloads the ECB's public rates file about twice a day and keeps the
  last good copy in `fx-rates.json`, so a restart or an offline day keeps working. Nothing
  about you is sent. With US dollars selected, Nightglass never makes this request.
- **A fixed rate.** Tick *Use a fixed rate* and type how many units one US dollar buys. No
  download happens. **Other currency** does the same for a currency the ECB doesn't publish.
- **Budget and plan cost** are entered in the display currency and remembered in it: a
  €100 budget stays €100, and its dollar value follows the rate.
- If no rate is available yet (the first download failed and nothing is cached), amounts
  stay in US dollars and System says why.
- **Exports stay in US dollars** (their columns say `cost_usd`), and so does every number
  in the API; `payload.currency` carries the rate. See the [API](api.md).

## Command-line flags

| Flag | Effect |
| --- | --- |
| `--port N` | Listen port (default `4747`, or `$PORT`). |
| `--host H` | Bind address (default `127.0.0.1`, or `$HOST`). `0.0.0.0` exposes Nightglass on the network and prints a warning; prefer an SSH tunnel. |
| `--no-open` | Don't open the browser (packaged exe). |
| `--no-daemon` | (Windows exe) Stay in the console window instead of running in the background. |
| `--no-update-check` | Turn off the GitHub version check, the community counters and the post-update strip refresh. |
| `--stop` | Stop the running Nightglass (or Burnglass, or Pulse) instance and exit. |
| `--summary` | Print today / 7-day / 30-day spend, limits and top models, then exit. |
| `--statusline` | Run as a Claude Code status line (reads Claude Code's JSON on stdin). |
| `--statusline-setup` | Print the `settings.json` snippet for the status line. |
| `--effort-setup` | Print the optional effort-logging hook snippet. |
| `--mode-hook` | Internal: the hook that `--effort-setup` sets up. |
| `--tray` | (Windows) Show the notification-area icon. |
| `--startup on\|off\|status` | (Windows) Start Nightglass silently when you sign in. |
| `--install` · `--uninstall` | (Windows exe) Per-user install with shortcuts and an Add/Remove Programs entry · undo it. See the [Windows guide](windows.md#install-from-the-portable-exe). |
| `--install-shortcuts` | (Windows) Add **Nightglass** and **Nightglass - Stop** shortcuts to the Desktop. |
| `--inspect-schema` | Print the record keys observed in a sample of your Claude Code transcripts, then exit (a troubleshooting aid). |
| `--version` · `--help` | Print the version or the help text. |

Every flag from Burnglass 2.x and Pulse 1.x still works.

## Environment variables

Every Nightglass variable has a `NIGHTGLASS_` name and two older aliases, `BURNGLASS_` and
`PULSE_`, which keep working for good. When several are set, `NIGHTGLASS_` wins, then
`BURNGLASS_`, then `PULSE_`; an empty value (`NIGHTGLASS_X=`) never hides a real one
further down.

| Variable | Effect |
| --- | --- |
| `NIGHTGLASS_HOME` | Where Nightglass keeps its own files (default `~/.burnglass`). Used exactly as given and never migrated from `~/.pulse`. Aliases `BURNGLASS_HOME`, `PULSE_HOME`. |
| `NIGHTGLASS_NO_UPDATE_CHECK=1` | Same as `--no-update-check`. |
| `PORT` · `HOST` | Default port and bind address when `--port` / `--host` aren't given. |
| `CLAUDE_DIR` · `CLAUDE_CONFIG_DIR` | Where Claude Code keeps its data (default `~/.claude`). |
| `CODEX_DIR` · `CODEX_HOME` | Where Codex keeps its data (default `~/.codex`). |
| `GEMINI_DIR` | Gemini CLI's data folder itself (default `~/.gemini`). Wins over `GEMINI_CLI_HOME`, and turns off the extra macOS-sandbox folder `~/.cache/.gemini`. |
| `GEMINI_CLI_HOME` | Gemini CLI's own variable: the home folder it uses. Nightglass reads its data from `<GEMINI_CLI_HOME>/.gemini` (and `<GEMINI_CLI_HOME>/.cache/.gemini` for sandboxed sessions). It does not move Antigravity's folder. |
| `CONTINUE_DIR` · `CONTINUE_GLOBAL_DIR` | Continue's folder (default `~/.continue`). |
| `CLINE_DIR` | Cline's extension folder, the `…/globalStorage/saoudrizwan.claude-dev` directory. |
| `ROO_DIR` | Roo Code's extension folder. |
| `ANTIGRAVITY_DIR` | Antigravity's data folder (default `~/.gemini/antigravity`, under `GEMINI_DIR` when set; `GEMINI_CLI_HOME` doesn't move it). |
| `NO_COLOR` | Plain output for `--statusline` and `--summary`. |

The VPS installer (`install.sh`) reads `NIGHTGLASS_PORT`, `NIGHTGLASS_HOST`,
`NIGHTGLASS_DIR`, `NIGHTGLASS_BRANCH` and `NIGHTGLASS_REPO` (and their `BURNGLASS_` and
`PULSE_` names), plus `CLAUDE_DIR`.

Other `NIGHTGLASS_*` / `PULSE_*` variables in the source are test hooks for the automated
suites; they are listed in `CLAUDE.md`.

## Files in `~/.burnglass`

The folder keeps the name it had under Burnglass on purpose: renaming the product moves
nothing.

| File | What it holds |
| --- | --- |
| `config.json` | Your settings (above). |
| `history/YYYY-MM.json` | Sealed daily totals, one file per month. |
| `burnglass.log` | The server log (it keeps this name too), written when Nightglass runs in the background (the Windows exe) or restarts after an update; from a terminal it prints to the console instead. **System** shows the latest lines either way. |
| `server.json` | The running server's port and pid, so `--statusline` and `--summary` can find it. |
| `meters-cache.json` | The last good account-meter reading (percentages and reset times, never a token), tagged with the Claude account it belongs to, plus any active backoff and, after a rejected login, the rejected credentials file's change time and size (`expiredCreds`). Deleted when you turn meters off. |
| `accounts.json` | The Claude accounts seen on this machine: opaque ids, display name, masked email, plan name (from Claude Code's account block; `subscriptionType` in its credentials file only when that names none), your labels and plan costs, which account Claude Desktop's sessions recorded and when it changed, the account you picked for Desktop usage with none, when each was signed in, and each account's last good limits reading. Never a token. |
| `fx-rates.json` | The last ECB exchange rates, written only while a non-USD currency uses them. |
| `meshy.json` | Meshy task history (credits and task types, never your prompts). |
| `anthropic-api.json` | Anthropic API usage by hour, model and key id (billed rows and recent estimates, never the key). Kept under 16 MB: past that, rows older than a week merge across keys, then the oldest days go (days already sealed into `history/` stay). Deleted when you turn it off or change the key. |
| `modes.jsonl` | Effort levels logged by the optional hook. |
| `discord-presence.json` | The Discord elapsed-timer start, so updates and quick restarts don't reset it. |
| `tray.ps1` · `tray-error.log` | The tray icon's script and its own output (Windows). |
| `strip.json` · `strip-ui.json` · `strip_cells.json` · `strip-web/` · `webview-strip/` | Nightglass Strip's position, cached data, unpacked popover and WebView2 profile (Windows). |
| `bin/` | An optional home for `nightglass-strip.exe`. |
| `claude-renew/` | An empty folder that **Keep the Claude login fresh** runs Claude Code's CLI in, so no project's `CLAUDE.md` or settings apply. Created the first time it runs. |
| `claude-renew.json` | **Keep the Claude login fresh**: the logins (credentials-file change time + size, never content) a renewal already failed for, and the day's run times, so a restart neither retries them nor resets the daily caps. |
| `strip-refresh.json` | Exists only while a strip update after a one-click update is still owed (Windows). |
| `migrated-from-pulse.json` | Written once, if your settings were copied from `~/.pulse`. |
| `renamed-to-nightglass.json` | Written once on the first Nightglass start (`{from, at}`; `fresh: true` on a new install). While it is under 14 days old and not `fresh`, the dashboard shows the one-time "Burnglass is now Nightglass" notice. |
