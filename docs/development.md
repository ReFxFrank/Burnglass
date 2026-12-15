# Development

Running Nightglass from source, building the frontend and executables, running the tests, and finding your way around the repository.

[← Back to the README](../README.md) · [All docs](README.md)

---

## Run from source

Node ≥ 18, with zero runtime dependencies. The built frontend (`web/dist`) is committed,
so a clone runs as-is:

```sh
git clone https://github.com/ReFxFrank/Nightglass && cd Nightglass
node server.js          # → http://localhost:4747
```

From source, the **System** section links to new releases instead of updating in place,
and `--statusline-setup` / `--effort-setup` print a command that runs `server.js` with
your `node`.

## Build

| Command | What it does |
| --- | --- |
| `npm run build` | Installs the frontend's build tools and rebuilds `web/dist` (Node ≥ 20). |
| `npm run dev` | Runs Vite with hot reload for work on `web/`. |
| `node build/make-exe.mjs` | Packages a single-file executable for your OS (Node SEA) into `dist-exe/`. On Windows it also stamps the Nightglass icon and version into the exe. |

The server must stay dependency-free: it uses Node built-ins only. The React toolchain
under `web/` is build-time only.

## Test

```sh
bash test/run-all.sh
```

Every suite runs end to end against the real server, with fixture homes in a temporary
folder and mock provider servers on localhost (`test/mocks/`). It needs only Node and
`curl`, and never touches real logins. See [`test/README.md`](../test/README.md).

## Repository layout

| Path | What it is |
| --- | --- |
| `server.js` | The whole backend: parsers, pricing, aggregation, meters, Discord, HTTP, updates, background mode. Zero runtime dependencies. |
| `web/` | The React frontend (Vite + React, no UI kit): `src/App.jsx` is the frame, `src/sections/` holds one file per dashboard section, `src/styles.css` the design tokens. The built output in `web/dist` is committed and served. |
| `strip/` | Nightglass Strip, the C# / WebView2 taskbar companion (build-time only; ported from openusage-windows, see `strip/LICENSE-openusage`). |
| `build/make-exe.mjs` · `build/installer.iss` · `build/brand/` | Single-executable packaging (Node SEA, Nightglass icon on Windows) · the Inno Setup script for `NightglassSetup.exe` · the `.ico` (`nightglass.ico`). |
| `build/check-release-slug.mjs` | The release guard: fails the build unless the repo slug baked into `server.js` (update check, reach counters, strip refresh, Discord art links) is the repository the release is built in. See below. |
| `.github/workflows/release.yml` | Builds `nightglass.exe` / `nightglass-linux` / `nightglass-macos` (a 3-OS matrix) plus `nightglass-strip.exe` and `NightglassSetup.exe`, adds the byte-identical `burnglass-*` / `BurnglassSetup.exe` and `pulse-*` copies for older updaters (14 assets in all), and publishes a release (a tag with `-`, like `v3.0.0-rc.1`, publishes a prerelease). |
| `.github/assets/` | README and docs images: the logo, dashboard screenshots, strip, tray and terminal images, and the Discord GIFs in `discord/`. |
| `docs/` | These guides. |
| `test/` | End-to-end suites against the real server with fixture homes and mock providers. |
| `install.sh` · `nightglass.sh` · `nightglass.cmd` | The VPS installer and launchers (`burnglass.sh` / `burnglass.cmd` and `pulse.sh` / `pulse.cmd` remain as shims). |

**Release guard.** The repository must be renamed to `ReFxFrank/Nightglass` *before* the
first release of the renamed product is dispatched: `server.js` hard-codes that slug, and a
build made in a repository still called `Burnglass` would ship copies whose update check,
strip refresh, download counters and built-in Discord art all 404 until the rename. The
workflow runs `node build/check-release-slug.mjs "$GITHUB_REPOSITORY"` first and stops on a
mismatch. Never create a new repository under an old name (`Burnglass`,
`Pulse-Usage-Monitor`, `claudeusage`): GitHub only redirects the old name while nobody
reuses it.

`CLAUDE.md` holds the detailed working notes for contributors and coding agents: hard
rules, the frozen compatibility names, a feature map of `server.js`, and the release
process.
