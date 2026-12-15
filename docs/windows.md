# Windows guide

The installer, the portable exe, starting with Windows, the tray icon and Nightglass Strip.

[← Back to the README](../README.md) · [All docs](README.md)

---

Nightglass runs on 64-bit (x64) Windows 10 and 11. Nothing on
this page needs admin rights: every option is per-user.

## Installer

`NightglassSetup.exe` from the [latest release](https://github.com/ReFxFrank/Nightglass/releases/latest)
installs per-user to `%LOCALAPPDATA%\Programs\Nightglass`, with no UAC prompt. It adds:

- **Nightglass** and **Nightglass - Stop** in the Start Menu, and optionally on the Desktop
  (ticked by default). Starting Nightglass while it runs just opens the dashboard.
- An **Add/Remove Programs** entry.
- Two opt-in boxes, unticked by default: **Start Nightglass when I sign in** and
  **Include Nightglass Strip**. Installing the strip only puts it in place; switch it on
  in **System** when you want it.

Running a newer installer over an existing install upgrades it in place, and it stops the
running Nightglass (and any strip started from that folder) first.

**Over a Burnglass or Pulse install**, the installer keeps that install's folder
(`%LOCALAPPDATA%\Programs\Burnglass`, or `Programs\Pulse` for installs made by Pulse or
`pulse.exe --install`), installs `nightglass.exe` there and refreshes the `burnglass.exe`
and `pulse.exe` twins that already exist beside it, because your status line, hooks, pins
and the sign-in entry may point at an old name. It replaces the old shortcuts and
Add/Remove Programs entry with Nightglass ones and points the sign-in entry at
`nightglass.exe`. A new install goes to `Programs\Nightglass`. `BurnglassSetup.exe` links
and downloads still work (the release carries the file under both names). See
[Upgrading from Burnglass](upgrading-from-burnglass.md) and
[Upgrading from Pulse](upgrading-from-pulse.md).

**Phone access after an installer upgrade:** the installer points the sign-in entry and
the shortcuts at `nightglass.exe`, even in a folder upgraded from Burnglass or Pulse.
Windows Firewall keys its rules on the program file, so the first start of that file asks
again. If the prompt was missed (silent install, start at sign-in) or dismissed, paired
phones time out while System still says the listener is on. Allow `nightglass.exe` on
**Private** networks under Windows Security → Firewall & network protection → Allow an
app through firewall. A one-click update keeps the file name and doesn't trigger this. See
[Privacy & security](privacy-security.md).

**Uninstalling** removes the program folder, shortcuts, the Add/Remove Programs entry and
the sign-in entry (only when it points into that folder). It **keeps `~/.burnglass`**
(config, budget, plan cost, history) and `~/.pulse`.

## Portable exe

Put `nightglass.exe` in a permanent folder and double-click it. Nightglass starts in the
background (no console window) and opens `http://localhost:4747`.

- Double-clicking again while it runs just opens the dashboard.
- `nightglass.exe --stop` (or **Stop** in the dashboard) stops it.
- `nightglass.exe --install-shortcuts` adds **Nightglass** and **Nightglass - Stop**
  shortcuts to your Desktop.
- `--no-open` starts it without a browser; `--no-daemon` keeps it in the console window.
- The log is `~/.burnglass/burnglass.log`, and **System** shows its latest lines.
- The binaries are unsigned, so SmartScreen may warn the first time: click
  **More info → Run anyway**.

### Install from the portable exe

`nightglass.exe --install` does the installer's job from a terminal: it copies the exe to
`%LOCALAPPDATA%\Programs\Nightglass` (or to the folder the installer or an earlier Burnglass
or Pulse install already uses), adds Start Menu and Desktop shortcuts and an Add/Remove Programs
entry. `nightglass.exe --uninstall` undoes that, along with the sign-in entry.

Both only touch shortcuts, sign-in entries and Add/Remove Programs entries that point into
their own folder, and both refuse a folder the installer manages (use Add/Remove Programs
for that one). Your `~/.burnglass` folder is kept.

## Updates

**System** shows when a release is out; **Update** downloads the release's exe, checks
its sha256 digest against GitHub, swaps it in with rollback if anything fails, restarts
and reloads your page on the new version. The exe keeps its file name and path, so
shortcuts, the sign-in entry and your Claude Code status line keep working: a copy
installed as `burnglass.exe` or `pulse.exe` stays under that name. When the install folder
also holds the `nightglass.exe`, `burnglass.exe` or `pulse.exe` twins, they are refreshed too. (Run from a
source checkout, **System** links to the release instead.)

Nightglass checks GitHub's latest regular release, so a release candidate you're running
is offered the final release, and only a newer version is ever installed, never an older
one. If a release has no published sha256 digest for your file, **System** links to the
release page instead of installing it. The Linux and macOS binaries update the same way.

`--no-update-check` or `{"updateCheck": false}` turns the check off.

## Start with Windows

Opt-in, from the **Start with Windows** toggle in **System**, the installer's box, or:

```bat
nightglass.exe --startup on
nightglass.exe --startup off
nightglass.exe --startup status
```

It writes one per-user value named `Pulse` under
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` that starts the server with
`--no-open`, so nothing pops up at sign-in. The value keeps its Pulse-era name on
purpose: the toggle, the installer and `--install` share this one entry, so you never get
two copies starting. Remove it from the same toggle or from Task Manager's Startup tab.

## Tray icon

<img src="../.github/assets/tray.png" alt="The four tray icon states on a dark and a light taskbar: idle or no data, OK below the first threshold, a yellow ring at 80 percent and a red barred disc at 95 percent, with the real icons at taskbar size" width="790" height="612" />

An opt-in notification-area icon: the **Tray icon** toggle in **System**, `--tray`, or
`{"tray": true}`.

**The icon** is the Nightglass mark with a status for your Claude 5-hour window (your weekly
window when there is no current 5-hour reading, as on a verified Ultra plan, which has
none). Shape carries the state, so it reads without colour:

| Icon | Meaning |
| --- | --- |
| Plain mark | At rest: account meters off, no reading (not logged in), a stale 5-hour reading, or still loading |
| Solid green dot | Below your first alert threshold |
| Yellow ring | From your first threshold (80% by default) |
| Red disc with a white bar | From your second threshold (95% by default) |

The levels follow your `alertThresholds`, like the dashboard. The status needs
[account meters](limits-and-budgets.md#account-meters) on; without them the icon stays
at rest. Crisp icons are drawn for 16, 20, 24 and 32 px and picked for your display
scaling. The percentage is in the tooltip, never painted on the icon.

**Using it:**

- The **tooltip** shows today's spend and your 5-hour and weekly % (on an account without a
  5-hour limit, the weekly % and *(no 5h limit)*).
- **Left-click** opens the mini view in its own app window.
- **Right-click** offers *Open dashboard*, *Open mini overview*, *Stop Nightglass* and
  *Exit tray*.
- Windows hides new tray icons behind the `^` chevron; drag Nightglass out once to pin it.
- With the tray on, account meters refresh at most every 5 minutes when the dashboard
  isn't open (15 otherwise), so the icon stays current.
- The icon closes together with Nightglass (Stop or an update), and turning the toggle off
  removes it within about 30 seconds. It only runs beside a server bound to `127.0.0.1`.

### When the icon doesn't appear

The **Tray icon** row in **System** says what's going on: *Icon running*, *Starting…*,
*Checking…*, *No check-in* or *Not running*. When the icon couldn't start, the row shows
the exit code, PowerShell's own message and a hint for the likely cause, and offers
**Retry**. Common causes:

- A **Group Policy** blocks PowerShell scripts on the PC, so the icon can't run there.
- An **antivirus** blocked `tray.ps1`; allow it, then Retry.
- PowerShell runs in **Constrained Language mode** (an AppLocker or WDAC policy).
- Another tray process holds the icon but isn't answering; end the `powershell.exe`
  running `tray.ps1` in Task Manager, then Retry.
- It couldn't reach the server on `127.0.0.1`.

The tray's own output goes to `~/.burnglass/tray-error.log`, and `burnglass.log` gets a
line saying how it ended. An unexpected error inside the tray is logged and the tray
closes quietly instead of showing an error dialog.

## Nightglass Strip

<table>
  <tr>
    <td align="center"><img src="../.github/assets/strip-open.gif" alt="Animation: the Nightglass Strip on the Windows taskbar, showing Claude and Codex percent used, is clicked and its popover rises into place" width="408" /></td>
    <td align="center"><img src="../.github/assets/strip-popover.png" alt="The Nightglass Strip popover: total spend donut by source, Claude and Codex limits as percent-used bars, spend rows and daily trend bars" width="372" height="1088" /></td>
  </tr>
</table>

Your usage right on the taskbar: a slim transparent strip with each provider's **% used**,
alternating with its 30-day spend. The numbers turn amber at your first alert threshold
and red at the last (80% / 95% by default). Without a 5-hour window (a verified Ultra
account, or no current 5-hour reading), a provider shows its weekly % over a small `wk` tag,
never in the 5-hour spot. Drag it where you like; the position is remembered.

**The popover** (click the strip) is the dashboard in miniature: *% used* limit bars with
threshold ticks, the projection at reset (*→ N% at reset*) and reset countdowns; a total
spend donut by source in the dashboard's colours and labels (your custom-source labels
too; more than six sources show as the top five plus *Other*) for Today, 7 Days or
30 Days; and per-provider spend rows with daily trend bars, today in the accent colour.
It opens like a Windows 11 flyout, rising into place with its data already filled in,
and simply appears when Windows' *Animation effects* are off. **Open dashboard** at the
bottom opens the full page. Right-click the strip for *Open dashboard*, *Quick view*,
*Refresh*, *Reset strip position* and *Quit strip*.

The strip reads everything from your local Nightglass server, so its numbers match the
dashboard. It's a separate small program (C# and WebView2); the Nightglass server itself
still has zero runtime dependencies.

### Set it up

1. Get `nightglass-strip.exe`: tick **Include Nightglass Strip** in the installer, or
   download it from the release and put it next to `nightglass.exe` (or in
   `~/.burnglass/bin`).
2. Switch **Nightglass Strip** on in **System** (`{"strip": true}`). Nightglass starts it
   now and every time Nightglass starts.
3. To turn it off, switch it off again; the strip closes itself.

Nightglass looks for the strip next to its own exe (`nightglass-strip.exe`, then the older
`burnglass-strip.exe`, then `pulse-strip.exe`), then in `~/.burnglass/bin` (same order),
then in `~/.pulse/bin`. `stripPath` points it at a copy anywhere else. It won't start a
second strip while any of the three file names is running.

### Updates

A one-click update of Nightglass updates the strip too. On the first start after the
update, Nightglass checks the strip next to its exe and in `~/.burnglass/bin` against the
**same release**. A file that differs is replaced from one download of the release's
strip, checked for size and sha256 (no published checksum, no replacement), under its own
file name (an existing `burnglass-strip.exe` or `pulse-strip.exe` stays under its name);
the old file is kept as `.old` until the next start. If Nightglass started the
strip for you, it closes the old one and starts the new one once.

- A strip found only in `~/.pulse/bin` is left alone; a current copy goes into
  `~/.burnglass/bin` and is used from then on.
- A failed strip update is retried at the next start and, while Nightglass keeps running,
  after 30 minutes (doubling, at most five attempts per version). **System** shows the
  failure and when it will try again, then a link to the release.
- Nothing happens with `--no-update-check` / `{"updateCheck": false}`, or when
  `stripPath` points at your own strip.

### Good to know

- The strip's *Last 7 Days* covers 7 calendar days, while the dashboard's uses a rolling
  168 hours, so the two can differ slightly.
- The popover's spend donut lists custom sources under their own labels, but its
  per-provider cards and the taskbar's Claude price still count custom sources as Claude.
- The strip keeps its files in `~/.burnglass` (`strip.json`, cached data, the unpacked
  popover in `strip-web/` and a WebView2 profile in `webview-strip/`).

Nightglass Strip is ported from
[openusage-windows](https://github.com/CheesyPoofs346/openusage-windows) (MIT, see
[`strip/LICENSE-openusage`](../strip/LICENSE-openusage)). Credit where due: their strip
design is excellent.
