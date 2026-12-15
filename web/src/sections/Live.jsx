// =============================================================================
// sections/Live.jsx — the Live panel: what is happening right now.
// OWNER: the Live section engineer. Styles: ./Live.css, scoped .sec-live
// (the alert cards: ./Alerts.css; the account-limits card: meters.jsx, styled
// here under .sec-live .lv-lim).
//
// PROPS: SectionProps (built in App.jsx — data, period, colorMap, srcFilter,
// thresholds, notify, gfx, theme, onStopped, onPeriod, viewOnly, phone, error)
//   + inline  false: App mounts it in <aside class="insp" aria-label="Live">,
//               the sticky third column at ≥1280 px (one column of cards);
//             true:  App mounts it inside .content right after <Kpis> below
//               1280 px (cards in an auto-fill grid, min 300 px).
// Only one instance renders at a time.
//
// Cards, in order:
//   head       ● LIVE (good = an agent is active, idle grey, warn = offline) + Updated time
//   agent      lib.liveStatus (agentState / activeNow / latestTs): state word,
//              sessions badge, agent · model · effort (ultracode honoured) ·
//              subagents · last activity
//   5-hour     payload.currentBlock + burnRate (ported from the old KPI tiles):
//              270° Arc of the elapsed share, resets-in countdown (ticks every
//              second), spent · burn rate · at reset, window, vs heaviest,
//              official / estimated / no-limit (verified Ultra) cases
//   alerts     Alerts.jsx AlertCards (payload.alerts; nothing when empty)
//   limits     meters.jsx AccountLimits (Claude + Codex meters, connect /
//              stale / rate-limited states, "Why?", Codex account tokens,
//              Recheck — hidden on a phone or view-only)
//   sessions   the 6 newest of payload.recentSessions, grouped by day → #activity
// =============================================================================
import { Badge, EffortLabel, InfoTip, Panel, Arc, Stat, cx } from '../ui.jsx';
import {
  BRAND, clockTime, dur, hm, launchInfo, liveStatus, localDateStr, money, num, postJson, prettyModel,
  providerWord, requestRefresh, srcLabel, tokens, useTick,
} from '../lib.js';
import { AccountLimits } from '../meters.jsx';
import { signedInLabel } from '../accounts.jsx';
import { AlertCards } from './Alerts.jsx';
import './Live.css';

export default function Live({ id, data, error, inline, thresholds, notify, colorMap, viewOnly, phone }) {
  const s = liveStatus(data, error);
  const th = thresholds && thresholds.length ? thresholds : [80, 95];
  const ro = !!(viewOnly || phone);
  async function recheck() {
    await postJson('/api/meters/recheck');
    requestRefresh(); // the new reading at once, not at the next 10-s poll
  }
  const Root = inline ? 'section' : 'div';
  return (
    <Root id={id} className={cx('sec-live', inline && 'inline')} aria-label={inline ? 'Live' : undefined}>
      <LiveHead s={s} data={data} />
      <AgentCard s={s} data={data} />
      <BlockCard
        cb={data.currentBlock}
        burn={data.burnRate}
        viewOnly={viewOnly}
        metersOn={!!(data.meters && data.meters.enabled)}
        noLimit={!!((data.currentBlock && data.currentBlock.noLimit) || (data.meters && data.meters.noFiveHour))}
      />
      <AlertCards alerts={data.alerts} notify={notify} thresholds={th} />
      <AccountLimits
        id="live-limits"
        meters={data.meters}
        accountLabel={signedInLabel(data)}
        codexMeters={data.codexMeters}
        codexUsage={data.codexUsage}
        thresholds={th}
        onRecheck={ro ? null : recheck}
        viewOnly={ro}
        statuslineCmd={launchInfo(data).cmd + ' --statusline-setup'}
        hasStatusline={(data.integrations || []).some((i) => i.kind === 'statusline')}
      />
      <SessionsCard sessions={data.recentSessions} meta={data.sourceMeta} colorMap={colorMap} />
    </Root>
  );
}

// ---- head ---------------------------------------------------------------------------
function LiveHead({ s, data }) {
  const tone = s.tone === 'warn' ? 'warn' : s.active ? '' : 'idle';
  return (
    <div className="lv-head">
      <span className="lv-live" title="What your agents are doing right now (latest main-conversation activity)">
        <span className={cx('dot', tone)} aria-hidden="true" />
        Live
      </span>
      {data.generatedAt ? (
        <span className="lv-upd" title="Refreshes every 10 seconds">Updated {clockTime(data.generatedAt)}</span>
      ) : null}
    </div>
  );
}

// ---- agent state --------------------------------------------------------------------
function AgentCard({ s, data }) {
  const an = s.state === 'offline' ? null : data.activeNow;
  const st = s.state === 'offline' ? null : data.agentState;
  const sessions = (an && an.sessions) || (st && st.sessions) || 0;
  const word = s.state === 'offline' ? 'Offline' : s.state === 'none' ? 'No usage yet' : s.word;
  const tone = s.tone === 'warn' ? 'warn' : s.active ? '' : 'idle';
  const provider = s.provider || (an && an.provider) || null;
  const effort = an ? (an.ultracode ? 'ultracode' : an.effort) : null;
  const rows = [];
  if (provider) rows.push(['Agent', providerWord(provider)]);
  if (an && an.model) rows.push(['Model', prettyModel(an.model) || an.model]);
  if (effort) rows.push(['Effort', <EffortLabel key="e" level={effort} />]);
  if (an && an.subagents) rows.push(['Helpers', num(an.subagents) + (an.subagents === 1 ? ' subagent' : ' subagents')]);
  if (s.latest) rows.push(['Last use', <span key="l" className={s.stale ? 'lv-stale' : undefined}>{s.latest}</span>]);
  return (
    <section className="panel lv-card lv-agent" aria-label="Agent state">
      <div className="lv-ag-top">
        <span className="lv-ag-w">
          <span className={cx('dot', 'lv-dot', tone)} aria-hidden="true" />
          <span className="lv-word">{word}</span>
        </span>
        {sessions ? <Badge className="round">{num(sessions)} {sessions === 1 ? 'session' : 'sessions'}</Badge> : null}
      </div>
      {s.state === 'offline' ? (
        <p className="hint lv-note">Server unreachable, retrying. Showing data from {clockTime(data.generatedAt)}.</p>
      ) : !an && !st ? (
        <p className="hint lv-note">{s.head}{s.state === 'none' ? ` — ${BRAND} shows your agents here once they run.` : '.'}</p>
      ) : null}
      {rows.length ? (
        <dl className="kv caps lv-kv">
          {rows.map(([k, v]) => <div key={k} className="lv-kvr"><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      ) : null}
    </section>
  );
}

// ---- 5-hour block + burn rate ---------------------------------------------------------
const BURN_INFO = 'Spend and tokens in the trailing 60 minutes, spread over the time since the first message in that hour (at least a minute) — so a burst that just started reads at its current pace. Window = what that hour actually cost; Span = the minutes it covers.';
// On a paired phone (viewOnly) "this machine" would be the phone, and there is
// no System section to open: the logs and the switch are the PC's.
const machine = (viewOnly) => (viewOnly ? 'your PC’s' : 'this machine’s');
const blockInfoOfficial = (viewOnly) => `Window timing comes from Anthropic’s official account meter (the same reset as /usage) — the exact true reset, covering usage on every device. Cost shown is ${machine(viewOnly)} Claude contribution within that window; Codex has separate limits. “vs heaviest” compares it with your most expensive past 5-hour block.`;
// metersOn: with the account meters already on, the card only lacks the official
// timer until the meter reports a 5-hour window — "turn them on" would be false.
const blockInfoLocal = (viewOnly, metersOn) => `Claude usage only (Codex has separate limits). Reconstructed from ${machine(viewOnly)} logs: the first message after a ≥5h gap opens a 5-hour window. Claude’s real window is opened by your first message on any surface — claude.ai, Claude Duet, mobile, another computer — so the actual reset can be earlier than shown. ${metersOn ? 'The card switches to the official timer as soon as the account meter reports your 5-hour window.' : (viewOnly ? 'Turn on account meters in System on your PC' : 'Turn on account meters in the System section') + ' and this card switches to the official timer automatically.'}`;
// A verified Ultra account has no 5-hour limit (payload.currentBlock.noLimit /
// meters.noFiveHour): the card is then only a pacing view, never a limit.
const blockInfoNoLimit = (viewOnly) => `Your Claude account has no 5-hour limit (verified Ultra accounts don’t have one), so only the weekly limits apply — see Account limits. This card just groups ${machine(viewOnly)} Claude usage into 5-hour blocks for pacing; Codex has separate limits.`;
const AT_RESET_INFO = 'Straight-line estimate: the block’s spend so far plus the last hour’s pace (every source) until the window ends.';

function burnStat(burn) {
  return (
    <Stat
      label="Burn rate"
      value={burn ? <>{money(burn.dollarsPerHour)}<small>/h</small></> : '—'}
      size="row"
      title={burn ? 'Spend pace over the last 60 minutes' : 'No activity in the last hour.'}
    />
  );
}

// The burn-rate tile's facts (tokens/min, window cost, span) + the block's
// "vs heaviest", on one wrapping mono line under the three stats; the ⓘ
// carries the burn-rate explanation.
function BurnFacts({ burn, peak }) {
  const win = burn ? (burn.windowCost != null ? burn.windowCost : (burn.dollarsPerHour * burn.elapsedMin) / 60) : 0;
  return (
    <p className="mmeta lv-bfacts">
      <span className="lv-bl">Last 60 min<InfoTip text={BURN_INFO} label="About Burn rate · 60 min" size={12} /></span>
      {burn ? (
        <>
          <span><b>{money(win)}</b> over <b>{Math.max(1, Math.round(burn.elapsedMin || 0))} min</b></span>
          <span><b>{tokens(burn.tokensPerMin)}</b> tokens/min</span>
        </>
      ) : <span>no activity in the last hour</span>}
      {peak != null ? <span>vs heaviest block <b>{peak}%</b></span> : null}
    </p>
  );
}

function BlockCard({ cb, burn, viewOnly, metersOn, noLimit }) {
  useTick(1000); // the countdown is the only thing in Live that ticks every second
  if (!cb) {
    return (
      <Panel
        className="lv-card lv-block"
        title="5-hour block"
        info={noLimit ? blockInfoNoLimit(viewOnly) : blockInfoLocal(viewOnly, metersOn)}
        ctx={noLimit ? 'no limit' : 'idle'}
      >
        <div className="lv-ring">
          <Arc value={0} sweep={270} size={184} stroke={11} label="No active 5-hour window">
            <span className="mlabel">5-hour window</span>
            <span className="fig fig-ring">Idle</span>
          </Arc>
        </div>
        <p className="hint lv-note lv-c">{noLimit
          ? 'No 5-hour limit on this account — only the weekly limits apply.'
          : 'No active window — your next Claude request starts one.'}</p>
        <div className="lv-stats">
          <Stat label="Spent" value="—" size="row" />
          {burnStat(burn)}
          <Stat label="At reset" value="—" size="row" />
        </div>
        <BurnFacts burn={burn} />
      </Panel>
    );
  }
  const now = Date.now();
  const span = cb.end - cb.start;
  const elapsed = span > 0 ? Math.max(0, Math.min(1, (now - cb.start) / span)) : 0;
  const left = cb.end - now;
  // A pacing block on an account with no 5-hour limit: no reset, no estimate of one.
  const free = !cb.official && noLimit;
  const badge = cb.official
    ? <Badge tone="good" icon="check" title="Synced to Anthropic’s 5-hour reset">Official</Badge>
    : free
      ? <Badge icon="check" title="No 5-hour limit on this account">No limit</Badge>
      : <Badge icon="clock" title={`Reconstructed from ${machine(viewOnly)} logs`}>Estimated</Badge>;
  const leftText = left > 0 ? dur(left) : 'now';
  const pctEl = Math.round(elapsed * 100);
  const atReset = burn && left > 0 ? (cb.cost || 0) + burn.dollarsPerHour * (left / 3600e3) : null;
  const peak = cb.vsPeakCostPct != null && isFinite(cb.vsPeakCostPct) ? Math.round(cb.vsPeakCostPct) : null;
  return (
    <Panel
      className="lv-card lv-block"
      title="5-hour block"
      info={(cb.official ? blockInfoOfficial(viewOnly) : free ? blockInfoNoLimit(viewOnly) : blockInfoLocal(viewOnly, metersOn)) + ' ' + (free ? 'At end' : 'At reset') + ': ' + AT_RESET_INFO}
    >
      <div className="lv-sub">
        {badge}
        <span className="mmeta" title="Window">{hm(cb.start)} – {hm(cb.end)}</span>
      </div>
      <div className="lv-ring">
        <Arc
          value={elapsed}
          sweep={270}
          size={184}
          stroke={11}
          label={`5-hour block ${pctEl}% elapsed: ${money(cb.cost)} spent${burn ? `, burning ${money(burn.dollarsPerHour)} an hour` : ''}, ${free ? 'ends' : 'resets'} ${left > 0 ? 'in ' + leftText + ' at ' + hm(cb.end) : 'now'}.`}
        >
          <span className="mlabel">{free ? 'Block ends in' : 'Resets in'}</span>
          <span className="fig fig-ring">{leftText}</span>
          <span className="mmeta lv-at">at {hm(cb.end)}</span>
          <span className="mmeta">{pctEl}% elapsed</span>
        </Arc>
      </div>
      <div className="lv-stats">
        <Stat label="Spent" value={money(cb.cost)} size="row" />
        {burnStat(burn)}
        <Stat
          label={free ? 'At end' : 'At reset'}
          title={AT_RESET_INFO}
          value={atReset != null ? money(atReset) : '—'}
          size="row"
        />
      </div>
      <BurnFacts burn={burn} peak={peak} />
    </Panel>
  );
}

// ---- recent sessions --------------------------------------------------------------------
// The server's title is "<project> · <first prompt> · <8-hex id>" (Claude
// Desktop: free text). Same split as the Activity table.
function splitTitle(s) {
  const title = String(s.title || '');
  const sid = String(s.sessionId || '');
  const short = sid.slice(0, 8);
  let rest = null;
  if (short && title === short) rest = '';
  else if (short && title.endsWith(' · ' + short)) rest = title.slice(0, -(short.length + 3));
  if (rest == null) return { proj: '', text: title || sid };
  let proj = '', text = rest;
  const i = rest.indexOf(' · ');
  if (i >= 0) { proj = rest.slice(0, i); text = rest.slice(i + 3); }
  else if (rest && !/\s/.test(rest)) { proj = rest; text = ''; }
  return { proj, text: text || proj || short || title || sid };
}

function dayLabel(ts) {
  const d = localDateStr(new Date(ts));
  const today = localDateStr();
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (d === today) return 'Today';
  if (d === localDateStr(y)) return 'Yesterday';
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function SessionsCard({ sessions, meta, colorMap }) {
  const list = (sessions || []).filter((s) => s && s.lastTs).slice(0, 6);
  const groups = [];
  for (const s of list) {
    const k = dayLabel(s.lastTs);
    const g = groups[groups.length - 1];
    if (g && g.k === k) g.items.push(s); else groups.push({ k, items: [s] });
  }
  return (
    <Panel
      className="lv-card lv-sess"
      title="Recent sessions"
      ctx={list.length ? `${list.length} newest` : null}
      footer={list.length ? <a className="lv-more" href="#activity">All sessions</a> : null}
    >
      {!list.length ? <p className="hint">No sessions yet.</p> : groups.map((g) => (
        <div key={g.k} className="lv-day">
          <span className="mlabel lv-dayh">{g.k}</span>
          <ol className="lv-tl">
            {g.items.map((s) => {
              const { proj, text } = splitTitle(s);
              const src = s.source === 'mixed' ? 'Mixed' : srcLabel(s.source, meta);
              const m0 = s.models && s.models[0];
              const model = m0 ? (prettyModel(m0) || m0) + (s.models.length > 1 ? ` +${s.models.length - 1}` : '') : null;
              const color = s.source === 'mixed' ? null : colorMap && colorMap.get(s.source);
              return (
                <li key={s.sessionId} className="lv-si" title={`${s.title}\n${s.sessionId}`}>
                  <span className="lv-rail" aria-hidden="true"><i className={cx('lv-sd', !color && 'mixed')} style={color ? { background: color } : undefined} /></span>
                  <div className="lv-sb">
                    <div className="lv-st">
                      <span className="lv-stt">{text}</span>
                      <span className="lv-sc">{money(s.cost)}</span>
                    </div>
                    <span className="lv-ss">{src}{model ? ' · ' + model : ''}</span>
                    <span className="mmeta lv-sm">
                      <span title={new Date(s.lastTs).toLocaleString()}>{hm(s.lastTs)}</span>
                      {proj && proj !== text ? <span className="lv-proj"> · {proj}</span> : null}
                      <span> · {num(s.messages)} msgs</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </Panel>
  );
}

