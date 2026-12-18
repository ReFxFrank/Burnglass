# Privacy & security

What Nightglass reads, what it writes, every network call it can make, and how its local server is protected.

[← Back to the README](../README.md) · [All docs](README.md)

---

**In short:** Nightglass runs on your machine, binds to `127.0.0.1`, only reads your
agents' logs, and never sends your usage anywhere. With the update check off, nothing
opted in and amounts in US dollars, it makes no network calls at all.

## What it reads (read-only)

- `~/.claude` (or `CLAUDE_CONFIG_DIR`): Claude Code's transcripts, its live-session
  files, `settings.json` (to check that your status line and effort hook point at a file
  that exists, and for the optional effort hook, a saved effort level and the `ultracode`
  setting, which it also reads from Claude Code's managed-settings.json policy file) and, with account
  meters on, the login token.
- Claude Code's global config file (`~/.claude.json`, or `.claude.json` in
  `CLAUDE_CONFIG_DIR`): only its `oauthAccount` block, to tell which Claude account is
  signed in. Nightglass keeps an opaque id (a hash), the display name, a **masked** email,
  the organization name (any email in it masked) and the plan name; everything else in
  the file is dropped as soon as it is read. Plus the change time of
  `.credentials.json` to tell a real login change from another app rewriting the account
  block, and, with account meters on and no plan in that block, the plan word
  (`subscriptionType`, e.g. `max`) from that same credentials file, which the account
  meters already read. The token in it is
  never stored. From Claude Desktop's sessions in `~/.claude/projects`, the account id each
  one records, kept only as the same opaque hash, to tell which account Desktop uses.
- `~/.codex` (or `CODEX_HOME`): Codex's rollouts (`sessions/` and `archived_sessions/`,
  compressed `.jsonl.zst` ones included) and, with account meters on, the login token.
- Claude Desktop's session titles (its `claude-code-sessions` folder in the app's data
  folder), to name Desktop sessions in **Recent sessions**.
- The other agents' logs (Gemini CLI, Antigravity, Continue, Cline, Roo Code) and your
  custom-source files.

Nightglass never writes, moves or deletes anything in those places. The status-line and
effort-hook setup commands only **print** a snippet for you to paste. With **Keep the
Claude login fresh** on (opt-in), Nightglass *runs Claude Code’s own CLI* when the saved
login is rejected, and Claude Code then renews its own login, writing its own files as it
always does (see [Login tokens](#login-tokens-account-meters)).

## What it writes

**Only `~/.burnglass`** (or the folder `NIGHTGLASS_HOME` names): config, logs, the history
archive and caches. See [Configuration](configuration.md#files-in-burnglass) for the list.

The exceptions are things you explicitly ask for, all per-user and reversible:

- **Start with Windows:** one value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
- **The installer or `--install`:** the program folder, Start Menu and Desktop shortcuts,
  and an Add/Remove Programs entry. `--install-shortcuts` adds Desktop shortcuts.
- **Updates:** a one-click update replaces Nightglass's own executable (and its `burnglass.exe` /
  `pulse.exe` twins, when the install already had them), and on Windows the first start after it refreshes a
  Nightglass Strip executable next to it or in `~/.burnglass/bin`.

Uninstalling never deletes `~/.burnglass` or `~/.pulse`.

### The old `~/.pulse` folder

Read once to copy your settings to `~/.burnglass`, then kept as a backup. Nothing in it is
ever moved or deleted. Afterwards Nightglass writes there only to keep companions from
Pulse 1.x working (a mirrored `server.json`, a refreshed `tray.ps1`) and to remove your
Meshy API key from the old `config.json`, so the key doesn't linger in a backup you think
is inert. A `~/.pulse` that Pulse never wrote (PulseAudio uses the same name) is left
completely alone.

## Network calls, exhaustively

1. **GitHub (on by default):** the version check and the community download and star
   counters. They read **public** data (the latest version, release download totals, the
   star count) and send **nothing about you**. Clicking **Update** downloads the
   sha256-verified release asset, and the first start after that update downloads the
   same release's strip when a Nightglass Strip is installed (Windows). `--no-update-check`,
   `NIGHTGLASS_NO_UPDATE_CHECK=1` or `{"updateCheck": false}` turns all of this off.
2. **Account meters (opt-in):** `api.anthropic.com` and `chatgpt.com`: Codex token
   totals from `/backend-api/wham/profiles/me` and plan limits from
   `/backend-api/wham/usage`. Each uses that provider's own login token (below).
   Nightglass keeps only the numbers it shows, never the account or user id in those
   replies.
3. **Meshy credits (opt-in):** `api.meshy.ai`, with the API key you paste.
4. **Anthropic API usage (opt-in):** `api.anthropic.com/v1/organizations/…` (the
   organization's usage and cost reports), with the Admin API key you paste. Read-only
   report endpoints; nothing about your local usage is sent.
5. **Exchange rates (only with a non-USD currency):** the European Central Bank's public
   daily reference rates (`www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml`), about
   twice a day, only while a currency from its list is in use for display, a budget or a
   plan price, and never with a fixed rate you typed. It's a plain download of a public
   file: nothing about you or your usage is sent. With US dollars (the default) it never
   happens.

The **status line** passes Claude Code's own 5-hour and weekly readings to the local
Nightglass server (loopback only, never the network), tagged with a short hash of the
session id (never the id itself) and Claude Code's API-time counter so a new reading can
be told from a redraw. A gateway spend limit in Claude Code's input is only printed in the
status line, never sent. Nightglass keeps a short in-memory log
of its own usage checks for the dashboard's *Why?*; it reads Claude Code's `settings.json`
only to name another status-line tool there (the command itself never leaves the server).

**Discord presence** (opt-in) talks to the Discord desktop app over its **local** socket,
not the network. If you use `https://` image links, Discord's image proxy fetches them,
not Nightglass.

**No usage data ever leaves your machine.** There's no CDN, no external fonts, no
analytics, no telemetry and no phone-home.

## Login tokens (account meters)

- Nightglass reads Claude Code's token from `~/.claude/.credentials.json` or, on macOS,
  the login Keychain, and Codex's from `~/.codex/auth.json`. Both are read **read-only**.
- A token is never logged, never shown, never written, never included in a payload or an
  export, and sent **only** to its own provider's endpoint.
- Nightglass never mints or refreshes a token; it uses the login those tools already saved.
- **Keep the Claude login fresh** (opt-in, off by default) doesn’t change that: when a
  check finds the saved Claude login rejected, Nightglass starts Claude Code’s own CLI
  (`claude auth status`, then if needed one short `claude -p` request on Haiku) and lets
  Claude Code renew its login. The CLI’s requests are Claude Code’s, not a new network
  call of Nightglass’s. What `claude auth status` and the request print is never read,
  kept or logged (only the exit code); the one output read is `claude --help`, scanned in
  memory for flag names. Nightglass only checks whether the credentials file’s change
  time and size moved. It runs in the folder `~/.burnglass/claude-renew` (a private,
  freshly made temp folder instead when the data folder is the old `~/.pulse`), without
  the variables that mark a nested Claude Code session and without the ones that would
  make it use something other than your saved claude.ai login (`ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, the
  Bedrock / Vertex / Foundry switches, model overrides) — so it never bills an API key
  or calls a proxy. An `apiKeyHelper` or `env` block in your own Claude Code
  `settings.json` still applies to it, as to any Claude Code session. At most once per
  rejected login and 6 times a day; both survive a restart
  (`~/.burnglass/claude-renew.json` keeps only file fingerprints and times).
- The saved meter reading (`~/.burnglass/meters-cache.json`) holds percentages and reset
  times only, never a token (after a rejected login also the credentials file's change
  time and size, never its content). Turning meters off deletes it.
- After a 429, the dashboard's **Why?** may read the script your Claude Code status line
  runs (only a file under your profile, at most 64 KB) to see whether it hands off to
  Nightglass's `--statusline`. Read-only; the content is never logged, stored or sent.
- `~/.burnglass/accounts.json` (several Claude accounts) holds an opaque account id, the
  display fields above, your labels, when each account was signed in, and each account's
  last percentages. Never a token, nothing derived from one, never a raw email or account
  UUID. Turning meters off deletes the saved percentages; labels stay.

## Keys you paste (Meshy, Anthropic Admin API)

Meshy and the Anthropic Admin API are the only services Nightglass authenticates to with a
key **you** supply. The same rules hold for both: the Meshy key goes only to
`api.meshy.ai`, the Admin API key only to `api.anthropic.com` (in the `x-api-key`
header; redirects are not followed, so it can't be sent on to another host).

- It's stored in `~/.burnglass/config.json` (`meshyApiKey` / `anthropicAdminKey`). The
  dashboard sends it in a request body, never a URL.
- It's sent only to its own service, in a request header.
- It's never logged, never put in a URL, and never included in the dashboard payload or
  exports; the payload only says whether a key is set.
- A `config.json` that holds a key is readable by you only on Linux and macOS: a new one
  is created that way, an existing one is tightened to 0600 when the key is saved.
- An Admin API key can read (and an admin can manage) the whole organization. Nightglass
  only calls the usage and cost report endpoints with it; revoke it in the Console if you
  stop using this feature. Turning the feature off keeps the key until you remove it;
  **Remove key** works while it's off too, with no request to Anthropic.

## The local server

- It binds to `127.0.0.1` by default, so it isn't reachable from the network. `--host 0.0.0.0`
  exposes it and prints a warning; for a remote machine, use an SSH tunnel instead (the
  [VPS installer](../README.md#ubuntu-vps-one-command) sets it up that way).
- **Endpoints with side effects** (stop, update, every toggle) are POST-only,
  loopback-only, check the `Host` header, and require a custom `X-Pulse: 1` header, so web
  pages you visit can't trigger them.
- **Data reads** check the `Host` header too on a loopback bind, which blocks
  DNS-rebinding attacks.
- The dashboard is served from the same process, with no third-party scripts.

## Phone access

Off by default. Turning it on (**System → Integrations → Phone access**) starts a **second,
view-only listener** on your home network, on the main port + 1 (4748 by default; the
main port − 1 if the main port is 65535; `phonePort` to change it). The main server stays
on `127.0.0.1`, so the tray icon, the strip and every setting keep working exactly as before.

- **Pairing.** The dashboard shows a QR code holding a random 256-bit code. The code rides
  in the part of the link after `#`, which browsers never send to a server. The phone's
  pairing page posts it once, gets a cookie (`HttpOnly`, `SameSite=Lax`, derived from the
  code rather than the code itself) and removes the code from the address bar and history.
  The code is kept in `config.json`; it never appears in `/api/summary`, an export or a log.
  The dashboard gets only a short fingerprint of it (`codeId`, 8 characters of its hash),
  which it uses to notice that a QR code on screen is out of date.
- **Nothing for unpaired devices.** Without the cookie, every page answers 401 with a
  "not paired" page that carries no data. Wrong codes are rate-limited per device (10 tries
  per 10 minutes, counted as each try arrives). If a browser doesn't keep the cookie, the
  page says so and asks you to allow cookies for that address.
- **Limits.** The listener takes at most 256 connections and drops a client that hasn't
  sent its request within 10–15 seconds.
- **View only by default.** A paired phone can read the dashboard and download exports. Every other
  route, including every setting, Stop, Update and the server log, answers 403 before
  it reaches the server, and the phone's dashboard hides those controls.
- **Edit rights, per phone, opt-in.** **Pair a phone that can edit** on the PC shows a
  second QR code that works ONCE, for one phone, for 10 minutes (a phone already paired
  view only can scan it too). That phone gets a second cookie and may then change the
  budget, the plan cost, per-account plan costs, labels and Forget, and the display
  currency, and check for and install updates — nothing else: Stop, API keys,
  integrations, the meters and phone access itself stay on the PC (403). Each such
  request also needs the `X-Nightglass` header (`X-Burnglass` and `X-Pulse` are accepted too), so another web page can't send it.
  `config.json` keeps only a hash of the edit code (`phoneEditors`). **Revoke editing**
  takes one phone back to view only; **New code** and turning phone access off revoke
  every phone's edit rights.
- **Home network only.** The listener answers private addresses (`10.x`, `172.16–31.x`,
  `192.168.x`), link-local addresses and `100.64.0.0/10` (Tailscale); anything else gets 403.
- **Revoking.** **New code** unpairs every phone at once; turning phone access off does
  too, and deletes the code. If `config.json` can't be saved (read-only, or locked by
  antivirus or OneDrive sync), Nightglass says so instead of reporting the phones as
  unpaired: **New code** then changes nothing, and **off** stops the listener only until
  the next start.
- **Pausing by hand.** Setting `"phoneAccess": false` in `config.json` shuts phones out at
  once (Nightglass checks the file on every phone request and closes the listener), but it
  keeps the code: setting it back to `true` by hand lets the same phones in again. Turning
  phone access on from the dashboard after such an edit makes a new code, so phones paired
  before have to scan again. To unpair phones, use **New code** or the switch.
- **Not on the old Pulse folder.** While Nightglass still uses the old `~/.pulse` folder as
  its data folder (the move to `~/.burnglass` failed, `NIGHTGLASS_HOME` points there, or
  `~/.burnglass` and `~/.pulse` are one folder through a link), phone access can't be
  turned on, so the pairing code is never stored in that folder. The dashboard says which
  of these applies.
- **Plain HTTP.** Traffic between the phone and the PC isn't encrypted (a certificate the
  phone trusts would need setup Nightglass doesn't do). Use it on a network you trust, not
  on public Wi-Fi.
- **The cookie is a key.** It lasts a year, and browsers don't keep cookies apart by port:
  a paired phone also sends it to any other web service it opens on your PC's address (a
  dev server, a media server, a home-automation page). Anything there that logs request
  headers could capture it, and it keeps working from your network until **New code**: if
  one of those services might have logged it, press **New code**.
- **Windows Firewall** asks the first time the listener starts. Allow it on **Private**
  networks only, and set your home Wi-Fi to Private.
- **After an upgrade that changes the program file, Windows asks again.** Firewall rules
  belong to one program path. The Nightglass installer points the sign-in entry and the
  shortcuts at `nightglass.exe`, even in a folder upgraded from Burnglass (`burnglass.exe`)
  or Pulse (`pulse.exe`), and that file has no rule yet. If nobody answers the prompt (a
  silent install, a start at sign-in), or it is dismissed, Windows blocks the new file.
  System still says the listener is on, but paired phones time out. To fix it, allow
  `nightglass.exe` on **Private** networks under Windows Security → Firewall & network
  protection → Allow an app through firewall, and remove any block rule for it. A one-click
  update keeps the file name, so it doesn't trigger this.

## Visible to others by design

- **Discord Rich Presence** shows your usage (and, unless you turn it off, your model,
  effort and session count) to anyone who can see your Discord profile. It's off by default.
- An `https://` image link in a Discord slot is visible to anyone who can see your presence.
