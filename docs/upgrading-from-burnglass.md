# Upgrading from Burnglass

Burnglass becomes Nightglass 3.0 in place: what changes, what's kept, and why nothing moves.

[← Back to the README](../README.md) · [All docs](README.md) · [Upgrading from Pulse](upgrading-from-pulse.md)

---

Click **Update to v3.0.0** (System → Server → Updates) in Burnglass, or run `NightglassSetup.exe` over a
Burnglass install, and everything carries over. There's nothing to redo, and no data is
copied or converted: the product got a new name and a new dashboard, nothing else moved.

| What | What happens |
| --- | --- |
| **Settings and history** | Untouched. The data folder keeps its name, **`~/.burnglass`**, on purpose, so `config.json` (budget, plan cost, currency, opt-ins), the history archive, the Meshy cache, the Claude account list and the Discord timer stay exactly where they were. The log is still `burnglass.log`. The first Nightglass start writes a small `renamed-to-nightglass.json` marker, and the dashboard shows a one-time notice (*Burnglass is now Nightglass. Same data folder, same settings, nothing moved.*) for 14 days, or until you dismiss it. A new install writes the marker silently and shows nothing. |
| **The executable** | A one-click update keeps the file's name and path: a self-updated `burnglass.exe` is still called `burnglass.exe` and now runs Nightglass. The installer keeps the folder you already have (`%LOCALAPPDATA%\Programs\Burnglass`, or `Programs\Pulse` if that is where your install lives), installs `nightglass.exe` there and refreshes the `burnglass.exe` / `pulse.exe` twins that already exist beside it. A new install goes to `Programs\Nightglass`. |
| **Shortcuts and Add/Remove Programs** | The installer replaces the *Burnglass* and *Burnglass - Stop* shortcuts and the old uninstall entry (only the ones that point into its own folder) with *Nightglass* ones. Uninstalling still keeps `~/.burnglass`. |
| **Claude Code status line and effort hook** | They keep working, because the path they point at stays valid (`…/burnglass.exe --statusline` runs the Nightglass you updated to). If one of them ever points at a file that no longer exists, the dashboard, the server log and `--statusline-setup` / `--effort-setup` say so. Nightglass never edits `~/.claude`; re-run the setup command and paste the new snippet when you want the new file name. |
| **Start with Windows** | The sign-in entry keeps its value name `Pulse`, so the dashboard toggle, the installer and `--install` share one entry and never start two copies. The installer re-points it at `nightglass.exe`. |
| **Nightglass Strip** | The first start after the one-click update replaces a `burnglass-strip.exe` (or `pulse-strip.exe`) next to the exe with the new strip, under its own file name, unless the update check is off or `stripPath` is set. Fresh installs get `nightglass-strip.exe`. The strip keeps its own settings and WebView2 data. See the [Windows guide](windows.md#nightglass-strip). |
| **Paired phones** | Still paired: the pairing cookies keep their names. After running the installer (not a one-click update), Windows Firewall may ask again, because it keys its rules on the program file; allow `nightglass.exe` on Private networks. See the [Windows guide](windows.md#installer). |
| **Environment variables** | `NIGHTGLASS_*` is the new spelling; every `BURNGLASS_*` and `PULSE_*` variable keeps working for good (`NIGHTGLASS_` wins, then `BURNGLASS_`, then `PULSE_`). `NIGHTGLASS_HOME` / `BURNGLASS_HOME` / `PULSE_HOME` pin the data folder. |
| **Browser, API and ports** | Port 4747, every CLI flag, the `/api` routes and response shapes, the `X-Pulse: 1` request header (`X-Burnglass` and `X-Nightglass` are accepted too) and your saved browser preferences are unchanged. `/api/health` adds `brand`. Exports are now named `nightglass-…`. |
| **Discord** | The same application and client id, renamed to Nightglass, with new art behind the same `pulse` art key. The button now says *Get Nightglass*. The built-in animated Clawd links keep working. |
| **The new dashboard** | The Observatory replaces the Command Center: an icon rail instead of the wide left rail, a controls bar for the period and sources, a Live panel on the right (inline on narrower windows), a Daily / Cumulative spend chart with a by-source donut and an Economics panel, segmented meters and a new graphite-and-violet palette. The page, its sections and your settings are the same; the period and source choices you made are remembered. |

## Good to know

- **A Burnglass 2.x exe run while Nightglass is running** just opens the dashboard; there's
  no downgrade. Run on its own, Burnglass 2.x keeps using `~/.burnglass` and is offered the
  Nightglass update.
- **Linux and macOS:** a one-click update replaces the binary in place, with its name kept
  (`burnglass-linux` / `burnglass-macos` stay so named).
- **Ubuntu VPS:** re-running `install.sh` updates a server first installed as Burnglass. It
  keeps its `~/burnglass` checkout and its `burnglass.service` name, so use
  `sudo systemctl status|restart burnglass` and `journalctl -u burnglass -f` there. Only new
  installs get `~/nightglass` and `nightglass.service`.

## Release assets

Every release carries `nightglass.exe`, `nightglass-linux`, `nightglass-macos`,
`nightglass-strip.exe` and `NightglassSetup.exe`, plus byte-identical `burnglass.exe`,
`burnglass-linux`, `burnglass-macos`, `burnglass-strip.exe` and `BurnglassSetup.exe`
(so old download links and Burnglass 2.x updaters keep working), and `pulse.exe`,
`pulse-linux`, `pulse-macos` and `pulse-strip.exe` for Pulse 1.x: 14 files. New installs
should take the `nightglass-*` names. The GitHub repository is `ReFxFrank/Nightglass`; the
old `Burnglass` name redirects, and is never reused.

Everything else that changed in 3.0.0: [CHANGELOG.md](../CHANGELOG.md).
