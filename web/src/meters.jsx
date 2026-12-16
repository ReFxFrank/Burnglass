// =============================================================================
// meters.jsx — account usage-limit instruments. Observatory system: every
// colour is a token, nothing loops.
//
//   <AccountLimits meters codexMeters codexUsage thresholds onRecheck viewOnly />
//     the Live panel's "Account limits" card (sections/Live.jsx, styles in
//     sections/Live.css under .sec-live): per provider (Claude, then Codex) a
//     sub-head with its freshness, one MeterRow per bucket, the Claude login /
//     loading / stale states, the Codex blocked reason and account-tokens
//     block. Laid out for a ~300 px column; the inline (<1280 px) Live panel
//     gives it a wider grid cell. View-only (a paired phone: `viewOnly`, or no
//     onRecheck) drops every control and every "do this here" instruction —
//     settings live on the PC.
//   <MeterRow b provider thresholds />    one bucket as a column row (Live)
//   <MeterCell b provider thresholds />   one bucket as a grid cell (accounts.jsx
//                                         ClaudeAccounts; styled by Limits.css)
//   <Countdown ts />                      "resets in 2h 12m" + "Fri 09:07"
//
// Colour thresholds are the configured ALERT thresholds (payload
// .alertThresholds, default 80/95) via lib.meterTone — never the old 60/85 —
// so bars, the alert strip and desktop notifications always agree.
// =============================================================================
import { useState } from 'react';
import { Icon } from './icons.jsx';
import { FamilyMark } from './logos.jsx';
import { Badge, Btn, InfoTip, MeterBar, Panel, cx } from './ui.jsx';
import { BRAND, ago, clockTime, dur, formatReset, localDateStr, meterTone, num, shortDate, staleNote, tokens, useTick } from './lib.js';

const HOUR = 3600e3;

// ---- names ------------------------------------------------------------------
// Short cell names; the full provider-prefixed server label stays in the
// cell's title and the meter's aria-label.
const METER_NAMES = {
  five_hour: '5-hour session',
  seven_day: 'Weekly · all models',
};
// Codex buckets are named by the window's LENGTH, never by the slot key: the
// primary slot can hold the weekly window (an older server sends no
// windowMinutes — then its label, which it already derived from the length).
function codexWindowName(b) {
  const m = b && typeof b.windowMinutes === 'number' ? b.windowMinutes : null;
  const lbl = b && typeof b.label === 'string' ? b.label : '';
  if (m != null ? m > 0 && m <= 360 : /5h/.test(lbl)) return 'Codex · 5-hour';
  if (m != null ? m >= 8000 && m <= 12000 : /weekly/i.test(lbl)) return 'Codex · weekly';
  return null;
}
export function meterName(b, provider) {
  // Own keys only: METER_NAMES['__proto__'] is Object.prototype — an object
  // as a React child blanks the whole page (React error #31).
  if (b && typeof b.key === 'string' && Object.prototype.hasOwnProperty.call(METER_NAMES, b.key)) return METER_NAMES[b.key];
  if (provider === 'codex') { const n = codexWindowName(b); if (n) return n; }
  const raw = b ? (typeof b.label === 'string' && b.label ? b.label : b.key) : '';
  let s = String(raw || '').replace(/^(Claude|Codex)\s*·\s*/i, '').trim();
  s = s.replace(/^weekly\b/, 'Weekly');
  s = s.charAt(0).toUpperCase() + s.slice(1);
  return provider === 'codex' ? 'Codex · ' + s : s;
}

// ---- countdown ------------------------------------------------------------------
// "resets in 2h 12m" · "Fri 09:07". Ticks every 30 s, or every second in the
// last hour (lib.dur shows seconds there), so it stays honest between polls.
export function Countdown({ ts, prefix = 'resets in' }) {
  const left = ts - Date.now();
  useTick(left > 0 && left < HOUR ? 1000 : 30000);
  if (ts == null || !isFinite(ts)) return null;
  if (left <= 0) return <span>resetting…</span>;
  return (
    <>
      <span>{prefix} <b>{dur(left)}</b></span>
      <span>{formatReset(ts)}</span>
    </>
  );
}

// ---- one bucket -------------------------------------------------------------------
// Shared reading of a bucket for MeterCell (grid) and MeterRow (column):
// % used, tone, the projected % at reset, and the tag under the number
// (→ N% at reset; for Codex without a projection: snapshot / account).
function meterView(b, provider, thresholds, cls) {
  const stale = !!b.stale;
  const pct = isFinite(b.pct) ? Number(b.pct) : 0;
  const tone = stale ? '' : meterTone(pct, thresholds);
  const projUsed = !stale && b.projLeftAtReset != null && isFinite(b.projLeftAtReset)
    ? Math.round(Math.max(0, Math.min(100, 100 - b.projLeftAtReset)))
    : null;
  const name = meterName(b, provider);
  let proj = null;
  if (projUsed != null) {
    proj = (
      <span className={cx(cls, meterTone(projUsed, thresholds))} title="Straight-line projection of % used at the reset, from the recent trend">
        → {projUsed}% at reset
      </span>
    );
  } else if (provider === 'codex' && !stale) {
    proj = b.source === 'account'
      ? <span className={cls} title="Read from your ChatGPT account (chatgpt.com) — the same reading as Codex’s own /status">account</span>
      : <span className={cls} title="Codex meters come from the snapshot your last local Codex turn wrote">snapshot</span>;
  }
  const label = `${typeof b.label === 'string' && b.label ? b.label : name}: ${Math.round(pct)}% used${projUsed != null ? `, about ${projUsed}% at reset` : ''}`;
  return { stale, pct, tone, projUsed, name, proj, label };
}

// "Resets in 2h 14m" within a day, else "Resets Thu 09:00" — the other form in
// the title. Ticks every 30 s, every second in the last hour.
function RowReset({ ts }) {
  const left = ts - Date.now();
  useTick(left > 0 && left < HOUR ? 1000 : 30000);
  if (ts == null || !isFinite(ts)) return null;
  if (left <= 0) return <span>resetting…</span>;
  return left < 24 * HOUR
    ? <span title={'Resets ' + formatReset(ts)}>Resets in <b>{dur(left)}</b></span>
    : <span title={'Resets in ' + dur(left)}>Resets <b>{formatReset(ts)}</b></span>;
}

// One bucket as a row of the Live column: name + % used, segmented bar,
// projection / Codex tag left, reset right. `short` drops the "Codex · "
// prefix (the row sits under a Codex sub-head; the full server label stays
// in the title and the meter's accessible name).
export function MeterRow({ b, provider, thresholds, staleText, short }) {
  const v = meterView(b, provider, thresholds, 'mr-proj');
  const name = short ? v.name.replace(/^Codex · /, '').replace(/^./, (c) => c.toUpperCase()) : v.name;
  return (
    <div className={cx('mr', v.tone, v.stale && 'stale')}>
      <div className="mr-top" title={typeof b.label === 'string' ? b.label : undefined}>
        <span className="mr-nm">{name}</span>
        <span className="mr-pct">{Math.round(v.pct)}<small>%</small></span>
      </div>
      <MeterBar pct={v.pct} proj={v.projUsed} thresholds={thresholds} tone={v.stale ? '' : undefined} stale={v.stale} label={v.label} />
      <div className="mr-foot">
        {v.stale ? <span className="mr-stale">{staleText || staleNote(provider)}</span> : <>{v.proj || <span />}{b.resetsAt ? <RowReset ts={b.resetsAt} /> : null}</>}
      </div>
    </div>
  );
}

export function MeterCell({ b, provider, thresholds, staleText }) {
  const { stale, pct, tone, projUsed, name, proj } = meterView(b, provider, thresholds, 'mc-proj');
  return (
    <div className={cx('mc', tone, stale && 'stale')}>
      <div className="mc-top" title={typeof b.label === 'string' ? b.label : undefined}>
        <FamilyMark family={provider === 'codex' ? 'openai' : 'claude'} size={14} title="" />
        <span className="nm">{name}</span>
      </div>
      <div className="mc-val">
        <span className="mc-pct">{Math.round(pct)}<small>%</small></span>
        {proj}
      </div>
      <MeterBar
        pct={pct}
        proj={projUsed}
        thresholds={thresholds}
        tone={stale ? '' : undefined}
        stale={stale}
        label={`${typeof b.label === 'string' && b.label ? b.label : name}: ${Math.round(pct)}% used${projUsed != null ? `, about ${projUsed}% at reset` : ''}`}
      />
      <div className="mc-foot">
        {stale
          ? <span>{staleText || staleNote(provider)}</span>
          : b.resetsAt ? <Countdown ts={b.resetsAt} /> : null}
      </div>
    </div>
  );
}

// ---- Claude login states ------------------------------------------------------------
// no-login / expired-without-bars: the app only ever READS the token, so the
// fix is always "sign in to Claude Code", then Recheck (POST /api/meters/recheck).
// The opt-in login renewal (payload meters.renew, 3.0.1) under an expired
// login: what it is doing, or — on the PC, while it is off — where to turn
// it on. Nothing on a view-only device beyond the status.
export function RenewLine({ renew, ro }) {
  if (!renew || renew.supported === false) return null;
  if (!renew.enabled) {
    return ro ? null : (
      <p className="hint ls-renew">Turn on <b>Keep the Claude login fresh</b> in System → Integrations and {BRAND} asks Claude Code to renew it for you.</p>
    );
  }
  if (renew.status === 'running') return <p className="hint ls-renew">Asking Claude Code to renew its login…</p>;
  if ((renew.status === 'failed' || renew.status === 'unavailable') && renew.error) {
    return <p className="hint ls-renew" role="status">Keep the Claude login fresh: {renew.error}{/[.!?)]$/.test(renew.error) ? '' : '.'}</p>;
  }
  return null;
}

export function ConnectClaude({ expired, checking, onRecheck, err, renew, ro }) {
  return (
    <div className="lim-state">
      <FamilyMark family="claude" size={16} title="" />
      <div className="ls-body">
        <b className="ls-t">{expired ? 'Reconnect Claude to refresh official limits' : 'Connect Claude to see official limits'}</b>
        <p className="hint">
          {expired
            ? <>Your saved Claude Code login looks stale. Start any Claude Code session (desktop, IDE or <code>claude</code> in a terminal) to refresh it; {BRAND} checks again by itself once it changes and doesn’t keep asking meanwhile. </>
            : <>No Claude Code login found. Sign in to Claude Code — desktop, IDE or <code>claude</code> in a terminal. </>}
          {BRAND} only reads the saved login; it never writes credentials.
        </p>
        {expired ? <RenewLine renew={renew} ro={ro || !onRecheck} /> : null}
        {onRecheck ? (
          <div className="ls-act">
            <Btn size="sm" icon="refresh" onClick={onRecheck} disabled={checking} aria-busy={checking || undefined}>
              {checking ? 'Checking…' : 'Recheck now'}
            </Btn>
            {err ? <span className="hint ls-err" role="alert">Recheck failed: {err}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function StateLine({ icon, tone, children }) {
  return (
    <div className={cx('lim-state', 'line', tone)}>
      {icon === 'claude' ? <FamilyMark family="claude" size={16} title="" /> : <Icon name={icon || 'info'} size={14} />}
      <div className="ls-body hint">{children}</div>
    </div>
  );
}

// ---- Codex account tokens ----------------------------------------------------------
// REAL account-wide counts from chatgpt.com (opt-in). Stats row + a 30-bar
// spark; hovering/tapping a bar reads it out in the caption.
function CodexBars({ buckets }) {
  const [hi, setHi] = useState(null);
  const n = buckets.length;
  const max = Math.max(1, ...buckets.map((b) => b.tokens || 0));
  const last = buckets[n - 1];
  const lastIsToday = last && last.date === localDateStr();
  const peak = buckets.reduce((a, b) => ((b.tokens || 0) > (a.tokens || 0) ? b : a), buckets[0]);
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width) return null;
    return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n)));
  };
  const cur = hi != null ? buckets[hi] : null;
  return (
    <div className="cx-spark">
      <div
        className="cx-bars"
        role="img"
        aria-label={`Codex tokens per day, ${shortDate(buckets[0].date)} to ${lastIsToday ? 'today' : shortDate(last.date)}; peak ${tokens(peak.tokens)} on ${shortDate(peak.date)}`}
        onPointerMove={(e) => setHi(at(e))}
        onPointerDown={(e) => setHi(at(e))}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHi(null); }}
      >
        {buckets.map((b, i) => (
          <i
            key={b.date}
            className={cx(i === n - 1 && lastIsToday && 'today', i === hi && 'on')}
            style={{ height: Math.max(2, ((b.tokens || 0) / max) * 100).toFixed(1) + '%' }}
          />
        ))}
      </div>
      <div className="cx-cap">
        <span>{shortDate(buckets[0].date)}</span>
        <span className="cx-read" aria-live="polite">{cur ? <><b>{tokens(cur.tokens)}</b> · {shortDate(cur.date)}</> : 'tokens / day'}</span>
        <span>{lastIsToday ? 'Today' : shortDate(last.date)}</span>
      </div>
    </div>
  );
}

export function CodexTokens({ cxu, hasCodexRows }) {
  if (!cxu) return null;
  const s = cxu.stats;
  if (!s) {
    if (cxu.status === 'expired' && hasCodexRows && cxu.error) {
      return <StateLine icon="alert" tone="warn">Codex account tokens: {cxu.error}</StateLine>;
    }
    return null; // loading / no-login / nothing yet — stay quiet
  }
  const stale = cxu.status !== 'ok' && cxu.lastGoodAt;
  const days = (v) => num(v) + (v === 1 ? ' day' : ' days');
  const facts = [
    ['Today', s.todayTokens, tokens],
    ['7 days', s.last7Tokens, tokens],
    ['30 days', s.last30Tokens, tokens],
    ['Lifetime', s.lifetimeTokens, tokens],
    ['Peak day', s.peakDailyTokens, tokens],
    ['Streak', s.currentStreakDays, days],
    ['Best streak', s.longestStreakDays, days],
    ['Threads', s.totalThreads, num],
  ].filter(([, v]) => v != null && isFinite(v));
  const buckets = Array.isArray(s.buckets) ? s.buckets.filter((b) => b && b.date) : [];
  return (
    <div className={cx('cx', buckets.length < 2 && 'solo')}>
      <div className="cx-l">
        <div className="cx-h">
          <FamilyMark family="openai" size={14} title="" />
          <span>Codex account tokens</span>
          <Badge>All devices</Badge>
          <InfoTip text="Real token counts from your ChatGPT account (chatgpt.com) — the same numbers as Codex’s own usage chart, across every device. Anthropic’s API reports percentages only, so Claude has no equivalent." />
          {stale ? <span className="cx-stale">showing numbers from {ago(cxu.lastGoodAt)}</span> : null}
          {!stale && typeof s.statsAsOf === 'string' ? <span className="cx-stale">as of {shortDate(s.statsAsOf)}</span> : null}
        </div>
        <dl className="cx-stats">
          {facts.map(([k, v, f]) => <div key={k}><dt>{k}</dt><dd>{f(v)}</dd></div>)}
        </dl>
        {/* Codex's own wording; the server never passes the error text on. */}
        {s.partial ? <p className="hint">Some Codex statistics are unavailable.</p> : null}
      </div>
      {buckets.length > 1 ? <CodexBars buckets={buckets} /> : null}
    </div>
  );
}

// ---- the panel -------------------------------------------------------------------------
const LIMITS_INFO = 'Official 5-hour and weekly utilisation, not estimates. Claude (opt-in): Anthropic’s own account meter — unified across claude.ai, Claude Duet, cloud sessions and every device — read from api.anthropic.com with your existing Claude Code login, read-only. A verified Ultra account has no 5-hour limit, only the weekly ones. Claude Duet runs in Anthropic’s cloud: what you ask it uses these 5-hour and weekly limits, and its background work (the morning brief and check-ins) uses the weekly limit only, so its usage shows up here — and as its own row if Anthropic reports a Duet allowance — but never in the dollar estimates, which come from local logs. Usage credits (pay-as-you-go spend, which also pays for Claude fast mode) are not a limit and get no row. Codex: the newest reading of each window your local Codex rollouts recorded — nothing leaves your machine, but it is only as fresh as your last Codex turn — or, with account meters on, the account-wide reading from chatgpt.com (the same one as Codex’s /status) whenever that is fresher.';

// Codex plan / credits / blocked reason (codexMeters extras, additive).
const CODEX_PLANS = { plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu', free: 'Free', go: 'Go' };
function codexPlanLabel(pt) {
  if (typeof pt !== 'string' || !pt) return null;
  return Object.prototype.hasOwnProperty.call(CODEX_PLANS, pt) ? CODEX_PLANS[pt] : pt.replace(/_/g, ' ');
}
// Mirrors Codex /status's Credits row. Credits are their own unit — never money.
function codexCreditsText(c) {
  if (!c || typeof c !== 'object') return null;
  if (c.unlimited) return 'unlimited credits';
  if (!c.hasCredits) return null;
  const n = c.balance != null ? Number(c.balance) : NaN;
  return isFinite(n) && n > 0 ? `${num(Math.round(n))} credits` : 'credits available';
}
// Codex's own copy for why requests are blocked.
const CODEX_REACHED = {
  workspace_owner_credits_depleted: 'Codex: your workspace is out of credits. Add credits to continue.',
  workspace_member_credits_depleted: 'Codex: your workspace is out of credits. Ask your workspace owner to refill.',
  workspace_owner_usage_limit_reached: 'Codex: you hit the spend cap set in your workspace.',
  workspace_member_usage_limit_reached: 'Codex: you hit the spend cap set by your workspace owner.',
  rate_limit_reached: 'Codex: usage limit reached',
};

// ---- why rate-limited: the usage-check journal + other pollers --------------------
// payload.meters.checks (every check Nightglass made: result, the wait Anthropic
// asked for, what triggered it), .observed (Claude Code status-line readings in
// use) and .hints (a non-Nightglass status line / an OpenUsage tray, after a 429).
const CHECK_WORD = { ok: 'OK', limited: 'rate-limited', login: 'login rejected', error: 'failed' };
const TRIGGER_WORD = { dashboard: 'dashboard open', background: 'background', recheck: 'Recheck', enable: 'turned on', renew: 'login renewal' };
const mins = (ms) => Math.round(ms / 60000);
// The status-line windows to name: the FRESH ones (observed.freshKeys, additive;
// observed.keys from an older server) — an account with no 5-hour limit (a
// verified Ultra plan) only ever gets the weekly one. Without readings: what
// the account has (meters.noFiveHour).
export function liveWindows(obs, noFiveHour) {
  const k = obs ? (Array.isArray(obs.freshKeys) ? obs.freshKeys : Array.isArray(obs.keys) ? obs.keys : null) : null;
  const five = k ? k.includes('five_hour') : !noFiveHour;
  const week = k ? k.includes('seven_day') : true;
  if (five && week) return { label: '5-hour + weekly', phrase: 'the 5-hour and weekly meters', plural: true };
  if (five) return { label: '5-hour', phrase: 'the 5-hour meter', plural: false };
  return { label: 'Weekly', phrase: 'the weekly meter', plural: false };
}
export function MeterChecks({ meters, statuslineCmd, hasStatusline, viewOnly }) {
  const [open, setOpen] = useState(false);
  const c = meters && meters.checks;
  if (!c) return null;
  const obs = meters.observed;
  const hints = meters.hints;
  const cad = c.cadenceMs || {};
  const live = liveWindows(obs && obs.fresh ? obs : null, meters.noFiveHour);
  const Live = live.phrase.charAt(0).toUpperCase() + live.phrase.slice(1);
  // Not fresh, yet ONE window's reading is (observed.freshKeys): the 5-hour one
  // drops out once it resets until the session's next reply, and an account
  // with no 5-hour limit sends none before a usage check has confirmed that.
  const part = obs && !obs.fresh && Array.isArray(obs.freshKeys) && obs.freshKeys.length
    ? liveWindows(obs, meters.noFiveHour) : null;
  const partWeekly = !!part && part.label === 'Weekly';
  // No status-line reading has arrived at all: a common reason is that the
  // sessions run in the Claude desktop app, which never runs a status line.
  const noTerminal = !obs
    ? <> Claude Code sends these readings to status lines only in terminal sessions — the Claude desktop app’s Code tab doesn’t run status lines.</>
    : null;
  return (
    <div className="lim-why">
      <Btn size="sm" variant="ghost" iconRight={open ? 'up' : 'down'} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide details' : 'Why?'}
      </Btn>
      {open ? (
        <div className="lw-body">
          <p>
            {BRAND} asked <b>{c.lastHour.total}</b> {c.lastHour.total === 1 ? 'time' : 'times'} in the last hour
            {c.lastHour.limited ? <> ({c.lastHour.limited} rate-limited)</> : null} and <b>{c.day.total}</b> in the last 24 hours
            {c.trackedSince && Date.now() - c.trackedSince < 24 * 3600 * 1000 ? <> (counted since it started {ago(c.trackedSince)})</> : null}.
            It checks at most every {mins(cad.dashboard || 120000)} min while this page is open and every {mins(cad.background || 900000)} min
            otherwise{obs && obs.fresh ? <>, and every {mins(cad.withStatusLine || 900000)} min while Claude Code’s status line keeps {live.phrase} current</> : null}.
            Anthropic counts every app signed in to your Claude account against the same limit, Claude Code itself included.
          </p>
          {hints && hints.otherApps && hints.otherApps.includes('OpenUsage') ? (
            <p className="lw-hint"><Icon name="alert" size={14} /><span><b>OpenUsage is running.</b> It checks the same endpoint on its own. {BRAND} Strip replaces it; quit it and remove it from startup if you no longer use it.</span></p>
          ) : null}
          {hints && hints.statusLine ? (
            <p className="lw-hint"><Icon name="alert" size={14} /><span>Your Claude Code status line runs <b>{hints.statusLine}</b>. Status-line tools often check the same endpoint every time Claude Code redraws.</span></p>
          ) : null}
          {/* Claude Code passes rate_limits to its status line only on claude.ai Pro,
              Max and Ultra plans, only after a session's first API reply, and each
              window may be absent on its own (code.claude.com/docs/en/statusline). */}
          {obs && obs.fresh ? (
            <p>{Live} {live.plural ? 'stay' : 'stays'} current anyway: Claude Code hands its status line {live.plural ? 'those numbers' : 'that number'} with every reply, and {BRAND}’s status line passes {live.plural ? 'them' : 'it'} on.</p>
          ) : !hasStatusline && !viewOnly ? ( // a setup command to run: not on a view-only phone
            <p>Tip: on a Pro, Max or Ultra plan, make {BRAND} Claude Code’s status line and {live.phrase} {live.plural ? 'update' : 'updates'} from Claude Code itself, without asking Anthropic.{statuslineCmd ? <> Run <code>{statuslineCmd}</code> for the snippet.</> : null} Claude Code passes these readings to its status line only on claude.ai Pro, Max and Ultra plans, and only after a session’s first reply.{noTerminal}</p>
          ) : hasStatusline && part ? (
            <p>{BRAND} is Claude Code’s status line, but only {part.phrase} from it is current: no {partWeekly ? '5-hour' : 'weekly'} reading has come in the last 10 minutes. Claude Code leaves a window out once it resets, until the session’s next reply{partWeekly ? ', and an account with no 5-hour limit never sends one' : ''}, so the usage check keeps its normal pace.</p>
          ) : hasStatusline ? (
            <p>{BRAND} is Claude Code’s status line, but no reading has come from it in the last 10 minutes. Claude Code sends them only while a session is in use on a claude.ai Pro, Max or Ultra plan, after the session’s first reply; until then the meters rely on the usage check.{noTerminal}</p>
          ) : null}
          {c.recent && c.recent.length ? (
            <ul className="lw-list" aria-label="Recent usage checks">
              {c.recent.slice(0, 8).map((k) => (
                <li key={k.at}>
                  <span className="lw-t">{clockTime(k.at)}</span>
                  <span className={cx('lw-r', k.result === 'limited' && 'warn')}>{CHECK_WORD[k.result] || k.result}</span>
                  {k.retryAfterSec ? <span className="lw-x">asked to wait {k.retryAfterSec >= 120 ? mins(k.retryAfterSec * 1000) + ' min' : k.retryAfterSec + ' s'}</span> : null}
                  <span className="lw-x">{TRIGGER_WORD[k.trigger] || k.trigger}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// A provider block's head inside the card: mark + caps name, its freshness on
// the right, and an optional facts line under it (account, live readings,
// plan / credits) — what the old panel header's ctx carried.
function GroupHead({ family, name, meta, facts }) {
  return (
    <div className="al-head">
      <div className="al-row">
        <FamilyMark family={family} size={14} title="" />
        <span className="al-name">{name}</span>
        {meta ? <span className="al-meta" title={meta}>{meta}</span> : null}
      </div>
      {facts && facts.length ? <p className="al-facts">{facts.join(' · ')}</p> : null}
    </div>
  );
}

export function AccountLimits({ id, meters, accountLabel, codexMeters, codexUsage, thresholds, onRecheck, className, statuslineCmd, hasStatusline, viewOnly }) {
  const ro = !!viewOnly || !onRecheck;
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState(null);
  async function recheck() {
    setChecking(true); setErr(null);
    try { await onRecheck(); } catch (e) { setErr(e && e.message ? e.message : String(e)); }
    setChecking(false);
  }

  const anth = meters && meters.enabled ? meters : null;
  const cxu = codexUsage && codexUsage.enabled ? codexUsage : null;
  const codexRows = codexMeters && Array.isArray(codexMeters.buckets) ? codexMeters.buckets : [];
  const claudeRows = anth && Array.isArray(anth.buckets) ? anth.buckets : [];
  const hasBars = claudeRows.length > 0;

  // What the Claude half shows: its rows, and/or one state block.
  let claudeState = null;
  let showClaude = false;
  let note = null;
  if (anth) {
    const st = anth.status;
    if (st === 'loading' || (checking && !hasBars)) {
      claudeState = <StateLine icon="claude">Fetching official usage from your Claude account…</StateLine>;
    } else if (st === 'no-login') {
      claudeState = <ConnectClaude checking={checking} onRecheck={ro ? null : recheck} err={err} />;
    } else if (st === 'expired' && !hasBars) {
      claudeState = <ConnectClaude expired checking={checking} onRecheck={ro ? null : recheck} err={err} renew={anth.renew} ro={ro} />;
    } else if (st === 'expired' || st === 'error' || st === 'rate-limited') {
      // A throttled or failed refresh is not data loss: keep the last good
      // numbers on screen with an honest note about their age.
      const lead = st === 'rate-limited'
        ? 'Rate-limited by Anthropic — retrying automatically'
        : (anth.error || 'Could not refresh Claude’s meters');
      const age = anth.lastGoodAt ? ` · showing last good values from ${ago(anth.lastGoodAt)}` : '';
      const text = st === 'rate-limited' && anth.error ? anth.error : lead;
      if (hasBars) {
        showClaude = true;
        note = (
          <div className={cx('lim-note', st !== 'rate-limited' && 'warn')}>
            <Icon name="alert" size={14} />
            <span className="ln-t">{text}{age}</span>
            {st === 'rate-limited' ? <MeterChecks meters={anth} statuslineCmd={statuslineCmd} hasStatusline={hasStatusline} viewOnly={ro} /> : null}
            {/* Same guard as ConnectClaude: no recheck from a view-only device. */}
            {st === 'expired' ? <RenewLine renew={anth.renew} ro={ro} /> : null}
            {st === 'expired' && !ro ? (
              <Btn size="sm" variant="ghost" icon="refresh" onClick={recheck} disabled={checking}>{checking ? 'Checking…' : 'Recheck'}</Btn>
            ) : null}
          </div>
        );
      } else {
        claudeState = (
          <>
            <StateLine icon="alert" tone={st === 'rate-limited' ? '' : 'warn'}>{text}</StateLine>
            {st === 'rate-limited' ? <div className="lim-note"><MeterChecks meters={anth} statuslineCmd={statuslineCmd} hasStatusline={hasStatusline} viewOnly={ro} /></div> : null}
          </>
        );
      }
    } else if (!hasBars) {
      claudeState = <StateLine icon="claude">No usage buckets reported for this Claude account.</StateLine>;
    } else {
      showClaude = true;
    }
  }
  const nCells = (showClaude ? claudeRows.length : 0) + codexRows.length;

  // Claude block head: how fresh, which account, what is live.
  let claudeMeta = null;
  const claudeFacts = [];
  if (showClaude) {
    const t = anth.status === 'ok' ? anth.fetchedAt : anth.lastGoodAt;
    if (t) claudeMeta = `${anth.status === 'ok' ? 'refreshed' : 'as of'} ${ago(t)}`;
    if (accountLabel) claudeFacts.push('Claude account: ' + accountLabel);
    if (anth.observed && anth.observed.fresh) claudeFacts.push(liveWindows(anth.observed, anth.noFiveHour).label + ' live from Claude Code');
    // A verified Ultra account: say why there is no 5-hour row.
    if (anth.noFiveHour) claudeFacts.push('no 5-hour limit on this account');
  }

  // The plan / credits / blocked reason can come without any window (a
  // spend-controlled account, an at-limit snapshot): gate on codexMeters.
  const cxm = codexMeters && typeof codexMeters === 'object' ? codexMeters : null;
  let codexMeta = null;
  let codexFacts = [];
  if (cxm && cxm.asOf) {
    codexMeta = `${cxm.source === 'account' ? 'account' : 'snapshot'} ${ago(cxm.asOf)}`;
    codexFacts = [codexPlanLabel(cxm.planType), codexCreditsText(cxm.credits)].filter(Boolean);
  }
  const cxReached = cxm && typeof cxm.reachedType === 'string'
    && Object.prototype.hasOwnProperty.call(CODEX_REACHED, cxm.reachedType) ? cxm.reachedType : null;
  // CodexTokens renders only with stats, or with the expired-login line.
  const cxTokens = !!(cxu && (cxu.stats || (cxu.status === 'expired' && codexRows.length > 0 && cxu.error)));
  const showCodex = codexRows.length > 0 || !!cxReached || !!codexMeta || cxTokens;

  const lo = thresholds[0];
  const hi = thresholds.length > 1 ? thresholds[thresholds.length - 1] : null;
  const legend = nCells ? (
    <div className="al-legend" aria-hidden="true">
      <span><i className="al-used" />Used</span>
      <span><i className="lg-proj" />At reset</span>
      <span><i className="lg-tick" />{lo}%{hi == null ? ' alert' : ''}</span>
      {hi != null ? <span><i className="lg-tick hi" />{hi}% alerts</span> : null}
    </div>
  ) : null;

  const nothing = !anth && !codexRows.length && !cxu;
  return (
    <Panel
      id={id}
      title="Account limits"
      info={LIMITS_INFO}
      ctx={nCells ? '% used' : null}
      flush
      className={cx('lv-lim', !nCells && 'compact', className)}
    >
      <div className="al-body">
        {legend}
        {nothing ? (
          <div className="lim-state off">
            <Icon name="gauge" size={16} />
            <div className="ls-body">
              <b className="ls-t">Official limits are off</b>
              {ro ? (
                // A paired phone has no System section to open.
                <p className="hint">
                  Turn them on in System on your PC (<b>Account meters</b>) to see your Claude 5-hour and weekly limits here.
                  Codex limits appear on their own after your next Codex turn.
                </p>
              ) : (
                <>
                  <p className="hint">
                    Turn on <b>Account meters</b> in System to see your Claude 5-hour and weekly limits, read with your existing Claude Code
                    login. Codex limits appear here on their own after your next Codex turn.
                  </p>
                  <div className="ls-act"><Btn size="sm" href="#system" iconRight="right">Open System</Btn></div>
                </>
              )}
            </div>
          </div>
        ) : null}
        {anth ? (
          <div className="al-group">
            {/* A login / loading state carries its own Claude mark: no sub-head then. */}
            {showClaude ? <GroupHead family="claude" name="Claude" meta={claudeMeta} facts={claudeFacts} /> : null}
            {claudeState}
            {showClaude ? claudeRows.map((b) => <MeterRow key={'claude:' + b.key} b={b} provider="claude" thresholds={thresholds} />) : null}
            {note}
          </div>
        ) : null}
        {showCodex ? (
          <div className="al-group">
            <GroupHead family="openai" name="Codex" meta={codexMeta} facts={codexFacts} />
            {codexRows.map((b) => <MeterRow key={'codex:' + b.key} b={b} provider="codex" thresholds={thresholds} short />)}
            {cxReached ? (
              <div className={cx('lim-note', cxReached !== 'rate_limit_reached' && 'warn')}>
                <Icon name="alert" size={14} />
                <span className="ln-t">{CODEX_REACHED[cxReached]}{cxm.reachedAt ? ` · as of ${ago(cxm.reachedAt)}` : ''}</span>
              </div>
            ) : null}
            <CodexTokens cxu={cxu} hasCodexRows={codexRows.length > 0} />
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
