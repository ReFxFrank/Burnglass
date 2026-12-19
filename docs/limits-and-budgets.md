# Limits, alerts and budgets

How Nightglass shows your Claude and Codex limits, warns you before you hit them, and tracks your spend against a budget and your plan.

[← Back to the README](../README.md) · [All docs](README.md)

---

<img src="../.github/assets/limits.png" alt="Limits and budget: a budget gauge with a month-end pace warning, a plan value card across two Claude accounts with a multiple-by-month chart, and the Claude accounts list" width="996" height="954" />

The **Live** panel (on the right at 1280 px and wider, inline under the headline tiles on narrower windows) shows every limit in one card. Each bar shows **% used**,
a tick mark at each of your alert thresholds, a striped **projection at reset** once
there's enough recent data, and a live reset countdown. The limits are account-level, so the
source filter doesn't change them (the budget does follow it).

## Account meters

Local logs can never show claude.ai chats, the mobile apps, browser-only cloud sessions
or other computers. But your Pro / Max / Ultra limits are **unified**: everything drains the
same 5-hour session window and weekly windows. A **verified Ultra** account (Ultra is
Anthropic's new name for Max 20x) has no 5-hour window at all, only the weekly ones; an
account that isn't verified yet keeps a temporary 5-hour limit. Max and Ultra also have a
separate weekly Fable limit. Fast mode on a subscription is paid from usage credits and
doesn't count against these limits. Anthropic exposes that account-wide meter to Claude Code
(`/usage`), and Nightglass can read the same gauge.

**Turn it on** with **Account meters** in **System** (config `accountMeters`). Off by default.

- You get one bar per limit: the 5-hour session (none on a verified Ultra account; the
  card's header then says *no 5-hour limit on this account*), the weekly limit for all
  models, per-model weekly limits (such as Opus, Sonnet or Fable), Cowork and apps, each
  with the **official utilization %** and its true reset time. Anthropic's endpoint also
  carries undocumented internal buckets; Nightglass hides them until they show real usage.
  A limit of a new kind that Anthropic adds shows up as its own bar. Usage credits (the
  pay-as-you-go spend the same endpoint reports) are a spending cap, not a limit, and get
  no bar or alert.
- The **5-hour block** tile in the overview switches to Anthropic's official window
  (marked *official*) instead of a reconstruction from this machine's logs. On an account
  with no 5-hour window it's marked *No limit* and the status line drops its `5h` segment.
- **Your token:** Nightglass reads your Claude Code login **read-only** from
  `~/.claude/.credentials.json` or, on macOS, the login Keychain (approve the Keychain
  prompt with *Always Allow* once). The token is never logged, shown, written or
  refreshed, and it's sent only to `api.anthropic.com/api/oauth/usage`, Anthropic's own
  endpoint.
- **Polite polling:** that's the endpoint Claude Code polls too, so Nightglass asks about
  every 2 minutes while the dashboard is open, and at most every 15 minutes (5 with the
  tray icon on) when only the status line, Discord or the tray is reading. It backs off on
  HTTP 429 and keeps the last good numbers; the card's *rate-limited* note counts down
  to the next try.
- **Live from Claude Code's status line:** with Nightglass as Claude Code's
  [status line](../README.md#claude-code-status-line), every redraw hands it Claude Code's own 5-hour and weekly
  readings (from Claude Code's API replies, so no extra request), and Nightglass passes
  them to the dashboard. Those meters then stay current even while Anthropic
  rate-limits the usage check, and Nightglass asks the endpoint only every 15 minutes, for
  the per-model rows. On an account with no 5-hour window, the weekly reading alone is
  enough. A reading that follows a new Claude Code reply counts as the newest, so a limit
  reset or a plan change shows on the next reply. An idle Claude Code window redrawing an
  old reading can't pull a meter down or hold a newer one up. Claude Code includes these
  readings only on claude.ai Pro, Max and Ultra plans, and only after a session's first
  reply; without them the meters rely on the usage check alone.
- **Behind a Claude apps gateway** with a spend limit, the status line adds
  `spend $used/$limit` (or `spend N%` until Claude Code has the dollar figures). That's the
  gateway's own estimate, never added to your spend.
- **Survives restarts:** the last good reading (percentages and reset times, never the
  token) and any active backoff are kept in `~/.burnglass/meters-cache.json`, so after a
  restart or an update the grid shows them at once, with their real age. Readings older
  than 12 hours and windows that have reset since are not shown. Turning meters off
  deletes the file.
- **Stale readings:** a saved window whose reset time has passed while no fresh reading
  arrived is marked stale: dimmed on the dashboard, left out of alerts, the status line,
  the tray and the strip.
- **Not logged in?** The card shows **Connect your Claude account**. Log in from any
  Claude Code surface, then click **Recheck now**; no restart needed.
- **Login rejected (HTTP 401 / 403)?** Nightglass never refreshes a token, so asking again
  with the same saved login would only be rejected again, and every attempt still counts
  against your account's limit on the usage check. After one rejection it stops asking
  until `~/.claude/.credentials.json` changes (a Claude Code session refreshing its login
  rewrites it; Nightglass notices with a file check, not a request), you click **Recheck
  now**, turn meters off and on, or another Claude account signs in. This survives a
  restart: a restart with the same rejected file stays quiet, one after a refresh checks
  at once. That hard stop is for a saved login that is past its expiry time (the usual
  case). If the saved login is NOT past its expiry yet (a proxy, a short problem on
  Claude's side), or the token sits in the macOS Keychain where there's no file to watch,
  it waits instead: 5 minutes, then twice as long each time, up to an hour (a changed
  credentials file still checks at once). The two Codex calls each do the same with
  `~/.codex/auth.json`, separately: one being rejected doesn't stop the other.
  With **Keep the Claude login fresh** on (below), Nightglass asks Claude Code to renew
  the login once instead of waiting for you.
- **Limits of the feature:** it's an aggregate gauge, not per-chat line items; no
  per-conversation breakdown exists anywhere. The endpoint is internal to Anthropic and
  could change; the card degrades gracefully if it does. If you switch Claude logins
  between runs, the old account's numbers show until the next good reading.

### Keep the Claude login fresh (opt-in)

Claude Code renews its saved login by itself, but only when one of its own sessions talks
to Claude. If you mostly use the Claude desktop app's Code tab, which keeps its own login,
`~/.claude/.credentials.json` can stay expired for days and the meters stop. Turn on
**System → Integrations → Keep the Claude login fresh** (config `claudeLoginRenew: true`)
and, when a check finds the saved login rejected, Nightglass asks **Claude Code** to renew
it:

1. It runs `claude auth status` (no message to a model). If that rewrote the credentials
   file, it checks the meters once.
2. Only if that didn't help: one short request, `claude -p "Reply with the single word OK."
   --model haiku --max-turns 1`, plus `--strict-mcp-config`, `--no-session-persistence`,
   `--disable-slash-commands` and `--safe-mode` when your Claude Code lists them in
   `claude --help` (no MCP servers, no saved session, no hooks or plugins — each only when
   listed; on a Claude Code without `--no-session-persistence` the request is saved as a
   tiny session that shows up in your usage under the `claude-renew` project). It counts
   toward your plan like any tiny message. Then one more meters check.
3. Still rejected: the card says so and asks you to run `claude` and sign in. The saved
   sign-in itself has most likely expired, and nothing but a new sign-in helps. (When
   the request itself exits with an error, the message says that instead.)

If the check after renewing can't answer (the usage check is rate-limited, or fails for
another reason), the run ends without a verdict: nothing is sent inside a rate-limit
backoff, and the meters' regular checks pick up the renewed login afterwards.

Nightglass never refreshes or writes the login itself: a refresh token is replaced each time
it is used, so a refresh behind Claude Code's back would sign its own sessions out. It
only starts Claude Code's CLI and reads nothing `auth status` or the request prints (just
the exit code; `claude --help` is scanned in memory for flag names), and it watches the
credentials file's change time and size, never its content. The CLI runs in its own
folder, `~/.burnglass/claude-renew`, so no project's `CLAUDE.md` or settings apply,
without the variables that mark a nested Claude Code session, and without
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`,
`ANTHROPIC_BASE_URL`, the Bedrock / Vertex / Foundry switches and model overrides, so it
uses your saved claude.ai login rather than an API key or a proxy (an `apiKeyHelper` or
`env` block in your Claude Code `settings.json` still applies).

Limits: once per rejected login (a changed credentials file, a successful check, **Recheck
now**, or turning the switch or the meters off and on allows another try — so a renewed
login that expires again hours later is renewed again), never while the check is
rate-limited, at most 6 runs a day and 4 of them reaching step 2. A rejected login
found when Nightglass starts counts too. The tried logins and the day's runs survive a
restart (`~/.burnglass/claude-renew.json`). A failure shown in System clears once the
meters work again. Which CLI runs: `claudeCliPath` when set, else
`claude.exe` (preferred) or npm's `claude.cmd` on Windows, `claude` elsewhere, from your
`PATH`, `~/.local/bin` or `%APPDATA%\npm`. Not found: the switch shows *Claude Code CLI not
found*. With the macOS Keychain there is no file to watch, so a clean exit of the CLI is
followed by one check.

### Rate-limited (HTTP 429)?

Anthropic limits the usage check **per account**, not per app: Claude Code itself, other
status-line tools, usage widgets and Nightglass all count against the same limit. When it
answers 429, the card's **Why?** shows:

- how often Nightglass asked in the last hour and the last 24 hours (since it started),
  with the most recent checks, what triggered each one and how long Anthropic asked it to
  wait (Nightglass always waits at least that long);
- **another status-line tool** if Claude Code's status line runs something other than
  Nightglass (many of them check the same endpoint on every redraw). It isn't named when
  a Nightglass status line has sent readings in the last 24 hours, or when the status line
  is a script under your profile that runs Nightglass's `--statusline` (Nightglass reads that
  script, at most 64 KB, only to check; its content is never logged or sent);
- **OpenUsage** if it's still running (Windows and macOS): it polls the endpoint itself,
  and Nightglass Strip replaces it;
- whether Claude Code's status line is keeping the meters current (the 5-hour and weekly
  ones, or the weekly one alone without a 5-hour limit), how to set that up if it isn't,
  and why a Nightglass status line may send nothing (not a Pro, Max or Ultra plan, no
  Claude Code session in use, or sessions that run only in the Claude desktop app's Code
  tab, which doesn't run status lines).

### Two or more Claude accounts

If you switch between Claude accounts in one Claude Code (`/logout`, then `/login` with
the other account), Nightglass keeps them apart:

- **It notices which account is signed in.** It reads, read-only, the account block
  Claude Code keeps in its own config file (`~/.claude.json`, or `.claude.json` inside
  `CLAUDE_CONFIG_DIR`) and when `.credentials.json` changed. It keeps only a short
  opaque id, the display name, a masked email (`a***@example.com`), the organization
  name, the plan's name and your own label. Never a token.
- **Limits follow the signed-in account**, exactly as before: the Account limits card,
  the tray, the strip, the status line, `--summary` and the alerts all show the account
  in use now. A new **Claude accounts** panel (it appears once a second account has been
  seen) lists every account: the signed-in one live, the others as their **last good
  reading** with *last seen …*. Those refresh when you switch back. A window that reset
  since is dimmed; readings older than 8 days are dropped. They never raise alerts.
- **After a switch** the meters start over for the new account. They show that account's
  own last good reading (if it is less than 12 hours old) until its first check, never the
  previous account's numbers. A check that was still running when you switched is
  dropped. Status-line readings from a session of the old login are ignored until
  Anthropic answers that session again.
- **Spend is split by account** in **Breakdown → By account**: each account's Claude Code
  and Claude Desktop spend for the period, plus *Unattributed*, *Claude Desktop* (sessions
  with no recorded account),
  *Other models via Claude Code* (another vendor's model through an Anthropic-compatible
  endpoint) and *Claude via a cloud provider* (a Claude model logged under an Amazon
  Bedrock, Google Vertex AI or Microsoft Foundry id, billed by that cloud). The rows add up to the period's Claude Code spend; totals are unchanged.
  Days sealed into the history archive keep their split after Claude Code prunes the logs.
- **Give each account a name** with **Label** in the Claude accounts panel. **Forget**
  drops an account's saved reading, label, display fields and plan cost. Its share of
  past spend stays, under *Account N*.
- **Plan value per account.** **Set plan cost** (or **Plan**) on an account's row: enter
  what that account's subscription costs, and the row shows its last 30 days of
  list-priced usage as a multiple of it, plus this month so far. An account's usage is its
  share of the split above, Claude Desktop included. Older Desktop usage with no recorded
  account counts toward no plan until you turn on **Count Claude Desktop usage with no
  recorded account here** on one account (for every day shown, not only from when you set
  it; only one account can have it).
- **Claude Desktop has its own sign-in**, and Nightglass follows it too. Switching
  accounts in the desktop app doesn't touch Claude Code's login files, but each Desktop
  session records the account it runs with in its transcript, so the switch shows up with
  the next session or message there. When the two apps are on different accounts, the
  badges say *Claude Code* and *Claude Desktop*. An account you use only in the desktop
  app is listed too, as *Account N*, because those sessions record no name or email: name
  it with **Label**, or sign in to it once in Claude Code. The account in use now (the newest
  Claude usage) is the one the top bar and Plan value follow. **Limits are the
  exception:** Nightglass can read them only for Claude Code's own login, so Account
  limits, the tray, the strip and the alerts stay on that account. To see the other
  account's limits live, run `claude auth login` in a terminal and sign in with it.
- **The Plan value card follows the account in use.** When that account (Claude Code's
  login, or Claude Desktop's while you work there) has a plan cost of its own, the **Plan value** card beside the budget shows
  that account (titled with its label, e.g. *Plan value · Max*); log in to another account
  and the card switches with it. Its **Edit** changes that account's plan cost, and a line
  under it still gives the all-sources figure. An account without a plan cost of its own
  leaves the card on the one plan cost against all your sources. See
  [Plan value](#plan-value).
- **Several plans at once.** Once two or more accounts have a plan cost, the card shows
  them together (*Plan value · 2 Claude accounts*): their combined usage over the plan
  costs added up (e.g. $6,631 against $300/mo), with the month bars on that combined
  figure, then one line per account with its own multiple and its spend against its plan
  cost; the one in use is marked. The pencil on a line edits that account's plan cost.
  Claude Desktop spend is in the account its sessions recorded, so nothing counts twice;
  accounts without a plan cost are left out of both totals.

Limitations:

- Nightglass learns the split **from the moment it first sees an account**. Earlier usage,
  and time when Nightglass wasn't running *and* the account changed, is *Unattributed*
  (never guessed). If the same account is signed in on both sides of such a gap, the gap
  is that account's.
- The split is by time. On Windows and Linux Claude Code keeps its login in
  `.credentials.json`, and running sessions pick up a new login (since Claude Code 2.1.333
  they stop and ask). On a Mac (Keychain) a session that was already running can keep the
  old login for a while, and its usage then lands under the new account.
- The Claude desktop app's Code tab can rewrite the account block with **its** account
  while Claude Code's own login stays the same. Nightglass counts a change as a switch only
  when the login file changed too (within two minutes), or when a later login rewrites
  both files together. Otherwise the panel says the files disagree and keeps the current
  account.
- Claude Code usually logs a Bedrock or Vertex call under the plain model name, and a run
  with an API key looks like any other: such usage can't be told apart from the
  subscription's and lands under the signed-in account.
- Separate config folders (`CLAUDE_CONFIG_DIR`, Anthropic's documented way to stay signed
  in to two accounts at once) are one account per Nightglass: point `CLAUDE_CONFIG_DIR` at
  the folder you want to watch.
- `"accountTracking": false` in `config.json` turns all of this off.

### Codex account tokens

With a Codex login present (`~/.codex/auth.json`, read-only), the same switch also shows
your ChatGPT account's **real token counts** across **all devices**: today, 7 days,
30 days, lifetime, peak day and streak, plus a 30-day daily chart. They come from the
endpoint behind Codex's own usage chart on `chatgpt.com`, polled every 10 minutes. When
chatgpt.com's statistics are from an earlier day, the card says "as of" that day; if part
of them is unavailable, a short note says so. Anthropic's API exposes percentages only, so
there's no Claude equivalent.

Consent is explicit: turning meters on **from the dashboard** sets both
`accountMeters` and `codexAccountUsage`. A config from before Pulse 1.6.0 that only has
`accountMeters` keeps the ChatGPT call off until you toggle the switch again.

## Codex limits (automatic)

Every Codex turn records a snapshot of your ChatGPT plan's Codex allowance (the 5-hour
and weekly windows) in its rollout log. Nightglass shows the newest reading of each window
in the grid automatically: no login, nothing leaves your machine. A turn that reports only
one window keeps the other from an earlier turn until that window resets. The bars are
labelled *snapshot* with how fresh it is; run any Codex turn to refresh it. A window that
rolled over since the snapshot shows as stale rather than as a made-up number. Windows are
named by their length, so a plan whose first window is the weekly one shows it as weekly.
Only the plan's general Codex windows are shown, not model-specific Codex quotas.

With **Account meters** on, Nightglass also reads your plan's Codex limits from
`chatgpt.com`. This is the same reading as Codex's `/status`, taken every 5 minutes while
the dashboard is open, with the same login and the same consent as the Codex account tokens
above. Each window shows whichever reading is fresher and is labelled *account* or
*snapshot*. The header also names your plan and your Codex credits; credits are their own
unit and are never converted to money. If Codex stopped serving requests because a
workspace ran out of credits or hit a spend cap, a note says so in Codex's own words.

These are your plan's Codex windows, not chatgpt.com chat limits (which aren't exposed
anywhere). ChatGPT in the browser or the mobile app writes no local logs.

## Projection at reset

Nightglass samples each Claude limit as it refreshes and, once it has at least 10 minutes
of samples from the last 2 hours, draws a straight line to the window's reset: the
striped part of the bar and the *→ N% at reset* label. A falling trend never projects a
refill, and the samples start over when a window resets.

## Limit alerts

When any Claude limit (5-hour, weekly, model-scoped) or Codex window crosses one of your
thresholds, an alert card appears in the Live panel (the Live panel sits inline under the headline tiles on windows narrower than 1280 px), most urgent first, with the
provider and the reset time, and *Limits & budget* in the icon rail gets a count.

- Thresholds default to **80%** and **95%**. Change them with `alertThresholds`, for
  example `[75, 90]`; the same numbers set the bar ticks, the tray icon and the strip's colours.
- A window already at 100% has been reached, not approached, so it stays out of the
  alert cards and shows only in its meter.
- **Desktop notifications:** click **Enable desktop alerts** on an alert card or turn
  on **Desktop alerts** in **System**, and allow notifications in your browser. Each alert
  notifies once per threshold per window. Turn them off in your browser's notification
  settings for the page.
- `{"alerts": false}` turns limit alerts off.

### Spend anomaly (opt-in)

`{"anomalyAlerts": true}` adds an alert when today's spend blows past your own baseline,
for example *today $62.00 — 3.1× your recent daily average ($20.00)*. The baseline is the
mean of the days in the last 30 on which you spent anything. It needs at least 5 such
days and $5 spent today, and it notifies at most once a day. Tune the trigger with
`anomalyMultiplier` (default 3, minimum 1.5). It follows the `alerts` switch.

## Budget goals

Set a spend target inline (the **Edit** button on the budget card) or with `budget` and
`budgetPeriod`:

- **Monthly** budgets cover the calendar month and reset on the 1st. Once the month is
  about half a day old, the card shows a straight-line **month-end projection**
  (*on pace for ~$1,082*) and the gauge marks it with a pace dot.
- **Weekly** budgets cover the trailing 7 days (a rolling window, so there's no end to
  project to).
- The gauge turns amber at 80% of the target and red once the target is reached. An
  amount of 0 clears the budget.
- The budget counts the sources selected in the filter.
- The amount is in your [display currency](configuration.md#display-currency) and stays
  in it: a €400 budget reads €400 every day, while the comparison runs in US dollars at
  today's rate.

## Plan value

Enter what your subscription costs (the **Edit** button on the plan card, or `planCost`
plus an optional `planLabel`). The card leads with your last 30 days of list-priced usage
as a multiple of that cost, for example *5.3× your plan's cost*, and shows up to six
calendar months against a 1× break-even line. Click a month's bar to select that month as
the period.

It always covers **all sources**, because your plan doesn't change with the filter, except
the opt-in *Anthropic API* source: API calls on your own keys are billed separately, never
by the subscription, so the card leaves them out and says how much that was.
Every tool is repriced at list prices (Continue's local estimates and Cline's and Roo's
own recorded costs are folded in as they are), so it's a measure of value, not a bill.
A month under 1× is shown neutrally, never in red. Setting the amount to 0 clears both
the cost and the label. Enter the price in your display currency, the way your plan bills
you; the multiple doesn't depend on the currency.

With two or more Claude accounts, each one can also have its own plan cost in the
**Claude accounts** panel (see [Two or more Claude accounts](#two-or-more-claude-accounts)).
Those multiples cover only that account's Claude Code usage, plus the Claude Desktop
usage recorded under it; *Unattributed* usage counts toward none of them.

Claude Code **fast mode** is in those figures too, but a Claude subscription pays for it
from usage credits, never the plan. The card says how much of the 30 days it was. That
covers only days still in your logs, because the history archive keeps no fast/standard
split. Other usage billed to usage credits (work past your limits, or Fable where your plan
or seat tier bills it to credits) can't be told apart locally. Codex Fast counts against
your ChatGPT plan.

## The 5-hour block

The overview's **5-hour block** tile shows the current window's spend, its time left and
how it compares with your heaviest block. It covers Claude Code only: Codex has its own
windows, and other agents and custom sources never count toward it.

With account meters on, the window is Anthropic's official one. A verified Ultra account
has no 5-hour window: the tile is then marked *No limit*, shows *Block ends in* instead of
*Resets in*, and only groups this machine's Claude usage into 5-hour blocks for pacing.
Without account meters, Nightglass
reconstructs it from this machine's logs, which can differ from Claude's real window; see
[How it works](how-it-works.md#5-hour-blocks).
