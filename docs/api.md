# HTTP API

The routes the Nightglass server answers on `http://localhost:4747`, for scripts and companions.

[← Back to the README](../README.md) · [All docs](README.md)

---

The dashboard, the status line, the tray and Nightglass Strip all use this API. The routes
they call keep their methods and response shapes across versions (fields are only ever
added), so companions from Burnglass 2.x and Pulse 1.x keep working with a Nightglass server.

## Read routes

| Route | Method | Returns |
| --- | --- | --- |
| `/` | GET | The dashboard (`/#mini` for the mini view). |
| `/api/health` | GET | `{ ok, version, pid, brand }` (`brand` is `Nightglass`; older servers answer without it: 2.x Burnglass and 1.x Pulse send only `ok`, `version`, `pid`). |
| `/api/summary` | GET | The full payload: every period and breakdown plus server state. `?sources=a,b` scopes it to those sources. |
| `/api/statusline` | GET | A slim, memoized feed for `--statusline`, the tray and Nightglass Strip. Additive: `block.noLimit` and `meters.claudeNoFiveHour` (the account has no 5-hour limit). |
| `/api/logs` | GET | `{ lines }`: recent server log lines (the log view in **System**). |
| `/api/export` | GET | A download of the dashboard's data (below). |

### Export

`/api/export` returns an attachment, with the same `?sources=` scoping as `/api/summary`:

- `?format=json`: the full payload.
- `?format=csv&data=<set>&period=<key>`: a CSV table (UTF-8 with a BOM so Excel opens it
  cleanly, CRLF line endings, costs to 4 decimals). `<set>` is one of:
  - `daily`: one row per day, with a cost column per source;
  - `models`, `sources`, `projects`: the period's breakdowns;
  - `sessions`: the recent-sessions list (not scoped to a period).

  `period` is a period key from the payload (such as `last30` or a month); without it,
  the first period is used. An unknown `data` set answers 400.

The dashboard's **Export** menu (in **Spend**) builds these links for the period and
sources you have selected.

### The summary payload

Among the top-level fields of `/api/summary`:

| Field | What it holds |
| --- | --- |
| `periods` | One entry per period (rolling windows and calendar months) with its cost, tokens, daily series, by-model, by-source, by-effort and by-project breakdowns, cache and fast-mode figures, and `prev` for the previous equal window. |
| `today`, `week`, `totals`, `currentBlock`, `burnRate` | Today, the last 7 days, all-time totals, the current 5-hour block and the burn rate. `currentBlock.noLimit` marks a block on an account with no 5-hour limit (a pacing grouping, not a limit). |
| `recentSessions` | The recent-sessions table. |
| `heatmap` | The weekday × hour grid. |
| `meters`, `codexMeters`, `codexUsage` | Claude account meters, the Codex limits and Codex account tokens. `meters` also carries `checks` (Nightglass's own usage checks: counts, recent results, Retry-After, rate-limit headers), `observed` (status-line readings in use: `{at, keys, fresh, freshKeys}`, `freshKeys` = the windows fresh right now), `noFiveHour` (the account has no 5-hour limit, e.g. a verified Ultra plan), `renew` (3.0.1, also while meters are off: Keep the Claude login fresh = `{enabled, supported, status: off \| idle \| running \| renewed \| failed \| unavailable, at, method: auth-status \| request \| null, cli (the CLI's file name or null), error (short text, never the CLI's output), runs24h}`) and, after a 429, `hints` (`statusLine`: another status-line tool's name; `otherApps`). A bucket fed by the status line has `source: "statusline"`. `codexMeters` buckets keep their `codex_primary` / `codex_secondary` keys and add `asOf` (that window's own reading time), `windowMinutes` (go by this, not by the key: the primary slot can be the weekly window) and `source` (`rollout` or `account`). Top-level additions: `source`, and when known `planType`, `credits` `{hasCredits, unlimited, balance}` (balance is a string or null, in credits, never money), `reachedType` + `reachedAt`, and `extra[]` (other named Codex limits from the account reading). `codexUsage.stats` adds `statsAsOf`, `partial`, `longestStreakDays`, `longestRunningTurnSec`, `totalThreads`, `fastModePct`, `mostUsedEffort(Pct)`; its day totals are `null` when chatgpt.com sends no daily history. `codexUsage.limits` = `{status, fetchedAt, lastGoodAt, error}` of the plan-limits call. |
| `accounts` | Claude accounts seen on this machine (2.7): `enabled`, `current` (the signed-in account's id), `pending` (`{since}` while Claude Code's account file names another account than the login in use, else null), `timelineSince`, `count` and `desktopAccount` (2.7.1: the account you picked for Claude Desktop usage with no recorded account, or null), plus (3.0.5) `desktopCurrent` / `desktopSince` (the account Claude Desktop's newest session recorded; since 3.0.7 one never signed in to Claude Code is listed too, with null `name` / `email` / `org` / `plan`, and since when; null = unknown) and `active` (the account in use now: Desktop's while the newest Claude usage is Desktop's, else `current`), and `list[]` = `{key, label, defaultLabel, labelSet, name, email (masked), org, plan, current, firstSeen, lastSeen, meters, planCost, desktop, desktopCurrent}` (`planCost` = that account's plan cost in USD or null; `desktop` = it is `desktopAccount`). `meters` (with account meters on, ≤ 8 days old, null for the signed-in account — its live reading is the top-level `meters`) = `{fetchedAt, noFiveHour, rateLimitedUntil, buckets[]}`, each bucket with `stale` once its window reset. `periods[].byAccount` and `totals.byAccount` (null until an account was seen) split Claude Code spend: `{<key>: {cost, tokens, messages}}` plus `_u` (Unattributed), `_desktop` (Claude Desktop with no recorded account; since 3.0.5 a recorded one counts under its key), `_other` (another vendor's model via Claude Code) and `_cloud` (a Claude model under a Bedrock / Vertex / Foundry id); they add up to the Claude Code part of the period. |
| `alerts`, `alertThresholds` | Active limit (and anomaly) alerts and your thresholds. |
| `budget`, `planValue` | The budget goal and plan value. Their amounts are USD; `currency` and `amount` give the target or price as you entered it. `planValue.fastCredits30` and `months[].fastCredits` are the Claude fast-mode part of the spend (USD, days still in the logs), which a Claude subscription pays from usage credits. `planValue.accounts[]` (2.7.1) = one row per Claude account, `{key, configured, cost, currency, amount, desktop, spend30, multiplier, months[]{key, spend, multiplier, partial?, elapsedFraction?}}`: that account's share of `byAccount` (plus `_desktop` when `desktop`) against its own plan cost; empty with account tracking off. |
| `currency` | How to **show** money: `code`, `rate` (units per 1 USD), `prefix` (the text before a number, e.g. `€` or `CHF `), `digits`, `source` (`usd`, `ecb` or `manual`), `asOf`, `status` (`ok`, `pending` or `unavailable`) and `requested`. Every other amount in the payload stays **US dollars**; `/api/statusline` carries `{code, rate, prefix, digits}` (null for USD). |
| `agentState`, `activeNow` | What Claude or Codex is doing right now. |
| `allSources`, `sourceMeta`, `sourceFilter` | Every source seen, custom-source labels, and the applied filter. |
| `meshy`, `discord`, `tray`, `strip`, `startup` | Integration state (`meshy.hasKey`, never the key). `discord.images.defaults` is what an empty image slot shows right now, and `discord.festive` = `{enabled, active, season, from: "12-01", to: "01-06"}` (3.0.3): `enabled` is the Holiday art setting, `season` whether the calendar window is on at this moment (local time), and `active` whether holiday art is actually in force (setting on, season on, live-state art on, and a release build). With `discordShowState: false` the presence stays static, so `active` is false and `images.defaults` are the static keys. |
| `anthropicApi` | Anthropic API usage: `supported` (false, with a `reason`, while the data folder is the old `~/.pulse`), `enabled`, `hasKey`, `keyLooksAdmin`, `includeClaudeCode`, `status` (`disabled`, `missing-key`, `idle`, `ok`, `stale`, `error`, `expired` or `unavailable`), `fetchedAt`, `lastGoodAt`, `dataRefreshedAt`, `billedThrough` (billed figures cover hours before this), `estimatedFrom` / `estimatedTo` (the estimated hours), `error`, `estimateError`, `excluded` (what was left out over the last 30 days, `{cost, tokens, requests}` each: `billed.claudeCode`, `billed.unattributed`, `billed.excludedKeys`, `estimate.claudeCodeKey`, `estimate.noKey`, `estimate.unknownKey`, `estimate.excludedKeys`; plus `excludedKeyCount`, the number of keys in `anthropicApiExcludeKeys`), `gap` (`{from, to}`: hours neither billed nor estimated yet, or null), `billedUnavailable` (the analytics API answered 400 — e.g. an organization with HIPAA readiness — so no billed figures will come) and `days`. Never the key. The usage itself is the source `anthropic-api` in `periods`, `totals` and the exports; `planValue.apiExcluded30` is its 30-day spend, which plan value leaves out. |
| `phone` | Phone access: `supported` (false, with a `reason`, while the data folder is the old `~/.pulse`), `enabled`, `status` (`off`, `starting`, `listening` or `error`), `port` (the port in use while listening), `error`, `lastSeen`, `codeId` (the first 8 hex characters of the code's SHA-256, null while off), `addresses` (`{address, iface, url}`), `editors` (phones with edit rights: `{id, pairedAt, lastSeen}`) and `editPending` (`{id, expiresAt}` while an edit code waits to be scanned, else null). Never the pairing code, an edit code or its hash. |
| `access` | Who is looking: `{mode: "local", readOnly: false}` on the PC, `{mode: "phone", readOnly: true}` through phone access, `{mode: "phone", readOnly: false, edit: true, allow: [routes]}` on a phone with edit rights. |
| `version`, `update`, `reach`, `history`, `memory` | Server facts. |
| `brand`, `home`, `exeName`, `homeMigration`, `rename`, `integrations` | The product name, the data folder in use, the running exe's file name, the Pulse migration result, the Burnglass → Nightglass rename notice (`{from, at}` for 14 days after the first start, else null; never sent to a phone) and the Claude Code status line / effort hook check. |

No login token or API key ever appears in a payload.

## Action routes

Every route below is **POST** and requires:

- the header `X-Pulse: 1` (the header keeps its pre-2.0 name so older companions keep
  working; `X-Burnglass: 1` and `X-Nightglass: 1` are accepted too),
- a loopback client (`127.0.0.1` / `::1`),
- a loopback `Host` header (`127.0.0.1`, `::1` or `localhost`).

Otherwise the answer is 403. On a loopback bind, read routes also refuse a foreign `Host`
header (a DNS-rebinding guard).

| Route | Effect |
| --- | --- |
| `/api/shutdown` | Stop the server. |
| `/api/update/check` · `/api/update/install` | Check for a release now · install it (packaged executables). |
| `/api/meters/enable` · `/api/meters/disable` | Turn account meters on or off (Anthropic and ChatGPT together). Turning them off deletes the saved reading. |
| `/api/meters/recheck` | Look for a Claude Code login again and check now. |
| `/api/meters/renew/enable` · `/api/meters/renew/disable` | Keep the Claude login fresh on or off (config `claudeLoginRenew`). Enabling while the saved login is rejected starts a renewal at once. Not available to an edit-enabled phone. Reply `{ok, renew}`. |
| `/api/meters/observe` | JSON body `{ "five_hour": {"used_percentage", "resets_at"}, "seven_day": {…}, "sid", "api" }`: Claude Code's own readings, as `--statusline` receives them on stdin. Optional `sid` (16 hex: a hash of the session id, never the id) and `api` (Claude Code's `cost.total_api_duration_ms`) tell a new reading from a redraw. Used only with account meters on; never triggers a request to Anthropic. |
| `/api/accounts/label` | JSON body `{ "key", "label" }`: name a Claude account (control characters dropped, at most 32 characters; empty clears it). Unknown key → 400. Answers with `accounts`. |
| `/api/accounts/forget` | JSON body `{ "key" }`: drop an account's saved limits reading, label, display fields and plan cost. Its share of past spend stays. Answers with `accounts`. |
| `/api/accounts/plan` | JSON body `{ "key", "amount"?, "currency"?, "desktop"? }` (2.7.1): an account's monthly plan cost in `currency` (default USD; 0 or null clears it, absent leaves it) and whether Claude Desktop usage with no recorded account counts toward it (`true` moves it here from any other account, `false` clears it if it was this one). Amount outside 0.01–1,000,000, an unknown currency, a non-boolean `desktop` or an unknown key → 400. Answers with `planValue` and `accounts`. |
| `/api/discord/enable` · `/api/discord/disable` | Turn Discord Rich Presence on or off. |
| `/api/discord/images` | JSON body with any of `claude`, `claudeWorking`, `claudeThinking`, `claudeWaiting`, `codex`, `idle`. Only the slots present change; an empty value restores the built-in art. One invalid value rejects the whole request. |
| `/api/discord/festive` | JSON body `{ "enabled": true\|false }` (3.0.3): the Holiday art setting (config `discordFestive`; `true` = festive built-in art Dec 1 to Jan 6, `false` = never). Anything but a boolean → 400. The write is checked by reading `config.json` back: when it didn't stick the answer is 500 and nothing changes. Republishes the presence at once. Loopback only (not available to an edit-enabled phone). Answers with `discord`. |
| `/api/meshy/enable` · `/api/meshy/disable` | Turn Meshy credits on or off. Enable takes an optional JSON body `{ "key": "…" }`; an empty key clears it. |
| `/api/anthropic-api/enable` · `/api/anthropic-api/disable` · `/api/anthropic-api/key` | Turn Anthropic API usage on or off, or only set the key. Enable and key take a JSON body `{ "key": "…" }` (required for `key`; an empty key clears it); a key that doesn't start with `sk-ant-admin` is stored but answered with a `warning`. Disable deletes the stored hourly usage rows and keeps the key (days already sealed into the history archive stay); the key can be removed (`key` with an empty key) while the source is off, without a request to Anthropic. A changed key deletes the rows too. Every write is checked by reading `config.json` back: when it didn't stick (read-only, or locked by antivirus or OneDrive) the answer is 500 with the reason — a disable still stops the source until the server restarts, and a key that couldn't be removed is not used again until then. Enable and key answer 409 while the data folder is the old `~/.pulse`. |
| `/api/budget/set?amount=…&period=month\|week[&currency=EUR]` | Set the budget; `amount` of 0 or less clears it. `currency` is what `amount` is in (default USD); a currency with no rate yet answers 400. |
| `/api/plan/set?amount=…&label=…[&currency=EUR]` | Set the plan cost (0.01 to 1,000,000) and an optional label; `amount` of 0 or less clears both. `currency` as for the budget. |
| `/api/currency/set?code=EUR[&rate=0.92]` | Set the display currency. Without `rate`, a currency from the ECB list uses the ECB's daily rates (the first download happens before the reply); with `rate`, that fixed rate (units per 1 USD) and no download. Any other ISO code needs a `rate`. `code=USD` clears both. |
| `/api/tray/enable` · `/api/tray/disable` | Turn the tray icon on or off (Windows). Enable also starts it again (the dashboard's **Retry**). |
| `/api/strip/enable` · `/api/strip/disable` | Turn Nightglass Strip on or off (Windows). |
| `/api/startup/enable` · `/api/startup/disable` | Turn start with Windows on or off. |
| `/api/phone/enable` · `/api/phone/disable` | Turn phone access on or off. On keeps the pairing code only while `config.json` already has phone access on (a retry after a port error); otherwise it makes a new one, so a code left by a hand-edited `"phoneAccess": false` doesn't let earlier phones back in. Off deletes the code, unpairing every phone. Enable answers with `pairing`. |
| `/api/phone/pairing` | `pairing` = `{code, codeId, urls: [{address, url}]}` for the dashboard's QR code (409 while off). The only route that returns the code. It also starts the listener if needed: it makes a missing code, moves to an edited `phonePort` and retries a failed start. `?edit=1` also makes a one-time edit code (one phone, 10 minutes; replaces an unscanned one; 409 with 8 edit phones already): `pairing.edit` = `{id, secret, expiresAt}` and the URLs become `…/pair#pair=<code>&edit=<secret>`. |
| `/api/phone/editors/revoke?id=` | Take one phone's edit rights away (it stays paired, view only). 400 for an unknown id. |
| `/api/phone/reset` | Replace the pairing code (unpairs every phone) and answer with the new `pairing`. |

The phone routes answer 409 with the reason while the data folder is the old `~/.pulse`
(disable still works). If `config.json` can't be saved, enable, disable and reset answer
500 with `error` starting "couldn’t save config.json": nothing was turned on, no code was
replaced, and after a failed disable the listener stays stopped only until the next start.

None of these take a file path: anything Nightglass launches or writes into the sign-in
entry comes from its own location or your `config.json`, never from a request.

An `/api/…` path that doesn't exist answers a JSON 404. A request whose address can't be
parsed (for example `GET http://[::1/api`) answers a JSON 400.

## Phone access listener

The opt-in phone listener (main port + 1) serves the same dashboard to paired devices. It
answers only private / link-local / Tailscale source addresses (anything else gets 403
first). Unpaired, everything is 401 except `/pair`: `GET /pair` is the pairing page (also for a
paired phone, so an edit code can be scanned), `POST /pair` (JSON `{ "code": "…" }`, or
`{ "code": "…", "edit": "…" }` with an edit code, plus the `X-Nightglass: 1` header, or `X-Burnglass: 1` / `X-Pulse: 1`) sets
the pairing cookie (and, for a valid unused edit code, the `burnglass_phone_edit` cookie),
and any other method on `/pair` answers 405. Paired, it allows `GET`/`HEAD` of the web
app, `/api/health`, `/api/summary` and `/api/export`; a phone with edit rights may also
`POST` (with `X-Nightglass: 1`) `/api/budget/set`, `/api/plan/set`, `/api/accounts/plan`,
`/api/accounts/label`, `/api/accounts/forget`, `/api/currency/set`, `/api/update/check`
and `/api/update/install`; everything else is 403. After pairing the
page opens `/?paired=1`; if that request arrives without the cookie, the page explains that
the browser didn't keep it. With `phoneAccess` off in `config.json`, the API answers 401,
everything else 403, and the listener closes.

## Example

```sh
curl -s http://localhost:4747/api/health
curl -s -X POST -H 'X-Pulse: 1' 'http://localhost:4747/api/budget/set?amount=400&period=month'
curl -s -o daily.csv 'http://localhost:4747/api/export?format=csv&data=daily&period=last30'
```
