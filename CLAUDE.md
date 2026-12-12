# CLAUDE.md — working notes for agents on this repo

Burnglass (**formerly Pulse**, renamed in v2.0.0) is a **local,
zero-runtime-dependency usage dashboard** for Claude Code and OpenAI Codex
(plus Gemini CLI, Antigravity, Continue, Cline and Roo Code, read from their
own local logs). One Node server file + a prebuilt React frontend, shipped as
single-file executables. Owner: frank (ReFxFrank). The repo has been renamed
twice: `claudeusage` → `Pulse-Usage-Monitor` → `Burnglass` (session tooling
may still address it by an old name; git remotes and the GitHub API redirect
— which is also why an old name must NEVER be reused, see Frozen identifiers).
Many internal names still say "pulse" ON PURPOSE (the `PULSE_VERSION`
constant, `PULSE_*` env aliases, the `X-Pulse` header, `pulse-*` localStorage
keys, the `Pulse` Run value…): read "Frozen compatibility identifiers" before
renaming anything that still says pulse.

## Hard rules — never break these

1. **Read-only sources:** Burnglass only ever READS `~/.claude` and
   `~/.codex` (and the other agents' logs, custom-source files, and Claude
   Code's file-based managed policy — `managed-settings.json` +
   `managed-settings.d/`, read only by `--mode-hook` at a startup SessionStart,
   for the `ultracode` / `disableWorkflows` keys). Never
   write, move, or delete anything under those trees — that includes Claude
   Code's `settings.json`: the status line / effort hook check is READ-only
   detection, the setup commands only PRINT snippets.
2. **Zero runtime dependencies:** `server.js` uses Node ≥ 18 builtins only.
   The React toolchain (web/) is build-time only. Don't add npm deps to the
   server, ever. New protocols get hand-rolled (see the Discord IPC client).
3. **`~/.burnglass` is the ONLY writable location** (config, logs, history,
   caches, effort sidecar; `BURNGLASS_HOME` overrides, `PULSE_HOME` is a
   permanent alias; a pinned home is used verbatim and never migrated).
   Documented exceptions, and nothing else:
   (a) the opt-in **run-at-startup** value under `HKCU\…\CurrentVersion\Run`
   — its value NAME stays **`Pulse`** forever (frozen: the installer, the
   toggle and `--install` must share ONE slot or a portable copy and an
   installed copy both start at sign-in) — and the `--install` / installer
   footprint (Start Menu/Desktop `.lnk`s, the HKCU Add/Remove Programs key,
   and the compat `pulse.exe` twin beside `burnglass.exe` in an upgraded
   install dir). Opt-in, per-user (never admin), reversible from the same
   UI; `--install`/`--uninstall` only touch Run values, shortcuts and ARP
   keys that point into their OWN folder, and refuse an Inno-managed folder
   (`unins000.exe` present). The legacy `Pulse*.lnk` / `Uninstall\Pulse` are
   only ever read or deleted on an explicit action, never newly created.
   The one-click update's in-place writes beside the RUNNING exe belong to
   the same footprint: its own swap (`.download` / `.old`), the compat twin,
   and — on the `--after-update` start only — the strip exes that already
   exist there (`burnglass-strip.exe` / `pulse-strip.exe`, each under its own
   name, with `.download` / `.old`; `refreshStripAfterUpdate`). The strip
   refresh NEVER writes inside `~/.pulse`: a strip found only in
   `~/.pulse/bin` gets a fresh copy in `<home>/bin`, and a home or exe folder
   inside `~/.pulse` skips it.
   (b) the **legacy home `~/.pulse`** (Pulse ≤ 1.34). Before the one-way
   migration it IS the home (short-lived commands and a not-yet-migrated
   server read/write it), and a FAILED migration keeps running on it
   (degraded, retried next start). After a successful migration exactly
   THREE compat writes touch it, all gated on the file already existing:
   mirroring `~/.pulse/server.json`, refreshing `~/.pulse/tray.ps1` (v1 tray
   respawn loop), and stripping `meshyApiKey` from `~/.pulse/config.json`
   (after the copy, and whenever v2 changes or clears the key — the user
   supplied it, so it must not survive in a backup they think is inert).
   Compat applies only when `~/.pulse` holds a Pulse file (`isPulseHome` —
   PulseAudio also owns a `~/.pulse`) and is NOT the live home by identity
   (`sameEntry`: dev+ino, realpath fallback — a `~/.pulse` ↔ `~/.burnglass`
   link, or a linked `config.json`, is one home, so the "backup" scrub
   would delete the live key). The strip, when its home IS `~/.pulse`,
   puts its extracted UI + WebView2 profile under
   `%TEMP%\burnglass-strip\` (`AppPaths.ScratchPathOf`) instead.
   Nothing under `~/.pulse` is ever moved, renamed or deleted — so a run
   whose home IS `~/.pulse` (degraded, pinned or linked) writes no file that
   Burnglass later deletes (`meters-cache.json` stays in memory,
   `metersCachePath()` null) and skips the strip refresh (so its retry
   marker `strip-refresh.json` only ever lives in `~/.burnglass`).
   (c) the migration **staging dir** `~/.burnglass.migrating-<pid>-<6hex>`,
   a sibling of the new home: it gets the `BURNGLASS-MIGRATION-STAGE`
   sentinel BEFORE anything else, and cleanup only ever deletes dirs that
   match `^\.burnglass\.migrating-\d+-[0-9a-f]{6}$` AND hold the sentinel
   (sentinel removed last). Never widen that pattern into a glob sweep of
   `$HOME`.
   Neither home is ever deleted by `--uninstall` or the uninstaller.
4. **Binds 127.0.0.1** by default; all state-changing endpoints require
   POST + `X-Pulse: 1` + loopback + Host allowlist (`allowMutation`), and all
   GET /api routes have a DNS-rebinding guard (`allowRead`); an `/api/…` path
   no handler claims answers a JSON 404 `{ok:false,error:'unknown API route'}`
   after that guard (before rc.3 it fell through to the SPA's index.html with
   a 200, which `postJson` read as success). ONE opt-in exception to the
   loopback bind: **phone access** (`phoneAccess === true`) adds a SECOND,
   paired, VIEW-ONLY listener on 0.0.0.0:(`phonePort`, else main port + 1; − 1 at 65535) — the main server
   stays on 127.0.0.1 and every mutation keeps the loopback rules; see the
   Phone access feature row. The wire header
   stays **`X-Pulse`** (`X-Burnglass: 1` is accepted as an alias), and
   `requestShutdown` must keep SENDING `X-Pulse` so a v2 can stop a running v1.
5. **Credentials:** OAuth tokens are read read-only, never logged, never in
   payloads, and sent ONLY to their own provider's endpoint. The two keys the
   USER pastes (Meshy, the Anthropic Admin API key) follow the same rules and
   travel only in a POST body to the server, never a URL. Sync throws in
   `fetchUrl` are routed to callbacks (corrupt cred files must never 500).
6. **Network calls, exhaustively:** GitHub version check + community-reach
   counters (both opt-out, same `updateCheck` gate, public data only, repo
   `UPDATE_REPO = 'ReFxFrank/Burnglass'`) + on the `--after-update` start of
   a packaged Windows exe the SAME release's strip asset (release by tag
   `v<PULSE_VERSION>`, same `updateCheck` gate, public data, nothing sent),
   api.anthropic.com + chatgpt.com meters (opt-in; chatgpt.com = GET
   `/backend-api/wham/profiles/me` token totals AND GET
   `/backend-api/wham/usage` plan limits, both under the ONE
   `codexAccountUsage` consent with the same token + headers, wham/usage only
   by the port owner), api.meshy.ai balance +
   task history (opt-in, Bearer key from config), api.anthropic.com
   Admin API organization reports (opt-in `anthropicApi` + an Admin key the
   user pastes: GET `/v1/organizations/analytics/usage` + `/cost` with the
   `analytics-usage-cost-2026-08-24` beta header, and the hourly
   `/v1/organizations/usage_report/messages`; port owner only; `x-api-key`
   header, `redirects: 0`), the ECB's public daily
   reference rates (`eurofxref-daily.xml`, ONLY while a non-USD ECB currency is
   in use for display / a budget / a plan that no typed rate covers, only by the
   port owner, nothing sent — the owner chose this over typed-only rates on
   2026-09-30), Discord local socket (opt-in, not network). Usage data never
   leaves the machine — the reach counters are PUBLIC GitHub numbers read IN,
   never anything sent OUT. Meshy and the Anthropic Admin API are the ONLY
   endpoints Burnglass authenticates to with a key the USER supplies rather
   than one another tool already wrote; each key is never logged, never in a
   payload (only `hasKey`), never in a URL, and goes nowhere but its own host
   (api.meshy.ai / api.anthropic.com).

## Frozen compatibility identifiers (do NOT rename)

Old and new processes coexist during every upgrade (a v1 tray / strip /
status-line copy talking to a v2 server, a v2 parent stopping a v1 server,
v1 updaters reading a v2 release). Renaming any of these buys nothing a user
can see and breaks that handoff:

- Installer `AppId` GUID `{76C28179-9CBE-42EA-B9E6-7BE166115AD3}` (the
  upgrade identity), the Inno task names (`desktopicon`/`startup`/`strip`)
  and the `StopPulse` RunOnceId.
- HKCU Run value NAME **`Pulse`** (data points at `burnglass.exe` after an
  installer run; a self-updated `pulse.exe` keeps its own path).
- `X-Pulse: 1` request header; port 4747; every CLI flag; every `/api` route,
  method and response shape (`/api/health`, `/api/statusline`, `/api/summary`
  are parsed by old trays/strips — additive changes only). ONE exception,
  removed in 2.0.0-rc.3: POST `/api/openusage/enable|disable` (only the
  same-version dashboard ever called them — no tray, strip, status line,
  `--stop`/`--summary` or updater did), now a JSON 404. Every other route
  stays frozen.
- Mutex names `PulseTray<port>` and `PulseStrip_SingleInstance`.
- localStorage keys `pulse-graphics`, `pulse-alerted`, `pulse-source-filter`,
  `pulse-period`, `pulse-theme` (+ the new `pulse-home-notice` and
  `pulse-dismissed-notices`, same prefix).
- `PULSE_*` env vars (permanent aliases; `BURNGLASS_*` wins, an empty
  `BURNGLASS_X=` never masks a real `PULSE_X`); the `PULSE_VERSION` constant
  name (make-exe's drift check greps it; `BURNGLASS_VERSION` also accepted).
- The built-in animated Clawd links (`DISCORD_DEFAULT_ART_BASE` = the
  `v2.0.0` tag's `.github/assets/discord/` via raw.githubusercontent.com): every
  2.0.1+ presence shows them, so the tag and those four `-512.gif` files at it
  must stay forever.
- The built-in animated Codex / Antigravity links (`DISCORD_EXTRA_ART_BASE` =
  the FULL merge commit `6ded8285b7f84b7098ebdee062d5c4aec42eb6b5` of PR #4,
  no tag held them yet): the eight `codex-*-512.gif` / `antigravity-*-512.gif`
  files at that commit must stay forever too.
- Discord client id `DISCORD_CLIENT_ID_DEFAULT` and the art keys `claude`,
  `codex` and **`pulse`** (the idle key — the art behind it is swapped, the
  key is not; a new key would blank the idle art until uploaded + cached).
- Release asset aliases: EVERY 2.x release must also carry byte-identical
  `pulse.exe`, `pulse-linux`, `pulse-macos` (+ `pulse-strip.exe`) — v1.x
  `platformAssetName()` matches those exact names; without them the whole
  installed base can no longer update in one click (fails closed to manual).
- **Never create a new GitHub repo named `Pulse-Usage-Monitor` or
  `claudeusage`** under ReFxFrank: GitHub drops the rename redirect the moment
  an old name is reused, and every v1.x updater, reach counter and README link
  breaks at once.
- `alerts[].provider` values and other payload enums (e.g. `provider:'pulse'`
  on internal alerts) — the web app and old companions switch on them.

## Layout

- `server.js` — everything: parsers, pricing, aggregation, meters, Discord
  presence, self-update, home migration, daemon mode, HTTP server. ~8500
  lines, organized in ALL-CAPS banner sections; grep for `---` banners to
  navigate.
- `web/` — Vite + React frontend, **no UI kit** (Radix and framer-motion
  were removed in the v2 Command Center redesign); `web/dist` is committed
  (the server serves it; the SEA build embeds it). See "Web app" below.
- `build/make-exe.mjs` — Node SEA single-executable build (postject); writes
  `dist-exe/burnglass(.exe|-linux|-macos)`; errors if `PULSE_VERSION` (or
  `BURNGLASS_VERSION`) ≠ package.json version. On Windows it stamps the
  Burnglass icon + version resource into the node.exe copy BEFORE postject
  (kernel32 `UpdateResource` via powershell.exe, no deps) and falls back to a
  plain build if stamping/postject/`--version` fails (`BURNGLASS_EXE_ICON=0`
  skips it).
- `build/installer.iss` — Inno Setup 6 → `BurnglassSetup.exe`;
  `build/brand/burnglass.ico` — the app icon (exe, installer, shortcuts, ARP).
- `strip/` — Burnglass Strip, C# WinForms + WebView2 (`BurnglassStrip.csproj`
  → `burnglass-strip.exe`).
- `.github/workflows/release.yml` — 3-OS matrix (win/linux/mac arm64) via
  `workflow_dispatch` with `tag` (+ optional `prerelease`) inputs (tag pushes
  are blocked by the proxy in remote sessions — always dispatch, don't push
  tags).
- `README.md` = the product page (pitch, hero, feature tour with a picture
  per feature, quick start, short upgrade notes, docs index). Long REFERENCE
  material lives in `docs/` (`README.md` index + `configuration`,
  `limits-and-budgets`, `discord`, `windows`, `custom-sources`,
  `how-it-works`, `privacy-security`, `api`, `upgrading-from-pulse`,
  `development`); each page opens with a one-line intro and a back link to
  the README. A change to a config key, flag, route, default or file path
  must update the matching docs page (and the README only if the headline
  claim changes). Docs reference images as `../.github/assets/…`.
- `.github/assets/` — README / docs art, ALL from fixture data (sample
  numbers, `/home/you` or `C:\Users\you` paths, no update banner, no real
  reach counts): `logo.svg` / `logo-light.svg` (the Glass lockup, dark /
  light via `<picture>`); dashboard shots at 1440 dark — `hero.png` +
  `hero-light.png` (the `<picture>` pair), `limits.png`, `spend.png`,
  `breakdown.png`, `activity.png`, `meshy.png`, `system.png` (a Windows
  install look, page data rewritten in the browser), `wide.png` (2560 wide,
  scaled to 1600), `mini.png` and `mobile.png` (dark + light side by side);
  `strip-popover.png` (2×, show at `width="372"`), `strip-open.gif` (open
  animation; its taskbar strip is an HTML mock of `StripForm.Render`'s usage
  view — provider glyph + % USED, second line amber at the first threshold,
  no labels, no price — keep it in step with the real strip), `tray.png` (the four tray states), `statusline.png` (2×,
  `width="633"`) and `summary.png` (2×, `width="498"`); and `discord/` —
  the Clawd Rich Presence GIFs: 160 px `working`/`thinking`/`waiting`/`idle`
  `.gif` (shown inline), their `-512.gif` originals (for users to HOST;
  linked, never inlined — two are > 400 KB), `clawd-pixel.gif`, the
  clawd-tank MIT `LICENSE-clawd-tank.txt` and a `README.md` (source commit,
  state → slot → config key, fan-art note). **Size rule:** every image shown
  inline must stay < 400 KB (PNG at device scale 1, or 2× with an explicit
  `width` attribute); GIFs as small as practical; every `<img>` gets alt text.
- `install.sh` (VPS; reuses an existing `~/pulse` checkout / `pulse.service`
  under their old names), `burnglass.sh` / `burnglass.cmd` launchers
  (`pulse.sh` / `pulse.cmd` are shims).
- `test/` — self-contained e2e suites + mock provider servers. `bash
  test/run-all.sh` runs everything (needs only Node + curl; no real logins).

## Web app (web/src) — the v2 "Command Center"

- `App.jsx` = the frame and ALL cross-section state: rail (≥1024 px: brand
  lockup, section nav with active tracking, period radios, source
  checkboxes, all-time, Mini view, Stop), top bar, `<1024` mobile header +
  bottom `Sheet`s, page-level `WarnBar`s (unreachable, self-check,
  `HomeNotices` = the one-time migration notice / failed-migration warning /
  missing status-line or hook exe — ONE bar per missing file via
  `integrationIssues` (the documented effort hook sits under TWO hook
  events, so the payload repeats it), each dismissible per issue signature
  stored in `pulse-dismissed-notices`), the whole-page states (loading,
  unreachable, stopped, no data) and the `#mini` route. Sections receive the
  same `SectionProps` `{id, data, period, colorMap, srcFilter, thresholds,
  notify, gfx, theme, onStopped, onPeriod, viewOnly}` (`viewOnly` = a paired
  phone, `payload.access.readOnly`: hide every control that would POST).
- `sections/<Name>.jsx` + `<Name>.css` (CSS scoped under `.sec-<name>`), in
  page order: `Alerts` (strip above the KPIs), `Kpis`, `Limits` (Account
  limits grid from `meters.jsx` + `BudgetPanel` gauge + `PlanPanel` — a month
  bar click calls `onPeriod`), `Spend` (`SpendChart` from `charts.jsx`, Export
  `Menu`, By-source table, `EconStrip` = cache savings / fast mode / daily
  pattern), `Breakdown` (`ModelTable`, effort panel, `ProjectTable`),
  `Activity` (`Heatmap`, `SessionsTable`), `Meshy` (`MeshyKeyForm` shared
  with System), `System` (`ServerColumn` facts incl. data folder + Claude Code
  hooks, `Integrations` toggle grid, `DiscordImagesForm`, `LogTail`). The
  Tray icon row reads `payload.tray`'s diagnosis (`trayView`): Icon running
  (+ the ^ chevron hint) / Starting… / Checking… / No check-in / Not running
  with `lastError` (exit code, message, a `TRAY_HINTS` hint per kind, where
  `burnglass.log` + `tray-error.log` live) and Retry (re-POSTs
  `/api/tray/enable`). No OpenUsage row (retired in rc.3).
- Shared: `styles.css` (tokens — the Glass palette, dark/OS-light/forced-light
  blocks — base, 12-col grid, primitives), `ui.jsx` (Section, Panel, Btn,
  Switch, Seg, Tip/InfoTip, Menu, Sheet, MeterBar, WarnBar `tone: warn|crit|
  info`, StopButton…), `icons.jsx` (one 16 px icon set + `BrandMark` /
  `Wordmark`; `brand/` holds the mark/favicon assets Vite fingerprints),
  `effort.js` (React-free effort levels `EFFORT_LEVELS` minimal…max, then Codex's `ultra`, `EFFORT_RAMP`, `effortLabel`, `effortBars`, `effortRank` — re-exported by lib.js, unit-tested by `test/refresh-openai.test.sh`; `EffortLabel` (ui.jsx) never renders `ultra` as Ultracode), `lib.js` (formatters, `srcLabel`, `prettyModel`, `makeColorMap`,
  `meterTone`, `exportHref`, `postJson` (adds `X-Pulse`), prefs, `useSummary`).
- Brand in copy: `BRAND` only (never a literal product name; `FORMER_BRAND`
  exists solely for rename copy); paths via `homePath(data, sub)` (from
  `payload.home` — NEVER a literal `~/.pulse`/`~/.burnglass`); exe FILE
  names via `exeName(data)` (`payload.exeName`, a self-updated install is
  still `pulse.exe`) with `EXE_NAME` as the fallback; any COMMAND the user
  should type via `launchInfo(data)` — `.cmd` is `node server.js` from
  source (`packaged === false`, exeName null), `./burnglass-linux` for a
  POSIX binary, the (quoted if needed) name for a Windows exe; double-click /
  `--install-shortcuts` copy only when `.shortcuts` (packaged Windows).
  These + `integrationIssues`/`integrationRows` live in the React-free
  `notices.js` (re-exported by lib.js; unit-tested by
  `test/web-notices.test.sh`). The brand sub-line (`BrandSub`) WRAPS its
  parts instead of ellipsizing, so a pre-release version (`v2.0.0-rc.1`)
  is never cut in the 240 px rail.
- Colour only from tokens (no hex in JSX/section CSS); source colours
  `--s1…6` for SOURCES only; `--warn`/`--crit` for status only; the ember
  orange never becomes a UI token (it lives only inside the mark assets).
  No `backdrop-filter`, nothing animates forever, transitions only on
  hover/focus (lite + reduced motion drop them). 360–3840 px with no
  horizontal scroll.
- Width: NO content cap — `.content` fills `.main` at every width and the
  `.topbar` uses the same `0 var(--gutter)` padding, so its contents sit on
  the content edges (the owner runs 4K = 2560–3840 CSS px at 150–100 %
  scaling; a capped column — 1600, then a centred 2000 in rc.2's first cut —
  left a dead band the owner explicitly rejected; do not reintroduce a cap). Sections
  scale on the 12-col grid; the heatmap cells grow to 36 px via a container
  query and By-source keeps its stacked layout beside the chart (its
  side-by-side table/all-time split is ≤ 1360 px only). The rail stays pinned left. The rail is 8 px side padding + 8 px
  item padding (row content 16 px in, level with the brand mark — `.brand`
  padding 8 px); source rows (`.srcrow .opt`) use 6 px gaps and `.rail-in`
  `scrollbar-width: thin`, so "Claude Desktop" fits beside a four-figure
  amount in the 240 px rail (longer labels ellipsize, amounts never clip).
  With `scrollbar-color` set on body (inherited), Chromium 121+ IGNORES
  `::-webkit-scrollbar` — size scrollbars with `scrollbar-width`. Spend's
  side-by-side "wide By-source" container query (≥ 640 px) is nested in
  `@media (max-width: 1360px)` (only where the panel spans the row);
  Activity's `.hm-row` is an inline-size container, cell height
  `clamp(26px, (100cqi - 69px)/48, 36px)` (= half the cell width).

## Feature map (where things live in server.js)

| Feature | Key functions / constants |
|---|---|
| Claude transcript parsing | `parseFile`, `normalize`, `dedupKey`, mtime `fileCache`; per-file dedup keeps the FULLER copy of a duplicate key (more `outputTokens`; tie → the line carrying `usage.iterations`) at the FIRST line's ts — Claude Code ≥ 2.1.281 writes a subagent message as several lines (one per content block, `apiBlockIndex`) whose first line has PARTIAL streaming usage; `iterationEntries` turns each `usage.iterations[]` item of type `advisor_message` (own `model`, excluded from top-level usage, billed at the advisor's rates) into its own entry keyed `<key>:adv<i>`, model falling back to the entry's `advisorModel`, and each BILLED declined attempt of a refusal fallback (`declinedAttempts`) into one keyed `<key>:dec<i>` (both built by `iterationEntry`, flags `advisor`/`declined` set in the literal; a declined entry is a presence helper like an advisor one); parse-time marks (`iters`, advisor list, `dec`, `reqModel`) live in a parallel `marks[]` array in `parseFile` — NEVER as properties added then deleted on entries (V8 dictionary mode: +50% heap on 50k entries, caught in review) |
| Codex rollout parsing | `parseCodexFile` (`turn_context` model+effort, replay-safe keys, `preModelEntries` backfill (re-resolves `speed`)). FILES = `codexRolloutFiles()`: `sessions/` THEN `archived_sessions/` (`codexArchivedRoot`; `/archive` / thread/archive MOVE the same file, flat, same basename → same keys; archived files contribute NO `conv` — Codex never archives a live thread) + opt-in compressed `rollout-*.jsonl.zst` (Codex `local_thread_store_compression` / `rollout/compress`, ≥ 7-day-old files; plain sibling wins; `readCodexZst` = `zlib.zstdDecompressSync` (Node ≥ 22.15/23.8 — CI's Node 22.x has it; older Node warns once and caches an empty parse; a corrupt .zst warns once per file); `base` = name minus `.jsonl(.zst)` keeps keys identical in both forms). USAGE = what `info.total_token_usage` ADVANCED by (`usageAdvanced`/`diffUsage`, all six fields): a RE-EMIT (unchanged total, rate limits only — every request ≤ 0.130, still on local compaction, usage/spend-limit errors, attempts without response.completed) counts 0 but its rate_limits are read; an incomplete/resampled response (SpendingOnly: total moves, last stale) counts its delta; `last_token_usage` only when the total went DOWN (fill_to_context_window) or there is no earlier total. `cache_write_input_tokens` (≥ 0.145, subset of input, disjoint from cached) → `cacheWrite5m`. The REQUESTED service tier from the persisted `thread_settings_applied` (`thread_settings.service_tier`, state snapshot, incl. a TUI-resolved model default — GPT-6 Sol/Luna default to `priority`); Codex filters it per request (`service_tier_for_request` drops `default` and tiers the model's catalog doesn't list, flex always passes; Bedrock needs an advertised tier; guardian-reviewer requests send NONE since 0.151.0 → `tierNow()` = standard in a guardian rollout with `cli_version` ≥ 0.151), so `speed:'fast'` only when the tier is priority/fast/ultrafast AND the row has `fastMult`/`ultrafastMult` (`codexSpeedFor`); LIMITATION: Codex does not persist the snapshot for a brand-new session until resume/compaction/fork/settings change (`emit_applied` skips an unmaterialized rollout; `TurnContextItem` has NO tier), so early fresh-session turns price standard — never infer the tier from the model default, `codex exec` doesn't apply it. FORKS (`/fork`, `codex fork`, spawn_agent fork mode copy the parent's history, re-stamped, incl. its session_meta + every token_count): the FIRST session_meta is the file's own (Codex's recorder rule); in a fork (`forked_from_id`, or a later session_meta with another id) everything before the first `thread_settings_applied` whose `thread_id` is the file's own id is inherited — no entries, no rate readings, conv reset (prevTotal still advances through it); LIMITATION: Codex < 0.152 wrote no thread_id there → those forks still count their copy; the boundary is honoured only when the FIRST session_meta's `cli_version` (= the Codex that MADE the fork) is ≥ 0.152 (`CODEX_FORK_BOUNDARY_MIN`) — resuming an older fork on a newer Codex appends an owned snapshot at the RESUME point, and taking that as the boundary dropped every own turn before it; an unknown version fails open. LIMITATION: a REFERENCED (paginated, ≥ 0.147) fork copies no history but seeds its token info with the parent's last; if its first request ends before any output (aborted / errored / limit-hit after the headers) that seed's re-emit is the file's first token_count and counts the parent's last response once more (no prevTotal yet) — left alone: an "output before usage" guard could drop a real first response on paths Codex doesn't log as output. TITLE = first user prompt: legacy `user_message`, or PAGINATED (Codex ≥ 0.147.0 TUI / ≥ 0.148.0 exec; no user_message) `item_completed` `{item:{type:'UserMessage', content}}` text parts joined; subagent rollouts never set it; that item is also a 'prompt' conv step. GUARDIAN usage (Codex ≥ 0.175.0, persisted only with a `guardian` attribution): the requesting rollout's `raw_response_completed` (reviews, background review compaction, guardian-v2 classifier, `incomplete_error` too) → entry `cxr:<response_id>`, `guardian.model`, sidechain, standard tier, no effort; a reviewer's own rollout (`source.internal === 'guardian'` / `source.subagent.other === 'guardian'` / `thread_source:'guardian_review'`) counts its `token_usage_record` lines (own `thread_id` only; read in NO other rollout — Codex writes one per response everywhere) under the same key INSTEAD of its token_count entries; parseAll keeps the higher-cost copy of a `cxr:` key. WEB SEARCH: `response_item` `web_search_call` with `action.type === 'search'` (not `failed`) since the last entry → `webSearches` on the next token_count entry → `openaiSearchCost(e, p)` in costForEntry + standardCostForEntry = the resolved row's `webSearchPerCall` (the DeepSeek `DSO_*` rows: 0, + `DSO_SEARCH_FEE_STEPS` $0.75/1k in DeepSeek's fee window), else `OPENAI_WEB_SEARCH_PER_CALL` $0.01 (open_page/find_in_page uncounted). LOCAL models: `session_meta.model_provider` / `thread_settings.model_provider_id` in `LOCAL_MODEL_PROVIDERS` (ollama, lmstudio, oss, ollama-chat) → cost 0 + `costFromSource`, standard tier, never priced (no unknown-model line). SUBAGENT rollouts (spawn_agent threads, the `codex-auto-review` guardian, `/review`, memory consolidation) = `session_meta.source.subagent` / `source.internal` object and/or `parent_thread_id`/`thread_source:'subagent'` → `sidechain: true` in the entry literal; current Codex gives them the ROOT's `session_id`, legacy (< 0.144) only their own `id`, so `groupSid` = `session_id` → parent id → own id becomes `sessionId`; the replay-safe dedup key and `sessionMeta` use `sid` = `session_id` → own `id`, so a CURRENT subagent's key sits under the ROOT id (kept unique by ts + its own cumulative total) and a legacy one's under its own id) |
| Other-agent parsing | `parseGeminiFile` (`<home>/.gemini/tmp/*/chats/session-*.jsonl`, `<home>` = `GEMINI_CLI_HOME` (Gemini CLI's own HOME variable — NOT the .gemini folder) else the OS home, `GEMINI_DIR` pins the .gemini folder itself; plus the macOS Seatbelt root `<home>/.cache/.gemini/tmp` (Gemini CLI ≥ 0.61.0; `geminiChatsRoots`, both walked with ONE `seen` set; off when `GEMINI_DIR` is set); `tokens{input(incl cached),output,cached,thoughts,tool,total}`+`model` (the REQUESTED id, even when Google routed the call); dedup by id last-write-wins; provider `google`/source `gemini`), `parseContinueFile` (`~/.continue/dev_data/*/tokensGenerated.jsonl`; camelCase, `{name,timestamp,data}` envelope; LOCAL ESTIMATES → `estimate:true`; dedup by path+lineIndex; provider inferred from model; a LOCAL `provider` (`LOCAL_MODEL_PROVIDERS`: ollama, lmstudio, llama.cpp/llamacpp, llamafile, msty, text-gen-webui, docker, lemonade, llamastack, vllm — the same set as Codex's local providers) → cost 0 + `costFromSource`, never priced), `parseClineFile` (VS Code `globalStorage/saoudrizwan.claude-dev/tasks/*/ui_messages.json`; `api_req_started.text` is stringified JSON `{tokensIn,tokensOut,cacheWrites,cacheReads,cost}`; uses Cline's OWN `cost`; model from sibling `task_metadata.json` `model_usage` state-snapshot, else `unknown`), Roo Code = same function w/ `source='roo'` (Cline fork, same layout; ext ids `rooveterinaryinc.roo-cline` + `.roo-code`, `rooExtensionDirs`/`rooTaskFiles`, `ROO_DIR` override; trusts Roo's recorded cost; model precedence ROO-ONLY record-level `modelId` > metadata timeline > `unknown` — the record probe is deliberately not applied to Cline; precise Roo model state is in a SQLite DB Burnglass deliberately doesn't read), `parseAntigravityFile` (`~/.gemini/antigravity/conversations/<uuid>.db`; `antigravityDir()` = `ANTIGRAVITY_DIR` > `<GEMINI_DIR>/antigravity` > `~/.gemini/antigravity`, never `GEMINI_CLI_HOME`; SQLite read by the hand-rolled `sqliteOpen`/`sqliteTable` (rowid tables, overflow chains, `-wal` committed frames with checksums; read-only, 512 MB cap, UTF-8 only); `steps.metadata` protobuf 1=created{1:s,2:ns}, 9=usage{1 model enum, 2 uncached in, 3 out incl. thinking, 5 cached, 9 thinking, 10 visible, 11 response id}; model name from `gen_metadata.data` 1.19, joined on response id else enum; `-low/-medium/-high/-xhigh/-thinking` suffix → `parseEffort` (`antigravityModel`; `xhigh` = the fourth level of Gemini 4 Hydrogen/Neon; it MUST go in `parseEffort` — `annotateModes` rebuilds `e.effort` from it every pass, which silently dropped Antigravity's effort before v2.5); dedup key `ag:<response id>`, else the content key `ag:c:<created ms>:<model enum>:<in>:<out>:<cached>` (the same in every file, so steps an Antigravity 2.39.0+ fork copies into a new `.db` count once, while two distinct id-less calls still differ); provider by model prefix; cache key = max(.db, -wal) mtime (`antigravityMtimeMs`); live state: `conversation_summaries.db` status RUNNING → conv `tool_use` with open `['antigravity']` (working), re-applied every `parseAll` because that file changes without the conversation's); `agentEntry` skeleton; `taskFilesUnder`/`vscodeGlobalStorageBases` (Code/Insiders/VSCodium/Cursor/Windsurf + `.vscode-server`); all dispatched by set-membership in `parseAll` |
| Custom sources (config) | `customSourcesConfig` (validates `customSources[]` rows `{name,path,label?}` — letter-first slug regex, `CUSTOM_SOURCE_RESERVED` incl. `mixed`, max 8, dropped rows warn ONCE w/ reason via `customSourceWarned`; label control-char-stripped + capped 24 and anti-spoof/anti-collision — falls back to name), `customSourceFiles` (path = file OR dir walked for `*.jsonl`; missing → `[]`), `parseCustomFile` (schema `{ts req (ISO\|epoch ms\|epoch s), input/output/cached (cached ⊆ input → inputTokens=input−cached, cacheRead=cached), id? (dedup LAST-write-wins, else path+line), sessionId?, project?, cost? TRUSTED verbatim else $0, estimate?}`; provider `custom`, ALWAYS `costFromSource:true` so nothing re-prices; `CUSTOM_SOURCE_MAX_BYTES` 50MB size guard returns the EMPTY shape so the skip caches); parseAll: builtin-claimed files are REFUSED to custom sources (warned once — a re-sourced file would double-count vs archive), fileCache records carry `route` (`custom:<name>`\|builtin) so a config rename/add/remove invalidates cached parses w/o an mtime change, global merge is a key→idx Map where `provider==='custom'` + newer `ts` REPLACES (cross-rotated-file LWW); **name = archive identity**: seal marks custom cells `c:1` + estimated cells `est:1`, `pickCell` ORs the marks, buildPeriod pass 2 / totals merge retire archive-only `c` cells whose source ∉ `customSourceNames()` on days with live custom coverage, `mergeDayRecord(existing, fresh, customNames)` does the same on re-seal (HEALS the month file; removal ≠ rename — a source sealing no custom rows keeps its history), readHistory/filterHistory carry `est`/`c` + `hist.estSources` feeds `estimatedSources`; prototype-pollution hardening: `sessMap`/`byModel`/`bySource`/`effortSpend`/`byProject`/parse sessionMeta are null-prototype; `nonClaudeEntry(e)` (= `AGENT_SOURCES.has(source) \|\| provider==='custom'`) gates the 5h block, selfCheck and Discord `activeProvider`; `payload.sourceMeta` `{key:{label}}` → web `srcLabel(key, meta)` in lib.js threaded through the rail source list / chart legend + tooltip / By-source table / SessionsTable / mini — KEYS stay raw in filters/CSV/React keys. The strip popover's donut is per SOURCE (custom labels included); its per-provider cards + taskbar Claude price still fold custom sources into Claude (known limitation) |
| Pricing | `PRICING` (Anthropic + Zhipu/Z.ai `glm-*` + Moonshot Kimi `kimi-*` + DeepSeek `deepseek-*`, which arrive via Claude Code's Anthropic-compatible proxies (Z.ai, `api.moonshot.ai/anthropic`, `api.deepseek.com/anthropic`) and price through the Claude path w/ longest-prefix match; **DeepSeek** rows (`DS_*` objects, also mirrored as `DSO_*` rows in `PRICING_OPENAI` for Codex's DeepSeek provider) hold the PEAK price + `tod: 'deepseek'` → `timeOfDayPrice(p, ts)` halves every absolute rate off-peak per `deepseekOffPeak(ts)` (UTC: peak = 01–04 + 06–10 Mon–Fri, excl. `CN_PUBLIC_HOLIDAYS` — whole 2026 + 2027 periods (2027 = State Council notice 国办发明电〔2026〕10号, 2026-11-05), NEEDS A YEARLY UPDATE (2028's notice ~Nov 2027), a missing year errs to peak; since 2026-08-16 16:00Z, older steps carry `tod: null`), `cacheReadMult` = hit/miss ratio (flash 0.02, v4-pro 1/30), `cacheWriteMult: 1` (no write premium) + `webSearchPer1k: 0` (+ `DS_SEARCH_FEE_STEPS`, appended LAST to every Claude-path DeepSeek history: a no-op step until 2026-10-31 16:00Z, then $0.75/1k `web_search_requests` until 2026-11-18 04:00Z; flat, never halved off-peak; `web_search_requests` counts attempts and fetches aren't parsed; the Codex `DSO_*` rows carry their own `webSearchPerCall: 0` + `DSO_SEARCH_FEE_STEPS` (same window, $0.00075/call) for Codex's web_search_call count — never OpenAI's $0.01) carried on `priceFor`'s return (`claudeWriteMults`); the payload's list-price view (`buildPricingView`) passes `listPrice` so it never shows an off-peak rate; `history` steps work on all three tables (`priceFor`, `priceForOpenAI(model, ts)`, `priceForGoogle(model, ts)`) via the shared `priceStep` (a step is spread over its row, so on a row with a `cachedInput` every step restates it; `null` = the table's default multiplier) — `until` (inclusive local date) or `untilMs` (EXCLUSIVE UTC instant; DeepSeek changes at 16:00Z/04:00Z); pre-2026-09-10 DeepSeek steps are from third-party trackers (DeepSeek keeps no price history); `deepseek-chat`/`-reasoner` retired 2026-07-24; **refusal fallback** — `servedModel(msg, usage)` in `normalize` takes the LAST `usage.iterations[]` `fallback_message` item's `model` as the entry's model (display + price; top-level usage = the served attempt, a mid-stream decline leaves the REQUESTED id in `message.model`); on an ordinary turn `message` items are never added (they repeat the top-level usage), but on a fallback turn every `message` item BEFORE the first `fallback_message` with output_tokens > 0 (a mid-output decline, billed separately per the refusals page, verified 2026-12-11) becomes its own entry at ITS model's rate (`declinedAttempts` → `iterationEntries`; model falls back to `message.model`, speed = the item's own else the turn's); pre-output declines (output 0) stay unmodelled — billed only for bio / frontier_llm / reasoning_extraction and the iteration carries no category), `PRICING_OPENAI` (exact rows; prefix fallback ONLY for date suffixes — OpenAI `-mini`/`-pro` are different models; rows may carry `longContext: true` → `openaiTokenCost` bills a request whose prompt (inputTokens+cacheRead) exceeds `OPENAI_LONG_CONTEXT_TOKENS` 272K at 2×/1.5× (GPT-6.3 / 6.2 / 6.1 / 6 families incl. Cyber, the Law/Healthcare/Rosalind configs, 5.6 family, 5.5 + 5.5-pro, 5.4 + 5.4-pro), and `history: [{until, …price}]` DATED steps → `priceStep(p, ts)` returns the price in force at the entry's own date — a step may set only the fields that differ (5.6 cuts: Terra/Luna 2026-07-30; Sol's $4/$20 promo is a step 2026-08-21..2026-11-30 and the $5/$30 list price applies again from 2026-12-01 — OpenAI never published the last promo day, the date rests on third-party trackers quoting its pricing page); `gpt-5.6` (official alias) and `gpt-daybreak-blue-latest` share Sol's row object (`GPT56_SOL`); `gpt-5.5-cyber-preview` (the real API id, shuts down 2027-02-01) and the bare `gpt-5.5-cyber` share `GPT55_CYBER`; `canonicalOpenAIModel` strips a generic `[<region>.]openai.`; per-row `fastMult` (published Fast multiplier, NOT uniform: 2× GPT-6.3/6.2/6.1/6/5.6 + the Healthcare configs/5.4/5.3-codex/5.2/5.1/5, 2.5× gpt-5.5, 1.8× gpt-5-mini, 1.75× gpt-4.1 + 4.1-mini, 1.7× gpt-4o, 5/3× gpt-4o-mini (none on 4.1-nano); OpenAI renamed Priority to Fast 2026-07-30; absent → a fast entry prices standard), `ultrafastMult` (service_tier `ultrafast`: GPT-6 Astra 2026-09-29 + GPT-6.1 Sol 2026-10-08 = 6×; GPT-6.2 Astra/Sol = 6× list plus the shared `GPT62_ULTRAFAST_PROMO` step, 3× before 2027-03-01T08:00Z (00:00 PST, exclusive `untilMs`) — re-check 2027-03-01; GPT-6.3 Astra, 6.1 Terra, 6 Sol/Luna/Cyber have none; `parseCodexFile` marks `ultrafast` as `speed:'fast'` only on a row with `ultrafastMult` (`codexSpeedFor`) and `openaiSpeedMult(e, p, speed)` picks the multiplier by `e.serviceTier`; absent → standard) and `cacheWriteMult` (1.25× = the 30-minute write, on rows with a PUBLISHED cache-write price: GPT-6.3 Astra, GPT-6.2 Astra/Sol, GPT-6.1 Sol/Terra, GPT-6 Astra/Sol/Luna/Cyber, 5.6 family, 5.6-cyber, the GPT-6.2 Law/Healthcare configs, GPT-6 Rosalind; absent → writes bill as plain input; the 12-hour write (2.5×) is unmodelled — a rollout doesn't say which retention a write used), all applied in `openaiTokenCost(e, p, speed)` (long-context test = uncached + written + cached), mirrored in `standardCostForEntry` (OpenAI fast premium) and `cacheEconomicsForEntry` (write premium); Daybreak aliases share the underlying rows (both marked Deprecated); the Law/Healthcare configs and GPT-6 Rosalind are PROMO prices with no list price published ("at least through 2026-12-31") — re-check 2027-01-01; Batch, flex, regional-processing uplift, the 12-hour cache write, the background completion windows (2026-11-17: 2 h −30% / 8 h −40%) and Codex's subscription-side "no long-context surcharge" on GPT-6.1 Sol are unmodelled; verified 2026-12-11), `PRICING_GOOGLE` (`priceForGoogle(model, ts)` → `priceStep`, then `googlePriceForEntry(e)` applies a row's `longContext: {over, input, output, cachedInput}` when uncached + cached input is STRICTLY over `over` — every category, shared by `costForEntry` and `cacheEconomicsForEntry`; longest-prefix but fallback ONLY for snapshot suffixes — `-preview`/`-latest`/`-exp`/`-thinking` + optional date/build stamp, or a bare `-001`-style stamp; a tier/modality remainder like `-lite` or `-preview-tts` falls to the LOGGED default, never the parent tier's rate (guard id `gemini-3.6-flash-lite`); a same-priced endpoint variant gets an EXPLICIT key instead (`gemini-3.1-pro-preview-customtools` shares `GEMINI_31_PRO`); cached = the row's `cachedInput` (Gemini 4 = 5% of input), else `GOOGLE_CACHE_READ_MULT` 10%; `GEMINI4_CARBON` (Carbon + Argon) $2/$10/$0.10 through 2026-11-30 (intro cached rate inferred, Argon's intro figures never published) → $4/$20/$0.20, Argon routed to Carbon from 2026-12-15; `GEMINI_38_FLASH` (3.8 + 3.6 Flash) $0.75/$3.75/$0.075 through 2026-12-31 → $1.50/$7.50/$0.15; `gemini-2.5-pro` = its own $1.25/$10 (cachedInput null) through 2026-11-30, then GEMINI_38_FLASH's steps (Google routes AND bills it as 3.8 Flash since 2026-12-01; Gemini CLI logs the REQUESTED id); an id Google routes without stating how it bills keeps its last known price (`gemini-3.7-flash` → 3.8 Flash and `gemini-3.5-flash` → 3.6 Flash, both since 2026-10-08); `gemini-2.5-flash` → 3.5 Flash-Lite at identical rates; `gemini-4-neon` $3/$15/$0.15, `gemini-3.5-flash-lite` $0.30/$2.50/$0.03, `gemma-4-31b-it` / `gemma-4-26b-a4b-it` $0 (free tier only, exact keys); `GEMINI_31_PRO` $2/$12/$0.20, >200K $4/$18/$0.40; the old >200K tiers of 2.5 Pro / 3 Pro stay unmodelled (old usage is not re-priced); Gemini 4 cache WRITES cost 1.25× input from 2027-01-12 but NO log carries a write count (usageMetadata has only cachedContentTokenCount, Gemini CLI `tokens{input,output,cached,thoughts,tool,total}`, no known Antigravity field) → plain input, a documented under-count, never inferred from uncached input; Gemini rates verified 2026-12-11); `costForEntry` dispatches `openai`→OpenAI, `google`→Google, else Claude path; a `claude-*`, `glm-*` or `kimi-*` PREFIX match whose remainder is not `-YYYYMMDD`/`-latest` (an unpriced point release; glm-5.3/5.4 once sat silently on glm-5) keeps the parent's rate but LOGS via `logUnknownModel(model, borrowedFrom)` ("priced as …"), so a new model can't silently ride its parent's price (Opus 5.5 did); `canonicalClaudeModel` reduces partner-cloud forms (`[<geo>.]anthropic.<id>[-v1[:0]]` — any geography prefix: global./us./eu./apac./jp./au./us-gov.…, `<id>@YYYYMMDD`) to the canonical id for the lookup only (raw string stays the display model), and maps Microsoft Foundry's fast-mode ids `claude-{fable,mythos}-5-2-fast` / `claude-opus-5-5-fast` to their base row via `CLAUDE_FAST_IDS` (explicit Map keys — an undocumented `-fast` id still logs; `normalize` infers `speed:'fast'` from them ONLY when `usage.speed` is absent); **Bedrock regional premium** — `bedrockRegionalPrefix(model)` (any geography prefix except `global.` and `us-gov.`) on a 4.5+ row (`priceFor`'s matched `rowKey` not in `CLAUDE_PRE_45_ROWS`) → `priceFor` returns `regionMult` = `BEDROCK_REGIONAL_MULT` 1.1 (never for the list-price view), applied by `claudeTokenMult` (× the inference_geo mult) in `claudeTokenCost` and `cacheEconomicsForEntry`, never to web search; bare `anthropic.` ids (Mantle / in-region), Vertex `@date` ids and GovCloud stay at list; Claude Code usually logs Bedrock's CANONICAL name (message_start, anthropics/claude-code#82321), so the prefix is often absent; retired Opus 4 / Sonnet 4 dated + alternate ids have EXPLICIT rows (no bare `claude-opus-4` prefix — an unknown 4.x id must still log); `claude-mythos-preview` = $25/$125 (Glasswing page), explicit key, no mythos prefix row; unknown models log once + `__default__`; **fast mode** — rows carry optional `fastInput`/`fastOutput` (fast-mode models today: Fable/Mythos 5.2 $16/$80, Opus 5.5 $8/$40, Opus 5 $10/$50 (research preview); Opus 4.8's $10/$50 fast row is KEPT for its 2026-05-28 → 2026-11-30 entries — removed since, a 4.8 fast request now errors, so never time-bound the row; Opus 4.6/4.7 fast ($30/$150, Feb–Jul 2026) is deliberately NOT re-priced — owner decision 2026-12-11) and `priceFor(model, ts, speed, listPrice, promptTokens)` applies them when the entry's own `usage.speed === 'fast'`, ahead of the long-context and intro-price checks; **Claude `longContext: {over, input, output}`** (Haiku 5.5: prompt = `claudePromptTokens(e)` = input + cache reads + writes, STRICTLY over 100K → $0.50/$2.50 for every category; the three per-entry callers pass `claudePromptTokens(e)`, the list-price view gets the base tier); cache multipliers stack off the resulting input rate; **per-row `cacheReadMult`** (Fable/Mythos 5.1 + 5.2 0.025×, Opus 5.5 0.05×, Sonnet 5.5 0.05× since 2026-10-07 via a dated `history` step (0.1× before; announcement gave no time, step at 00:00Z) — Z.ai `glm-*` rows = `ZAI(input, cached, output)` → cacheReadMult = Z.ai's Cached Input ÷ Input (≈0.14–0.20×) + `GLM_ROW` `cacheWriteMult: 1` (Z.ai has no write charge; glm-5-turbo, no longer on Z.ai's page, keeps 0.10× reads; glm-4-32b has no cached price; every `-flash` row needs its `-flashx` sibling); Kimi rows = `KIMI(input, cached, output[, 5m, 1h])` with `cacheWriteMult` as a `[5m, 1h]` PAIR (K3 1×/2×; K2 = 1; `claudeWriteMults` accepts a number or a pair); a `glm-`/`kimi-` id is lowercased for the LOOKUP only (Z.ai's guide names models in display case); Z.ai + Kimi rows verified 2026-12-11; everything else the global `CACHE_READ_MULT` 0.10) is carried on the object `priceFor` returns so `claudeTokenCost` (the ONE Claude token-cost helper shared by `costForEntry`/`standardCostForEntry`) and `cacheEconomicsForEntry` agree; **`usage.inference_geo === 'us'`** → `e.geoUs` → `INFERENCE_GEO_US_MULT` 1.1× on every token category (never on web-search calls), savings/premiums scaled alike; Sonnet 5's $2/$10 launch price became permanent 2026-08-10 (plain row — the intro* machinery stays for future launches); `claude-mythos-5(-1/-2)` rows; `claude-sonnet-5-5` $2/$10 (cache reads 0.05× since 2026-10-07, 0.1× before); the longest-prefix fallback never matches part-way through a NUMBER (a key ending in a digit is skipped when the id continues with a digit), so `claude-fable-5-2` cannot capture a dated `claude-fable-5-2026…` id; Anthropic rows verified 2026-12-11 |
| Effort chips | `recordedEffort(rec.effort)` → `parseEffort` (`effort` = the level actually sent; `perTurnEffort` (≥ 2.1.281) is deliberately IGNORED — always written but only sent under a beta, and a parseEffort is authoritative so it would block a real `/effort` echo; `NON_EFFORT_LEVELS` auto/default/none/off/unset/adaptive never chip) (Claude Code ≥ 2.1.212 writes the level top-level on each assistant entry — authoritative for THAT entry; `annotateModes` lets events fill only unrecorded entries, and ultracode comes from events and the hook sidecar — never a transcript field), `parseLocalCommand`, `parseEffortArgs` / `parseEffortStdout(stdout, toggle)` (args + interactive-picker confirmation echoes), `mergeModes`, `annotateModes` (per-FIELD join: each entry takes the latest event ≤ entry.ts that SETS `effort` / `ultracode` — undefined = unchanged; `parseEffort` is the immutable Codex-side input; Codex levels pass through unchanged, incl. `ultra` (above max — Codex catalog: GPT-6.x, 5.6 Sol/Terra, Daybreak; the web ramp in `web/src/effort.js` ranks it top under its own name, never as ultracode); Antigravity's model-name suffix lands there too). **Ultracode toggle era** (`ultracodeToggleEra(rec)` = the record's own `version` ≥ 2.1.284): `/effort ultracode [on\|off]` flips only ultracode (longer args rejected like Claude Code does), a level leaves it alone, echoes `Ultracode on (this session only): … Effort stays X.` / `Ultracode off. …` and a picker level echo's trailing ` · Ultracode on\|off`; toggle-era events carry `toggle: true`, and in such a session a hook-sidecar `ultracode:false` is treated as ABSENT (the hook only ever records true). Old-era records (no version / < 2.1.284) keep full-snapshot semantics (ultracode was a level; any other level ended it); CLI: `--effort-setup` (`effortSetup`) PRINTS (never writes) a Claude Code settings.json hook snippet, `--mode-hook` (`runModeHook`) is that hook — writes to the `<home>/modes.jsonl` sidecar the level Claude Code hands hooks (payload `effort.level` > `$CLAUDE_EFFORT` (the RESOLVED level, ≥ 2.1.133) > `$CLAUDE_CODE_EFFORT_LEVEL` (the raw request); a named non-level (`NON_EFFORT_LEVELS`: auto/unset…) writes NOTHING and never falls back), else `readConfiguredEffort` = the top-level settings `effortLevel` ONLY while no settings file has `modelSettings` (`/effort` saves per model since 2.1.251; user settings ignore a top-level effortLevel for Opus/Sonnet/Haiku 5.5 and Fable 5.2+); plus ULTRACODE from the `ultracode: true` settings key, on a SessionStart with `source:'startup'` only (not compact/resume) — `readConfiguredUltracode`: precedence managed > project local > project > user, managed = `claudeManagedSettingsFile()` (`C:\Program Files\ClaudeCode\`, `/Library/Application Support/ClaudeCode/` or `/etc/claude-code/` `managed-settings.json`, plus `managed-settings.d/*.json` alphabetically, later wins; test hook `PULSE_CLAUDE_MANAGED_SETTINGS`); off with `disableWorkflows`, `CLAUDE_CODE_DISABLE_WORKFLOWS` or a model without xhigh (`NO_XHIGH_MODEL_RE`: Opus/Sonnet ≤ 4.6, Haiku 4.5, Claude 3); invisible: `--effort ultracode`, `--settings`, SDK, MDM / server-managed; recorded as `{ultracode:true, ultracodeSetting:true}` — `readModes` maps it to `setting` and drops NON_EFFORT_LEVELS efforts (old "auto" lines heal), and `mergeModes` treats a sidecar `ultracode:false` as ABSENT in a session with a `setting` record (like the toggle era), so only transcript events end it (`readModes` also merges a legacy `~/.pulse/modes.jsonl` read-only — an un-updated v1 exe may still be the hook) (covers the cross-session case transcript parsing can't; still never writes under `~/.claude`) |
| Analytics breakdowns | `buildPeriod` also emits per-period `effortSpend` (bucket = ultracode\|level\|default), `byProject` (top 30 by cost + `(other)`), `liveCost` — all LIVE-only (archive keeps no per-entry effort/project); UI: `sections/Breakdown.jsx` (effort panel, `ProjectTable`) |
| Periods | rolling `last7` / `last14` / `last30` / `last90` / `last180` (shortest first — the rail lists them in payload order; N CALENDAR days ending today, so `last7` ≠ the rolling-168 h `payload.week`, which stays for the budget's week, the status line feed and Discord) + one period per calendar month (newest first, ≤ 24). Order-sensitive readers use KEYS: the export's no-`period` default is pinned to `last30` (it used to be `periods[0]`), the Kpis Last 7 days tile and `--summary`'s 7-day row read `last7` (fallback `week` from an older server), strip/mini/plan/anomaly read `last30` |
| Period comparison | each period carries `prev` = `{cost,tokens,messages}` for the immediately-preceding equal-length window (rolling: the N days before; month: prior calendar month), via the `windowTotals` closure in `aggregate` (reuses `buildPeriod` so the prev baseline merges live+archive identically to a period's own cost; month prev just references the prior month's already-built period); UI: the hero tile's delta in `sections/Kpis.jsx` (`HeroTile`), hidden when `prev.cost<=0` |
| Subscription value | `computePlanValue` → `payload.planValue` = `{configured,cost,label,spend30,multiplier,months[],fastCredits30}` (`fastCredits30` / `months[].fastCredits` = the Claude (provider anthropic) fast-mode cost from `speedSpend.fastAnthropic`, LIVE-only, informational, NOT subtracted — a subscription pays Claude fast mode from usage credits, while Codex Fast counts against the ChatGPT plan; PlanPanel shows it under the multiple, `--summary`'s plan row appends it) (months = up to 6 most recent calendar-month periods, OLDEST FIRST, so live+archive merge exactly as the dashboard's own periods do); config `planCost` + `planLabel`, set via POST `/api/plan/set?amount&label` (allowMutation; amount≤0 clears BOTH). Account-level, so `buildSummary` overwrites it under `?sources=` — `spend30` stays unfiltered on purpose. UI: `PlanPanel` (`sections/Limits.jsx`, inline set like the budget; month bars against a 1× line, clicking a month bar selects that month via `onPeriod`; <1× renders neutral, never red) |
| Cache economics | `cacheEconomicsForEntry` (beside `costForEntry`) → per-period `cacheSavings` = `{readTokens,saved,writePremium,net}`. `saved` = reads × input × (1−`CACHE_READ_MULT`); `writePremium` = the EXTRA over plain input (5m `×0.25`, 1h `×1.0`) — caching is not free, so `net = saved − writePremium` and is deliberately NOT clamped (a write-heavy window is genuinely negative). OpenAI rows with a published `cacheWriteMult` (GPT-6.x incl. Cyber, 5.6 family, 5.6-cyber, the GPT-6.2 Law/Healthcare configs, GPT-6 Rosalind) add their write premium (`cacheWrite5m` × input × (mult−1), long-context/fast scaled); other OpenAI rows and Google contribute `writePremium: 0` (Gemini 4 writes ARE billed 1.25× from 2027-01-12, but no local log reports a write count — plain input, a documented under-count; a Google long-context request saves at its tier's rates via `googlePriceForEntry`); both use their own cached-input rate. LIVE-only (archive keeps no per-entry token types); UI: `EconStrip` in `sections/Spend.jsx` |
| Fast-mode spend | `standardCostForEntry` (= `costForEntry` forced to `speed:'standard'`) → per-period `speedSpend` = `{fast:{cost,tokens,messages},standard:{…},fastPremium,fastAnthropic:{cost,tokens,messages}}` (`fastAnthropic` = the provider-anthropic part of `fast`, for plan value); `fastPremium` = actual − standard, so a `speed:'fast'` entry on a model with NO fast row contributes exactly 0 rather than being mispriced (a Codex entry is never `fast` on a row without the multiplier — `codexSpeedFor`). LIVE-only; UI: `EconStrip` fast-mode cell (`sections/Spend.jsx`) + the By-model fast count |
| Display currency | SECTION `DISPLAY CURRENCY` (before ACCOUNT METERS). **Every cost stays USD** — payload numbers, archive, CSV/JSON export (`cost_usd`), API shapes (frozen); a currency only changes how money is SHOWN. `payload.currency` (additive, `currencyForPayload`) = `{code, rate (display units per 1 USD), symbol, prefix (letter symbols get a trailing space: "CHF "), digits (Intl: JPY/KRW/ISK 0), source usd\|ecb\|manual, asOf, status ok\|pending\|unavailable, requested, supported[USD + ECB_CURRENCIES], ecb?{date,fetchedAt,status,error}, typedRate?}` — `code` falls back to USD (rate 1) while the requested currency has no rate (never a guessed rate); `/api/statusline` carries `slimCurrency` `{code, rate, prefix, digits}` (null for USD). Config `currency` (ISO code, absent = USD) + `currencyRate` (typed rate for the DISPLAY currency only; `validFxRate` 1e-6…1e7). Rates: `fxRateFor(code)` = USD 1 > typed > ECB table (`rates[code]/rates.USD`, EUR = 1). ECB: `FX_API_URL` eurofxref-daily.xml, hand-parsed `parseEcbXml` (three-letter codes + plain decimals, USD required, ≤ 64), `ECB_CURRENCIES` (29, BGN gone in 2026); fetched by `maybeRefreshFx` (payload builds + the listen callback) ONLY when `fxOwner` (the port owner) and `fxNeededCodes` (display / `budgetCurrency` / `planCurrency` in the ECB list, not covered by the typed rate) is non-empty; `FX_OK_MS` 12 h, `FX_ERR_MS` ≤ 1 h, last-good kept (`status stale`); `<home>/fx-rates.json` `{v:1, source, date, fetchedAt, rates}` (tmp + rename, ≤ 64 KB, re-validated by `validFxTable`; short-lived commands only READ it, `--summary` without a server never fetches). POST `/api/currency/set?code[&rate]` (allowMutation; unknown code / bad rate → 400; a non-ECB code needs a rate; waits for the first ECB fetch before replying). **Budget / plan** entered in a currency: `amountPatch` stores `budget`/`planCost` = the USD snapshot (what older versions read, the fallback without a rate) + `budgetCurrency`/`budgetAmount` (`planCurrency`/`planAmount`); `storedUsd` re-converts at today's rate, so a €100 budget stays €100; `/api/budget/set` + `/api/plan/set` take additive `&currency=` (absent = USD = old behaviour; no rate → 400); `payload.budget`/`planValue` add `currency` + `amount`. Formatting: server `fmtMoney(v, cur)` (Discord, `--statusline`, `--summary`), `money2` (anomaly `detail`), `usableCurrency` sanitises any received block (rate range, control chars stripped, prefix ≤ 8); tray.ps1 `Format-BgMoney` (invariant culture, `$s.currency`, ASCII script); web `lib.setDisplayCurrency` (called by `useSummary` before each render) → `money`/`moneyAxis`/`curPrefix`/`toDisplay`, the spend chart builds its y scale in DISPLAY units (`yt` for ticks, `y` for USD values), Limits inputs take the display currency (`amountText`, `parseAmount` accepts "12,50"), `CurrencySetting` in System → Appearance (select: USD + ECB list + "Other" with a typed rate; `REFRESH_EVENT` refetches at once); the strip: `DisplayCurrency` (strip/Program.cs, before `SummaryTransform`; `FromSummary` needs a valid rate, `FromUi` reads the echo; `CleanPrefix` 1–8 chars, no control / bidi / zero-width / lone surrogates, else the WHOLE block falls back to USD; `Exact` / `Compact` (K, then M from 1,000,000) / `ParseAmount` after the prefix, all invariant culture) — `ToUi` converts card lines, chart points and `sources` amounts and echoes `currency {code, prefix, digits}`; StripForm's taskbar price is parsed after that prefix; the popover page's `displayCurrency()` re-checks the echo and only ever sets the prefix as text. Suites `test/currency.test.sh` (mock `test/mocks/mock-ecb.js`) + `test/packaging.test.sh` fixture F (25 currency variants incl. 15 hostile blocks) |
| Summary CLI | `--summary` — terminal readout (today/7d/30d spend+tokens, meter % + reset countdowns, plan multiplier, top 3 models). Server discovery + fail-open modelled on `--statusline`: GET `/api/summary` from the running server via the freshest live `server.json` (`readRuntimeFile`), else compute in-process; `NO_COLOR` respected; ALWAYS exits 0 |
| Budget goal | `computeBudget(periods, week, now)` → `payload.budget` = `{target,period,label,spent,pct,remaining,resetsAt,state,projected}` (state ok\|warn≥80\|over≥100 on ACTUAL spend; `projected` = straight-line month-end pace `spent/elapsedFraction`, null for week budgets — a rolling window has no end to project to — and null in the first ~half day of a month); month = current calendar-month period cost (resets 1st), week = trailing-7d `week.cost` (rolling); config `budget`+`budgetPeriod`, set via POST `/api/budget/set?amount&period` (allowMutation; amount≤0 clears); UI: `BudgetPanel` (`sections/Limits.jsx`: arc gauge with a pace marker, settable inline; amber ≥80% of target / red > target) |
| CSV/JSON export | GET `/api/export` (allowRead-guarded like every read; same `?sources=` scoping as summary) — `format=json` → full payload w/ attachment headers; `format=csv&data=daily\|models\|sources\|projects\|sessions&period=<key>` → `exportCsv` (RFC-4180 via `csvCell`/`csvTable`, CRLF, UTF-8 BOM, cost 4dp via `csvMoney`; daily = per-source cost columns; sessions = recentSessions, NOT period-scoped; unknown data → 400); UI: the Export `Menu` on the Spend panel (`sections/Spend.jsx`; `lib.exportHref` builds plain same-origin GET links w/ `download`, carrying the active period + source filter) |
| 5h block | `aggregate` — official window from meters `five_hour.resets_at` when available (`official: true`), else log reconstruction; a `five_hour` restored from `meters-cache.json` makes it official right after a restart. On an account with NO 5-hour window (`meters.noFiveHour`, verified Ultra) buildSummary marks a non-official block with additive `currentBlock.noLimit`. Kpis: *No limit* badge, "Block ends in", `blockInfoNoLimit`; `blockInfoLocal(viewOnly, metersOn)` says "turn on account meters" only while they're off |
| Historical retention | `pickCell` breaks an equal-message tie toward argument `a` = the LIVE / freshly-sealed side at every call site (`mergeDayRecord` passes `fresh` first for exactly this), so a PRICE CHANGE reaches days that are still in the live logs and the next re-seal heals the month file; a day whose logs already pruned keeps its sealed cost (no token breakdown to re-price from). `sealHistory` (writes sealed past days → `<home>/history/YYYY-MM.json`, gated 5 min, re-seals until pruned), `readHistory` (mtime-cached), `filterHistory`; merged in `aggregate`/`buildPeriod` — live day wins, archive fills gaps (never double-counts); augments `totals`; on by default (`{"history": false}` off) |
| Claude account meters (opt-in) | `refreshAccountMeters`, `parseMeterBucket`, `METER_LABELS` (provider-prefixed; incl. `seven_day_cowork`/`seven_day_oauth_apps`), **undisclosed top-level keys** (rotating Anthropic codenames — `nimbus_quill`, `cinder_cove`, `omelette_promotional`… — never documented) are HIDDEN by `parseMeterBucket` while at 0% and shown with a humanized label only once they carry usage, **utilization and `limits[].percent` are 0–100 percentages** (Claude Code's schema; NO ≤1-means-fraction rescale — that rendered 0.9% as 90%; the 0–1 values come from rate-limit HEADERS, not this endpoint), `limits[]` array → model-scoped (`model_scoped:*`) AND surface-scoped (`scope.surface.display_name` → `surface_scoped:*`, e.g. a Claude Duet allowance; a surface row duplicating a legacy key like apps/`seven_day_oauth_apps` is label-deduped) weekly rows (`kind === 'weekly_scoped'`, `scope.model.display_name`, e.g. Fable); other `limits[]` kinds (2.5; Claude Code renders limits[] verbatim and classifies on kind): an unscoped `session` / `weekly_all` row → `five_hour` / `seven_day` ONLY when that top-level key is missing (`LIMIT_KIND_WINDOW`; the mapping is inferred), any other kind → its own row `limit:<kind>[:<scope>]`, labelled `Claude · <weekly\|5-hour\|kind words>[ · name]`, hidden at 0% with no reset; scope names lose control, bidi and zero-width characters (`METER_NAME_JUNK`, ≤ 40); severity / is_active / group are ignored; `METER_NON_WINDOW_KEYS`: `extra_usage` = usage credits `{is_enabled, monthly_limit, used_credits, utilization, currency}`, in minor units, a monthly SPEND cap with no reset — refused in `parseMeterBucket` AND `cachedMeterBucket` (it used to render as 'Claude · extra usage' and fire limit alerts); **no 5-hour window** (verified Ultra): `metersState.noFiveHour` = the last good FETCH had a weekly bucket and no `five_hour` / `limit:session*` (absent or null; a five_hour at 0% with no reset is still a window), never derived from restored or rolled rows, persisted as `noFiveHour: true` in meters-cache.json (restore takes strictly `true`), cleared by disable; `noFiveHourLimit(merged)` needs lastGoodAt and any five_hour in the merged buckets (e.g. a status-line reading of an unverified account's temporary limit) wins → additive `payload.meters.noFiveHour` (UI header ctx "no 5-hour limit on this account"; `--summary` "5h none"), 429 backoff + last-good retention, macOS Keychain via `readOauthTokenAsync`; refresh is DASHBOARD-driven — `metersForPayload(background)`/`buildSummary(_, {background})` make the status line & Discord only trickle it (`BACKGROUND_METERS_MS` 15m) so Burnglass doesn't 24/7-poll the shared endpoint. Burnglass only ever READS the token (never mints/refreshes one — no OAuth in Burnglass); `no-login`/`expired`-without-bars render a `ConnectClaude` card (meters.jsx) whose **Recheck now** hits POST `/api/meters/recheck` (allowMutation) → clears `credCache` + backoff + re-fetches, so a fresh Claude Code login is picked up with no restart. **Last-good snapshot survives a restart**: `<home>/meters-cache.json` (`persistMetersCache`/`restoreMetersCache`/`removeMetersCache`, `metersCachePath`) = `{v:1, fetchedAt, buckets[{key,label,pct,resetsAt}]}` + `{nextAttemptAt, streak}` only while a 429 backoff is active — NO token or token-derived value; tmp + rename, 0600 on POSIX; written after each good fetch or 429 and by recheck/enable (clears the backoff), only while accountMeters is on and only by the port owner (`metersCacheOwner`, set by `restoreMetersCache` in the listen callback after `migrateHome` — `--summary` never writes it); deleted by `/api/meters/disable` and at a start with meters off; null path (memory only) when the live home IS `~/.pulse` by `sameEntry` (rule 3b — this file gets deleted). Restore: readings ≤ `METERS_CACHE_MAX_AGE_MS` 12 h old (≤ 60 s in the future), every row re-validated (types, control chars, dup keys, pct clamped, known keys relabelled from `METER_LABELS`), rolled windows (resetsAt passed) dropped, `status:'ok'` with `fetchedAt` = `lastGoodAt` = the REAL time; restored rows are NOT fed to `recordMeterSamples`; next check at `fetchedAt + METERS_OK_MS` (at once if a window rolled); a saved backoff is honoured (capped `METERS_429_MAX_MS`) as 'rate-limited' via `metersRateLimitMessage(remaining)`, and a streak whose backoff ended < 1 h ago keeps doubling; corrupt/foreign/>256 KB files ignored with a log line. A different Claude login between runs shows the old account's numbers only until the next good fetch. `metersForPayload` marks EVERY Claude bucket `stale: resetsAt <= now` (the Codex rule) — last-good rows outlive their windows during a backoff, an expired login or after a restore — so `computeAlerts` skips it, `statuslineMeterPcts` drops a stale `claudeWeekly` and sets `claudeFiveHourStale`, `--summary` and the strip skip it, the web dims it (`staleNote(provider)`: Claude "waiting for the next check", Codex "run a turn"); a check failing with no-login/expired runs `dropRolledMeterBuckets` (every window rolled → the Connect card again). `METER_KEY_RESERVED` (`__proto__`/`constructor`/`prototype`) + own-property `meterLabelFor` in `parseMeterBucket` AND `cachedMeterBucket` (a proto key once produced an OBJECT label → React #31, blank page; web `meterName` mirrors it). The 429 text is RE-RENDERED from `nextAttemptAt` on every payload (`retryInText`: "in ~Nm", "now" ≤ 30 s; Codex usage too via `codexUsageRateLimitMessage`) — it used to freeze at the wait computed when the 429 arrived. Suite `test/meters-cache.test.sh` |
| Meter rate-limit work (2.2) | Section `usage-check journal + status-line observations` (after `dropRolledMeterBuckets`). Anthropic limits `/api/oauth/usage` PER ACCOUNT — Claude Code itself (its binary calls the endpoint, incl. `?at_wall=1`) and every status-line tool / widget on the same login share it. **Journal:** `noteMeterCheck(result ok\|limited\|login\|error, trigger dashboard\|background\|recheck\|enable, retryAfterSec)` in `refreshAccountMeters(done, trigger)`, in memory (≤ 300, 24 h); `fetchUrl` now hands rate-limit headers (`rateLimitHeaders`: retry-after / ratelimit* / x-ratelimit-* / anthropic-ratelimit-* / x-should-retry, ≤ 16, values ≤ 100 chars) as `err.limitHeaders` and as the success callback's 3rd arg → `meterLimitHeaders`; `payload.meters.checks` = `{lastHour, day, since, trackedSince, recent[≤12], cadenceMs{dashboard, background, withStatusLine}, limitHeaders}`. **Status-line feed:** `--statusline` (`statuslineObservations` → `slHttpPostJson`, 300 ms, X-Pulse, waits ≤ 400 ms before exit) POSTs stdin `rate_limits.five_hour` / `seven_day` (`used_percentage` 0–100, `resets_at` unix s — from Claude Code's own response headers; Claude Code sends `rate_limits` only to claude.ai Pro/Max/Ultra subscribers — behind a Claude apps gateway only `spend_limit`, which formatStatusline shows and never forwards — only after a session's first API reply, and each window may be absent on its own) to POST `/api/meters/observe` (allowMutation, `readJsonBody` 4 KB, ignored unless `metersEnabled()`, never triggers a fetch) → `noteMeterObservation` → `meterObs`; the POST carries additive `sid` (the first 16 hex of sha256(session_id) — the raw id never leaves the CLI) + `api` (`cost.total_api_duration_ms`), and `meterObservationKind` classifies each POST once (`meterObsApi` sid→api Map, ≤ 64): api moved = `new` → REPLACES the SAME-window value (resets_at within `METER_WINDOW_SLACK_MS` 2 min) even when lower, with `genuine:true` (a limit reset refills a window and the weekly resets_at stays put — support article 17007452); api unchanged = `redraw` → refreshes `at`, never the value; a `first`-seen session or an untagged `legacy` POST may only RAISE a genuine value; with no genuine value yet, recent same-window readings merge by MAX as before (`now - cur.at < METER_OBS_FRESH_MS`, else replace); entries are `{pct, resetsAt, at, readAt, genuine}` (`at` = freshness and cadence, `readAt` = when the value in use was reported); an OLDER window is ignored, a rolled one dropped; `mergeMeterObservations` overlays `five_hour` / `seven_day` (or `seven_day_overall`) in `metersForPayload` (`source:'statusline'`, `observedAt`), samples fed to `recordMeterSamples`; `meterObsFresh` (weekly < `METER_OBS_FRESH_MS` 10 min AND (five_hour fresh OR `metersState.noFiveHour`) — every window the account HAS) stretches the endpoint cadence to `METERS_OBS_MS` 15 min (`PULSE_METERS_OBS_MS`); readings keep flowing through a 429 backoff. `payload.meters.observed` = `{at, keys, fresh, freshKeys}`. `mergeMeterObservations` compares the fetch with `readAt`: a fetch newer than the reported value wins, and a genuine reading newer than the fetch wins outright, lower or not. **Hints** (`meterHintsForPayload`, only after a 429, refreshed ≤ every 5 min, async): `statusLine` = `statusLineToolName(settings.json statusLine.command)` (skips env/NAME=value and runners like npx/bunx/node, strips @version; null for a Burnglass `--statusline`; the raw command never leaves the server) and `otherApps` (`OpenUsage` when OpenUsageTray.exe / OpenUsage.exe run on win32 via `imagesRunning`, or an OpenUsage process on darwin via `/bin/ps`). 429 text (`metersRateLimitMessage`) now says the limit is per account. UI: `MeterChecks` ("Why?") in `meters.jsx` under the rate-limited note / state line (journal, hints, status-line tip with `launchInfo(data).cmd --statusline-setup` unless `payload.integrations` has a statusline) + header ctx "<fresh windows> live from Claude Code" (`liveWindows(observed, noFiveHour)` → "5-hour + weekly" / "Weekly"). The tip names the plans that get rate_limits (claude.ai Pro/Max/Ultra, after a session's first reply), and a separate branch explains why a Burnglass status line may be sending no readings. Suite `test/meters-observe.test.sh` (mock 4951 + server 4952) |
| Codex meters (automatic, local; + the account reading when opted in) | `parseCodexFile` keeps the newest usable reading PER WINDOW (slot primary/secondary) of quota family `limit_id` 'codex' ONLY (`codexLimitFamily`: absent/empty = codex like Codex's merge_rate_limit_fields, lowercase, `-`→`_`, junk/reserved → ignored). Other families (per-model quotas such as codex_bengalfox / gpt-5.2-codex-sonic, a Reserve bucket) are ignored: Codex persists only the LAST family per response. A reading is used only when the provider is unknown or `openai`. A window needs a finite `used_percent` (at-limit snapshots can be empty). Also kept: `rateLatest` (newest codex snapshot of any shape → `rate_limit_reached_type`), the newest non-null `plan_type`, the newest `credits`. `mergeCodexRate` merges files (and the wham/usage reading) per window, newest wins. `codexMetersFromSnapshot(snap, now)`: keys stay `codex_primary`/`codex_secondary` (FROZEN), but the label, the additive `windowMinutes` and EVERY consumer go by window LENGTH (`codexWindowIsWeekly`: statusline `codexWeekly` (the `cx` segment; the tray shows no Codex), `--summary` "codex wk", web `meterName`; the strip was already label-driven), because the primary slot can be the weekly window. Per bucket, additive `asOf` (own reading time; `resets_in_seconds` relative to it) + `source` (rollout\|account). A window of the newest reading whose reset passed = `stale`; an OLDER carried-over window is DROPPED once rolled (no reset: once its length passed) or when a newer reading has the same length in the other slot. Additive top level: `source`, `planType`, `credits {hasCredits, unlimited, balance: string\|null}` (own unit, never money/currency), `reachedType` + `reachedAt` (newest reading only; a plain rate_limit_reached over all-stale or no buckets dropped), `extra[]` (the account reading's other named limits, not rendered). No usable window (a spend-controlled account's wham/usage reply, an at-limit snapshot without used_percent) → still an object with `buckets: []` and the extras (`asOf` = their newest reading, `source` from the account reading's `latest.src`); null only when there is nothing at all. UI: header ctx "Codex snapshot\|account ⟨ago⟩ · plan · credits", the cell's snapshot/account tag, a `lim-note` with Codex's own blocked-reason copy (ctx + note gate on `codexMeters`, not on its rows) |
| Codex account tokens + plan limits (opt-in) | `refreshCodexUsage` — GET chatgpt.com/backend-api/wham/profiles/me with `~/.codex/auth.json` token + `ChatGPT-Account-Id` header → `stats.{lifetime_tokens, peak_daily_tokens, daily_usage_buckets}`. `normalizeCodexUsage`: date-validated buckets; empty stats = ok-with-zero; NO bucket list → today/7d/30d `null` (Codex's "history unavailable"); `metadata.stats_as_of` → `statsAsOf` (display only — windows stay on the UTC wall clock like Codex); `metadata.stats_error` → `partial` boolean (text never copied or logged, status stays ok); `profile` never read; additive `longestStreakDays`, `longestRunningTurnSec`, `totalThreads`, `fastModePct`, `mostUsedEffort(+Pct)`. `refreshCodexLimits` — GET chatgpt.com/backend-api/wham/usage (Codex's /status read): SAME consent (`codexUsageEnabled` = `codexAccountUsage === true`), token, headers and host; plain GET, no query, never the `x-openai-codex-luna-reserve` header; port owner only (`codexLimitsOwner`, set in the listen callback — a short-lived `--summary` never asks); `CODEX_LIMITS_OK_MS` 5 min (`PULSE_CODEX_LIMITS_CACHE_MS`), background trickle `BACKGROUND_METERS_MS`, 429 backoff (Retry-After, doubling, cap 1 h), 401/403 → expired, last good kept. `normalizeCodexLimits` maps `rate_limit.primary_window`/`secondary_window` (`used_percent`, `limit_window_seconds` → minutes rounded up, `reset_at` unix s) into the rollout-reading shape (`src:'account'`), plus plan / credits / reached type / `additional_rate_limits` → `extra[]` (≤ 8, control/bidi stripped, ≤ 40 chars, reserved names dropped). It NEVER keeps account_id / user_id / rate_limit_reset_credits / rate_limit_upsell. A reply without windows (spend-controlled) leaves the rollouts in charge. `BURNGLASS_CODEX_USAGE_API` redirected without `BURNGLASS_CODEX_LIMITS_API` → the call is SKIPPED (the token never goes to the real host behind a test/proxy redirect). `payload.codexUsage.limits` = `{status (…\|skipped), fetchedAt, lastGoodAt, error}`; meters disable clears it (`resetCodexLimits(true)`), enable/recheck re-ask |
| Anthropic API usage (opt-in, Admin key) | Section `ANTHROPIC API USAGE` (before DISCORD RICH PRESENCE). Source `API_SOURCE` = `'anthropic-api'` ("Anthropic API", provider `anthropic`, reserved for custom sources), rows appended to `parseAll`'s merged list by `anthropicApiEntries()` (memo on enabled + store version + include-CC + local day). Config `anthropicApi === true` + `anthropicAdminKey` (POST body only; `writeConfig` creates a key-holding config 0600) + escape hatch `anthropicApiIncludeClaudeCode: true`. **Feeds:** billed = GET `/v1/organizations/analytics/usage` (group_by product, model, api_key_id) + `/analytics/cost` (+ cost_type) with `anthropic-beta: analytics-usage-cost-2026-08-24`, hourly, cents → USD verbatim, `data_refreshed_at` (min over the pages) = `billedThrough`; estimate = legacy GET `/v1/organizations/usage_report/messages` (bucket_width 1h, group_by model, api_key_id, service_tier, speed, inference_geo, context_window) for hours ≥ billedThrough, priced via `priceFor` at list (`aapiEstimateCost`: context_window `200k-1M` → the long tier, batch ×0.5, fast/geo), `estimate:true`, `costFromSource:true`, `msgs: 0`; billed rows carry `msgs` = requests (`msgsOf(e)` = `e.msgs` else 1, used in every message count). An hour is billed OR estimated, never both. **No double counting:** billed product `claude_code`/`cowork`/`chat_cowork_unified`/`cc_*` → excluded.billed.claudeCode; product null with a model → excluded.billed.unattributed; model-less rows (code execution, web search, sessions) and the allow-listed API products count. Estimates count only for a key whose billed history is clean API use; else excluded.estimate.claudeCodeKey / noKey / unknownKey. **Cadence:** `AAPI_BILLED_MS` 60 min (`ANTHROPIC_ADMIN_BILLED_MS`), `AAPI_ESTIMATE_MS` 15 min, pace `AAPI_PACE_MS` 1.1 s between requests (`ANTHROPIC_ADMIN_PACE_MS`), backfill 90 days (≤ 31-day chunks), daily revision of the current (and early in the month the previous) month, last 48 h every pass; 429 → Retry-After / doubling capped 1 h for both feeds, rows kept (`stale`); 401/403 → `expired`, latched on the key fingerprint (no retry until the key changes); 410 cursor → restart once. Refresh is dashboard-driven (`anthropicApiForPayload(background)`, `BACKGROUND_METERS_MS` trickle), port owner only (`anthropicApiOwner`, set in the listen callback, cleared by /api/shutdown). Store `<home>/anthropic-api.json` `{v:1, billedFrom, billedThrough, dataRefreshedAt, revisedAt, estFrom, estTo, billed[], est[]}` (NO key; tmp + rename, ≤ 16 MB, re-validated by `validAapiStore`, pruned at 100 days; null path when the live home IS `~/.pulse` → `anthropicApiLegacyHomeReason`: payload `supported:false`, routes 409). Deleted on disable and on a key change. Routes POST `/api/anthropic-api/enable|disable|key` (allowMutation, `readJsonBody`; non-`sk-ant-admin` key → stored + `warning`). **Stays out of** the 5h block, burn rate, sessions, heatmap, effort / project / cache / fast economics (buildPeriod updates only byModel/bySource speeds then `continue`), meters, live state, Discord activeNow, and plan value (`computePlanValue` subtracts bySource; additive `apiExcluded30`); it IS in totals, periods, By source, CSV/JSON export, budget, anomaly, status-line $ and Discord $. **Archive:** `sealHistory` seals an API day only when the next local midnight ≤ billedThrough and never an estimate; `pickCell` returns the live/fresh side for an API cell (the store is authoritative). Payload `anthropicApi` (see docs/api.md); `--summary` adds an `api` row and "(Anthropic API not included)" on the plan row. Web: System `ToggleRow` "Anthropic API usage" (MeshyKeyForm with `endpoint`/`name`/`hint`/`check`), Spend `ApiNote`, `lib.apiExcluded`; strip: an own card (`AgentSources`). Suite `test/anthropic-api.test.sh` (mock `test/mocks/mock-anthropic-admin.js`) |
| Discord Rich Presence (opt-in) | `discordConnect` (hand-rolled IPC: 8-byte LE header + JSON over named pipe / unix socket, candidates incl. snap/flatpak), `buildDiscordActivity` (rotating pages Today / Past 7 days / All-time, wall-clock derived; large_image tracks `payload.activeProvider` — claude/codex art keys, else `pulse` (the FROZEN idle key, now holding the Burnglass art); `large_text` idle = 'Burnglass — idle', button 'Get Burnglass' → `BURNGLASS_REPO_URL`; second `state` line from `payload.activeNow` = newest MAIN-conversation entry of the active provider within ACTIVE_MS 15m — skips `sidechain` (Claude Code `isSidechain` in the normalize literal; Codex subagent rollouts in parseCodexFile), `advisor` entries, `codex-auto-review`, hidden models; if only sidechains wrote in the window, looks back ≤ `ACTIVE_MAIN_LOOKBACK_MS` 24h for a live session's main entry (long workflows) — + distinct live sessionIds, helpers excluded (subagents share the parent's id): "Opus 5.5 · Extra High · 3 sessions" via `prettyModelName`/`effortLabel`; absent when idle; config `discordShowModel: false` hides it; the image keys pass through VERBATIM, so an https URL works — the ONLY way Discord animates a GIF/animated WebP (uploaded Art Assets are PNG/JPEG/WebP stills, per Discord docs 2026-04); Discord's media proxy fetches it, not Burnglass; an `evt:'ERROR'` reply sets status error and a later accepted `SET_ACTIVITY` (`evt:null`) clears it on the same socket; the slots are settable from the dashboard via POST `/api/discord/images` (allowMutation, JSON body through `readJsonBody` `{claude?, codex?, idle?}` → `DISCORD_IMAGE_SLOTS` config keys; `validDiscordImage`: the RAW string must be `https://host…` (the URL parser forgives `https:host`/backslashes, Discord gets the raw string) + `new URL` https + no userinfo (public presence), printable ASCII, ≤ `DISCORD_IMAGE_MAX` 256, scheme lowercased; else an art-asset key lowercased; empty → null = built-in; ALL-or-nothing; resets `discordLastActivity` + ticks so it publishes immediately) and read back as `payload.discord.images`; UI `DiscordImagesForm` (`sections/System.jsx`) has NO preview on purpose — rendering the link would make the dashboard fetch it; it POSTs ONLY the edited slots, keeps the save reply as its baseline until a NEWER poll (`sig` of the payload images) arrives — the dashboard polls every ~10 s, so without that, Cancel/next-save used stale props and wiped the just-saved slot — and disables inputs while saving), `DISCORD_CLIENT_ID_DEFAULT` = the official app (public identifier; FROZEN — renamed to Burnglass in the Developer Portal, same id); reconnect is resilient — `discordIpcCandidates` tries both Windows pipe forms (`\\.\pipe\` + `\\?\pipe\`), `net.connect` is try/caught, and a failed sweep does fast re-sweeps (`DISCORD_FAST_RETRY_MS` 4s, `discordNotFoundStreak` ≤4 via a one-shot timer) before backing off to `DISCORD_RETRY_MS` 30s, so a server-restart-while-Discord-runs race heals in seconds; elapsed-timer anchor (`discordPresenceStart`) PERSISTED to `<home>/discord-presence.json` (copied by the migration, so the v1→v2 hop keeps the timer) so a self-update relaunch (`IS_AFTER_UPDATE`) or brief restart (heartbeat < `DISCORD_START_GRACE_MS` 10m) CONTINUES the timer instead of resetting to 0; long-gap cold start resets |
| Live agent state (Discord state art) | `claudeConvStep` (parseFile, same pass: MAIN-thread end state — prompt / tool_use (+ `open` tool_use id→name until its tool_result) / tool_result / reply / error / interrupt / command; compact_boundary = prompt; a new prompt or interrupt clears `open`; sidechain lines only bump `sideTs`) and `codexConvStep` (parseCodexFile: task_started/turn_started/user_message (paginated: `item_completed` UserMessage) = prompt, function/custom/local_shell call = tool_use until its `*_output`, task_complete/turn_aborted = reply; a subagent rollout contributes only `sideTs`; an open `request_user_input` function_call (Codex's Plan-mode question tool; bare name or namespace `message_user` — any other namespace is prefixed into the stored name; NOT `request_user_input_async`, which returns at once) is in `WAITING_TOOLS` → waiting; an `archived_sessions/` rollout contributes no conv) → per-file `conv` in `fileCache` → parseAll merges per sessionId (newest main state, max sideTs). `computeAgentState(conv, now)` → `payload.agentState` = `{provider, state: waiting\|working\|thinking\|idle, sessions, source}`: Claude Code's live-session REGISTRY `claudeDir()/sessions/<pid>.json` (≥ 2.1.119, undocumented; `claudeLiveRegistry` reads ONLY `^\d+\.json$` files — the dir also holds `<pid>.<hash>.key` peer-token files that must never be read — filtered by name AND `pidAlive(<pid in the NAME>)` BEFORE the 256 cap (`pidAlive` = `process.kill(pid,0)`, EPERM = alive); a LEFTOVER on a reused pid is rejected: Linux `pidStartedAfter` (real start = `/proc/stat` btime RE-READ each scan (the kernel recomputes it after clock steps) + `/proc/<pid>/stat` field 22 / 100 — NOT the /proc dir ctime, procfs stamps that at first lookup; no wall-clock boot test on Linux); elsewhere mtime before `BOOT_AT_START` (fixed at server start — recomputing Date.now()−uptime per scan moved with clock steps; Windows Fast Startup makes it weeks old) AND `pidLooksLikeClaude` (async `tasklist /FI "PID eq n"` / `ps -o comm= -p n`, argv arrays, cached per pid 10 min, image must match `CLAUDE_IMAGE_RE` claude\|node\|bun, unknown/pending = trusted; test hook `PULSE_IMAGE_CHECK=ps\|tasklist\|off`, off on Linux by default); plus in computeAgentState `REG_BUSY_MAX_MS` 6 h (`PULSE_REG_BUSY_MAX_MS` test hook) / `REG_IDLE_MAX_MS` 24 h since the last sign of life, where only the NEWEST record per sessionId may borrow the transcript as a sign of life (`claude --resume` keeps the sessionId); only the `status` field is used; memo `PULSE_LIVE_STATE_MEMO_MS` 3 s): waiting → waiting; busy/shell → working if the session's transcript has an open tool_use (open `WAITING_TOOLS` AskUserQuestion/ExitPlanMode, Codex request_user_input → waiting) or shell, else thinking; idle → working if a subagent wrote within `SIDE_ACTIVE_MS` 30 s, else idle. When the registry lists any TRUSTED live session it is authoritative for Claude (a session missing from it has exited — a transcript ending mid-tool must not show working); otherwise transcript fallback `convState` (expires after `LIVE_STATE_MAX_AGE_MS` 15 min). Codex always uses its rollouts. Its approval requests are transient events, never persisted, so a pending exec/patch approval still reads as working; its only waiting state is an open `request_user_input` call, which like every Codex state expires after `LIVE_STATE_MAX_AGE_MS` 15 min. Rank waiting > working > thinking > idle. `buildDiscordActivity`: a non-idle live state overrides `activeProvider` (a pending prompt writes nothing for > 15 min), `heldAgentState(ag, now)` → `{prov, state}` holds working↔thinking for `PULSE_DISCORD_STATE_HOLD_MS` 45 s WITHIN one provider, and while the shown provider is still busy (`ag.byProvider`) another busy provider can't take over inside the hold (Claude's tool/think phase otherwise flips the Claude-vs-Codex ranking every tick); waiting/idle switch at once. A tool_result that leaves other calls open still counts as `tool_use` (parallel calls resolve one line at a time); `!` bash-mode lines are a PROMPT (Claude answers them by default since 2.1.186, `respondToBashCommands`) unless the isMeta `<local-command-caveat>` line precedes them (tracked in `claudeConvStep`'s `st.caveat`); Codex task_started/turn_started clear orphaned calls (a mid-turn user_message does not), and a subagent write within 30 s keeps an expired or thinking session `working`, `DISCORD_STATE_SLOTS` → config `discordClaudeWorkingImage`/`discordClaudeThinkingImage`/`discordClaudeWaitingImage` (fallback `discordClaudeImage`, then the BUILT-IN animated Clawd — `discordClaudeArt(cfg, live)`, exported: the state's own slot > `discordClaudeImage` > `DISCORD_DEFAULT_CLAUDE_ART[state]` (idle/unknown → asleep) = `https://raw.githubusercontent.com/ReFxFrank/Burnglass/v2.0.0/.github/assets/discord/<state>-512.gif`, PINNED to the v2.0.0 tag (never main; never delete/move that tag — a new art set gets a new `DISCORD_DEFAULT_ART_BASE`), fetched by Discord's proxy, never by Burnglass; `discordShowState:false` → static `discordClaudeImage \|\| 'claude'`; `payload.discord.images.defaults` (additive) names what an empty slot shows; v2.0.1), `large_text` "Claude Code · working"; the second line only shows when `activeNow.provider` matches; config `discordShowState: false` off. Tests: `test/agent-state.test.sh` |
| Self-update | `checkForUpdate`, `installUpdate` — sha256 digest fail-closed, rename swap + rollback, no downgrades. The swap keeps `process.execPath` (a self-updated `pulse.exe` stays `pulse.exe` — hooks/Run values/pins hold that path). `platformAssetNames()`: the asset matching the running exe's OWN filename first (`BURNGLASS_SELF_EXE_NAME` test hook), then `burnglass-*`, then `pulse-*`; choice in `updateState.assetName`. `compatTwins`: on win32 the `burnglass.exe`/`pulse.exe` twin in the same dir is refreshed after a verified swap (copy → `.download` → rename; failure non-fatal, retried next update; `cleanupOldExecutable` also clears the twin's `.old`). `versionNum` ranks a pre-release BELOW its release (`2.0.0-rc.1` < `2.0.0`; alpha < beta < rc). The relaunch passes `--after-update` (v1.34 too), which drives the strip refresh (next row) |
| Strip refresh after update | `refreshStripAfterUpdate(opts, done)` (sub-banner STRIP REFRESH AFTER UPDATE, after `launchPulseStrip`), from the listen callback after `migrateHome`: only `IS_AFTER_UPDATE` + packaged win32 + `opts.updateCheck` + no `config.stripPath`. `stripRefreshTargets`: strip exes that EXIST beside the server exe (`stripExeDir()`, both names, each under its OWN name) and in `<home>/bin`, deduped by realpath; never dev `strip/dist-strip`, never inside `~/.pulse` (`insideLegacyHome`: realpath, links followed, case-insensitive on win32) — a strip only in `~/.pulse/bin` → a FRESH `burnglass-strip.exe` in `<home>/bin` (findPulseStrip prefers it); home or exe dir inside `~/.pulse` → skipped. Release BY TAG `GET /repos/<UPDATE_REPO>/releases/tags/v<PULSE_VERSION>` (404 → skipped); per target the same-name asset else its alias, sha256 digest required (none → skipped, fail closed); a local file with the same streamed sha256 is left alone (`current`). `runStripRefresh`: `downloadStripAsset` ONCE per digest → `<t>.download` (exact size + sha256 + `STRIP_MIN_BYTES` 2 MiB, `STRIP_DOWNLOAD_MAX_MS` 10 min), copies for other targets before any swap, then `swapStripFile` (drop old `.old`, `<t>` → `<t>.old`, `.download` → `<t>`, rollback). `launchStripAfterRefresh`: only `config.strip === true` (re-read), loopback, and something swapped → `stopStrips` (System32 `taskkill /F /IM burnglass-strip.exe /IM pulse-strip.exe`, argv array, windowsHide, NO `/T` — the strip's "Open dashboard" can parent the user's browser), `waitStripsGone` ≤ 5 s, 1.5 s pause for WebView2's profile lock, relaunch ONCE; on an after-update start the listen callback HANDS its usual strip launch to this path (`once`), other starts call back at once (launch unchanged); wrapped so it can never abort the callback, promise chain ends in `.catch`. `cleanupOldExecutable` first calls `cleanupStripLeftovers()` (`<strip>.old` / `.download` beside the exe + `<home>/bin`; own gate, skips `~/.pulse`, skips with `stripPath`). Additive `payload.strip.refresh` (also in the `/api/strip/enable\|disable` reply) = null \| `{status: updated\|current\|failed\|skipped, at, version, reason?, error?, files?[{file, where: exe-folder\|home-bin, result: updated\|created\|current\|failed}]}` — basenames only, fs errors reduced to `CODE (syscall)`. Known limits: `taskkill /IM` stops every same-named strip of the user; a strip still running from `.old` (not server-managed) blocks that cleanup and the next swap reports failed; a degraded/legacy-home start is not retried until the next update. RETRY: `<home>/strip-refresh.json` exists only while a refresh of THIS version is owed (`pending` written at attempt start, replaced by the result; any non-failure deletes it; never written when the home is `~/.pulse`); a later start of the same version retries a failed or interrupted attempt under the same gates, in-process retries run on a timer (30 min doubling, cap 6 h; `BURNGLASS_STRIP_REFRESH_RETRY_MS` test hook), ≤ 5 attempts per version, a `pending` marker whose pid is alive is left alone; an in-process retry only RESTARTS a running strip (`launchStripAfterRefresh(res, {onlyRestart})`), never launches one; the relaunch re-reads `config.strip` at launch time (a strip turned off during the stop/pause is not started). `payload.strip.refresh` adds `attempts`, `retriesLeft`, `retryAt`, `checking`; System's strip row shows the failure with the retry countdown / "next start" / the release link once attempts run out. Suite `test/strip-heal.test.sh` |
| Community reach | `refreshReach`/`reachForPayload` → `payload.reach` = `{downloads, stars, fetchedAt, repo}` from PUBLIC GitHub only (sum of every release's asset `download_count` + repo `stargazers_count`); last-good retention per counter; scheduled beside `checkForUpdate` (startup + 6h) and gated by the SAME opt-out (`updateCheck`/`--no-update-check`); 6h cache (`PULSE_REACH_CACHE_MS`), endpoints overridable (`PULSE_REACH_API`, `PULSE_REACH_REPO_API`); NOT a phone-home — nothing about the user is sent; UI: `ReachPill` in the top bar / menu sheet (App.jsx) |
| Meshy 3D credits (opt-in) | `refreshMeshy`/`meshyForPayload` (beside the Codex-usage section): `GET /openapi/v1/balance` (auth canary, runs first) + paged `GET /openapi/v2/text-to-3d` — only that family is documented, the rest are probed defensively and `payload.meshy.families` reports which answered. Store `<home>/meshy.json` is id-keyed `{t,c,ts,s}` (prompts NEVER stored); paging stops at the first known task or the retention edge; pruning folds credits into a `pruned` accumulator so `allTime` never shrinks. `MESHY_OK_MS` 15m (`PULSE_MESHY_CACHE_MS`, explicit `0` honored), 401 latches on a key fingerprint (`meshyKeyHash` — the raw key never lives in a comparable field), 429/5xx back off keeping last-good (`status:'stale'`). **Credits are their own unit** — never in `totals.cost`, any period cost, or `planValue`. Config `meshy === true` + `meshyApiKey` (set via POST **body**, never a query string); `payload.meshy` exposes `hasKey`, never the key. UI: `sections/Meshy.jsx` (+ `MeshyKeyForm`, shared with the System toggle row) |
| Run at startup (opt-in) | `startupState`/`setStartup`/`startupForPayload` (beside the Burnglass Strip section): `reg.exe` (Windows builtin, argv array + `windowsHide`, never a shell string) on `HKCU\…\CurrentVersion\Run` value `Pulse` (FROZEN name — see hard rule 3a) = `"<exe>" --no-open`; 30s memo like `findPulseStrip`, busted on write; reg "value not found" (status 1) is the ordinary off case, any other failure fails CLOSED to `enabled:false` + warns once, and can never throw out of a payload build. `payload.startup = {supported, enabled}`; POST `/api/startup/enable\|disable` (allowMutation); CLI `--startup on\|off\|status`. **Test hook `PULSE_STARTUP_STUB=<path>`** redirects the whole state to a JSON file so suites never touch a real registry |
| Installer | `build/installer.iss` (Inno Setup 6, `AppId` GUID `{76C28179-…}` — NEVER change it, it is the upgrade identity): `PrivilegesRequired=lowest`, `OutputBaseFilename=BurnglassSetup`, icons from `build/brand/burnglass.ico`; `DefaultDirName={code:DefaultInstallDir}` = `%LOCALAPPDATA%\Programs\Pulse` when it holds `pulse.exe`/`burnglass.exe` (or the `Uninstall\Pulse` key's InstallLocation holds the app) — so v1 `--install` users, which Inno's `UsePreviousAppDir` can't see (no `_is1` key), converge instead of splitting — else `Programs\Burnglass`; installs `burnglass.exe` + a `pulse.exe` twin when `{app}` already had one (hooks / pins / Run data point at it); `StopRunning` tries `{app}\burnglass.exe --stop`, then `{app}\pulse.exe`, then the `Programs\Pulse` copies, and ends strips running from `{app}` (else the twin write hits a locked file); tasks `desktopicon` (checked), `startup`/`strip` (unchecked) — names frozen (`UsePreviousTasks`); Run value NAME `#define RunValue "Pulse"` (frozen) w/ data `"{app}\burnglass.exe" --no-open` + `uninsdeletevalue`; post-install `RepointRunValue` re-aims a `Pulse` value at `{app}\pulse.exe` to `burnglass.exe`, deletes `Pulse*.lnk` ONLY when they target `{app}`, removes `Uninstall\Pulse` / `Uninstall\Burnglass` keys for `{app}` (one ARP entry); `CurUninstallStepChanged` deletes the `Pulse` (and a stray `Burnglass`) Run value only when it points into `{app}`; `[UninstallRun]` `--stop` keeps RunOnceId `StopPulse`; **nothing under `~/.pulse` or `~/.burnglass` is ever deleted**. CI: `choco install innosetup` + `ISCC /DMyAppVersion=<tag minus v> /DMyAppVersionNum=<numeric>` (Inno's `VersionInfoVersion` must be numeric — `2.0.0` for `2.0.0-rc.1`) on the windows job, retried without `SetupIconFile` if ISCC rejects the icon. Server-side equivalents: `--install` / `--uninstall` — `programsDir()` = the installer's own dir (its `{76C28179-…}_is1` key) > `Programs\Pulse` holding pulse.exe/burnglass.exe > `Programs\Burnglass`; `--install` writes `burnglass.exe` (+ refreshes an existing `pulse.exe`), `Burnglass`/`Burnglass - Stop` shortcuts, ARP `Uninstall\Burnglass` (and deletes `Uninstall\Pulse` when it points at the same dir); both refuse a dir holding `unins000.exe` (Inno-managed) and only touch entries pointing into their own dir |
| Home + ~/.pulse migration (v2.0.0) | `envv(name)` (`BURNGLASS_<name>` wins, `PULSE_<name>` permanent alias; empty BURNGLASS value = unset) is used for EVERY env read. `appHome()`: `BURNGLASS_HOME`/`PULSE_HOME` verbatim (never migrated) > `~/.burnglass` if it exists > `~/.pulse` if it holds a Pulse file (`isPulseHome`: config/meshy/modes/discord-presence/strip*/server.json/pulse.log/tray.ps1 or a `history/` dir — a PulseAudio or empty `~/.pulse` is NOT a Pulse home; pre-migration, NOT memoized) > `~/.burnglass` (fresh; writers mkdir lazily). `migrateHome()` runs FIRST in the listen callback — only once THIS process owns its port (a v2 losing the bind to a running v1 publishes nothing) and before anything reads config; short-lived commands (`--statusline`, `--summary`, `--mode-hook`, setup printers, `--startup`, `--stop`…) only resolve, never migrate. Copy = allowlist `MIGRATE_FILES` (config, meshy, modes.jsonl, discord-presence, strip*.json) + `history/YYYY-MM.json` (skips `*.tmp`); skipped names (server.json, tray.ps1, logs, strip-web/, webview-strip/, bin/…) are listed in the marker. Stage `~/.burnglass.migrating-<pid>-<6hex>` gets the `STAGE_SENTINEL` first; `renameWithRetry` publishes it atomically (EPERM/EACCES/EBUSY ×8 @125 ms, never once the target exists); POSIX modes carry over — stage + `history/` are created 0700 and `copyModeBits` gives them the `~/.pulse` counterpart's mode (owner rwx always kept, never wider than the source), `copyFileSync` keeps file modes, and a NEW `config.json` holding a Meshy key is created 0600; marker `migrated-from-pulse.json` `{from, at, by, copied, skipped}`; a copy that moved NOTHING sets `homeMigration` null (no notice) and logs that; a racing peer's win is adopted; any error → degraded run on `~/.pulse` (`homeMigration.status:'failed'`), retried next start; `sweepStaleMigrationStages` removes only exact-pattern dirs holding a sentinel older than 1 h. `adoptHome(dir)` resets every per-home cache. Legacy compat (only when `legacyCompatHome()` — not pinned, `isPulseHome`, and not the active home by IDENTITY via `sameEntry` (dev+ino, realpath fallback; a `~/.pulse` ↔ `~/.burnglass` link either way is one home); `--uninstall`'s KEPT list uses the same test): `server.json` mirror + freshest-live `readRuntimeFile`, `refreshLegacyTrayScript`, `readModes` merges `~/.pulse/modes.jsonl`, `readHistory` merges `legacyHistoryDir()` month files READ-ONLY per cell via `pickCell` (new home wins ties) and applies the custom-source RENAME retirement to them (a legacy `c` cell under a no-longer-configured name is skipped only when the new archive's day has configured custom cells — removal ≠ rename; the cache sig includes the configured names), `scrubLegacyMeshyKey` after the copy and on every v2 key change/clear (skips a legacy `config.json` that IS the live one; tmp+rename keeps the file's mode). Payload: `brand`, `home`, `exeName` (null from source), `homeMigration` (`{status:'migrated'\|'failed', from, at, by, justNow?, copied?, error?}` or null; `copied` = item count, additive). UI: App `HomeNotices` (dismiss stored in `pulse-home-notice` = the marker's `at`, shown ≤14 days) + System "Data folder" fact. Suite: `test/migration.test.sh` (fake `$HOME`, NO home env) |
| Claude Code integrations check (read-only) | `claudeIntegrations()` (mtime-memoized read of `claudeDir()/settings.json`): `statusLine.command` + `hooks.*[].hooks[].command` carrying `--statusline` / `--mode-hook` → `commandToken` (raw: quoted or first token, skipping `env` and leading `NAME=value` assignments — a value there may be a secret; `node <script>` → the script) / `commandTarget` (= `expandTilde(commandToken)`, the display form) → `{kind, event, target, exists, legacyName}`; `exists` comes from `integrationTargetExists(raw, {platform, home, exists})` — true/false, or NULL when it can't be verified (not absolute; on Windows Claude Code runs commands through Git Bash, so `/c/…` + `/cygdrive/c/…` are checked as `C:\…`, any other drive-less rooted path is null, and a `~` path not found under the profile is null — never a false "missing"; POSIX unchanged). `payload.integrations` strips the raw `command`; `warnBrokenIntegrations` logs once per distinct broken set at start; `printExistingIntegration` adds a "replace this" hint to `--statusline-setup` / `--effort-setup`. NEVER writes `~/.claude`. UI: App `HomeNotices` warn bar for `exists === false`, System "Claude Code" fact (status line / effort hook → exe name, "old name, still works") |
| Windows daemon | Windows builtins are ALWAYS spawned by absolute path — `system32Exe(...)` / `powershellExe()` (`%SystemRoot%\System32\…`; Windows resolves a bare name from the CURRENT folder first) for tasklist, taskkill, reg.exe and powershell.exe (tray, shortcuts, desktop lookup, `--install`, startup, strip dedupe + kill; `system32Exe` / `powershellExe` / `imagesRunning` live under the `WINDOWS BUILTINS` banner just before `PULSE STRIP`); `test/strip-heal.test.sh` has a hygiene check that fails on a bare name. `--daemon-child`, `windowsHide`, `<home>/burnglass.log` (`openLogFile` is DEFERRED until after the migration so nothing new lands in `~/.pulse`; earlier lines are back-filled), `--stop`, `--install-shortcuts` (`Burnglass` / `Burnglass - Stop`); the same-or-newer-already-running branch honours `--no-open` (a sign-in copy never pops a browser) |
| Status line | `--statusline` (reads Claude Code's stdin JSON, fetches slim `/api/statusline` from the running server via the `server.json` port — `readRuntimeFile` reads BOTH homes and picks the LIVE pid with the newest `startedAt` (nothing ever deletes a server.json, so "new home first" would let a stale one shadow the live server); `writeRuntimeFile` mirrors into `~/.pulse/server.json` when that file exists (old strips hard-code it) — prints an ANSI line — no `5h` segment when `/api/statusline` has `block.noLimit` (additive; `meters.claudeNoFiveHour` is additive too). Adds a gateway `spend` segment from stdin `rate_limits.spend_limit`: `spend $used/$limit <period>` via fmtMoney, else `spend N%`; > 100 allowed; an expired resets_at is dropped; `period` is an own-property whitelist (daily/weekly/monthly). It comes from stdin only, is never forwarded and never enters $ totals; fail-open, always exit 0), `statuslineData`/`statuslineMemo` (3s), `--statusline-setup` prints the settings.json snippet (never writes `~/.claude`); `NO_COLOR` respected |
| Limit alerts | `computeAlerts(meters, codexMeters)` → `payload.alerts` (both Claude buckets + Codex snapshot buckets ≥ lowest threshold, deduped by `provider:key`, provider-labelled, sorted most-urgent-first, skips `stale`; **drops maxed windows** — rounded pct ≥ 100 is a reached limit, not "approaching", so it's excluded from the banner + notifications though it still shows in the meter gauges); `alertsEnabled()` (`{"alerts": false}` off), `alertThresholds()` (config `alertThresholds`, default `[80,95]`); **spend anomaly (opt-in)**: `computeSpendAnomaly(periods, now)` unshifted onto alerts — fires when today ≥ multiplier × mean of ACTIVE prior days in last30 (≥5 active days, today ≥ $5); config `anomalyAlerts === true` + `anomalyMultiplier` (default 3, floor 1.5); row has `kind:'anomaly'`, `detail`, `ratio`, pct null, date-keyed `pulse:anomaly:YYYY-MM-DD` so notifications fire once/day; UI: `sections/Alerts.jsx` (one-line strip above the KPIs; anomaly rows render `detail`; the count badges the rail's *Limits & budget*) + browser notifications in lib.js (`fireAlertNotifications` dedups via `localStorage` key `pulse-alerted`, alertKey `key\|threshold\|resetsAt`; anomaly body uses `detail`) |
| Activity heatmap | `aggregate` builds `payload.heatmap` = `{grid:[7][24]{cost,tokens,messages}, maxCost, maxMessages}` from `asc` entries via local `getDay()`/`getHours()`; LIVE-only (archive keeps no per-hour detail); UI: `Heatmap` (`sections/Activity.jsx`, spend/messages toggle), gated on `heatmap.maxCost > 0` |
| Mini side overview | hash route `#mini`: `MiniOverview` (web/src/mini.jsx) renders Claude/Codex meter buckets as **"% used"** rows on the SAME `MeterBar` as the Limits section (threshold ticks, projection hatch `→ N% at reset` from `projLeftAtReset`, warn/crit via `meterTone`, stale rows dimmed) + `MiniDonut` (SVG stroke segments, per-source colors via `makeColorMap`) with Today\|Yesterday\|30-Days tabs (day buckets from last30.daily) + Today/Yesterday/30d stat rows + `MiniTrend` daily bars; App.jsx hashchange listener + the Mini view buttons (`window.open` 340×760 popup); header = 24 px `BrandMark` + `Wordmark`; degrades to hints when meters are off/no-login/expired; Spend label follows `payload.sourceFilter`; solid surfaces only (lite-safe) |
| Meter burn projection | `recordMeterSamples` (on each meters refresh; per-key ring buffer, 2h window, clears on pct DROP = window rolled) + `projectedLeftAtReset` (straight-line slope over ≥ `PULSE_METER_PROJ_MIN_MS` (default 10m) of samples → `projLeftAtReset` per bucket in `metersForPayload`, null without resetsAt/enough data; `Math.max(0, slope)` so a falling trend never projects a refill) |
| Windows tray (opt-in) | `--tray` flag, config `tray: true`, or the System-section toggle (POST `/api/tray/enable\|disable`, allowMutation; enable spawns immediately, disable flips `trayEnabled` in the statusline feed and the tray self-exits ≤30s) → `startTray(port)` (win32 + loopback; `PULSE_NO_TRAY_SPAWN` test hook): writes `trayScript(port)` to `<home>/tray.ps1` (and REWRITES an existing `~/.pulse/tray.ps1` — `refreshLegacyTrayScript`: a running v1 tray relaunches its own `$PSCommandPath` on a version change, so a stale v1 script there would respawn forever), spawns hidden powershell w/ `child.on('error')` — NOT detached on win32 (detached = DETACHED_PROCESS = NO console, and Windows PowerShell 5.1 died there before line 1 of tray.ps1 on the owner's machine while the same script ran fine from a terminal); not detached + `windowsHide` + piped stdio = CREATE_NO_WINDOW (a console without a window; an INHERITED fd would make libuv drop CREATE_NO_WINDOW and a new console could surface in Windows Terminal) and libuv's kill-on-close job, so the tray ends WITH the server (grandchildren like Edge break away); stdout+stderr are PIPED through the server into `tray-error.log` and `onTrayExit` runs after 'close' (≤ 500 ms after 'exit' if something still holds the pipes); off win32 (test hook) it stays detached. tray.ps1 compiles `TRAY_GUARD_CS` (C# 5, NO single quotes — it sits in a PS single-quoted string) in its own try/catch BEFORE the first control: `SetProcessDPIAware` (powershell.exe is DPI-unaware → SmallIconSize read 16 on 150% → a stretched icon) and `Application.SetUnhandledExceptionMode(CatchException)` + a C# `ThreadException` handler that logs one ERROR line (FileShare.ReadWrite) + stderr and `Environment.Exit(3)` — a PowerShell handler can't run once a pipeline is stopped, which is when .NET's dialog appeared (NotifyIcon; named mutex `PulseTray<port>`; **brand-kit icons** (BRAND.md "Tray") — `TRAY_ICONS` embeds `tray-base` + `tray-status-{good,warn,crit}` PNGs at 16/20/24/32 as base64, picked by the DPI's small-icon size and decoded once; the WHOLE icon is swapped: base (ice dot) when meters off / no login / stale (`meters.claudeFiveHourStale`) / loading / no Claude window at all. The level % = `claudeFiveHour`, else `claudeWeekly` — an account with no 5-hour window (verified Ultra) follows its weekly % (`Get-BgState`'s one-line if/elseif/else). The tooltip adds " (no 5h limit)" only on the feed's additive `claudeNoFiveHour`, good = green disc, warn = yellow RING ≥ first threshold, crit = red disc + white bar ≥ second — levels from the statusline feed's additive `trayLevels` (= `alertThresholds`, default 80/95); the tray NEVER loads the app icon (its ember dot sits in the status slot), not even as a fallback; the % lives in the tooltip, never painted on the icon; tooltip today $ + 5h/wk %; left-click + menu open `#mini` as an Edge `--app` window 380×800 w/ browser fallback; first paint immediate; self-exits after 6 failed polls or Stop). `payload.tray = {supported, enabled}` gates the UI toggle. **Self-diagnosis (rc.3):** the spawn (cwd = the home, absolute paths) hands stdout+stderr to `<home>/tray-error.log` (the server opens it, truncated per spawn), so PowerShell's OWN errors (Group Policy execution policy, AMSI, parse errors, Constrained Language) are captured; `trayProc` + the `onTrayExit` watcher turn a non-zero exit, or any exit within `TRAY_EARLY_EXIT_MS` 60 s while still wanted and not deliberate (exit 0 and the script's LAST own line — `summarizeTrayOutput().last`, never the ERROR > WARN pick, which an earlier non-fatal WARN such as the icon-handle helper would win — says menu / turned off / relaunch), into `payload.tray.lastError {code, at, message, kind}` + ONE log line (warn; info for kind `lock`). `summarizeTrayOutput` (pure, exported) picks the script's last ERROR line > last WARN line > PowerShell's own first paragraph + "(line N)" > the last own line as `message`, and returns that last own line as `last` (the deliberate-exit test and the info "its last line" log use it); ANSI/control chars stripped, homedir → `~`, capped `TRAY_MSG_MAX` 300; UTF-16 / CLIXML / NUL-hole aware; kinds policy \| antivirus \| language-mode \| lock \| unreachable \| spawn \| not-loopback \| no-output \| error. `payload.tray` gains additive `running` (a tray polled within `TRAY_SEEN_MS` 75 s; null while unknowable — the lock is held by another copy, or the server just started and spawned nothing), `starting` (< 20 s, not seen, alive), `alive`, `spawnedAt`, `lastSeen`, `lastError` (also in the enable/disable reply). `noteTrayPoll` on `/api/statusline`: `?from=tray&pid=` (additive) or a WindowsPowerShell User-Agent (a pre-rc.3 tray — nothing else polls that feed from PowerShell); a poll clears `lastError`, the exit of the polling pid ends `running` at once. A non-loopback bind or spawn error lands in `lastError` via `noteTrayNotStarted`. tray.ps1 contract (ASCII + BOM + CRLF, PS 5.1 syntax): first action logs `starting (v, port, PowerShell ver edition, LanguageMode, pid)`; every line also goes to stdout (Write-Host fallback under Constrained Language); mutex → icon shown sits in a try/catch (ErrorActionPreference Stop) that logs step + tray.ps1 line + message at ERROR and exits 2; NO script-level `trap` and no try/catch around `Application.Run()` — either one makes PowerShell propagate a statement-terminating error inside a menu / click / timer handler OUT of the .NET delegate into WinForms (an unhandled-exception dialog from the hidden process, or Run() unwinds and the icon vanishes; reproduced with pwsh 7, PS 5.1 by about_Trap), so a failing statement is skipped (text on stderr = `tray-error.log`) and the browser-opening handlers (`Open-BgDashboard`, `Open-BgMini`) catch LOCALLY and log a WARN; an abandoned mutex counts as acquired (explicitly), the lock is released on exit; the DestroyIcon Add-Type helper failing is non-fatal; exit codes 0 normal / 2 setup / 4 lock held / 5 unreachable; the version relaunch uses `$PSHOME\powershell.exe` (never a bare name); menu exits are logged. The dashboard's log tail is the server's in-memory ring — the tray's own lines are only in `burnglass.log` / `tray-error.log` |
| Burnglass Strip (opt-in) | `strip/` — C# WinForms+WebView2 companion (`BurnglassStrip.csproj` → `burnglass-strip.exe`, + a byte-identical `pulse-strip.exe` alias asset; home = `BURNGLASS_HOME` > `PULSE_HOME` > `~/.burnglass` if present > `~/.pulse` if present > `~/.burnglass` (never CREATES `~/.burnglass` while only `~/.pulse` exists — that would block the server's migration); state files fall back to read-only `~/.pulse` copies; server.json from both homes, freshest live wins; mutex `PulseStrip_SingleInstance` FROZEN; ported from openusage-windows MIT — see `strip/LICENSE-openusage`; build-time only, server stays zero-dep): StripForm = layered per-pixel-alpha taskbar strip (DPI-scaled via `mg.DpiY/96`, raw `SetWindowPos` keep-on-top, drag persists `<home>/strip.json`), PopoverForm = WebView2 popover (virtual host `burnglass.local`, Glass palette + mark/wordmark footer, DPI-scaled window box, never `Opacity!=1`; **open motion = a Windows 11 flyout** (rc.3): placed at its FINAL size `SlideCss` 12 px below its spot and shown DWM-cloaked (`DWMWA_CLOAK` — Windows treats it as visible, so WebView2 keeps drawing); `PrimeAsync` runs ONE script, renderData + `primeOpen(gen, motion)`, which returns the content height (applied while invisible) and holds the page on its first animation frame; the page posts `{primed: gen}` two frames later → `Reveal` un-cloaks (fallback `RevealFallbackMs` 140; 2 consecutive misses latch `_cloakUnreliable` = show at once for the session); then a 190 ms POSITION-only rise on `OpenMotion.Ease` = cubic-bezier(.1,.9,.2,1) = the page's `--ease-decel`, paced by a DwmFlush vsync ticker thread that BeginInvokes one tick at a time while the UI thread computes Y from a Stopwatch (SetWindowPos + SWP_NOSIZE); every open/close bumps `_openGen` (no stale slide/prime/reveal); click-away = `PopoverDismiss` (pure, no window calls — the Deactivate handler + the 250 ms `WatchFocus` poll delegate to it): a Deactivate closes at once unless the window is not revealed yet or it is ≤ `GuardMs` 250 after SHOW (the guard never restarts at the reveal — that swallowed click-aways at 250–390 ms in rc.3's first cut and left the popover open without focus; only a reveal that must re-activate restarts it), a held-back one is REMEMBERED and the poll closes the popover once the rise is over if another process has the foreground (after it held focus, or after a held-back click-away; our own strip/menu never close it); `OnVisibleChanged(false)` is the single close path (instant, `DWMWA_TRANSITIONS_FORCEDISABLED`, calls `resetOpen`); a height re-target = one SetWindowPos (size + position, slide progress kept); `_workArea` fixed per open, `OnDpiChanged` re-places the box; Win11 (build ≥ 22000) = `DWMWCP_ROUND` + `DWMWA_BORDER_COLOR` #22252f, NO Region, NO CS_DROPSHADOW; Win10 = Region (re-applied per size in OnResize) + CS_DROPSHADOW; `SPI_GETCLIENTAREAANIMATION` off → no slide, `playOpen(false)`; WebView2 is Dock=Fill. Page API `primeOpen`/`playOpen`/`resetOpen`/`contentHeight` (#app's own box): blocks rise 6 px over 180 ms, 22 ms stagger (`--i` capped at 4), meter fills scaleX 300 ms, donut conic-mask sweep (`@property --sweep`) 320 ms; RULE: animations fill BACKWARDS only and the resting state is visible — `body.preopen` = paused first frame with a `PRIME_SAFETY_MS` 900 self-heal; fresh data mid-open goes through `joinOpen` (new animations take the running ones' startTime, nothing fades twice); `prefers-reduced-motion` kills every animation/transition), `SummaryTransform.ToUi` = the ONE transformer `/api/summary`→providers[] schema (strip cells + popover both consume it; labels `Today`/`Last 7 Days`/`Last 30 Days` feed the popover's per-provider FALLBACK donut for a payload without `sources`), plus additive top-level `sources` `[{id,label,color,today,week7,cost30}]` (server `allSources` order — a server without it falls back to the period's own source keys, ordinal-sorted, and a source seen only in daily data is appended; colour = the dashboard's DARK `--s1…--s6` by index (`SourceSeries`, wraps like `makeColorMap`); label = `sourceMeta` > the `SOURCE_LABELS` mirror > raw key; today = last daily bucket, week7 = last 7 daily buckets, cost30 = `last30.bySource`) and `thresholds` (`alertThresholds` via `MeterScale.Sanitize`, filtered to (0,100] like lib.js, default [80,95]); progress lines carry additive `projected` (% used at reset from `projLeftAtReset`) and `used` rounds halves UP (JS `Math.round`). `MeterScale` (`Sanitize`/`Tone`/`UsedPct`) is the single source of the meter rules for the transform AND StripForm; the popover page mirrors them in JS. Popover = the dashboard's look: meters are `MeterBar` copies (fill = % used, ice < lowest threshold, amber ≥ it, red ≥ highest, a tick per threshold, projection hatch, "N% used" + "→ N% at reset" left, "Resets in …" right); per-SOURCE donut + legend built with DOM calls (colours must be `#rrggbb` — `strip-ui.json` on disk feeds the page, a colour string could inject markup), zero-spend sources hidden per tab, > 6 → top 5 + neutral "Other (n)", legend capped at the donut's 116 px so a tab switch keeps the height (the page also posts `{height}` as a fallback); daily bars neutral with today in the ice accent; letter badges neutral grey. StripForm taskbar cells print % USED (the popover's number), picked by `MeterScale.TaskbarUsage(lines, thresholds)` (in Program.cs, so it is testable): with a `Session` (5-hour) line, the first two percent-progress lines as before; otherwise ONE window — the `Weekly` line, else the first — over a `wk` tag (`MeterScale.WeeklyTag`, plain tone), so a weekly % never sits in the 5-hour slot (verified Ultra, a stale or rolled 5-hour row, a weekly-only Codex snapshot; keep `strip-open.gif`'s mock in step if that look changes); tinted `#f2aa3c` ≥ lowest / `#f47171` ≥ highest threshold (payload thresholds, default 80/95); `Cell` gains `TopTone`/`BottomTone`/`PctUsed` — a `strip_cells.json` without `PctUsed` (an rc.1-or-older % LEFT cache) keeps ONLY its prices until live data arrives, so an inverted number never shows; web UI embedded in the exe → extracted to `AppPaths.ScratchPathOf("strip-web")` = `<home>/strip-web`, or `%TEMP%\burnglass-strip\strip-web` when the home IS `~/.pulse` (`HomeIsLegacy` decided by the folder itself, links/junctions followed via `SameDir` — not by whether it was pinned; the WebView2 profile `webview-strip` goes the same way, since WebView2 deletes inside it); NO recursive delete — stale files are removed one by one only when listed in the strip's own `.burnglass-strip-web` manifest (`WebAssets.DeleteOwnFile`: never a folder, never outside the folder, never through a link; an unmarked folder is only written into) (exe-neighbor `web/` wins for dev); two feeds: statusline 45s = lifecycle only (`stripEnabled:false`→quit, 40 fails→exit), summary on popover-open/menu/5min = data (foreground open ⇒ meters match `/usage`); stale-while-revalidate at 3 layers (carried-forward meters are dropped once `resetsAt` passes, else an expired window chains forward forever); money parsed/formatted with `CultureInfo.InvariantCulture` (a culture-sensitive parse reads `$2,263.58` as 226358 on comma-decimal locales); payload re-serialized via `AppHost.SafeJson` before it reaches an `ExecuteScriptAsync` string; strip's per-provider "Last 7 Days" = 7 CALENDAR days (self-consistent with its donut), NOT the dashboard's rolling-168h `week`. Server side: `findPulseStrip` (config `stripPath` else `burnglass-strip.exe` then `pulse-strip.exe` beside the exe (`stripExeDir()`), in `<home>/bin`, in `~/.pulse/bin`, then dev `strip/dist-strip`; 30s memo; a `<home>/bin` copy placed by the post-update refresh therefore wins over `~/.pulse/bin`; the strip EXE itself is refreshed after a one-click update — see "Strip refresh after update"), `launchPulseStrip` (skips when EITHER image name is running; spawns with `BURNGLASS_HOME=appHome()`; `PULSE_NO_STRIP_SPAWN` hook), POST `/api/strip/enable\|disable`, `payload.strip`, statusline `stripEnabled`; CI: `setup-dotnet` + publish on the windows job, every step after the OS-binary upload `continue-on-error` (a strip/installer failure drops only those assets; the strip uploads only as a verified `burnglass-strip.exe`/`pulse-strip.exe` pair and the installer builds only with the strip). Look (rc.2, matches the dashboard): `SummaryTransform.ToUi` adds top-level `sources` [{id,label,color,today,week7,cost30}] (allSources order, dashboard `--s1..6` dark colours, sourceMeta/built-in labels; RAW amounts — rounded once at display) and `thresholds` (sanitised alertThresholds); progress lines carry `used` (rounded, JS Math.round) + an additive unrounded `pct` + `projected`; tone/fill/projection use `pct` (popover) / `MeterScale.LinePct` (taskbar), so they turn amber/red exactly where the dashboard does; taskbar cells print % USED tinted by `MeterScale.Tone`; stale Claude rows are dropped. Suite: `test/packaging.test.sh` |
| Phone access (opt-in LAN viewer) | Section `PHONE ACCESS` (just before `startServer`). Config `phoneAccess === true` + `phoneToken` (32 random bytes base64url, `PHONE_TOKEN_RE`; SECRET — never in a payload, export or log; only the loopback POST `/api/phone/{enable,pairing,reset}` replies carry it, as `pairing = {code, codeId, urls[{address,url}]}`) + optional `phonePort`. **Port:** `phonePortFor(mainPort, configured)` (pure, exported, unit-tested): a valid configured port ≠ main wins, else main + 1 — main − 1 when main is 65535 (65536 makes `listen()` THROW `ERR_SOCKET_BAD_PORT` synchronously, which crashed the listen callback); `phoneMainPort` = the port the main server really bound. The ADVERTISED port is `phoneLivePort()` = `phoneState.port` while a listener exists (a hand-edited `phonePort` is never advertised before it is bound), and `startPhoneServer` REBINDS (stop with `keepLastSeen`, then start) when `phonePort() !== phoneState.port`. `startPhoneServer(cb, {retryUntil})` (listen callback, port owner only, after the tray — with an EADDRINUSE retry every `PHONE_BIND_RETRY_EVERY_MS` 400 ms for `PHONE_BIND_RETRY_MS` 5 s, status starting, on the SAME server object like the main `retryBindUntil`, because the copy being replaced may still hold the phone port; the enable route; the pairing route — it settles at once when already listening, so Pair also mints a missing code, follows a port edit and retries a failed bind), in order: off or legacy home → a running listener stops, status off; `phoneAccess` on but no valid code (hand edit) → `phoneMintToken` (writes a new code, logs once; if config.json can't take it → status error "couldn’t save config.json (CODE): … no phone can pair", a running listener stops); port changed → rebind; else bind `phoneBindHost()` = 0.0.0.0 (test hook `PULSE_PHONE_HOST`) with its own `http.createServer({connectionsCheckingInterval: 2000}, phoneHandle)` (`maxConnections` 256, `headersTimeout` 10 s, `requestTimeout` 15 s, `keepAliveTimeout` 5 s — every device on the LAN can reach it; Node only enforces the timeouts on that check) + socket set. An async `'error'` and a synchronous `listen()` throw share ONE `fail` path (status error, `phoneServer = null`, `phoneSettle()`); `fail`, the listen callback and `'connection'` act only while `phoneServer === srv` (Node 18/20 complete a listen that a disable's `close()` raced — it must not come back). `stopPhoneServer(cb, {keepLastSeen, error})` closes + destroys sockets and CLEARS `lastSeen` (off and New code unpair those phones; only a port move keeps it); `error` = stopped although the file still says on (a disable that didn't stick): status error at once, never a moment of off. **Reconcile:** `phoneForPayload` re-starts the listener when the file says on, no listener exists and status is `off` (closed because config.json READ as off — a hand edit since undone, a hand edit to true, a save in progress, a lock), gated on `phoneOwner` (set in the listen callback, cleared by `/api/shutdown`, so `--summary` and an exiting copy never bind); a failed start is status error and waits for Retry / Pair. `/api/shutdown` stops the phone listener BEFORE `server.close()` (which waits for open connections up to the 1 s fallback exit) so a replacement started as soon as the main port frees finds the phone port free; `phoneState` {status off\|starting\|listening\|error, port, error (EADDRINUSE → "port N is already in use…"), lastSeen}. **Legacy home:** `phoneLegacyHomeReason()` (exported; `sameEntry(appHome(), legacyHomePath())` → a reason, else null; three texts: pinned → point BURNGLASS_HOME elsewhere; failed or pending migration → available once the move succeeds; otherwise `~/.burnglass` and `~/.pulse` are ONE folder via a link — no move is pending or retried, so it says make them separate) — payload `supported:false` + `reason`, enable/pairing/reset 409 with it, the listen callback logs and skips: a code minted while the live home IS `~/.pulse` (failed migration, pinned or linked) would be copied by the next migration and could never be scrubbed there (rule 3b allows three compat writes). `phoneHandle` order: security headers (X-Frame-Options DENY, nosniff, no-referrer) → `phonePrivateAddress(remoteAddress)` (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, 100.64/10 Tailscale, ::1, fe80::/10, fc00::/7; ::ffff: unwrapped) else 403 → config.json RE-READ per request: `phoneAccess !== true` (a hand edit — the toggle closes the listener itself) → 401 JSON on `/api/*` (the web app reloads on it), 403 on `/pair` and pages, `Connection: close`, and `phoneStopBecauseOff` closes the listener once the answer is out (`phoneForPayload` does the same when a payload build sees it off) → `POST /pair` (needs `X-Burnglass: 1`/`X-Pulse: 1` → CORS preflight; JSON `{code}` ≤ 1 KB; `phoneSafeEqual` = timingSafeEqual over sha256 digests; success = 204 + `Set-Cookie: burnglass_phone=<HMAC-SHA256(code,'burnglass-phone-cookie-v1') base64url>; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`; `phonePairFails`: 10 attempts per source per 10 min → 429, each attempt COUNTED BEFORE `readJsonBody` (counting after let slow concurrent bodies all be checked past the limit), a right code clears it, ≤ `PHONE_PAIR_FAIL_ADDRS` 1000 addresses with the OLDEST evicted — never `clear()`, which reset a throttled address) → unpaired: GET page = `phonePairPage(res, query)` 401 (inline, no data; CSP with SHA-256 hashes COMPUTED from `PHONE_PAIR_STYLE`/`PHONE_PAIR_SCRIPT` — never typed; the script reads `#pair=` at load AND on `hashchange` — following the link with the page already open changes only the fragment — `history.replaceState` drops it, POSTs, `location.replace('/?paired=1')`: a browser that refused the cookie lands back here unpaired with `?paired=1` and is told "This browser didn’t keep the pairing. Allow cookies for this address, then scan the code again."), else 401 JSON → paired: non-GET/HEAD 403, `/api/*` outside `PHONE_API_ROUTES` (health, summary, export) 403 → `phoneMainHandler(req, res, {phone:true})` = the main `handleRequest` (startServer names its handler), which skips only `allowRead` for `ctx.phone`. `/api/summary` adds `access` on a shallow copy (`{mode:'local'\|'phone', readOnly}`; the payload may be the memoized one); `payload.phone` = `phoneForPayload()` {supported, reason?, enabled, status, port (the live one), error, lastSeen, codeId, addresses[{address, iface, url}]} (`phoneAddresses`: non-internal private IPv4, home-router ranges first, Tailscale, virtual adapters last, ≤ 8); `codeId` = first 8 hex of sha256(code) (`phoneCodeId`; NON-secret, null while off), also in every `pairing` reply, so the dashboard drops a QR made stale by New code / off elsewhere. Routes (main, allowMutation): enable (keeps the code ONLY while the file already says on — a Retry; a code left by a hand-edited `phoneAccess: false`, which only PAUSES, is replaced so the switch's On never quietly re-admits old phones), disable (deletes the code = revokes), reset (new code, clears lastSeen), pairing (409 while off). Every one of their writes is VERIFIED by re-reading config.json (`writeConfig` now returns true/false and keeps `configWriteError`; a read-only or antivirus/OneDrive-locked file keeps the old values): enable/reset that didn't stick → 500 `couldn’t save config.json (CODE): …` and nothing changes (reset leaves the old code working — never claimed revoked); a disable that didn't stick still stops the listener for this session, sets status error with the reason and answers 500 — disable needs `writeConfig`'s true AND `readConfigStrict()` (null when the file exists but can't be read/parsed, reason in `configReadError`; `{}` only for ENOENT) showing off + no code: the lenient `readConfig` turns a lock that blocks reads AND writes into `{}` = "off, no code", which confirmed a revocation that never happened. Also in this change, the MAIN `handleRequest` parses `req.url` inside a try → 400 (an absolute-form `GET http://[::1/api` made `url.parse` throw in the request listener and ended the process). Web: `phone.jsx` (`QrCode` from `qrcode-generator` — a WEB build-time dep, exact pin, drawn from `isDark`, `--qr-bg`/`--qr-fg` tokens = black on white in every theme; `PhonePairing`), System "Phone access" `ToggleRow` (pairing only in component state), SectionProps `viewOnly` (= `payload.access.readOnly`): App hides System + both Stops + shows an info bar; Limits hides Edit / unset budget-plan forms / Recheck; Meshy hides key controls; `lib.postJson` refuses while `setViewOnly`; `useSummary` reloads on 401 (only the phone listener sends it — revoked pairing → the pair page). Suite `test/phone-access.test.sh` (main 4975 + phone 4976 + 4981 for the port move; G2 shutdown + start-while-held, O hand edits, Q2 a `node -r` preload making config.json throw EBUSY on read AND write, U connection limits — 270 sockets, idle/half-request sockets get 408 within ~12 s (`headersTimeout` DOES cover a socket that never sends a byte on Node 24; a probe client must READ the 408 or its 'close' never fires), S2 linked-home reason, `PULSE_PHONE_HOST=127.0.0.1` so Windows never prompts the firewall; read-only config.json via `attrib +R` / `chmod 444`, SKIP when that doesn't hold, e.g. as root; the legacy-home part fakes HOME + USERPROFILE and fails closed unless `os.homedir()` is the fake) |
| Memory footprint | never add-then-`delete` properties on entry objects (V8 dictionary mode — keep transient parse data in side arrays), `intern()` pool (capped 50k) for model/source/speed/serviceTier/sessionId/project in `normalize` + `agentEntry` (JSON.parse allocates fresh strings per occurrence); entries no longer retain messageId/requestId (folded into `key` at parse); `summaryMemo` (`SUMMARY_MEMO_MS` 2.5s, unfiltered builds only, busted by `writeConfig`); `payload.memory` = `{rss, heapUsed}` → System-section "Memory" fact. Measured 205→128 MB on a 50k-entry fixture |

## Config (`~/.burnglass/config.json`) and env overrides

Config keys: `accountMeters`, `codexAccountUsage` (separate consent — the
dashboard toggle sets both, a pre-1.6.0 `accountMeters` alone must NOT enable
the chatgpt.com call), `discordPresence`, `discordClientId`,
`discordRotateSecs` (15–300), `discordShowModel` (`false` hides the model · effort · sessions line), `discordShowState` (`false` = no live-state art/tooltip) + `discordClaudeWorkingImage`/`discordClaudeThinkingImage`/`discordClaudeWaitingImage` (per-state Claude art), `discordLargeImage` (idle/fallback art key) +
`discordClaudeImage`/`discordCodexImage` (per-provider large_image overrides),
`history` (retention; on
unless `false`), `alerts` (limit alerts; on unless `false`), `alertThresholds`
(array of pct 1–100; default `[80,95]`), `anomalyAlerts` (spend-anomaly alert;
opt-in, `=== true` only) + `anomalyMultiplier` (trigger ratio; default 3, floor
1.5), `budget` (USD spend target; unset =
off) + `budgetPeriod` (`month`|`week`, default month; set via `/api/budget/set`),
`anthropicApi` + `anthropicAdminKey` + `anthropicApiIncludeClaudeCode` (Anthropic API usage source; see its feature row),
`planCost` (monthly subscription outlay in USD; unset/0 = the plan-value card
stays in its empty state) + `planLabel` (e.g. `"Ultra"` — free text, an old `"Max 20x"` label is kept as typed; set via
`/api/plan/set`),
`tray` (Windows notification-area icon; also `--tray`), `strip` (`=== true` — launch Burnglass's
own `burnglass-strip.exe` companion (`pulse-strip.exe` still found)) + `stripPath` (exe override; an
explicit path that is missing does NOT fall back), `customSources` (array of `{name, path, label?}` —
user-written JSONL usage logs ingested as first-class sources; see the
Custom sources feature row), `updateCheck`, `currency` + `currencyRate`
(display currency; see the Display currency row) and the dashboard-written
`budgetCurrency`/`budgetAmount`/`planCurrency`/`planAmount`, `phoneAccess` + `phonePort` + `phoneToken` (phone access; the token is the pairing secret, written only by the server). The v1.22–v1.23.x
`trayStyle`/strip implementation (our own PS-generated taskbar pill) was
REMOVED in v1.24.0 in favor of the OpenUsage companion — old `trayStyle`
config keys are ignored; hard-won strip lore lives in the v1.23.x
CHANGELOG entries if it's ever needed again.
**OpenUsage companion launcher: REMOVED in 2.0.0 (rc.3)** — Burnglass Strip
replaces it; `openusage` / `openusagePath` are ignored if present (never
rewritten away). The strip's MIT attribution MUST stay: `strip/LICENSE-openusage`,
the "Ported from openusage-windows" headers in `strip/*`, the csproj Copyright,
the installer's `LICENSE-openusage.txt` and the release-notes credit.

Env: EVERY Burnglass variable below is read through `envv()`, so each
`PULSE_X` also answers to `BURNGLASS_X` (which wins; an empty `BURNGLASS_X=`
doesn't mask a real `PULSE_X`). The suites deliberately keep using the
`PULSE_*` spellings (that exercises the alias); new docs and user-facing text
use `BURNGLASS_*`. Agent-dir overrides (`CLAUDE_DIR` …) have no prefix.

Test/dev env hooks: `PULSE_HOME` (= `BURNGLASS_HOME`; pinned home, never
migrated), `CLAUDE_DIR`/`CLAUDE_CONFIG_DIR`,
`CODEX_DIR`/`CODEX_HOME`, `GEMINI_DIR` (the .gemini folder itself; turns the Seatbelt root off) / `GEMINI_CLI_HOME` (Gemini CLI's HOME: data in `<it>/.gemini` and `<it>/.cache/.gemini`; Antigravity ignores it),
`CONTINUE_DIR`/`CONTINUE_GLOBAL_DIR`, `CLINE_DIR`, `ROO_DIR`, `PULSE_HISTORY_DIR`, `PULSE_REACH_API`,
`PULSE_REACH_REPO_API`, `PULSE_REACH_CACHE_MS`, `PULSE_METERS_API`,
`PULSE_METERS_CACHE_MS`, `PULSE_CODEX_USAGE_API`, `PULSE_CODEX_USAGE_CACHE_MS`,
`PULSE_CODEX_LIMITS_API` (the wham/usage URL; with only `PULSE_CODEX_USAGE_API` set the limits call is skipped), `PULSE_CODEX_LIMITS_CACHE_MS` (its refresh interval; default 5 min),
`PULSE_DISCORD_IPC`, `PULSE_DISCORD_TICK_MS`, `PULSE_DISCORD_ROTATE_MS`,
`PULSE_DISCORD_CLIENT_ID`, `PULSE_MODES_FILE`, `PULSE_FAKE_DARWIN`,
`PULSE_METER_PROJ_MIN_MS`, `PULSE_SUMMARY_MEMO_MS` (0 disables the memo — timing-sensitive suites),
`PULSE_LIVE_STATE_MEMO_MS` (registry read memo; 0 in tests), `PULSE_DISCORD_STATE_HOLD_MS` (working↔thinking hold), `PULSE_IMAGE_CHECK` (ps|tasklist|off — force the registry pid image check), `PULSE_REG_BUSY_MAX_MS` (busy-record age cap),
`PULSE_NO_STRIP_SPAWN` (suppress the Burnglass Strip launch),
`PULSE_NO_TRAY_SPAWN` (suppress the tray launch), `PULSE_TRAY_TEST_SCRIPT`
(a node script spawned as `node <file> <port> <tray.ps1>` instead of
powershell — bypasses the win32 gate and `NO_TRAY_SPAWN`, makes
`payload.tray.supported` true; used by `test/tray.test.sh`), `PULSE_MESHY_API` /
`PULSE_MESHY_CACHE_MS` (Meshy endpoint / cache; explicit `0` honored),
`PULSE_ANTHROPIC_ADMIN_API` (Admin API base URL, default https://api.anthropic.com),
`PULSE_ANTHROPIC_ADMIN_BILLED_MS` / `PULSE_ANTHROPIC_ADMIN_ESTIMATE_MS` / `PULSE_ANTHROPIC_ADMIN_PACE_MS`
(billed / estimate refresh intervals, the pause between paged requests; suites use pace 0),
`PULSE_STARTUP_STUB` (redirect run-at-startup state to a JSON file instead of
the registry — REQUIRED by any suite touching startup),
`PULSE_UPDATE_API` (update-check endpoint override), `PULSE_NO_UPDATE_CHECK`
(env form of `--no-update-check`), `PULSE_UPDATE_NO_RELAUNCH` (test hook),
`PULSE_SECURITY_BIN` (macOS Keychain `security` binary override),
`BURNGLASS_SELF_EXE_NAME` (the updater's "my own filename" for the asset
choice, so a Linux suite can act as `pulse.exe`/`burnglass.exe`),
`PULSE_STRIP_REFRESH_FORCE=1` (forces ONLY the win32 + packaged gates of the
post-update strip refresh and its leftover cleanup; `--after-update`,
`updateCheck` and `stripPath` still apply), `PULSE_STRIP_EXE_DIR` (the folder
treated as "beside the server exe" by `findPulseStrip` and the refresh),
`PULSE_STRIP_RELEASE_API` (GitHub API ROOT for the release-by-tag lookup, not
a full URL), `PULSE_STRIP_PROC_STUB=<dir>` (replaces tasklist/taskkill/spawn
for the strip: `running` / `kills.log` / `launches.log` / `sticky`),
`PULSE_STRIP_REFRESH_RETRY_MS` (first in-process retry delay of a failed strip
refresh; default 30 min, doubling), `PULSE_FX_API` (the ECB rates URL) +
`PULSE_FX_CACHE_MS` (rate refresh interval), `PULSE_PHONE_HOST` (phone-access bind address; suites use 127.0.0.1) + `PULSE_PHONE_PORT` (its port), `PULSE_METERS_OBS_MS` (endpoint
cadence while status-line readings are fresh; default 15 min), `PULSE_METER_OBS_FRESH_MS` (status-line reading freshness; default 10 min), `PULSE_CLAUDE_MANAGED_SETTINGS` (the file `--mode-hook` reads as Claude Code's managed-settings.json, with the `managed-settings.d/` beside it; suites point it into their temp dir — REQUIRED by any suite running the hook, so it never reads a real system policy). Build-time
only: `BURNGLASS_EXE_ICON=0` (make-exe skips the Windows icon stamping).

## Release process (established, do not improvise)

1. Bump BOTH version strings: `package.json` `version` AND `PULSE_VERSION` in
   `server.js` (make-exe errors on drift; CI also fails when the tag ≠
   package.json, because a mismatch would offer the same "update" forever).
   For a release candidate both strings carry the suffix (`2.0.0-rc.1`). Add
   a CHANGELOG.md entry.
2. `npm run build` (rebuilds web/dist), `node -c server.js`,
   `bash test/run-all.sh`.
3. Commit to `main`, push (`git push -u origin main`, retry w/ backoff on
   network errors). `main` is the default branch.
4. Dispatch the release: GitHub Actions `release.yml` on ref `main` with
   input `{"tag": "vX.Y.Z"}` (in remote sessions use the GitHub MCP
   `actions_run_trigger`; the repo param may need an old name —
   `claudeusage` / `Pulse-Usage-Monitor` — until tooling is re-attached to
   `Burnglass`). **Prereleases:** a tag containing `-` (`v2.0.0-rc.1`) or
   input `prerelease: true` publishes with `prerelease: true` +
   `make_latest: false`, and a post-publish step verifies (and demotes) that
   it did not become latest — every installed copy checks
   `/releases/latest`, so an RC published as a normal release would be
   offered to the whole installed base. `versionNum` ranks an RC below its
   final, so RC testers are still offered the release.
5. Wait ~3–4 min, then verify via the release-by-tag API: all NINE assets —
   `BurnglassSetup.exe`, `burnglass.exe`, `burnglass-linux`,
   `burnglass-macos`, `burnglass-strip.exe` + the legacy aliases `pulse.exe`,
   `pulse-linux`, `pulse-macos`, `pulse-strip.exe` — uploaded with sha256
   digests, and **each `pulse-*` digest equal to its `burnglass-*` twin**
   (the workflow `cmp`s the pairs before publishing and compares published
   digests after; never drop the aliases in 2.x). The Windows extras (strip +
   installer + their aliases) are built only on the windows-latest job, in
   steps AFTER the OS-binary upload that are `continue-on-error`: a failed
   strip or installer build only drops those assets (the strip pair is
   all-or-nothing, the installer needs the strip), so check the asset
   COUNT, not just that a release appeared. A missing OS binary or
   `pulse-*` alias still skips the whole release (safe to re-dispatch — no
   tag is created).
6. Release day for 2.0.0 only: the user renames the Discord application to
   Burnglass and swaps the art behind the `pulse` key (same client id).

## Testing conventions

- Everything is tested e2e against the real server with fixture homes in a
  temp dir + env overrides + mock provider endpoints (`test/mocks/`): fake
  transcripts/rollouts, fake `.credentials.json` / `auth.json` (never real
  ones), mock Anthropic/ChatGPT/Discord servers on localhost.
- Never read real credentials, and never let a fake token string appear in
  server logs (there's an assertion for that).
- UI checks when needed: Playwright with the preinstalled Chromium
  (`executablePath: '/opt/pw-browsers/chromium'`, `--no-sandbox`).
  `test/web-notices.test.sh` part 2 is the committed one: it drives the
  COMMITTED `web/dist` (so run `npm run build` after changing web/src) and
  SKIPs cleanly where Playwright/Chromium are missing; `WEB_TEST_SERVER`
  points it at another server copy (e.g. a scratch build).
- `test/migration.test.sh` is the only suite WITHOUT a `*_HOME` pin (fake
  `$HOME`, implicit `~/.pulse` → `~/.burnglass` path); it owns ports
  5831–5856 and fails fast if one is busy. Any change to `appHome`,
  `migrateHome`, the legacy compat writers/readers, the updater's asset
  choice or `versionNum` must keep it green. Windows-only code (tray script,
  `--install`/`--uninstall`, reg.exe helpers, the twin refresh, the Inno
  installer, the make-exe icon stamping, the strip's junction detection)
  cannot run here — list it for the manual Windows RC pass instead of
  claiming it tested. `test/packaging.test.sh` compiles the strip's
  `AppPaths` + `WebAssets` (and, when present, `MeterScale` +
  `SummaryTransform`) out of the real `strip/Program.cs` into a .NET
  harness: it SKIPs without an SDK (`DOTNET=/path/to/dotnet`, and
  `BURNGLASS_REQUIRE_DOTNET=1` makes the skip a failure), and exercised
  links only as Linux symlinks. Its payload check runs `ToUi` on fixture
  summaries (`sources` order/colours/labels/amounts, thresholds, meters,
  projection, tones, used %); an older `STRIP_DIR` tree still runs the home
  checks and FAILs the payload check. It also cuts `OpenMotion` out of
  Program.cs (optional, reached by reflection; the harness prints
  `ease <t>…`), and its popover Playwright part checks the open motion: the
  host curve equals the page's `--ease-decel`, `primeOpen` primes/holds and
  posts `{primed}`, `playOpen` ends at rest, a lost `playOpen` still ends
  visible, `resetOpen` mid-open, a mid-open re-render does not replay,
  backwards-only fills, reduced motion. It also cuts `PopoverDismiss` (any
  `static`/`sealed class` is extractable) and plays 23 open timelines wired
  like PopoverForm (`dismiss r=90,a=300` → `closed@300` / `open`; missing
  class = FAIL). `test/tray.test.sh` starts 3 more
  servers on its own port 4887 with a fake tray (`PULSE_TRAY_TEST_SCRIPT`,
  ~30 s) and, when `PWSH=/path/to/pwsh` is set or pwsh is on PATH (else
  SKIP), parses the generated tray.ps1 and dispatches its browser-opening
  menu handlers through a .NET `EventHandler` (as WinForms does) with a
  failing `Start-Process` stub, cut from the real script: they must return
  normally and log a WARN. `test/strip-heal.test.sh` (mock GitHub
  release by tag, fake strip exes, `PULSE_STRIP_PROC_STUB`) owns ports
  5861–5895 and fails fast if one is busy; `STRIP_HEAL_SERVER=<server.js>`
  runs it against another copy. `test/meters-cache.test.sh` owns mock 4871 +
  server 4873 (`test/mocks/mock-meters.js` takes a port argument and has
  `/count` + a switchable `/usage` via `/mode?m=ok|429|500`).
  `test/meters-observe.test.sh` owns mock 4951 + server 4952 (fails fast if busy).
  The v2.5.0 refresh suites (each fakes HOME + USERPROFILE/APPDATA/LOCALAPPDATA,
  unsets inherited `BURNGLASS_*`, guards `os.homedir()` and fails fast on a busy
  port): `test/refresh-anthropic.test.sh` owns server 5101 (pinned Oct/Nov/Dec
  2026 dates, per-file `parseFile` totals + month periods);
  `test/refresh-claude-limits-ultra.test.sh` owns 5111–5115 (inline mock usage
  endpoint, capture server); it runs `Get-BgState` under PowerShell (PWSH, pwsh,
  or Windows powershell.exe; else SKIP) and compiles `MeterScale` +
  `DisplayCurrency` + `SummaryTransform` from strip/Program.cs into a .NET
  harness for `TaskbarUsage` (SKIP without an SDK);
  `test/refresh-openai.test.sh` owns port 5121 (range 5121–5129), runs with
  TZ=UTC and pinned dates only (an entry-local `until` equals its UTC date) and
  imports the React-free `web/src/effort.js` directly. A promo or intro price
  is asserted only on pinned dates on both sides of its step, never at
  Date.now() (pricing.test.sh pins GPT-5.6 Sol to Oct + Dec 2026);
  `test/refresh-codex-logs.test.sh` owns mock chatgpt.com 5131 + servers
  5132–5139; its `.jsonl.zst` parts SKIP without zlib zstd;
  `test/refresh-google.test.sh` owns 5141–5142 and unsets the inherited
  GEMINI_DIR / ANTIGRAVITY_DIR itself, because Antigravity's default folder
  derives from the OS home; `test/refresh-deepseek-glm-kimi.test.sh` owns 5151.
  `test/phone-access.test.sh` owns 4975 (main) + 4976 (phone) + 4981 (the phonePort move) and fails fast if busy.
  `test/anthropic-api.test.sh` owns 5161 (mock Admin API) + 5162–5164 (servers), fakes HOME +
  USERPROFILE/APPDATA/LOCALAPPDATA/TEMP, unsets inherited `BURNGLASS_*` and fails fast if busy.
  `test/currency.test.sh` owns ports 4941–4945 (mock ECB 4941) and fails fast
  if one is busy; its tray part needs `PWSH` (SKIP otherwise) and its UI part
  Playwright + Chromium.
  `test/web-notices.test.sh` part 2 also checks that the content fills the
  main area edge to edge with the top bar aligned (1440–3840, incl. the 4K
  widths 3072/3200/3840) and the rail source-row fit/ellipsis.
- Manual Windows RC pass, beyond the list above: the real taskbar strip
  (amber/red % used text, DPI layout with "% used" strings, `--striptest`,
  an rc.1 `strip_cells.json` upgrade inside the real exe), the popover in
  real WebView2 (Segoe UI metrics, the page-side `{height}` message,
  `--selftest` / `--shots`), and the post-update strip refresh end to end: a
  portable v1.34 `pulse.exe` beside `pulse-strip.exe` with `"strip": true`
  one-click-updated → `pulse-strip.exe` holds the 2.x bytes, `.old` exists,
  the strip restarted once, `payload.strip.refresh.status === 'updated'`;
  again with the strip only in `~/.pulse/bin` →
  `~/.burnglass/bin/burnglass-strip.exe`; also real `taskkill` / `tasklist`, renaming a running strip on
  NTFS, junctions in `insideLegacyHome`, and an Inno `{app}` refresh.
  rc.3 popover motion: WebView2 keeps rendering while DWM-cloaked (`{primed}`
  in ~30–50 ms, no 140 ms fallback, no stale first frame); DwmFlush slide
  smoothness at 60/120/144 Hz and 150 % DPI, and the fallback over RDP; the
  Win11 rounded corners + #22252f border + whether DWM draws a shadow for the
  borderless WS_EX_TOOLWINDOW popup without CS_DROPSHADOW (else: frame-style
  trick); Win10 Region + CS_DROPSHADOW (its shadow window may show 2–3 frames
  early); instant close (`DWMWA_TRANSITIONS_FORCEDISABLED`); SetForegroundWindow
  on a cloaked window, click-away close, rapid strip clicks; "Animation
  effects" off → no motion; `OnDpiChanged` on mixed-DPI monitors; a height
  change mid-slide; `--selftest` / `--shots` with Dock=Fill. rc.3 tray: real
  powershell.exe 5.1 parses and runs tray.ps1 (only pwsh 7 on Linux was
  tried), its own error text + encoding in `tray-error.log`, exit codes
  2/4/5 seen by Node, real Group Policy / AMSI / Constrained Language
  failures, abandoned-mutex takeover on a version relaunch via `$PSHOME`,
  the row reads Icon running after `?from=tray&pid=` polls, a pre-rc.3 tray
  recognised by its real Invoke-RestMethod User-Agent, left-click / msedge
  mini view with cwd = home; under real PS 5.1 + WinForms a menu "Open
  dashboard" / left-click with no Edge and a broken default-browser
  association logs a WARN and the icon stays (no .NET exception dialog).
  Popover click-away (`PopoverDismiss`): a click on another app 250–400 ms
  after the strip click closes it at once, one inside the first 250 ms
  closes it right after the rise, and a plain strip click never closes it
  by itself (a spurious early Deactivate to another app would now close it
  after the rise — watch for that). rc.3 OpenUsage removal: a start with
  `"openusage": true` + a real OpenUsageTray.exe launches and logs nothing;
  the System grid shows 7 Windows rows with Desktop alerts spanning the row.
  v2.5 no-5-hour accounts: the real strip exe (`--striptest` with a
  no-five_hour payload shows 'NN%' over 'wk', and the real taskbar look) and
  the tray tooltip under the real Update-BgTray loop (weekly % + " (no 5h
  limit)"). v2.5 Antigravity: fork a conversation on a real 2.39.0+ install
  (App "Fork in Current Folder" / "Fork in New Git Worktree", CLI `/fork`).
  Check that the copied steps keep their usage (9), response id (11) and
  original created time, and that the day's total is unchanged after the
  fork. If forks re-stamp the copies AND drop the id, the content key cannot
  help. Also note the exact `-xhigh` model string in `gen_metadata` 1.19.
- **Windows (Git Bash) rules — every suite must keep to its temp dir there.**
  Node's `os.homedir()` on Windows reads `USERPROFILE` and IGNORES `HOME`, and
  .NET's `Environment.GetFolderPath(UserProfile)` ignores both — so a suite that
  only fakes `HOME` silently runs against the developer's REAL `~/.burnglass`
  (a 2026-11 run overwrote a real `strip-web` this way). Wherever a suite sets
  `HOME=`, also set `USERPROFILE` (native form via `cygpath -w`) and, if the
  code reads them, `APPDATA`/`LOCALAPPDATA`/`TMP`/`TEMP`; unset inherited
  `BURNGLASS_*` overrides (envv reads them before `PULSE_*`); and guard with
  `node -p "require('os').homedir()"` before starting a server, failing
  closed. The packaging harness swaps AppPaths' profile lookup for
  `BURNGLASS_TEST_PROFILE` in the cut step and refuses to run outside it.
  Other Windows facts the suites now handle: a refused loopback connect takes
  ~2 s (`curl --max-time 1` → rc 28 is NOT "port in use"); `$`/`$!` are MSYS
  pids, not Windows pids (use a node keeper's `process.pid`); NTFS has no POSIX
  modes; `ln -s` copies unless `MSYS=winsymlinks:nativestrict` (folders can use
  `mklink /J`); captured .NET stdout needs UTF-8 + `\r\n` (`Console.SetOut`).
  Compare paths in ONE form (`cygpath`/`path.resolve`) — Git Bash rewrites
  POSIX paths in env vars and args to `C:/…`. Windows-only behaviour must be
  gated (`uname -s` MINGW*/MSYS*/CYGWIN*, or `process.platform`), never by
  weakening a POSIX assertion. Verify containment on a dev box by snapshotting
  `~/.burnglass`, `~/.pulse`, `%TEMP%\burnglass-strip`, the install dir,
  shortcuts and `HKCU\…\Run` before/after a run.
- For risky/major features: adversarial review (independent finder lenses →
  verify each finding against the real code) has repeatedly found real bugs —
  fix confirmed findings before release.

## Domain knowledge worth keeping

- Claude Code ≥ 2.1.212 records the reasoning-effort level on every assistant
  transcript entry (top-level `effort`); the echo/hook join below is for older
  sessions and for ultracode (never recorded).
- `/effort` is session-only, never persisted; bare `/effort` opens a picker
  whose chosen level appears ONLY in the `<local-command-stdout>` echo.
- Anthropic's usage API exposes **percentages only** — no token counts exist
  for individual accounts (Admin API is org-only). Codex's
  `/wham/profiles/me` DOES expose real account-wide token counts.
- Codex at 100% utilization can write `rate_limits` snapshots with no
  `used_percent` fields.
- Codex rollouts (openai/codex main, verified 2026-12-11):
  - rate_limits come one per quota family (`limit_id`, absent = codex), and only the LAST family of a response is persisted. Since 0.175 (#65091) partial updates can carry one window.
  - Slots are not kinds: the primary slot can be the weekly window.
  - `rate_limit_reached_type` appears only on the snapshot right after a 429. `plan_type` arrives only over websocket.
  - Paginated history (TUI ≥ 0.147.0, exec ≥ 0.148.0) writes no user_message: the prompt is in item_completed UserMessage.
  - Forks copy the parent's history with new timestamps. The child's own thread_settings_applied (thread_id = own id, ≥ 0.152) is the boundary.
  - Guardian usage is a `raw_response_completed` with a `guardian` attribution in the requesting rollout (≥ 0.175). Reviewer rollouts also write `token_usage_record`, which Codex writes for EVERY response of every session. Reviewer requests carry no service tier (≥ 0.151).
  - `request_user_input` is a persisted function_call (Plan mode by default). Approval requests are never persisted.
  - Archived threads move to `archived_sessions/` (flat, same name).
  - Rollout compression to `.jsonl.zst` is opt-in (UnderDevelopment, off by default).
  - `web_search_call` items are persisted; OpenAI's web_search tool costs $10/1K calls.
  - Local providers: `ollama` / `lmstudio` (older `oss`).
  - wham/usage returns integer `used_percent`, `limit_window_seconds` and `reset_at` (unix s), plus `credits` (balance is a string), `additional_rate_limits` and identifiers that must never be kept.
- OpenAI prices (verified 2026-12-11): gpt-6.3-astra $8/$40 with $0.40 cached
  + $10 30-minute write, >272K $16/$60, Fast 2×, NO Ultrafast (API 2026-12-11;
  top of Codex's main-branch catalog, not in release 0.177.1); gpt-6.2-sol
  $2/$10 with $0.10 cached + $2.50 write and gpt-6.2-astra $8/$40 with $0.40
  cached + $10 write (2026-11-17; Sol = Codex's default catalog selection since
  CLI 0.171.0 / 2026-11-20, catalog default tier null → Standard, like 6.2
  Astra, 6.1 Sol and 6.1 Terra); gpt-6.1-terra $1/$5 with $0.05 cached + $1.25
  write, Fast 2×, no Ultrafast (2026-10-26); gpt-6.1-sol $2/$10 with $0.10
  cached (5%, not 10%) + $2.50 cache write (2026-09-29; Codex bundled default
  0.159.1 → 0.171.0); Ultrafast (`service_tier: "ultrafast"`) = 6× every rate
  on GPT-6 Astra (2026-09-29) and GPT-6.1 Sol (2026-10-08), 3× promo on GPT-6.2
  Astra/Sol through 2027-02-28 PT then 6× (Codex: Pro $500 / eligible
  Enterprise + Edu; 6.2 Sol also on Pro $200); 12-hour cache writes = 2.5×
  input (2026-10-20, unmodelled); gpt-6-cyber $20/$100, $2 cached, $25 write,
  >272K $40/$150, no Fast/Ultrafast (2026-11-05, Daybreak Red approval); Law
  (gpt-6.2-astra-law $8/$40, gpt-6-astra-law $10/$50), Healthcare
  (`-healthcare` on gpt-6.2-astra/-sol, gpt-6-astra, gpt-6.1-sol at the base
  rates, Fast 2×, 2026-11-24) and gpt-6-rosalind ($10/$50, 2026-10-30) are
  PROMO prices "at least through 2026-12-31" with no list price; gpt-6-sol $2/$10 and gpt-6-luna
  $0.10/$0.50 (2026-09-22; Codex TUI runs both on Fast/priority by default;
  cache writes 1.25× on the GPT-6 + 5.6 families); gpt-5.2 / 5.2-codex
  $1.75/$14, 5.2-pro $21/$168; Daybreak aliases track 5.6 Sol / Cyber; Codex
  0.154 added a hidden `gpt-reserve` ("Luna Reserve", unpriced → logged
  default; still no price as of 2026-09-29, probably Luna-backed); gpt-5.5
  leaves Codex 2026-10-14; gpt-6-astra $10/$50 (Codex default 2026-09-04 →
  0.159.1; `-wm` variant = same); gpt-5.6 sol $5/$30 again (the $4/$20 promo ran
  2026-08-21..2026-11-30 — OpenAI never published the last day, the end date
  rests on third-party trackers quoting its pricing page; Codex dropped 5.6
  Sol/Terra from its picker 2026-12-02 and switches threads from 2026-12-23 →
  6.2 Sol / 6.1 Terra), terra $2/$12 and
  luna $0.20/$1.20 (since 2026-07-30; were $2.50/$15 and $1/$6), bare
  `gpt-5.6` = sol; gpt-5.6-cyber / gpt-5.5-cyber-preview $12.50/$75 (5.5-cyber-preview = the API id, shuts down 2027-02-01; both Daybreak aliases marked Deprecated); gpt-5.5 $5/$30;
  gpt-5.4 $2.50/$15 (mini $0.75/$4.50; both retired from Codex 2026-08-31 →
  terra/luna; out of Codex's bundled catalog in 0.158.0); gpt-5.3-codex
  $1.75/$14 (fast 2×); `codex-auto-review` is priced at gpt-5.4 rates, but the model behind it is unpublished (re-checked 2026-12-11: Codex's catalog names none, default reasoning medium, 872K max window; API-key logins review with gpt-5.6-luna instead, priced by its own row; reviewer requests carry no tier since Codex 0.151, so they price standard).
  Cached input ≈ 10% of input. Long-context (>272K prompt) = 2× in / 1.5× out
  on the GPT-6.x rows, 5.6, 5.5 + 5.5-pro, 5.4 + 5.4-pro (Pro: no cached
  discount, $60/$270). Fast (ex-Priority, renamed 2026-07-30) on 4.x: gpt-4.1 /
  4.1-mini 1.75×, gpt-4o 1.7×, gpt-4o-mini 5/3×, none on 4.1-nano. Codex
  reasoning levels: low…max plus `ultra` ("Maximum reasoning with automatic
  task delegation"; GPT-6.x, 5.6 Sol/Terra, Daybreak); main also lists
  `persistent` on GPT-6.3 Astra (unreleased, no special handling). Shutdowns:
  gpt-4.1-nano, o3-mini, o4-mini 2026-10-23; gpt-5 / -mini / -nano / -pro, o3,
  o3-pro (bare + dated) 2026-12-11 (→ gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna;
  the pro ones → 6.2 Sol with reasoning.mode pro); dated gpt-4o / 4o-mini /
  4.1 / 4.1-mini 2027-01-14 (→ gpt-6-luna); gpt-5.5-cyber-preview 2027-02-01;
  gpt-5.3-codex, gpt-5.1, gpt-5.4-nano 2027-04-01. Not modelled: background
  completion windows (2 h −30% / 8 h −40% on GPT-6.2, 6.1 Terra, 6 Luna,
  2026-11-17).
- Anthropic prices (verified 2026-12-11): Opus 5.5 $4/$20 with 0.05× cache
  reads and fast $8/$40 (2026-09-22; Claude Code default Opus since 2.1.280);
  Sonnet 5.5 $2/$10 (2026-09-28, no fast mode; Claude Code default Sonnet
  since 2.1.284, default effort medium) — cache reads $0.20 (0.1×) at launch,
  halved to $0.10 (0.05×) on 2026-10-07, not retroactive;
  Haiku 5.5 $0.10/$0.50 for prompts up to 100K tokens, $0.50/$2.50 over (cache
  reads + writes count toward the 100K; per request);
  Fable 5.2 / Mythos 5.2 $8/$40 with 0.025× cache reads and fast $16/$80;
  Fable 5.1 / Mythos 5.1 $10/$50 with
  0.025× cache reads (everything else 0.10×); Fable 5 / Mythos 5 $10/$50;
  Mythos Preview $25/$125 (Glasswing, deprecated → Mythos 5); Opus 5 / 4.8
  $5/$25 (+ fast $10/$50 on Opus 5, research preview + beta header; Opus 4.8's
  fast mode ran 2026-05-28 → 2026-11-30 and now errors, Opus 4.7's ended
  2026-07-24, Opus 4.6's 2026-06-29; with Opus 5.5's $8/$40 and Fable/Mythos
  5.2's $16/$80 the only fast-mode models today; on Microsoft Foundry fast mode
  has its own `-fast` model ids — the deployment sets the speed — and Claude
  Code's `/fast` is unavailable there); Sonnet 5 $2/$10
  (permanent since 2026-08-10); `inference_geo: "us"` = 1.1× on 4.6+. Bedrock
  regional endpoints (the `us.`/`eu.`/`apac.`/`jp.`/`au.` CRIS prefixes — Claude
  Code's own Bedrock default is the region's prefix) cost 1.1× global on Claude
  4.5+ outside GovCloud; Vertex multi-region/regional likewise, but a Vertex id
  doesn't show which. Claude
  Code ≥ 2.1.212 records `effort` per assistant entry. The usage endpoint
  carries undisclosed rotating codename buckets (`nimbus_quill` etc.) —
  hidden at 0%. Weekly limits: +25% permanent from 2026-09-14 (the +50%
  boost ends 2026-09-13). Server-side refusal fallback (Claude Code ≥ 2.1.285
  sends `server-side-fallback-2026-07-01`): a declined attempt is a `message`
  item in `usage.iterations`, the answering model a `fallback_message` item;
  the top-level usage is only the served attempt (Sonnet 5.5 cyber tasks fall
  back to Sonnet 5). Billing resumed 2026-09-24 for pre-output refusals of
  category bio / frontier_llm / reasoning_extraction (the iteration carries no
  category, so PRE-OUTPUT declines are not modelled); every attempt that
  produced output — a mid-output decline — is billed separately at its own
  model's rates, and Burnglass adds it (`declinedAttempts`). `usage.output_tokens_details
  .thinking_tokens` is a SUBSET of output_tokens — never add it.
- DeepSeek (verified 2026-12-11, api-docs.deepseek.com): `deepseek-flash`
  (V4.1-Flash since 2026-09-10 04:00Z, the V4.1-Flash-1017 checkpoint since
  2026-10-17 at the same price; the legacy `deepseek-v4-flash` /
  `-vision-exp` names are served by it at the same price) $0.30 miss / $0.006
  hit / $1.20 out; `deepseek-v4-pro` (= DeepSeek-V4-Pro-0813, kept past 09-14 after all) $1.32 /
  $0.044 / $3.96 — PEAK prices, off-peak exactly half (since 2026-08-16
  16:00Z). No cache-write charge (`cache_control` ignored, writes reported 0),
  no per-search fee since 2026-11-18 04:00Z: server-side Search & Fetch
  calls from Claude Code / Codex / Harness were free at launch (2026-10-17) and
  $0.75 per 1,000 successful calls per endpoint from 2026-10-31 16:00Z until
  then (`DS_SEARCH_FEE_STEPS` on Claude Code's `web_search_requests`, which
  counts attempts; fetch calls are not parsed). A non-claude unsupported name
  (incl. the retired deepseek-chat/-reasoner, gone since 2026-07-24 15:59Z) →
  400. Through Claude Code the transcript's `message.model` is
  the requested DeepSeek id (the `[1m]` suffix stripped); if a user keeps
  Claude model names DeepSeek maps them server-side (opus → v4-pro, else flash)
  and the logged name is unverified — not handled. Codex (≥ 0.144, wire_api
  responses) logs `deepseek-*` as the turn_context model.
- Z.ai GLM (verified 2026-12-11, docs.z.ai/guides/overview/pricing): Claude
  Code via `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic`; its guide maps
  Haiku to `glm-5.3-flash[1m]` and Opus/Sonnet to `glm-5.4[1m]` (the default
  mapping names them in display case, `GLM-5.3-Flash`). GLM-5.4 / 5.3 / 5.2 /
  5.1 $1.40/$4.40 (cached $0.26), GLM-5 $1/$3.20 ($0.20), GLM-5.3-Flash
  $0.15/$0.50 ($0.03; PAID — only GLM-4.7/4.6V/4.5-Flash are free),
  GLM-5.3-FlashX(-Legal) $0.37/$1.25 ($0.075), GLM-4.6V-FlashX $0.04/$0.40.
  Caching is implicit: no write charge, and cached-input storage is "Limited-time
  Free". If storage is ever charged, it will be a time-based fee that a
  per-write multiplier can't model. GLM-5-Turbo is no longer listed. The page has
  no dates: GLM-5.3 shipped 2026-08-18, 5.3-Flash 2026-08-26, 5.4 2026-11-23
  (API 2026-12-02 on BigModel).
- Moonshot Kimi (verified 2026-12-11, platform.kimi.ai pricing page dated
  2026-11-12): Claude Code via `ANTHROPIC_BASE_URL=https://api.moonshot.ai/anthropic`
  (Kimi's own guide sets every model slot to `kimi-k3[1m]`). The Messages
  endpoint serves only `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed` and
  `kimi-k3`, echoes the requested id as `model`, reports
  `cache_creation.ephemeral_5m/1h_input_tokens`, and documents no server tools.
  Prices: K3.1 Pro $2/$10 (cached $0.20, writes 5m $2 / 1h $4); Highspeed
  $4/$20 (cached $0.20 = 0.05×, writes $4/$8); K3 $3/$15 (cached $0.30, writes
  $3/$6). K2 rows (retiring end of December 2026, no write prices): k2.7-code
  $0.95/$4 (cached $0.19), -highspeed $1.90/$8 ($0.38), k2.6 $0.95/$4 ($0.16).
  Kimi publishes no price history.
- Google prices (verified 2026-12-11; aistudio.google.com/docs/pricing,
  changelog, deprecations — ai.google.dev now redirects there): Gemini 4 Carbon
  $4/$20, cached $0.20 since 2026-12-01 (intro $2/$10 through 2026-11-30; no
  intro cached rate was published); Argon = Carbon's rates, deprecated, routed
  to Carbon "at Carbon rates" from 2026-12-15; Neon $3/$15/$0.15 (GA
  2026-11-18, no intro); Hydrogen $1.50/$7.50/$0.075. Every Gemini 4 row reads
  cache at 5%, implicit caching only (≥ 4,096 input tokens). Cache writes cost
  1.25× input from 2027-01-12 (per-request opt-out `cache_control` mode "off";
  no usage field reports writes). 3.8 + 3.6 Flash $0.75/$3.75/$0.075 through
  2026-12-31 → $1.50/$7.50/$0.15. 3.7 → 3.8 Flash and 3.5 → 3.6 Flash routed
  since 2026-10-08 (billing of routed calls not stated; 3.7 Flash has no
  published regular price). 2.5 Pro → 3.8 Flash and 2.5 Flash → 3.5 Flash-Lite
  routed AND billed at the target's rates since 2026-12-01. 3.5 Flash-Lite
  $0.30/$2.50/$0.03 (GA 2026-07-21). 3.1 Pro Preview + `-customtools`
  $2/$12/$0.20, prompts > 200K $4/$18/$0.40 (since 2026-02-19). Gemma 4
  `gemma-4-31b-it` / `gemma-4-26b-a4b-it`: free tier only, paid "Not
  available". Gemini CLI logs the REQUESTED model id; `GEMINI_CLI_HOME` (since
  2026-01-07) is its HOME; Seatbelt sessions live in `<home>/.cache/.gemini`
  (v0.61.0, 2026-09-23). Antigravity: `-xhigh` on Hydrogen/Neon (CLI 1.5.8);
  conversation forking since 2.39.0 (2026-12-08), on-disk format undocumented.
- Claude Code prunes transcripts after ~30 days (`cleanupPeriodDays`, default
  30, min 1) — long windows need users to raise it.
  - EXCEPTION (Claude Code ≥ 2.1.248): the transcript of a session started or last continued in Claude Desktop or Cowork is kept at ANY age. Cases such as `desktopSessionCleanupPeriodDays` (user/managed/--settings only; a transcript then goes once older than BOTH it and cleanupPeriodDays), a managed `cleanupPeriodDays`, the HIPAA configuration or a session deleted in Desktop make it follow the sweep. Older versions pruned these too.
  - So a `claude-desktop` source can stay live for months while CLI cells of the same days come only from the archive (`pickCell` handles the mix).
  - Set-aside copies: `<session>.orphaned-<ts>-<suffix>.jsonl` ends in `.jsonl`, so `walkJsonl` reads it and its entries dedupe against the current transcript by content key. `<session>.jsonl.superseded-<ts>` is not scanned. Both age out with the same sweep.
- Claude Duet (research preview 2026-10-21; Pro/Max/Ultra/Team in supported countries, Team from 2026-12-17) is a proactive agent running in Anthropic's cloud (iOS/Android/claude.ai, plus a Mac app whose files are processed on Anthropic's servers): NO local log, NO public API.
  - It runs Opus 5.5. Pro and Team Standard seats can't choose a model; Max, Ultra and most Team Premium seats can switch to Fable 5.2 or pick an effort level (both use limits faster).
  - Its chats use the same 5h + weekly plan limits; its BACKGROUND work (morning brief, check-ins) counts toward the WEEKLY limit only (support article 17631495, checked 2026-12-11).
  - So the ONLY place Burnglass can show it is the account meters (+ a surface-scoped `limits[]` row if Anthropic reports one). Never put it in $ figures.
  - Research-preview limit resets refill both windows; unused ones expire 2026-12-15.
- Claude plans (checked 2026-12-11):
  - Max 20x was renamed **Ultra** on 2026-10-30 (claude.com/changelog/ultra-plan): $200/mo on the web, 10× Pro weekly usage, existing subscribers moved automatically.
  - **Verified Ultra accounts have NO 5-hour limit** — no "Current session" bar, no `five_hour` meter (support 17728952). An unverified one keeps a temporary 5-hour limit, so decide by the bucket being present, never by plan name.
  - The $100 plan is now just "Max" (5× Pro every 5 hours and every week). Anthropic never wrote "Max 5x was renamed".
  - Max and Ultra have a separate weekly Fable limit (claude.com/pricing: up to 50% of the weekly limit); on Pro, Fable bills to usage credits.
  - How /api/oauth/usage represents a verified Ultra account (five_hour absent vs null) is undocumented; both give no bucket.
- On every Claude subscription, fast mode is "available via usage credits only and not included in the subscription rate limits" (code.claude.com/docs/en/fast-mode), billed at API rates. So it never moves the meters; plan value shows it apart.
- Status-line `rate_limits` (code.claude.com/docs/en/statusline):
  - only for claude.ai Pro/Max/Ultra, or behind a Claude apps gateway (which sends `spend_limit`: used_percentage may exceed 100, resets_at unix s, optional used_usd/limit_usd/period ≥ 2.1.284);
  - only after a session's first API reply;
  - each window may be absent, and is dropped once its resets_at passes.
- A limit reset ("goes back to full right away") keeps the weekly resets_at (support 17007452): usage CAN fall inside a window, which is why status-line readings are tagged new-vs-redraw.
- `/api/oauth/usage` also returns `extra_usage` (usage credits, minor units, monthly cap). Claude Code's own client can ask `?skip_spend=1` to leave it out; Burnglass refuses the key instead.
- The frontend has a lite-graphics mode (software-rendering detection) —
  avoid `backdrop-filter` and permanent animations in new UI.
- Brand ("Glass", v2.0.0): the brand kit's usage rules are summarised in the
  Web app section and the tray row. The accent is ice-cyan (`--accent`
  `#4cd4f7` dark / `#034d73` light); the ember orange appears ONLY inside the
  mark assets (app icon, favicon, lockup, Discord art), never as a UI token,
  chart series or tray paint. Tray status = SHAPE first (solid dot / ring /
  barred disc), colour second. README art: `.github/assets/logo.svg` (dark
  lockup) + `logo-light.svg` via `<picture>` (full inventory under Layout).
- The rename's upgrade paths (all must keep working): one-click self-update
  of a portable exe, of an Inno install and of a v1 `--install` copy (file
  name and path kept); BurnglassSetup over PulseSetup or over a v1
  `--install` dir (converges on `Programs\Pulse`, twin `pulse.exe`); Linux /
  macOS binaries in place; VPS `install.sh` (reuses `~/pulse` +
  `pulse.service`). A v1 exe run while v2 serves just opens the dashboard (no
  downgrade); v1 run alone uses the frozen `~/.pulse` and is offered v2.
- Model-family recognition lives in `web/src/model-families.js` (pure
  classifier + `FAMILY_META`, unit-tested) and `web/src/logos.jsx` (SVG marks;
  a family without a glyph — Qwen, Cohere, Kimi — gets the letter monogram);
  it only classifies models that reach Burnglass. Kimi = `kimi|moonshot`,
  token `--fam-kimi`.
- Other-agent ingestion (v1.14.0; Roo Code added v1.18.0; Antigravity added
  after v2.2.0): Gemini CLI, Antigravity,
  Continue, Cline, and Roo are read from their own local logs and folded in as
  sources (see the Other-agent parsing row). Feasibility gate = JSON/JSONL +
  default-on + Node-builtin-readable.
  Reverse-engineered format specifics worth remembering: Gemini `input`
  INCLUDES `cached`; Continue numbers are LOCAL ESTIMATES (badged `est`), not
  provider billing; Cline's `text` is double-encoded JSON and it records its own
  `cost` (trust it); Roo shares Cline's task layout (it's a fork) and also
  records its own cost — the per-request model id is `modelId` on the record
  when present, else task metadata, else a coarse `unknown` (Roo's exact model
  state lives in a SQLite DB we deliberately don't read). NOT feasible under
  the zero-dep rule (all SQLite-only):
  **Crush** (`crush.db`), **Goose** (`sessions.db`, v1.10+), **opencode** (v1.16+
  switched JSON→SQLite; only ≤1.15 was JSON). **Aider**'s exact per-call tokens
  need its `--analytics-log` opt-in (default history is rounded markdown).
  Antigravity (SQLite + protobuf, no JSON log at all) is read by a minimal
  hand-rolled read-only SQLite reader in server.js — the zero-dep rule holds
  (no node:sqlite, which needs Node 22.5+). The same reader could later cover
  Crush/Goose/opencode; each still needs its own schema reverse-engineered.
  Antigravity is a live-state provider like Claude/Codex (`agentProvider`,
  Discord slot `discordAntigravityImage`, default = the idle art since the
  shared Discord app has no Antigravity asset); it has no account meters.
