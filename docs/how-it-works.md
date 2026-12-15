# How it works

Where Nightglass's numbers come from, how they're priced, how accurate they are, and what it can and can't see.

[← Back to the README](../README.md) · [All docs](README.md)

---

## Reading the logs

- **Source of truth.** Claude Code writes newline-delimited JSON transcripts under
  `~/.claude/projects/`, and Codex writes rollouts under `~/.codex/sessions/` (archived
  threads move to `~/.codex/archived_sessions/`, which is read too, and so are rollouts
  that Codex's optional compression stored as `.jsonl.zst`; that needs Node 22.15 or
  later, which the packaged executables have). Nightglass
  walks those trees (and the [other agents' logs](#other-agents)), parses every entry
  that carries usage, and normalizes it. It only ever reads them.
- **Fast rebuilds.** Parsed files are cached by modification time, so unchanged files are
  never re-read and even large histories rebuild in milliseconds. The dashboard polls
  every 10 seconds.
- **Sources.** Claude Code usage is split by where it ran (its `entrypoint`): Claude CLI,
  Claude VS Code, Claude JetBrains, Claude Desktop or the SDK. Codex, Gemini CLI,
  Antigravity, Continue, Cline, Roo Code and each custom source are sources of their own.

### Claude Code

- **Deduplication.** Claude Code writes the same message several times as it streams.
  Nightglass dedupes on `message.id + requestId`; without this, costs would be inflated
  about 3×. When the copies differ, Nightglass keeps the fullest one: Claude Code ≥ 2.1.281
  writes subagent messages as several lines whose *first* line carries a partial
  streaming count.
- **Subagents** are counted with their parent session.
- **Set-aside transcripts.** When Claude Code sets a session's earlier transcript aside as
  `<session>.orphaned-<timestamp>-<suffix>.jsonl`, Nightglass reads it like any other
  transcript, and messages it shares with the current one are deduplicated.
  `<session>.jsonl.superseded-<timestamp>` copies are not read.
- **Advisor calls.** Claude Code's advisor runs as a separate server-side inference whose
  usage appears only inside the message's `usage.iterations`. Nightglass counts each call
  as its own entry at the advisor model's price.

### Codex

- `gpt-*` models appear in **By model**, `codex` in **By source**, and sessions in the
  table with their reasoning effort, read from each turn's context.
- Rollouts of spawned agents, the auto-reviewer and `/review` are grouped under their
  parent session.
- A forked session (`/fork`, `codex fork`, or a spawned agent that inherits its parent's
  history) counts only its own turns; the copied history is already counted in the
  original session. This needs a fork made by Codex 0.152 or later; older forks still count
  the copy, also after a newer Codex resumes them.
- Auto-review, review compaction and classifier requests that Codex (0.175 or later)
  records on the session that asked for them are counted once each, under their own model.
- A turn that Codex logs again because only its rate limits changed is counted once.
- Sessions are titled by their first prompt, including those from Codex 0.147 or later,
  which log it differently.
- Local models (`codex --oss` with Ollama or LM Studio) cost $0.
- This covers the Codex **CLI**, which logs locally. ChatGPT in the browser or the mobile
  app writes no local logs (same as claude.ai), so it can't appear on any local dashboard.

### Other agents

| Agent | What Nightglass reads | Cost |
| --- | --- | --- |
| **Gemini CLI** | `~/.gemini/tmp/*/chats/session-*.jsonl`, plus `~/.cache/.gemini/tmp/…` for sessions run in the macOS sandbox | Google Gemini API list prices |
| **Continue** | `~/.continue/dev_data/*/tokensGenerated.jsonl` | Priced from Continue's own **local token estimates**, so the source is badged `est`; models on a local provider (Ollama, LM Studio, llama.cpp…) cost $0 |
| **Cline** | the extension's task history (`globalStorage/saoudrizwan.claude-dev/tasks/`) | Cline's own recorded per-request cost |
| **Roo Code** | the same layout under `rooveterinaryinc.roo-cline` / `.roo-code` | Roo's own recorded cost |
| **Antigravity** | `~/.gemini/antigravity/conversations/<id>.db`, one SQLite database per conversation | API list prices for the model behind each call |

- Each appears only when its logs are present; there's nothing to set up.
- Cline and Roo are found in VS Code, Insiders, VSCodium, Cursor and Windsurf, plus
  `~/.vscode-server` on Linux remote installs.
- A Cline task's model comes from the task's own metadata. Roo records the model on each
  request when it can; otherwise it comes from the task metadata, or shows as `unknown`
  (Roo keeps its exact model state in a SQLite database Nightglass doesn't read).
- Gemini's input count already includes its cached tokens; Nightglass splits them.
- Antigravity stores each model call as protobuf inside SQLite. Nightglass reads both with
  its own read-only code (Node built-ins only): the database and its `-wal` file, committed
  transactions only, never writing, locking or checkpointing. Each call keeps the model
  Antigravity used; a reasoning suffix (`claude-opus-5-5-high`, `gemini-3.1-pro-low`,
  `gemini-4-hydrogen-xhigh`) is shown as the effort. A model call copied into a forked
  conversation is counted once. Antigravity-only model names without a public price
  (`gemini-3.8-flash-n`, …) are priced at the logged Google default. Its account limits
  are not shown. The project comes from the conversation's workspace, and the live state
  (running or idle) from `conversation_summaries.db`.
- None of these agents count toward the Claude 5-hour block, even when they run a Claude model.
- **Not supported yet:** other agents that keep usage only in SQLite (Crush, Goose, opencode ≥ 1.16).
  Reading SQLite would break the zero-dependency rule. Aider's default history has no
  exact per-call token counts.

Your own agent can be added as a [custom source](custom-sources.md).

## Pricing

Every entry is priced at its provider's **API list price**, at the rate in force on the
entry's own date. The rates live in three commented tables near the top of `server.js`:
`PRICING` (Anthropic, plus Z.ai GLM, Kimi and DeepSeek models used through Claude Code),
`PRICING_OPENAI` and `PRICING_GOOGLE`.

**Claude:**

- cache writes cost ×1.25 (5-minute) or ×2.0 (1-hour) of the input rate;
- cache reads cost ×0.1, or ×0.05 for Opus 5.5 and Sonnet 5.5 (Sonnet 5.5 from 2026-10-07;
  ×0.1 before) and ×0.025 for Fable / Mythos 5.1 and 5.2;
- Haiku 5.5 is priced by prompt length: a request whose prompt (input plus cache reads and
  writes) is over 100,000 tokens costs $0.50 / $2.50 instead of $0.10 / $0.50, for every
  token type;
- fast mode has its own rates on the models that offer it (Fable / Mythos 5.2, Opus 5.5 and
  Opus 5), applied only when the entry records `speed: "fast"`. Opus 4.8's fast mode ended
  on 2026-11-30, and its earlier fast entries keep the fast rate. Microsoft Foundry's
  fast-mode model ids (`claude-opus-5-5-fast`, `claude-fable-5-2-fast`,
  `claude-mythos-5-2-fast`) price at that model's fast rate even when the entry records no
  speed;
- US-only inference (`inference_geo: "us"`) costs ×1.1;
- Amazon Bedrock's regional endpoints (a `us.`, `eu.`, `apac.`, `jp.` or `au.` model id) cost
  ×1.1 on Claude 4.5 and later. `global.` ids, AWS GovCloud (`us-gov.`) and ids with no prefix
  price at list. Claude Code usually logs Bedrock's plain model name, so the prefix, and this
  premium, are often missing from the log. Google Cloud's multi-region and regional endpoints
  carry the same premium, but a Vertex id doesn't say which endpoint it used, so those price
  at list;
- web searches are $10 per 1,000.

Dated ids and Bedrock / Vertex ids price as their base model (plus the regional premium above).

**Refusal fallback:** when a model declines a request and another model answers it
(Claude Code ≥ 2.1.285 lets the API do that), the turn is billed and listed under the
model that **answered**, read from the transcript's `usage.iterations`. A model that
declined partway through its answer is billed too, at its own rates and under its own name.
A decline before any output is billed only in some refusal categories, and the transcript
doesn't record the category, so those declines aren't counted.

**OpenAI (Codex):** list prices including the cached-input discount, the 30-minute cache-write rate
where OpenAI publishes one (a rollout doesn't say when a 12-hour write was used), the >272K-token long-context tier on the models that have one, and **Fast mode** with each
model's published multiplier. **Ultrafast** (`service_tier: "ultrafast"`) costs 6× the
standard rates on GPT-6 Astra and GPT-6.1 Sol, and 3× on GPT-6.2 Astra and Sol through
February 28, 2027 (6× from March 1, Pacific time, priced by each turn's own date). It counts
as fast-mode spend. The Codex TUI selects Fast for GPT-6 Sol and Luna by default; GPT-6.2 Sol
(the default model since Codex 0.171.0) and the other GPT-6.x models start on Standard.
Codex records the tier the session asked for and drops it on a model that doesn't offer
it, so Nightglass prices and counts Fast and Ultrafast only on models with a published
multiplier. Fast mode is priced only where the rollout records the tier, and Codex doesn't
record it for a brand-new session until it's resumed, compacted or its settings change.
Until then, those turns price at standard: Nightglass can under-count, but it doesn't guess
a tier the session never selected. Auto-review requests carry no tier (Codex 0.151 or
later) and price at standard. Web searches on OpenAI models add $10 per 1,000 searches,
OpenAI's price for its web search tool; the search results themselves are already in the
turn's tokens. A DeepSeek model's searches follow DeepSeek's fee (below).

**Google Gemini:** Gemini API list prices at the rate in force on the entry's own date.
Cached input bills at each model's published rate: 5% of the input rate on Gemini 4, 10%
elsewhere. A Gemini 3.1 Pro request whose prompt is over 200,000 tokens is billed at its
long-context rate for every token type. When Google answers an old model id with a newer
model and says it bills at the newer model's rates, the old id prices as that model from
that day (Gemini 2.5 Pro as 3.8 Flash since 2026-12-01); where Google doesn't say, the old
price stays. Gemma 4 on the Gemini API is free. From 12 January 2027 Google charges 1.25×
the input rate for Gemini 4 cache writes. Neither the Gemini CLI nor Antigravity records
how many tokens were written, so Nightglass prices them as plain input, and Gemini 4 spend
can read slightly low.

**DeepSeek** (through Claude Code's `ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic`,
or as a Codex model provider): DeepSeek's list prices, with cache hits at their own rate and
no cache-write charge. DeepSeek bills **half price off-peak**: peak is 01:00–04:00 and
06:00–10:00 UTC, Monday to Friday, except Chinese public holidays. Nightglass applies that per
entry, from the entry's own timestamp. The holiday list covers 2026 and 2027; a year that isn't
listed yet prices its holidays at peak. A web search Claude Code or Codex runs on DeepSeek costs
nothing per call, except from 31 October 2026 16:00 UTC to 18 November 2026 04:00 UTC, when
DeepSeek charged $0.75 per 1,000. Searches in that window carry the fee, and off-peak does not
halve it.

**Z.ai GLM** (through Claude Code's `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic`): Z.ai's
list prices, with cache hits at Z.ai's own cached-input price (about 0.14–0.20× of the input rate)
and no cache-write charge (cache writes bill as plain input).

**Kimi** (through Claude Code's `ANTHROPIC_BASE_URL=https://api.moonshot.ai/anthropic`): Kimi's list
prices for K3, K3.1 Pro and K3.1 Pro Highspeed (plus K2.6 and K2.7 Code for older sessions), with
cache hits at Kimi's cached-input price. K3 and K3.1 cache writes are priced by lifetime: a
5-minute write costs the input rate and a 1-hour write twice it.

**Unknown models** fall back to a default price and are logged once in the server log. An
unpriced point release (for example a new `claude-sonnet-5-6` or `glm-5.5`) borrows its parent's
rate and is logged too, so a gap is never silent.

**Price changes** reach every day that's still in your logs, and the archive heals on
its next seal. A day whose logs have already been pruned keeps the cost it was archived with.

### Prompt cache and fast mode

The **Spend** section's strip shows:

- **Prompt cache:** what cache reads saved you against paying the full input rate, *net*
  of what cache writes cost above plain input. Caching isn't free, so a write-heavy
  window can be genuinely negative, and it's shown that way.
- **Fast mode:** what fast mode cost above standard rates. A fast entry on a model with
  no fast price contributes nothing. On a Claude subscription, fast mode is paid from usage
  credits, not the plan; the plan card shows how much of your spend it was.

## Costs are estimates, not a bill

Costs are computed at each provider's API list prices (Anthropic, OpenAI, Google, Z.ai,
Moonshot (Kimi), DeepSeek).
On a Pro / Max / Ultra or ChatGPT subscription they express your **relative** usage (which
sessions, models and time windows are heavy), not an amount you'll be charged.

- Cline and Roo report their own recorded cost, which Nightglass uses as-is.
- Continue's token counts are its own local estimates (badged `est`).
- Custom sources are $0 unless their records carry a cost.
- In another [display currency](configuration.md#display-currency), amounts are these US
  dollar list prices converted at the ECB's daily rate (or your fixed rate), not what a
  provider would bill you in that currency.

Check current list prices with each provider (for Claude,
[docs.claude.com](https://docs.claude.com)) before relying on absolute figures.

## Reasoning effort

Nightglass shows which sessions ran at which reasoning effort (`low` → `max`, Codex's
`ultra`, plus ultracode) and when fast mode was used, with **zero setup**:

- Claude Code ≥ 2.1.212 records the effort level on every assistant message, and
  Nightglass reads it directly.
- For older sessions, Nightglass reads the `/effort` commands you typed (including the
  interactive picker's confirmation) straight from the transcripts, **retroactively**.
- `/effort ultracode`, or typing `ultracode` in a prompt, flags the session ULTRA
  (ultracode is never recorded as data). Since Claude Code 2.1.284 Ultracode is its own
  toggle: `/effort ultracode off` turns it off, and changing the level leaves it on.
  Older transcripts keep their old meaning, where another level ended it. A session that
  **starts** with `"ultracode": true` in a Claude Code settings file is flagged too when the
  optional hook below is installed; `--effort ultracode` leaves no trace Nightglass can read.
- Codex effort comes from each turn's context in the rollout, including its `ultra` level
  (above `max`), which keeps its own name and is never shown as ultracode.
- A session that never set a level shows no chip. Nightglass won't guess, and `auto` /
  `default` never become chips.

The levels feed the **By effort** breakdown and the effort mix in **By model**.

**Optional hook:** for Claude Code before 2.1.212 (whose transcripts carry no level) and for
sessions that start with ultracode on from the `ultracode` settings key,
`nightglass --effort-setup` prints a hook snippet to paste into `~/.claude/settings.json`
(Nightglass never edits `~/.claude` itself). New sessions then log the level Claude Code
hands its hooks to `~/.burnglass/modes.jsonl`; `auto` or `unset` log nothing.

## Live state

The Live panel (and the Discord presence) shows what Claude or Codex is doing right now:
*working*, *thinking*, *waiting on you* or *idle*, with the model, effort and session
count. For Claude, Nightglass reads Claude Code's own live-session files
(`~/.claude/sessions/`, read-only) together with the transcript, and falls back to the
transcript alone on older builds. For Codex it reads the rollout: an open Plan-mode
question shows *waiting on you*; approval prompts aren't logged by Codex, so they show as
working. An archived thread is never shown as live.

## 5-hour blocks

With [account meters](limits-and-budgets.md#account-meters) on, the 5-hour block uses
Anthropic's official window (marked *official*). Otherwise Nightglass reconstructs it
from this machine's logs: the first message after a gap of 5 hours or more (or past the
previous window's end) opens a block, floored to the hour. A verified Ultra account has no
5-hour window: with account meters on, the tile says *No limit* and the status line drops
`5h`.

> [!WARNING]
> **A reconstructed countdown can differ from Claude's.** The *real* window is opened by
> your first message on **any** surface: claude.ai in the browser, mobile, or another
> computer. Those messages aren't in this machine's logs. If they anchored the real
> window earlier, the actual reset happens **earlier** than Nightglass shows. Treat a
> reconstructed countdown as an upper bound, or turn on account meters for the true one.

## History

Each fully past day's totals (cost, tokens and messages per source and model) are sealed
to `~/.burnglass/history/`, one small JSON file per month, and merged back in, so long
windows and all-time totals survive log pruning. A live day always wins over its
archived copy, so nothing is counted twice. History is on by default;
`{"history": false}` turns it off.

With two or more Claude accounts seen, each Claude Code cell also keeps its split by
account (`acct`), so **By account** survives pruning too. A version older than 2.7 that
re-seals a day still in the logs may drop that split for the day; the next 2.7 seal puts
it back while the logs still hold the day.

The archive keeps only day, source and model totals. By effort, By project, the heatmap,
the cache savings and the fast-mode figures are computed from entries still in your logs.
The cards' ⓘ tooltips say so, and the cache and fast-mode figures state their coverage
when it's well below the period total.

## Several Claude accounts

Claude Code keeps one login per config folder. When you switch accounts with `/logout`
and `/login`, Nightglass notices it (read-only) from the account block in Claude Code's
`.claude.json` together with a change of `.credentials.json`, and records the time in
`~/.burnglass/accounts.json`. Claude Code entries are then given to the account that was
signed in at their timestamp. Claude Code doesn't write the account into each transcript
line in a form that tells two personal accounts apart reliably (its per-session
organization record copies the same shared, last-writer-wins cache), so the time is the
evidence. See [Limits → Two or more Claude accounts](limits-and-budgets.md#two-or-more-claude-accounts)
for what that means in practice.

## What Nightglass can and can't see

- Nightglass reads the logs on **this machine only**. Usage from other computers,
  claude.ai in the browser or the mobile apps won't appear in spend. Only the opt-in
  account meters cover them, and only as percentages.
- **Claude Code prunes old transcripts** (after about 30 days by default, via
  `cleanupPeriodDays`). Nightglass archives each past day's totals before they're pruned,
  so long windows and all-time totals stay intact from your first Nightglass run on (the
  spend chart and by-model / by-source; per-session detail stays recent-only). To keep
  older raw logs, raise the retention in `~/.claude/settings.json`:

  ```json
  { "cleanupPeriodDays": 3650 }
  ```

  Since Claude Code v2.1.248, a session you started or last continued in **Claude Desktop
  or Cowork** keeps its transcript at any age. The exceptions include setting
  `desktopSessionCleanupPeriodDays`, your organization's managed settings setting
  `cleanupPeriodDays`, and the HIPAA configuration. Those sessions stay fully live in
  Nightglass (By effort, By project, heatmap, cache and fast-mode figures), while CLI
  sessions from the same days are shown from the archive.

- *Last 30 days* is a **rolling window**. Use the calendar months in the period list for
  fixed month totals.
- **Recent sessions** shows whole-session totals, so summing that column won't match a
  period total when sessions straddle the window edge.
- Account meters are percentages only: Anthropic exposes no token counts for individual
  accounts. Codex's account endpoint does expose real token counts.

## Anthropic API usage

API calls you make with your own Anthropic API keys leave no local log, so Nightglass reads
them from your Console **organization's** usage and cost reports (opt-in, with an Admin API
key you paste; see [Privacy & security](privacy-security.md#keys-you-paste-meshy-anthropic-admin-api)).
An Admin key needs an organization: an individual Console account has to set one up first.
They become the source *Anthropic API* in the totals, charts, By source, exports and history.

- **Billed figures** come from the cost report (the dollars Anthropic bills, after any
  discounts) and arrive **4–24 hours late**; the usage report adds token and request counts.
- **The hours after that** come from the hourly usage report and are priced at **list
  price**, marked *est*. Each hour is replaced by its billed figure once Anthropic covers
  it, never counted twice. Estimates count no requests.
- **No double counting with Claude Code.** Claude Code usage on the organization is
  already counted from this PC's logs, so billed rows Anthropic labels as Claude Code (or
  Cowork) are left out, and so are billed rows Anthropic can't attribute to a product. The
  hourly report has no product, so an estimated hour counts only for a key whose billed
  history shows API use and neither Claude Code nor usage Anthropic couldn't attribute;
  other estimated hours (keys Claude Code used, keyless use, keys not billed yet) wait for
  the billed figure. The dashboard says how much was left out. `anthropicApiIncludeClaudeCode:
  true` turns this off for an organization whose Claude Code usage never runs on this PC.
  Claude Security's own work (`cc_security_autopatch`) is in no local log, so it counts.
- **Other local agents.** Cline, Roo Code, Continue and custom sources already count their
  own calls, so a key they use is counted twice unless you list its id in
  `anthropicApiExcludeKeys` (left out, billed and estimated, and reported).
- Estimates are at list price: Batch at half, Priority Tier at no token cost (its capacity
  is committed spend, billed apart), Flex at full list price. Hours the estimates can't
  reach (they go back a week) while the billed figures lag are shown as a gap.
- It covers the last 90 days, refreshes the billed figures about hourly and the estimates
  every 15 minutes, backs off on 429 and on errors (keeping the last numbers and every
  fully read month) and won't retry a rejected key on its own until you change it (or turn
  the source off and on). Only the running dashboard server asks; `--summary` only reads
  what it stored.
- It isn't part of **plan value** (an API bill isn't paid by a subscription), the 5-hour
  block, account meters, sessions, the heatmap, the effort / project breakdowns or the
  cache and fast-mode figures — the reports carry no session, project or effort.
- The archive seals an API day only once billed figures cover all of it. For a day the
  stored billed rows cover completely, those rows decide the day — a revised figure, the
  Claude Code switch or a changed excluded key replace what was sealed before. Turning the
  source off, or a new key, deletes only the stored hourly rows: days already sealed stay
  in your totals, like every other source's.

## Meshy credits

[Meshy](https://www.meshy.ai) has no local log, so Nightglass reads it over the network with
a key **you** provide (opt-in; see
[Privacy & security](privacy-security.md#keys-you-paste-meshy-anthropic-admin-api)).

- Credits stay credits. There's no published credit-to-dollar rate, so they never enter
  your spend, budget or plan value.
- Nightglass refreshes at most every 15 minutes and keeps task history in
  `~/.burnglass/meshy.json` (credits and task types, never your prompts), so the all-time
  total never shrinks as old tasks age out.
- A rejected key isn't retried until you change it, and 429 / 5xx responses back off while
  the last good numbers stay on screen.
- Meshy documents only its text-to-3D list endpoint, so the card says which task types it
  could actually count.
